import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  fetchAllAnkiCards,
  findPotentialDuplicateCard,
  isMissingAnkiTableError,
  stripClozeMarkup,
} from '@/lib/anki-utils';
import { parseGeminiJson, runGeminiInteraction } from '@/lib/gemini-client';
import { classifySchulichSession, isArchivedSemesterAnkiDeck } from '@/lib/schulich-curriculum';
import {
  AnkiCard,
  AuditCoverageStats,
  StagedCardEditDiff,
  StagedCardMatchRef,
  StagedNewCardDraft,
  StagedOutdatedCardRef,
} from '@/types/anki';
import { SlideAsset } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const AUDIT_STOPWORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'also', 'anatomy', 'another', 'because', 'before',
  'being', 'below', 'between', 'block', 'both', 'clinical', 'could', 'course', 'different', 'during',
  'each', 'either', 'from', 'have', 'here', 'high', 'into', 'introduction', 'just', 'know', 'learning',
  'lecture', 'like', 'make', 'many', 'medical', 'medicine', 'minutes', 'module', 'more', 'most', 'must',
  'note', 'notes', 'objective', 'objectives', 'only', 'other', 'over', 'part', 'patient', 'patients',
  'review', 'same', 'schulich', 'section', 'session', 'should', 'slide', 'slides', 'some', 'study',
  'such', 'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through',
  'time', 'under', 'understand', 'very', 'week', 'well', 'what', 'when', 'where', 'which', 'while',
  'will', 'with', 'within', 'without', 'would', 'year', 'your',
]);

function extractWeightedAuditKeywords(text: string, limit: number): string[] {
  const counts = new Map<string, number>();
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/);
  for (const raw of words) {
    const w = raw.replace(/^-+|-+$/g, '');
    if (w.length < 4 || AUDIT_STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
    counts.set(w, (counts.get(w) || 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([w]) => w);
}

interface RecurringConceptSignal {
  term: string;
  sessionMentions: number;
  sourceHits: number; // how many distinct sources inside this session (edited notes, slides, panopto)
  otherBlockSessions: number; // how many OTHER sessions in the same block mention this term
  score: number;
}

function tokenizeMedicalTerms(text: string): string[] {
  const clean = text
    .replace(/<[^>]+>/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ');
  const tokens: string[] = [];
  for (const raw of clean.split(/\s+/)) {
    const w = raw.replace(/^-+|-+$/g, '');
    if (w.length < 4 || AUDIT_STOPWORDS.has(w) || /^\d+$/.test(w)) continue;
    tokens.push(w);
  }
  return tokens;
}

function extractTermCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (!text.trim()) return counts;
  const words = tokenizeMedicalTerms(text);
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    counts.set(w, (counts.get(w) || 0) + 1);
    if (i + 1 < words.length) {
      const bi = `${w} ${words[i + 1]}`;
      counts.set(bi, (counts.get(bi) || 0) + 1);
    }
  }
  return counts;
}

function computeRecurringHighYieldConcepts(params: {
  editedNotes: string;
  slidesText: string;
  panoptoText: string;
  otherBlockTexts: string[];
  limit?: number;
}): RecurringConceptSignal[] {
  const noteCounts = extractTermCounts(params.editedNotes.slice(0, 26000));
  const slideCounts = extractTermCounts(params.slidesText.slice(0, 26000));
  const panoptoCounts = extractTermCounts(params.panoptoText.slice(0, 12000));

  const allTerms = new Set<string>([
    ...noteCounts.keys(),
    ...slideCounts.keys(),
    ...panoptoCounts.keys(),
  ]);

  // First pass: shortlist candidate terms that appear >= 2 times in this session OR across >= 2 sources
  const candidates: Array<{ term: string; sessionMentions: number; sourceHits: number }> = [];
  for (const term of allTerms) {
    const nC = noteCounts.get(term) || 0;
    const sC = slideCounts.get(term) || 0;
    const pC = panoptoCounts.get(term) || 0;
    const total = nC + sC + pC;
    const sourceHits = (nC > 0 ? 1 : 0) + (sC > 0 ? 1 : 0) + (pC > 0 ? 1 : 0);
    const isBigram = term.includes(' ');
    if (total < (isBigram ? 2 : 3) && sourceHits < 2) continue;
    candidates.push({ term, sessionMentions: total, sourceHits });
  }

  candidates.sort(
    (a, b) =>
      b.sourceHits * 3 + b.sessionMentions - (a.sourceHits * 3 + a.sessionMentions)
  );
  const topCandidates = candidates.slice(0, 90);
  const loweredOthers = params.otherBlockTexts.map((t) => t.toLowerCase());

  const scored: RecurringConceptSignal[] = topCandidates.map((cand) => {
    let otherBlockSessions = 0;
    for (const other of loweredOthers) {
      if (other.includes(cand.term)) otherBlockSessions += 1;
    }
    const isBigram = cand.term.includes(' ');
    const score =
      Math.min(cand.sessionMentions, 18) * (isBigram ? 1.45 : 1.0) +
      cand.sourceHits * 3.5 +
      otherBlockSessions * 2.5;
    return {
      term: cand.term,
      sessionMentions: cand.sessionMentions,
      sourceHits: cand.sourceHits,
      otherBlockSessions,
      score,
    };
  });

  scored.sort((a, b) => b.score - a.score);

  // Deduplicate unigrams that are already represented by a higher-ranked bigram
  const picked: RecurringConceptSignal[] = [];
  const coveredWords = new Set<string>();
  for (const item of scored) {
    if (picked.length >= (params.limit || 18)) break;
    if (!item.term.includes(' ') && coveredWords.has(item.term)) continue;
    picked.push(item);
    for (const part of item.term.split(' ')) coveredWords.add(part);
  }
  return picked;
}

interface AuditAiOutput {
  summary?: string;
  edits?: Array<{
    noteId: number;
    afterFront?: string;
    afterExtra?: string;
    reason: string;
    slideNumber?: number;
    addTags?: string;
  }>;
  unsuspend?: Array<{
    noteId: number;
    reason: string;
  }>;
  outdated?: Array<{
    noteId: number;
    reason: string;
    suggestedTag?: 'not_this_year' | 'low_yield';
    defaultAction?: 'suspend' | 'delete';
  }>;
  newCards?: Array<{
    front: string;
    back?: string;
    extra?: string;
    slideNumber?: number;
    tags?: string[];
  }>;
}

/**
 * POST /api/anki/audit
 * 2-Pass Smart Diff Schulich Anki Deck Auditor:
 * - Pass 1 (`mode: 'pre_class'`): Audits an in-house Schulich deck (PoM1, CLim, Anatomy) against THIS YEAR's slides & Panopto signals.
 * - Pass 2 (`mode: 'post_edit_red'`): Reconciles ALL of Kevin's edited Google Doc notes (black text + optional red highlights),
 *   prioritizing concepts by recurrence & convergence across notes, slides, Panopto, and other sessions in the same block —
 *   preserving FSRS history by updating in-place, unsuspending matches, staging duplicate-checked gap cards, and flagging
 *   genuinely absent/contradicted/not-tested cards in the Suspend/Delete Approval Inbox.
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      mode?: 'pre_class' | 'post_edit_red';
      session_id?: string | null;
      session_title?: string;
      deckPrefix?: string;
      raw_slides_text?: string;
      edited_notes_text?: string;
      red_highlights?: string[];
      activeCap?: number;
      overrideModel?: string;
    };

    const mode = body.mode || (body.red_highlights?.length ? 'post_edit_red' : 'pre_class');
    const deckPrefix = (body.deckPrefix || '').trim();
    if (!deckPrefix && !body.session_id && !body.red_highlights?.length && !body.edited_notes_text?.trim()) {
      return NextResponse.json(
        { success: false, error: 'Select a target Anki deck or Schulich session to audit.' },
        { status: 400 }
      );
    }

    // 1. Load existing cards from the target Schulich deck (both active AND suspended!)
    // Exclude archived prior-semester decks (FoM / FoM_CLim / FoM Johnny / Archive::*) unless explicitly requested in deckPrefix!
    let effectiveDeckFilter = deckPrefix;
    let { data: rawDeckCards, error: cErr } = await fetchAllAnkiCards<AnkiCard>(
      'card_id, note_id, deck_name, model_name, front_html, front_text, back_text, extra_text, tags, suspended',
      effectiveDeckFilter ? { deckPrefix: effectiveDeckFilter } : {}
    );
    if (cErr) {
      if (isMissingAnkiTableError(cErr)) {
        return NextResponse.json({ success: false, needsMigration: true, error: 'Anki tables not migrated yet.' });
      }
      return NextResponse.json({ success: false, error: 'Failed to load Anki cards.' }, { status: 500 });
    }

    // Guardrail: if a stale placeholder like "Schulich" matched 0 cards, fall back to ALL non-archived current-semester decks!
    if (effectiveDeckFilter && rawDeckCards.length === 0 && !isArchivedSemesterAnkiDeck(effectiveDeckFilter)) {
      const fallbackRes = await fetchAllAnkiCards<AnkiCard>(
        'card_id, note_id, deck_name, model_name, front_html, front_text, back_text, extra_text, tags, suspended'
      );
      if (!fallbackRes.error && fallbackRes.data.length > 0) {
        rawDeckCards = fallbackRes.data;
        effectiveDeckFilter = '';
      }
    }

    const explicitlyRequestedArchivedDeck = Boolean(
      effectiveDeckFilter && isArchivedSemesterAnkiDeck(effectiveDeckFilter)
    );
    const deckCards = explicitlyRequestedArchivedDeck
      ? rawDeckCards
      : rawDeckCards.filter((c) => !isArchivedSemesterAnkiDeck(c.deck_name));
    const archivedCardsExcluded = Math.max(0, rawDeckCards.length - deckCards.length);

    // 2. Load this year's slides, slide thumbnails, Panopto signals, edited Google Doc notes & RED highlights
    let sessionTitle = body.session_title || effectiveDeckFilter || 'Schulich Lecture';
    let sessionWeekNumber: number | null = null;
    let sessionBlockId: string | null = null;
    let sessionBlockHint = '';
    let sessionIsAnatomy = /\banatomy\b/i.test(sessionTitle);
    let slideTextBlock = (body.raw_slides_text || '').trim();
    let editedNotesBlock = (body.edited_notes_text || '').trim();
    let redHighlights: string[] = Array.isArray(body.red_highlights)
      ? body.red_highlights.map((r) => String(r || '').trim()).filter(Boolean)
      : [];
    const slideByNum = new Map<number, SlideAsset>();
    let panoptoSignals = '';
    const otherBlockTexts: string[] = [];

    if (body.session_id) {
      const [sessRes, matRes, nbRes] = await Promise.all([
        sb
          .from('school_sessions')
          .select('title, session_code, category, week_number, session_date, block_id')
          .eq('id', body.session_id)
          .maybeSingle(),
        sb.from('school_materials').select('file_name, extracted_text, slides_json').eq('session_id', body.session_id),
        sb
          .from('school_notebooks')
          .select('ai_generated_json, user_notes_markdown')
          .eq('session_id', body.session_id)
          .maybeSingle(),
      ]);
      if (sessRes.data?.title) sessionTitle = sessRes.data.title;
      if (sessRes.data) {
        sessionBlockId = sessRes.data.block_id || null;
        const placement = classifySchulichSession(sessRes.data.session_date, sessRes.data.title);
        sessionWeekNumber = Number(sessRes.data.week_number) || placement.semesterWeekNumber || null;
        sessionBlockHint = (placement.blockShortCode || placement.blockName || '').toLowerCase();
        if (sessRes.data.category === 'anatomy' || /\banatomy\b/i.test(sessRes.data.title || '')) {
          sessionIsAnatomy = true;
        }
      }

      const textParts: string[] = [];
      for (const m of matRes.data || []) {
        const slidesArr = Array.isArray(m.slides_json) ? (m.slides_json as SlideAsset[]) : [];
        if (slidesArr.length > 0) {
          for (const sl of slidesArr) {
            slideByNum.set(sl.slideNumber, sl);
            textParts.push(
              `=== Slide ${sl.slideNumber}${sl.highlightScore && sl.highlightScore > 50 ? ' [HIGHLIGHTED]' : ''} ===\n${sl.text}${sl.ocrText ? `\n[OCR]: ${sl.ocrText}` : ''}`
            );
          }
        } else if (m.extracted_text) {
          textParts.push(`=== ${m.file_name} ===\n${m.extracted_text}`);
        }
      }
      if (!slideTextBlock) slideTextBlock = textParts.join('\n\n');

      if (!editedNotesBlock && nbRes.data?.user_notes_markdown) {
        editedNotesBlock = String(nbRes.data.user_notes_markdown).trim();
      }

      const nbJson = nbRes.data?.ai_generated_json as {
        said_in_lecture?: Array<{ point: string; isNotTested?: boolean; timeStr?: string }>;
        discussed_in_class_red?: string[];
      } | null;

      if (nbJson?.said_in_lecture?.length) {
        panoptoSignals = nbJson.said_in_lecture
          .map((s) => `- ${s.isNotTested ? '[NOT TESTED] ' : '[EXAM SIGNAL] '}${s.point} (${s.timeStr || ''})`)
          .join('\n');
      }
      if (redHighlights.length === 0 && Array.isArray(nbJson?.discussed_in_class_red)) {
        redHighlights = nbJson.discussed_in_class_red.map((r) => String(r || '').trim()).filter(Boolean);
      }

      // Cross-block recurrence scan: check up to 20 other sessions in the same block so concepts that
      // come up repeatedly across Kevin's lectures/notes naturally rank highest in importance!
      if (sessionBlockId) {
        try {
          const [otherNbsRes, otherMatsRes] = await Promise.all([
            sb
              .from('school_notebooks')
              .select('session_id, user_notes_markdown')
              .eq('block_id', sessionBlockId)
              .neq('session_id', body.session_id)
              .limit(20),
            sb
              .from('school_materials')
              .select('session_id, extracted_text')
              .eq('block_id', sessionBlockId)
              .neq('session_id', body.session_id)
              .limit(20),
          ]);
          const byOtherSess = new Map<string, string>();
          for (const row of otherNbsRes.data || []) {
            if (!row.session_id || !row.user_notes_markdown) continue;
            byOtherSess.set(
              row.session_id,
              `${byOtherSess.get(row.session_id) || ''}\n${String(row.user_notes_markdown).slice(0, 6000)}`
            );
          }
          for (const row of otherMatsRes.data || []) {
            if (!row.session_id || !row.extracted_text) continue;
            byOtherSess.set(
              row.session_id,
              `${byOtherSess.get(row.session_id) || ''}\n${String(row.extracted_text).slice(0, 4000)}`
            );
          }
          for (const txt of byOtherSess.values()) {
            if (txt.trim()) otherBlockTexts.push(txt);
          }
        } catch {
          // non-fatal
        }
      }
    }

    if (!slideTextBlock && !editedNotesBlock && redHighlights.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            'No slides or Google Doc notes found for this session yet. Upload slides or save your notes first.',
        },
        { status: 400 }
      );
    }

    // Compute concept recurrence across Kevin's full edited notes (black + red equally), slides, Panopto & same block!
    const recurringSignals = computeRecurringHighYieldConcepts({
      editedNotes: editedNotesBlock,
      slidesText: slideTextBlock,
      panoptoText: panoptoSignals,
      otherBlockTexts,
      limit: 16,
    });
    const recurringTerms = recurringSignals.map((r) => r.term);

    // Deduplicate existing cards by note_id & rank most relevant cards first across ALL Winter 2027 decks!
    const uniqueNotes = new Map<number, AnkiCard>();
    for (const c of deckCards) {
      if (!uniqueNotes.has(c.note_id)) uniqueNotes.set(c.note_id, c);
    }

    const titleKeywords = extractWeightedAuditKeywords(sessionTitle, 14);
    const recurringKeywords = Array.from(
      new Set(
        recurringTerms.flatMap((t) => (t.includes(' ') ? [t, ...t.split(' ')] : [t]))
      )
    )
      .filter((kw) => kw.length >= 4 && !titleKeywords.includes(kw))
      .slice(0, 30);
    const redKeywords = extractWeightedAuditKeywords(redHighlights.join(' '), 18).filter(
      (kw) => !titleKeywords.includes(kw) && !recurringKeywords.includes(kw)
    );
    const bodyKeywords = extractWeightedAuditKeywords(
      `${editedNotesBlock.slice(0, 6500)} ${slideTextBlock.slice(0, 6500)} ${panoptoSignals.slice(0, 1500)}`,
      45
    ).filter(
      (kw) =>
        !titleKeywords.includes(kw) &&
        !recurringKeywords.includes(kw) &&
        !redKeywords.includes(kw)
    );

    const weekRegex = sessionWeekNumber ? new RegExp(`\\bweek\\s*0?${sessionWeekNumber}\\b`, 'i') : null;
    const blockWordMap: Record<string, RegExp> = {
      cardio: /\b(cardio|cardiology|heart)\b/i,
      resp: /\b(resp|respirology|lung|pulm)\b/i,
      gi: /\b(gi|gastro|hepato|digestive)\b/i,
      gu: /\b(gu|renal|uro|nephro|kidney)\b/i,
    };
    const blockRegex = blockWordMap[sessionBlockHint] || null;

    const rankedNotes = Array.from(uniqueNotes.values())
      .map((card) => {
        const deckLow = (card.deck_name || '').toLowerCase();
        const hay = `${card.front_text} ${card.extra_text} ${(card.tags || []).join(' ')} ${deckLow}`.toLowerCase();
        let score = 0;
        for (const kw of titleKeywords) {
          if (hay.includes(kw)) score += 3;
        }
        for (const kw of recurringKeywords) {
          if (hay.includes(kw)) score += 2.25;
        }
        for (const kw of redKeywords) {
          if (hay.includes(kw)) score += 1.4;
        }
        for (const kw of bodyKeywords) {
          if (hay.includes(kw)) score += 1;
        }
        if (weekRegex && weekRegex.test(card.deck_name || '')) score += 2.5;
        if (blockRegex && blockRegex.test(card.deck_name || '')) score += 1.25;
        if (sessionIsAnatomy && /anatomy/i.test(card.deck_name || '')) score += 2;
        return { card, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 120)
      .map((x) => x.card);

    // Build exact per-deck coverage telemetry so Kevin sees proof of every deck & card count read!
    const decksReadMap = new Map<string, number>();
    for (const rn of rankedNotes) {
      decksReadMap.set(rn.deck_name, (decksReadMap.get(rn.deck_name) || 0) + 1);
    }
    const decksRead = Array.from(decksReadMap.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([deck, count]) => ({ deck, count }));

    const auditCoverage: AuditCoverageStats = {
      totalIndexedCards: deckCards.length,
      totalUniqueNotes: uniqueNotes.size,
      activeCards: deckCards.filter((c) => !c.suspended).length,
      suspendedCards: deckCards.filter((c) => c.suspended).length,
      cardsSentToAi: rankedNotes.length,
      duplicateCheckedPool: deckCards.length,
      archivedCardsExcluded,
      deckFilterUsed: effectiveDeckFilter || 'All Winter 2027 (PoM1*) decks',
      decksRead,
      recurringTopics: recurringTerms.slice(0, 10),
    };

    const activeCap = Math.min(120, Math.max(20, body.activeCap || 65));
    const isPostEdit = mode === 'post_edit_red';

    const existingPromptText =
      rankedNotes.length > 0
        ? rankedNotes
            .map(
              (c) =>
                `[noteId=${c.note_id} | ${c.suspended ? 'SUSPENDED' : 'ACTIVE'} | deck=${c.deck_name} | tags=${(c.tags || []).join(',')}]\nFRONT: ${c.front_text.slice(0, 320)}\nEXTRA: ${c.extra_text.slice(0, 220)}`
            )
            .join('\n---\n')
        : 'No existing cards matched in this deck yet — draft high-yield Cloze cards cleanly from the source material.';

    const recurringSectionText =
      recurringSignals.length > 0
        ? `📈 HIGH-RECURRENCE CONCEPTS (MOST FREQUENT ACROSS KEVIN'S NOTES, SLIDES, TRANSCRIPT & CURRENT BLOCK — STRONGEST IMPORTANCE SIGNAL):\n${recurringSignals
            .map(
              (r, i) =>
                `${i + 1}. "${r.term}" (${r.sessionMentions}× in this session${
                  r.sourceHits > 1 ? ` across ${r.sourceHits} sources` : ''
                }${r.otherBlockSessions > 0 ? ` · also recurs in ${r.otherBlockSessions} other block session(s)` : ''})`
            )
            .join('\n')}`
        : '';

    const redSectionText =
      redHighlights.length > 0
        ? `📌 OPTIONAL RED-TEXT NOTES (KEVIN MARKED THESE IN RED — MILD CONFIRMATORY BOOST ONLY; BLACK TEXT IS EQUALLY IMPORTANT):\n${redHighlights.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
        : '';

    const prompt = isPostEdit
      ? `You are Kevin Nguyen's Post-Edit Notes → Anki Smart Diff Compiler for Schulich Medicine.
Kevin just finished studying and editing his notes for this session.
CRITICAL IMPORTANCE CALIBRATION:
- Kevin often writes ALL of his important notes in **black text** and sometimes forgets to highlight discussed topics in red.
- Treat ALL of Kevin's edited black-text notes, slides, and Panopto signals as **first-class testable material** — NEVER ignore black text and NEVER treat red highlights as an exclusive filter!
- **Weight topic importance primarily by RECURRENCE & CONVERGENCE**: concepts that appear repeatedly across his notes, slides, Panopto transcript, and other sessions in the same block (listed under HIGH-RECURRENCE CONCEPTS below) are the highest-yield priorities.
- If optional RED highlights are present, give them only a **gentle confirmatory boost** (e.g. add tag \`discussed_in_class\`) — NEVER downgrade or exclude important black-text content just because it is not red!

Your job is to perform a SMART DIFF against his existing Anki cards (both ACTIVE and SUSPENDED) — NEVER blindly duplicate or delete FSRS progress!

SESSION: ${sessionTitle}
TARGET DECK: ${effectiveDeckFilter || decksRead[0]?.deck || 'PoM1'}
ACTIVE CARD BUDGET CAP: ~${activeCap} cards/session

SMART POST-EDIT DIFF RULES (ALL 4 CATEGORIES):
1. **IN-PLACE EDITS & TAGGING ("edits")**:
   - If an existing ACTIVE card already tests a concept covered in Kevin's black notes, recurring themes, slides, or optional red annotations, DO NOT create a duplicate card! Instead, put its exact \`noteId\` in "edits" to enrich/correct its front or \`afterExtra\` with the key mechanism/clinical pearl (preserving original \`c1\`/\`c2\` cloze numbering for FSRS safety!) and set \`addTags\` to \`"high_yield::recurring"\` (if recurring), \`"discussed_in_class"\` (if also marked red), or \`"edited"\`.
   - Attach matching \`slideNumber\` if slides are provided.
2. **UNSUSPEND EXISTING IN-HOUSE CARDS ("unsuspend")**:
   - If an existing **SUSPENDED** Schulich card (\`SUSPENDED\`) directly covers any testable concept from Kevin's black notes, recurring themes, slides, or optional red highlights, return its \`noteId\` here so Kevin unlocks his existing in-house card instead of creating a duplicate!
3. **FLAG IRRELEVANT / OUTDATED CARDS ("outdated")**:
   - **CRITICAL SAFETY RULE:** NEVER flag a card as \`low_yield\` or \`not_this_year\` merely because it was NOT highlighted in red!
   - ONLY flag an existing card here if: (a) its topic is genuinely ABSENT from BOTH Kevin's edited notes (black & red) AND this year's slides (\`suggestedTag: "not_this_year"\`), (b) it is explicitly contradicted by this year's notes/slides, or (c) it was explicitly marked \`[NOT TESTED]\` in Panopto (\`suggestedTag: "low_yield"\`). Set \`defaultAction: "suspend"\` (Kevin chooses Keep / Suspend / Delete in the Approval Inbox).
4. **TRUE GAP NEW CARDS ONLY ("newCards")**:
   - Create concise, atomic Cloze cards (\`{{c1::answer::cue?}}\`, <= 3 hidden words) for high-yield concepts from Kevin's **edited black notes, recurring cross-source themes, slides, and any optional red highlights** that are **NOT** already covered by any existing active or suspended card above!
   - Prioritize concepts that recur frequently across his content first, then core clinical mechanisms/thresholds/differentials/treatments from his black & red notes.
   - Tag recurring-theme cards with \`["source::notes_edit", "high_yield::recurring"]\`, optional red-confirmed cards with \`["source::notes_edit", "discussed_in_class"]\`, and general edited-note gap cards with \`["source::notes_edit", "gapfill"]\`. Max 18 new cards.

${recurringSectionText ? `${recurringSectionText}\n\n` : ''}${redSectionText ? `${redSectionText}\n\n` : ''}${editedNotesBlock ? `KEVIN'S EDITED NOTES (BLACK + RED TEXT — FULL HIGH-YIELD SOURCE):\n${editedNotesBlock.slice(0, 24000)}\n` : ''}
${slideTextBlock ? `SLIDES / MATERIALS:\n${slideTextBlock.slice(0, 14000)}\n` : ''}
${panoptoSignals ? `PANOPTO SIGNALS:\n${panoptoSignals}\n` : ''}

EXISTING ANKI NOTES IN DECK (${rankedNotes.length} closest matches shown):
${existingPromptText.slice(0, 32000)}

Return ONLY raw valid JSON matching this schema:
{
  "summary": "2-sentence Smart Diff summary: recurring & edited-note concepts checked, existing cards updated/unsuspended, truly absent/outdated cards flagged, and duplicate-free gap cards drafted.",
  "edits": [
    {
      "noteId": 123456,
      "afterFront": "Updated standalone front with {{c1::term::cue?}}",
      "afterExtra": "<b>Why:</b> ...<br><b>Note Pearl:</b> ...",
      "reason": "Enriched existing card with recurring mechanism/pearl from edited notes (FSRS preserved)",
      "slideNumber": 14,
      "addTags": "high_yield::recurring"
    }
  ],
  "unsuspend": [
    {
      "noteId": 456789,
      "reason": "Suspended in-house card directly covers concept from your notes/slides"
    }
  ],
  "outdated": [
    {
      "noteId": 789012,
      "reason": "Topic absent from both your notes and this year's slides / marked not tested",
      "suggestedTag": "not_this_year",
      "defaultAction": "suspend"
    }
  ],
  "newCards": [
    {
      "front": "Atomic Cloze card with {{c1::key answer::which mechanism?}}",
      "back": "",
      "extra": "<b>Why:</b> ...<br><b>ELI5:</b> ...",
      "slideNumber": 8,
      "tags": ["source::notes_edit", "high_yield::recurring"]
    }
  ]
}`
      : `You are an expert Schulich Medicine Anki Deck Auditor comparing an existing in-house / upperclassman deck against THIS YEAR's lecture slides, notes & Panopto exam signals.
Prioritize concepts that recur frequently across the slides, notes, and current block (listed under HIGH-RECURRENCE CONCEPTS if present). Treat black text and optional red highlights as equally testable core content (red is only a mild confirmatory boost, never an exclusive filter).

LECTURE: ${sessionTitle}
TARGET DECK: ${effectiveDeckFilter || decksRead[0]?.deck || 'PoM1'}
ACTIVE CARD BUDGET CAP: ~${activeCap} cards/lecture

AUDIT CHECKLIST:
1. **EDITS ("edits")**:
   - Fix typos, outdated facts/numbers vs. THIS YEAR's slides, and mechanistically inaccurate phrasing.
   - Replace night-mode-breaking bright yellow highlights with clean semantic emphasis.
   - Upgrade Cloze syntax to include a non-leaking question cue on every cloze: {{c1::answer::cue?}} (<= 3 hidden words; KEEP original c1/c2 numbers so existing FSRS progress survives!).
   - In "afterExtra", include concise **Why:** (mechanism/clinical distinction) + **ELI5:** (plain English) + matching "slideNumber" so Kevin-OS attaches the exact cropped slide JPEG!
   - Only include notes that actually benefit from an edit or slide attachment.
2. **UNSUSPEND ("unsuspend")**:
   - Flag matching **SUSPENDED** in-house cards that directly cover this lecture's slides/objectives so Kevin unlocks them instead of making duplicates!
3. **OUTDATED / NOT TESTED / LOW-YIELD ("outdated")**:
   - Flag cards whose topic does NOT appear in this year's slides/notes -> suggestedTag: "not_this_year", defaultAction: "suspend" (Kevin can switch to permanent delete in the Approval Inbox!).
   - Flag cards explicitly marked "[NOT TESTED]" in Panopto or exceeding the ~${activeCap} active cap -> suggestedTag: "low_yield", defaultAction: "suspend".
4. **NEW GAP CARDS ("newCards")**:
   - Every recurring concept, learning objective, highlighted slide, or Panopto "[EXAM SIGNAL]" missing from the existing deck gets an atomic Cloze card (<= 15 new cards per run) with {{c1::answer::cue?}}, concise Why + ELI5 in "extra", and "slideNumber".

${recurringSectionText ? `${recurringSectionText}\n\n` : ''}${redSectionText ? `${redSectionText}\n\n` : ''}THIS YEAR'S SLIDES / NOTES:
${(slideTextBlock || editedNotesBlock).slice(0, 30000)}

${panoptoSignals ? `PANOPTO SAID-OUT-LOUD SIGNALS:\n${panoptoSignals}\n` : ''}

EXISTING ANKI NOTES IN DECK (${rankedNotes.length} shown):
${existingPromptText.slice(0, 32000)}

Return ONLY raw valid JSON matching this schema:
{
  "summary": "2-sentence audit overview: facts fixed, suspended cards matched, outdated cards flagged, missing gap cards drafted.",
  "edits": [
    {
      "noteId": 123456,
      "afterFront": "Updated standalone front with {{c1::term::cue?}}",
      "afterExtra": "<b>Why:</b> ...<br><b>ELI5:</b> ...",
      "reason": "Fixed outdated threshold from 2024 deck + attached Slide 14",
      "slideNumber": 14,
      "addTags": "edited"
    }
  ],
  "unsuspend": [
    {
      "noteId": 456789,
      "reason": "Suspended Schulich card matches this lecture's objectives"
    }
  ],
  "outdated": [
    {
      "noteId": 789012,
      "reason": "Topic removed from this year's slides / marked not tested in Panopto",
      "suggestedTag": "not_this_year",
      "defaultAction": "suspend"
    }
  ],
  "newCards": [
    {
      "front": "Standalone Cloze card with {{c1::key answer::which mechanism?}}",
      "back": "",
      "extra": "<b>Why:</b> ...<br><b>ELI5:</b> ...",
      "slideNumber": 8,
      "tags": ["new", "gapfill"]
    }
  ]
}`;

    const aiRes = await runGeminiInteraction({
      tier: 'heavy',
      overrideModel: body.overrideModel,
      input: prompt,
      temperature: 0.2,
      jsonMode: true,
    });

    const parsed = parseGeminiJson<AuditAiOutput>(aiRes.text);
    const weekSubdeckMatch =
      weekRegex && deckCards.length > 0
        ? deckCards.find((c) => /^PoM1::/i.test(c.deck_name) && weekRegex.test(c.deck_name))?.deck_name
        : undefined;
    const targetDeck = effectiveDeckFilter || weekSubdeckMatch || decksRead[0]?.deck || 'PoM1';

    const stagedEdits: StagedCardEditDiff[] = [];
    for (const ed of parsed.edits || []) {
      const orig = uniqueNotes.get(Number(ed.noteId));
      if (!orig) continue;
      const slideRef = ed.slideNumber ? slideByNum.get(Number(ed.slideNumber)) : undefined;
      stagedEdits.push({
        cardId: orig.card_id,
        noteId: orig.note_id,
        deckName: orig.deck_name,
        beforeFront: orig.front_text,
        afterFront: (ed.afterFront || orig.front_html || orig.front_text).trim(),
        beforeExtra: orig.extra_text,
        afterExtra: (ed.afterExtra || orig.extra_text || '').trim(),
        reason: ed.reason || (isPostEdit ? 'Enriched from edited notes & recurring themes' : 'Updated to match slides'),
        addTags: ed.addTags || (isPostEdit ? 'source::notes_edit' : 'edited'),
        slideNumber: ed.slideNumber,
        slideImageUrl: slideRef?.imageUrl || undefined,
        slideLabel: slideRef?.caption || (ed.slideNumber ? `${sessionTitle} · Slide ${ed.slideNumber}` : undefined),
      });
    }

    const stagedUnsuspend: StagedCardMatchRef[] = [];
    const seenUnsuspend = new Set<number>();
    for (const un of parsed.unsuspend || []) {
      const orig = uniqueNotes.get(Number(un.noteId));
      if (!orig || !orig.suspended || seenUnsuspend.has(orig.card_id)) continue;
      seenUnsuspend.add(orig.card_id);
      stagedUnsuspend.push({
        cardId: orig.card_id,
        noteId: orig.note_id,
        deckName: orig.deck_name,
        frontSnippet: orig.front_text.slice(0, 220),
        tags: orig.tags || [],
        matchedTerms: un.reason ? [un.reason] : [],
      });
    }

    const stagedOutdated: StagedOutdatedCardRef[] = [];
    for (const od of parsed.outdated || []) {
      const orig = uniqueNotes.get(Number(od.noteId));
      if (!orig) continue;
      const suggestedTag = od.suggestedTag === 'low_yield' ? 'low_yield' : 'not_this_year';
      // Already-suspended cards should still appear in the Deletion/Irrelevant Inbox when flagged `not_this_year` or `delete`,
      // so Kevin can permanently clean irrelevant in-house cards (backed up locally before deletion!).
      if (orig.suspended && suggestedTag !== 'not_this_year' && od.defaultAction !== 'delete') {
        continue;
      }
      stagedOutdated.push({
        cardId: orig.card_id,
        noteId: orig.note_id,
        deckName: orig.deck_name,
        frontSnippet: orig.front_text.slice(0, 220),
        reason: od.reason || 'Not covered in this year’s slides / not discussed',
        suggestedTag,
        defaultAction: od.defaultAction === 'delete' ? 'delete' : 'suspend',
        currentlySuspended: Boolean(orig.suspended),
      });
    }

    const stagedNewCards: StagedNewCardDraft[] = [];
    for (const nc of (parsed.newCards || []).slice(0, 20)) {
      if (!nc?.front?.trim()) continue;
      const slideRef = nc.slideNumber ? slideByNum.get(Number(nc.slideNumber)) : undefined;
      const front = nc.front.trim();
      const dupWarn = findPotentialDuplicateCard(stripClozeMarkup(front), deckCards);
      stagedNewCards.push({
        deckName: targetDeck,
        modelName: /\{\{c\d+::/.test(front) ? 'Cloze' : 'Basic',
        front,
        back: (nc.back || '').trim(),
        extra: (nc.extra || '').trim(),
        tags: Array.isArray(nc.tags) && nc.tags.length > 0
          ? nc.tags
          : isPostEdit
          ? ['source::notes_edit', 'gapfill']
          : ['new', 'gapfill'],
        slideNumber: nc.slideNumber,
        slideImageUrl: slideRef?.imageUrl || undefined,
        slideLabel: slideRef?.caption || (nc.slideNumber ? `${sessionTitle} · Slide ${nc.slideNumber}` : undefined),
        duplicateWarning: dupWarn,
      });
    }

    if (
      stagedEdits.length === 0 &&
      stagedUnsuspend.length === 0 &&
      stagedOutdated.length === 0 &&
      stagedNewCards.length === 0
    ) {
      return NextResponse.json({
        success: true,
        proposal: null,
        auditCoverage,
        counts: {
          edits: 0,
          unsuspend: 0,
          outdated: 0,
          newCards: 0,
          auditedNotes: rankedNotes.length,
          totalIndexedCards: auditCoverage.totalIndexedCards,
        },
        message: `Verified against ${rankedNotes.length} closest notes (${auditCoverage.totalIndexedCards.toLocaleString()} indexed Winter 2027 cards) — your in-house deck already aligns cleanly with these notes!`,
      });
    }

    const proposalTitle = isPostEdit
      ? `Notes → Anki Smart Diff: ${sessionTitle} (${stagedEdits.length} edits · ${stagedUnsuspend.length} unsuspend · ${stagedNewCards.length} new · ${stagedOutdated.length} outdated)`
      : `Slide Audit: ${sessionTitle} (${stagedEdits.length} edits · ${stagedUnsuspend.length} unsuspend · ${stagedOutdated.length} outdated · ${stagedNewCards.length} new)`;

    const { data: proposal, error: pErr } = await sb
      .from('anki_staged_proposals')
      .insert({
        proposal_type: 'deck_audit',
        title: proposalTitle,
        source_label: isPostEdit
          ? `Pass 2 Notes → Anki Diff (Black + Red + Recurrence · ${aiRes.modelUsed})`
          : `Pass 1 Slide Audit (${aiRes.modelUsed})`,
        deck_name: targetDeck,
        payload: {
          edits: stagedEdits,
          matches: stagedUnsuspend,
          outdated: stagedOutdated,
          cards: stagedNewCards,
          sessionTitle,
          auditCoverage,
        },
        reasoning:
          parsed.summary ||
          `Audited ${rankedNotes.length} closest notes out of ${auditCoverage.totalIndexedCards.toLocaleString()} indexed cards against ${isPostEdit ? 'your edited notes (black & optional red) and recurring block themes' : "this year's slides"} (FSRS-safe: edits preserve card progress).`,
        status: 'pending',
      })
      .select('*')
      .single();

    if (pErr) {
      return NextResponse.json({ success: false, error: pErr.message }, { status: 500 });
    }

    if (body.session_id) {
      const { data: sess } = await sb
        .from('school_sessions')
        .select('status_flags')
        .eq('id', body.session_id)
        .maybeSingle();
      await sb
        .from('school_sessions')
        .update({
          status_flags: { ...(sess?.status_flags || {}), anki_audited: true },
          updated_at: new Date().toISOString(),
        })
        .eq('id', body.session_id);
    }

    return NextResponse.json({
      success: true,
      proposal,
      auditCoverage,
      counts: {
        edits: stagedEdits.length,
        unsuspend: stagedUnsuspend.length,
        outdated: stagedOutdated.length,
        newCards: stagedNewCards.length,
        auditedNotes: rankedNotes.length,
        totalIndexedCards: auditCoverage.totalIndexedCards,
      },
      modelUsed: aiRes.modelUsed,
      message: `Read ${rankedNotes.length} closest notes out of ${auditCoverage.totalIndexedCards.toLocaleString()} indexed cards · Staged ${stagedEdits.length} in-place edit(s), ${stagedUnsuspend.length} unsuspend match(es), ${stagedOutdated.length} outdated/irrelevant (Suspend/Delete), and ${stagedNewCards.length} duplicate-checked gap card(s) in Approval Inbox.`,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Anki deck audit failed' },
      { status: 500 }
    );
  }
}
