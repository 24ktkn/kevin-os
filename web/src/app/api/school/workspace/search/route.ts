import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  parseGeminiJson,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import { classifySchulichSession } from '@/lib/schulich-curriculum';
import { SlideAsset, TranscriptSegment } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 35;

export interface WorkspaceSearchHit {
  sessionId: string;
  sessionTitle: string;
  category: string;
  blockName: string;
  blockShortCode: string;
  weekNumber: number;
  semesterKey: string;
  matchType: 'exact' | 'ai_concept' | 'both';
  matchCount: number;
  snippets: Array<{
    sourceLabel: string;
    materialId?: string;
    slideNumber?: number;
    timeStr?: string;
    isRed?: boolean;
    excerpt: string;
  }>;
}

function buildSnippetAround(text: string, idx: number, matchLen: number): string {
  const start = Math.max(0, idx - 65);
  const end = Math.min(text.length, idx + matchLen + 105);
  const slice = text.slice(start, end).replace(/\s+/g, ' ').trim();
  return `${start > 0 ? '…' : ''}${slice}${end < text.length ? '…' : ''}`;
}

function findTermsInText(text: string, terms: string[]): { count: number; firstIdx: number; firstLen: number } {
  const lower = text.toLowerCase();
  let count = 0;
  let firstIdx = -1;
  let firstLen = 0;

  for (const term of terms) {
    if (!term) continue;
    let pos = lower.indexOf(term);
    while (pos !== -1) {
      if (firstIdx === -1 || pos < firstIdx) {
        firstIdx = pos;
        firstLen = term.length;
      }
      count += 1;
      pos = lower.indexOf(term, pos + term.length);
      if (count > 30) break;
    }
  }
  return { count, firstIdx, firstLen };
}

/**
 * GET /api/school/workspace/search?q=...&ai=true|false&semester=winter-2027|fall-2026|all
 * OneNote-Style Instant Full-Text Search + Optional Gemini AI Concept Expansion!
 * Shows EVERY lecture/note containing the exact word/phrase OR related medical concepts.
 */
export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, hits: [], expandedConcepts: [], aiSummary: '' });
    }

    const sp = req.nextUrl.searchParams;
    const rawQuery = (sp.get('q') || '').trim();
    const useAi = sp.get('ai') === 'true';
    const semesterFilter = sp.get('semester') || 'all';

    if (rawQuery.length < 2) {
      return NextResponse.json({ success: true, hits: [], expandedConcepts: [], aiSummary: '' });
    }

    // 1. Optional Gemini AI concept expansion (synonyms, mechanisms, related drug classes)
    let expandedConcepts: string[] = [];
    let aiSummary = '';
    const semanticSessionScores = new Map<string, { excerpt: string; sourceLabel: string }>();

    if (useAi) {
      const [expRes, queryEmbedding] = await Promise.all([
        runGeminiInteraction({
          tier: 'in_app',
          input: `Medical school study search query: "${rawQuery}"
Return ONLY valid JSON (no markdown fences):
{
  "concepts": ["4 to 6 short medical synonyms, mechanisms, drugs, or related terms that would appear in lectures teaching this concept"],
  "brief": "1-sentence high-yield definition or clinical anchor for this concept"
}`,
          temperature: 0.15,
        }).catch(() => null),
        embedMultimodalContent({ text: rawQuery }).catch(() => null),
      ]);

      if (expRes?.text) {
        const parsed = parseGeminiJson<{ concepts?: string[]; brief?: string }>(expRes.text);
        if (Array.isArray(parsed?.concepts)) {
          expandedConcepts = parsed.concepts
            .map((c) => String(c || '').trim().toLowerCase())
            .filter((c) => c.length >= 3 && c !== rawQuery.toLowerCase())
            .slice(0, 6);
        }
        if (parsed?.brief) aiSummary = String(parsed.brief).trim();
      }

      if (queryEmbedding) {
        const rpcRes = await sb.rpc('search_school_knowledge', {
          query_text: rawQuery,
          query_embedding: queryEmbedding,
          match_count: 25,
          only_completed: false,
          source_filter: null,
        });
        if (!rpcRes.error && Array.isArray(rpcRes.data)) {
          for (const row of rpcRes.data) {
            if (!row.session_id) continue;
            if (!semanticSessionScores.has(row.session_id)) {
              semanticSessionScores.set(row.session_id, {
                sourceLabel: `${row.title || 'Vault Match'}${row.subtitle ? ` · ${row.subtitle}` : ''}`,
                excerpt: String(row.content || '').replace(/\s+/g, ' ').trim().slice(0, 180),
              });
            }
          }
        }
      }
    }

    // 2. Load sessions, notebooks, and materials cleanly
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const allSessions: any[] = [];
    let offset = 0;
    while (true) {
      const { data } = await sb
        .from('school_sessions')
        .select('id, title, category, session_date, week_number, elentra_uid')
        .range(offset, offset + 499);
      if (!data || data.length === 0) break;
      allSessions.push(...data);
      if (data.length < 500) break;
      offset += 500;
    }

    const sessionMap = new Map<
      string,
      {
        id: string;
        title: string;
        category: string;
        blockName: string;
        blockShortCode: string;
        weekNumber: number;
        semesterKey: string;
      }
    >();

    for (const s of allSessions) {
      const p = classifySchulichSession(s.session_date, s.title);
      if (semesterFilter !== 'all' && p.semesterKey !== semesterFilter) continue;
      const uidStr = String(s.elentra_uid || '');
      const isSpecialHub = uidStr.startsWith('dedicated:') || uidStr.startsWith('ptreview:');
      sessionMap.set(s.id, {
        id: s.id,
        title: s.title,
        category: s.category,
        blockName: uidStr.startsWith('dedicated:') ? 'Dedicated Reference' : p.blockName,
        blockShortCode: uidStr.startsWith('dedicated:') ? 'Ref' : p.blockShortCode,
        weekNumber: isSpecialHub ? 0 : typeof s.week_number === 'number' ? s.week_number : p.semesterWeekNumber,
        semesterKey: p.semesterKey,
      });
    }

    const [nbRes, matRes] = await Promise.all([
      sb
        .from('school_notebooks')
        .select('session_id, title, user_notes_markdown, ai_generated_json')
        .limit(1000),
      sb
        .from('school_materials')
        .select('id, session_id, file_name, file_type, extracted_text, slides_json, transcript_segments')
        .limit(1000),
    ]);

    const exactTerms = [rawQuery.toLowerCase()];
    const conceptTerms = expandedConcepts;

    const hitsBySession = new Map<string, WorkspaceSearchHit>();
    const ensureHit = (sid: string, matchType: 'exact' | 'ai_concept') => {
      const meta = sessionMap.get(sid);
      if (!meta) return null;
      let hit = hitsBySession.get(sid);
      if (!hit) {
        hit = {
          sessionId: meta.id,
          sessionTitle: meta.title,
          category: meta.category,
          blockName: meta.blockName,
          blockShortCode: meta.blockShortCode,
          weekNumber: meta.weekNumber,
          semesterKey: meta.semesterKey,
          matchType,
          matchCount: 0,
          snippets: [],
        };
        hitsBySession.set(sid, hit);
      } else if (hit.matchType !== matchType) {
        hit.matchType = 'both';
      }
      return hit;
    };

    // A. Match session titles
    for (const meta of sessionMap.values()) {
      const ex = findTermsInText(meta.title, exactTerms);
      if (ex.count > 0) {
        const hit = ensureHit(meta.id, 'exact');
        if (hit) {
          hit.matchCount += ex.count * 3;
          hit.snippets.push({ sourceLabel: 'Session Title', excerpt: meta.title });
        }
      } else if (conceptTerms.length > 0) {
        const co = findTermsInText(meta.title, conceptTerms);
        if (co.count > 0) {
          const hit = ensureHit(meta.id, 'ai_concept');
          if (hit) {
            hit.matchCount += co.count * 2;
            hit.snippets.push({ sourceLabel: 'Related Title (AI)', excerpt: meta.title });
          }
        }
      }
    }

    // B. Match Google Doc / Notebook notes + RED highlights
    for (const nb of nbRes.data || []) {
      if (!nb.session_id || !sessionMap.has(nb.session_id)) continue;
      const md = String(nb.user_notes_markdown || '').replace(/<\/?red>/gi, '');
      const reds = Array.isArray(nb.ai_generated_json?.red_highlights)
        ? (nb.ai_generated_json.red_highlights as string[])
        : [];

      // Check RED highlights first
      for (const r of reds) {
        const ex = findTermsInText(r, exactTerms);
        const co = ex.count === 0 && conceptTerms.length > 0 ? findTermsInText(r, conceptTerms) : { count: 0, firstIdx: -1, firstLen: 0 };
        if (ex.count > 0 || co.count > 0) {
          const hit = ensureHit(nb.session_id, ex.count > 0 ? 'exact' : 'ai_concept');
          if (hit && hit.snippets.length < 4) {
            hit.matchCount += (ex.count || co.count) * 4;
            hit.snippets.push({
              sourceLabel: '🔴 Discussed in Class (RED Note)',
              isRed: true,
              excerpt: r.slice(0, 180),
            });
          }
        }
      }

      if (md) {
        const ex = findTermsInText(md, exactTerms);
        const co = ex.count === 0 && conceptTerms.length > 0 ? findTermsInText(md, conceptTerms) : { count: 0, firstIdx: -1, firstLen: 0 };
        if (ex.count > 0 || co.count > 0) {
          const hit = ensureHit(nb.session_id, ex.count > 0 ? 'exact' : 'ai_concept');
          if (hit) {
            hit.matchCount += ex.count * 2 + co.count;
            if (hit.snippets.length < 4) {
              const idx = ex.count > 0 ? ex.firstIdx : co.firstIdx;
              const len = ex.count > 0 ? ex.firstLen : co.firstLen;
              hit.snippets.push({
                sourceLabel: 'Google Doc Notes',
                excerpt: buildSnippetAround(md, idx, len),
              });
            }
          }
        }
      }
    }

    // C. Match Slides, Transcripts, Word Docs, Module Text & Readings
    for (const m of matRes.data || []) {
      if (!m.session_id || !sessionMap.has(m.session_id)) continue;

      if (Array.isArray(m.slides_json) && m.slides_json.length > 0) {
        for (const sl of m.slides_json as SlideAsset[]) {
          const slideStr = `${sl.text || ''} ${sl.ocrText || ''}`.trim();
          if (!slideStr) continue;
          const ex = findTermsInText(slideStr, exactTerms);
          const co = ex.count === 0 && conceptTerms.length > 0 ? findTermsInText(slideStr, conceptTerms) : { count: 0, firstIdx: -1, firstLen: 0 };
          if (ex.count > 0 || co.count > 0) {
            const hit = ensureHit(m.session_id, ex.count > 0 ? 'exact' : 'ai_concept');
            if (hit) {
              hit.matchCount += ex.count * 2 + co.count;
              if (hit.snippets.length < 4) {
                const idx = ex.count > 0 ? ex.firstIdx : co.firstIdx;
                const len = ex.count > 0 ? ex.firstLen : co.firstLen;
                hit.snippets.push({
                  sourceLabel: `${m.file_name} · Slide ${sl.slideNumber}`,
                  materialId: m.id,
                  slideNumber: sl.slideNumber,
                  excerpt: buildSnippetAround(slideStr, idx, len),
                });
              }
            }
          }
        }
      } else if (Array.isArray(m.transcript_segments) && m.transcript_segments.length > 0) {
        for (const seg of m.transcript_segments as TranscriptSegment[]) {
          const ex = findTermsInText(seg.text || '', exactTerms);
          const co = ex.count === 0 && conceptTerms.length > 0 ? findTermsInText(seg.text || '', conceptTerms) : { count: 0, firstIdx: -1, firstLen: 0 };
          if (ex.count > 0 || co.count > 0) {
            const hit = ensureHit(m.session_id, ex.count > 0 ? 'exact' : 'ai_concept');
            if (hit) {
              hit.matchCount += ex.count + co.count;
              if (hit.snippets.length < 4) {
                hit.snippets.push({
                  sourceLabel: `Panopto ${seg.timeStr}`,
                  materialId: m.id,
                  timeStr: seg.timeStr,
                  excerpt: seg.text.slice(0, 180),
                });
              }
            }
          }
        }
      } else if (m.extracted_text) {
        const txt = String(m.extracted_text);
        const ex = findTermsInText(txt, exactTerms);
        const co = ex.count === 0 && conceptTerms.length > 0 ? findTermsInText(txt, conceptTerms) : { count: 0, firstIdx: -1, firstLen: 0 };
        if (ex.count > 0 || co.count > 0) {
          const hit = ensureHit(m.session_id, ex.count > 0 ? 'exact' : 'ai_concept');
          if (hit) {
            hit.matchCount += ex.count * 2 + co.count;
            if (hit.snippets.length < 4) {
              const idx = ex.count > 0 ? ex.firstIdx : co.firstIdx;
              const len = ex.count > 0 ? ex.firstLen : co.firstLen;
              hit.snippets.push({
                sourceLabel: m.file_name,
                materialId: m.id,
                excerpt: buildSnippetAround(txt, idx, len),
              });
            }
          }
        }
      }
    }

    // D. Merge semantic pgvector Vault hits when AI mode is enabled
    for (const [sid, sem] of semanticSessionScores.entries()) {
      if (!sessionMap.has(sid)) continue;
      const hit = ensureHit(sid, 'ai_concept');
      if (hit) {
        hit.matchCount += 2;
        if (hit.snippets.length < 4) {
          hit.snippets.push({
            sourceLabel: `✨ AI Concept Match · ${sem.sourceLabel}`,
            excerpt: sem.excerpt,
          });
        }
      }
    }

    const sortedHits = Array.from(hitsBySession.values())
      .sort((a, b) => {
        const rank = (t: WorkspaceSearchHit['matchType']) => (t === 'both' ? 3 : t === 'exact' ? 2 : 1);
        return rank(b.matchType) - rank(a.matchType) || b.matchCount - a.matchCount;
      })
      .slice(0, 40);

    return NextResponse.json({
      success: true,
      query: rawQuery,
      hits: sortedHits,
      expandedConcepts,
      aiSummary,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Workspace search failed' },
      { status: 500 }
    );
  }
}
