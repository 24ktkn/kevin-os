import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  isMissingSchoolEngineTableError,
} from '@/lib/gemini-client';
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
    const mode = sp.get('mode') || 'search'; // search | approaches
    const limit = Math.min(60, Math.max(1, parseInt(sp.get('limit') || '30', 10) || 30));

    // Mode 1: MCC Presentations / Clinical Approaches Directory for Clerkship!
    if (mode === 'approaches') {
      const { data: notebooks, error: nbErr } = await sb
        .from('school_notebooks')
        .select('id, session_id, title, is_completed, mcc_approaches, updated_at')
        .order('updated_at', { ascending: false })
        .limit(300);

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

    // 1. Primary hybrid RPC query on school_knowledge_chunks
    const rpcRes = await sb.rpc('search_school_knowledge', {
      query_text: q,
      query_embedding: queryEmbedding,
      match_count: limit,
      only_completed: onlyCompleted,
      source_filter: sourceType === 'all' ? null : sourceType,
    });

    if (!rpcRes.error && Array.isArray(rpcRes.data)) {
      hits = rpcRes.data as KnowledgeSearchHit[];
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
        .limit(limit);
      if (onlyCompleted) fallbackQ = fallbackQ.eq('is_completed_source', true);
      if (sourceType !== 'all') fallbackQ = fallbackQ.eq('source_type', sourceType);
      if (q) fallbackQ = fallbackQ.or(`title.ilike.%${q}%,content.ilike.%${q}%`);
      const { data: fbData } = await fallbackQ;
      hits = (fbData || []).map((row) => ({
        ...(row as Omit<KnowledgeSearchHit, 'keyword_score' | 'semantic_score' | 'combined_score'>),
        keyword_score: 0.5,
        semantic_score: 0,
        combined_score: 0.5,
      }));
    }

    // 2. Also surface live matching Anki cards & Q-Bank questions for a true 360-degree Clerkship search!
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
      const { data: aData } = await sb
        .from('anki_cards')
        .select('card_id, deck_name, front_text, extra_text, suspended, lapses')
        .or(`front_text.ilike.%${q}%,back_text.ilike.%${q}%,extra_text.ilike.%${q}%`)
        .limit(10);
      if (Array.isArray(aData)) ankiMatches = aData;
    }

    if (q.length >= 2 && (sourceType === 'all' || sourceType === 'question')) {
      const { data: qData } = await sb
        .from('school_questions')
        .select('id, topic, source, stem, ref')
        .or(`stem.ilike.%${q}%,topic.ilike.%${q}%,explanation.ilike.%${q}%`)
        .limit(10);
      if (Array.isArray(qData)) questionMatches = qData;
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
