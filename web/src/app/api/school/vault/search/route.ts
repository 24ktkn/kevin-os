import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  isMissingSchoolEngineTableError,
} from '@/lib/gemini-client';
import {
  ACTIVE_SEMESTER_KEY,
  classifySchulichSession,
  isArchivedSemesterAnkiDeck,
  isBlockInSemester,
} from '@/lib/schulich-curriculum';
import { KnowledgeSearchHit } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

/**
 * GET /api/school/vault/search
 * Hybrid Clerkship Knowledge Vault Search:
 * Combines PostgreSQL Full-Text Search + Slide OCR + Free-Tier `gemini-embedding-2` multimodal vectors,
 * plus live matches across Anki cards and Q-Bank questions, and an MCC Clinical Approaches directory.
 */
export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, needsMigration: false, hits: [], approaches: [] });
    }

    const sp = req.nextUrl.searchParams;
    const q = (sp.get('q') || '').trim();
    const onlyCompleted = sp.get('onlyCompleted') === 'true';
    const sourceType = sp.get('sourceType') || 'all';
    const semester = (sp.get('semester') || ACTIVE_SEMESTER_KEY).toLowerCase(); // 'winter-2027' (default) | 'fall-2026' | 'all'
    const includeSuspendedAnki = sp.get('includeSuspended') === 'true';
    const mode = sp.get('mode') || 'search'; // search | approaches
    const limit = Math.min(60, Math.max(1, parseInt(sp.get('limit') || '30', 10) || 30));

    // Build semester allow-sets when filtering to a single semester (default: Winter 2027!)
    let allowedSessionIds: Set<string> | null = null;
    let allowedBlockIds: Set<string> | null = null;
    if (semester === 'winter-2027' || semester === 'fall-2026') {
      const [blocksRes, sessionsRes] = await Promise.all([
        sb.from('school_blocks').select('id, academic_year, short_code, name'),
        sb.from('school_sessions').select('id, session_date, title').limit(1500),
      ]);
      allowedBlockIds = new Set(
        ((blocksRes.data || []) as Array<{ id: string; academic_year?: string; short_code?: string; name?: string }>)
          .filter((b) => isBlockInSemester(b, semester))
          .map((b) => b.id)
      );
      allowedSessionIds = new Set(
        ((sessionsRes.data || []) as Array<{ id: string; session_date?: string; title?: string }>)
          .filter((s) => classifySchulichSession(s.session_date, s.title).semesterKey === semester)
          .map((s) => s.id)
      );
    }

    const matchesSemester = (sessionId?: string | null, blockId?: string | null): boolean => {
      if (!allowedSessionIds && !allowedBlockIds) return true;
      if (sessionId && allowedSessionIds?.has(sessionId)) return true;
      if (blockId && allowedBlockIds?.has(blockId)) return true;
      return false;
    };

    // Mode 1: MCC Presentations / Clinical Approaches Directory for Clerkship!
    if (mode === 'approaches') {
      const { data: notebooks, error: nbErr } = await sb
        .from('school_notebooks')
        .select('id, session_id, block_id, title, is_completed, mcc_approaches, updated_at')
        .order('updated_at', { ascending: false })
        .limit(400);

      if (nbErr) {
        if (isMissingSchoolEngineTableError(nbErr)) {
          return NextResponse.json({ success: true, needsMigration: true, approaches: [] });
        }
        return NextResponse.json({ success: false, error: nbErr.message }, { status: 500 });
      }

      const byApproach = new Map<
        string,
        Array<{ notebookId: string; sessionId: string; title: string; isCompleted: boolean }>
      >();

      for (const nb of notebooks || []) {
        if (!matchesSemester(nb.session_id, nb.block_id)) continue;
        const tags = Array.isArray(nb.mcc_approaches) ? (nb.mcc_approaches as string[]) : [];
        for (const tag of tags) {
          const clean = String(tag || '').trim();
          if (!clean) continue;
          const list = byApproach.get(clean) || [];
          list.push({
            notebookId: nb.id,
            sessionId: nb.session_id,
            title: nb.title,
            isCompleted: Boolean(nb.is_completed),
          });
          byApproach.set(clean, list);
        }
      }

      const approaches = Array.from(byApproach.entries())
        .map(([approach, items]) => ({ approach, count: items.length, items }))
        .sort((a, b) => a.approach.localeCompare(b.approach));

      return NextResponse.json({ success: true, needsMigration: false, approaches });
    }

    let hits: KnowledgeSearchHit[] = [];
    let usedSemantic = false;

    // Generate multimodal query vector via Free-Tier gemini-embedding-2 when query present
    const queryEmbedding = q.length >= 2 ? await embedMultimodalContent({ text: q }) : null;
    if (queryEmbedding) usedSemantic = true;

    // 1. Primary hybrid RPC query on school_knowledge_chunks (over-fetch slightly when semester filtering)
    const rpcLimit = allowedSessionIds ? Math.min(120, limit * 3) : limit;
    const rpcRes = await sb.rpc('search_school_knowledge', {
      query_text: q,
      query_embedding: queryEmbedding,
      match_count: rpcLimit,
      only_completed: onlyCompleted,
      source_filter: sourceType === 'all' ? null : sourceType,
    });

    if (!rpcRes.error && Array.isArray(rpcRes.data)) {
      hits = (rpcRes.data as KnowledgeSearchHit[])
        .filter((h) => matchesSemester(h.session_id, h.block_id))
        .slice(0, limit);
    } else if (rpcRes.error && isMissingSchoolEngineTableError(rpcRes.error)) {
      return NextResponse.json({
        success: true,
        needsMigration: true,
        usedSemantic: false,
        hits: [],
        ankiMatches: [],
        questionMatches: [],
      });
    } else {
      // Fallback plain query if RPC isn't available yet
      let fallbackQ = sb
        .from('school_knowledge_chunks')
        .select('id, block_id, session_id, source_type, source_id, title, subtitle, content, slide_number, image_url, panopto_url, mcc_tags, is_completed_source')
        .order('updated_at', { ascending: false })
        .limit(rpcLimit);
      if (onlyCompleted) fallbackQ = fallbackQ.eq('is_completed_source', true);
      if (sourceType !== 'all') fallbackQ = fallbackQ.eq('source_type', sourceType);
      if (q) fallbackQ = fallbackQ.or(`title.ilike.%${q}%,content.ilike.%${q}%`);
      const { data: fbData } = await fallbackQ;
      hits = (fbData || [])
        .filter((row) => matchesSemester(row.session_id, row.block_id))
        .slice(0, limit)
        .map((row) => ({
          ...(row as Omit<KnowledgeSearchHit, 'keyword_score' | 'semantic_score' | 'combined_score'>),
          keyword_score: 0.5,
          semantic_score: 0,
          combined_score: 0.5,
        }));
    }

    // 2. Also surface live matching ACTIVE Anki cards & current-semester Q-Bank questions!
    let ankiMatches: Array<{
      card_id: number;
      deck_name: string;
      front_text: string;
      extra_text: string;
      suspended: boolean;
      lapses: number;
    }> = [];
    let questionMatches: Array<{
      id: string;
      topic: string;
      source: string;
      stem: string;
      ref: string;
    }> = [];

    if (q.length >= 2 && (sourceType === 'all' || sourceType === 'anki_card')) {
      let ankiQ = sb
        .from('anki_cards')
        .select('card_id, deck_name, front_text, extra_text, suspended, lapses')
        .or(`front_text.ilike.%${q}%,back_text.ilike.%${q}%,extra_text.ilike.%${q}%`)
        .limit(35);
      if (!includeSuspendedAnki) {
        ankiQ = ankiQ.eq('suspended', false);
      }
      const { data: aData } = await ankiQ;
      if (Array.isArray(aData)) {
        ankiMatches = aData
          .filter((c) => (semester === 'winter-2027' ? !isArchivedSemesterAnkiDeck(c.deck_name) : true))
          .slice(0, 10);
      }
    }

    if (q.length >= 2 && (sourceType === 'all' || sourceType === 'question')) {
      const { data: qData } = await sb
        .from('school_questions')
        .select('id, session_id, block_id, course_name, topic, source, stem, ref')
        .or(`stem.ilike.%${q}%,topic.ilike.%${q}%,explanation.ilike.%${q}%`)
        .limit(25);
      if (Array.isArray(qData)) {
        questionMatches = qData
          .filter((row) => {
            if (!allowedSessionIds && !allowedBlockIds) return true;
            if (row.session_id || row.block_id) return matchesSemester(row.session_id, row.block_id);
            const isFallName = /foundations\s+of\s+medicine|\bfom\b|block\s*[1-4]\b/i.test(String(row.course_name || ''));
            return semester === 'winter-2027' ? !isFallName : isFallName;
          })
          .slice(0, 10);
      }
    }

    return NextResponse.json({
      success: true,
      needsMigration: false,
      usedSemantic,
      query: q,
      hits,
      ankiMatches,
      questionMatches,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Vault search failed' },
      { status: 500 }
    );
  }
}
