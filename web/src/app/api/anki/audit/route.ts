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
 * - Pass 1 (`mode: 'pre_class'`): Audits an in-house Schulich deck (CLim, Daniel Li, Cadaver) against THIS YEAR's slides & Panopto signals.
 * - Pass 2 (`mode: 'post_edit_red'`): Reconciles Kevin's edited Google Doc annotations & RED ("Actually Discussed in Class") highlights
 *   against ALL existing cards (active + suspended) — preserving FSRS history by updating in-place, unsuspending matches,
 *   staging gap-only new cards (duplicate-checked), and flagging non-discussed background cards as `low_yield` (Keep/Suspend/Delete in Approval Inbox).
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
    let sessionBlockHint = '';
    let sessionIsAnatomy = /\banatomy\b/i.test(sessionTitle);
    let slideTextBlock = (body.raw_slides_text || '').trim();
    let editedNotesBlock = (body.edited_notes_text || '').trim();
    let redHighlights: string[] = Array.isArray(body.red_highlights)
      ? body.red_highlights.map((r) => String(r || '').trim()).filter(Boolean)
      : [];
    const slideByNum = new Map<number, SlideAsset>();
    let panoptoSignals = '';

    if (body.session_id) {
      const [sessRes, matRes, nbRes] = await Promise.all([
        sb
          .from('school_sessions')
          .select('title, session_code, category, week_number, session_date')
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
    }

    if (!slideTextBlock && !editedNotesBlock && redHighlights.length === 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            'No slides, Google Doc notes, or red highlights found for this session yet. Upload slides or sync your Google Doc first.',
        },
        { status: 400 }
      );
    }

    // Deduplicate existing cards by note_id & rank most relevant cards first across ALL Winter 2027 decks!
    const uniqueNotes = new Map<number, AnkiCard>();
    for (const c of deckCards) {
      if (!uniqueNotes.has(c.note_id)) uniqueNotes.set(c.note_id, c);
    }

    const priorityKeywords = extractWeightedAuditKeywords(
      `${sessionTitle} ${redHighlights.join(' ')}`,
      25
    );
    const bodyKeywords = extractWeightedAuditKeywords(
      `${slideTextBlock.slice(0, 6500)} ${editedNotesBlock.slice(0, 3500)} ${panoptoSignals.slice(0, 1500)}`,
      45
    ).filter((kw) => !priorityKeywords.includes(kw));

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
        for (const kw of priorityKeywords) {
          if (hay.includes(kw)) score += 3;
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

    const redSectionText =
      redHighlights.length > 0
        ? `🔥 RED-HIGHLIGHTED CONCEPTS (ACTUALLY DISCUSSED IN CLASS / DSSG / ISGL — PRIORITY #1 HIGH IMPORTANCE!):\n${redHighlights.map((r, i) => `${i + 1}. ${r}`).join('\n')}`
        : '';

    const prompt = isPostEdit
      ? `You are Kevin Nguyen's Post-Edit Smart Diff Schulich Medicine Anki Compiler.
Kevin just finished reviewing/annotating his Google Doc notes for this session and highlighted what was ACTUALLY DISCUSSED in class/DSSG/ISGL in RED.
Your job is to perform a SMART DIFF against his existing Anki cards (both ACTIVE and SUSPENDED) — NEVER blindly duplicate or delete FSRS progress!

SESSION: ${sessionTitle}
TARGET DECK: ${effectiveDeckFilter || decksRead[0]?.deck || 'PoM1'}
ACTIVE CARD BUDGET CAP: ~${activeCap} cards/session

SMART POST-EDIT DIFF RULES (ALL 4 CATEGORIES):
1. **IN-PLACE EDITS & TAGGING ("edits")**:
   - If an existing ACTIVE card already tests a concept mentioned in Kevin's RED highlights or personal annotations, DO NOT create a duplicate card! Instead, put its exact \`noteId\` in "edits" to enrich/correct its front or \`afterExtra\` with the discussed clinical pearl (preserving original \`c1\`/\`c2\` cloze numbering for FSRS safety!) and set \`addTags: "high_yield::discussed_in_class"\` (or \`"edited"\` for non-red annotations).
   - Attach matching \`slideNumber\` if slides are provided.
2. **UNSUSPEND EXISTING IN-HOUSE CARDS ("unsuspend")**:
   - If an existing **SUSPENDED** Schulich card (\`SUSPENDED\`) directly covers one of Kevin's RED highlights or edited notes, return its \`noteId\` here so Kevin unlocks his existing in-house card instead of creating a duplicate!
3. **FLAG NON-DISCUSSED / LOW-YIELD CARDS ("outdated")**:
   - If Kevin provided RED highlights for a live lecture / DSSG / ISGL and an existing ACTIVE card for this topic covers tangential/un-discussed background or facts contradicted by his notes, flag it here with \`suggestedTag: "low_yield"\` (or \`"not_this_year"\` if removed from slides) and \`defaultAction: "suspend"\` (Kevin chooses Keep / Suspend / Delete in the Approval Inbox!).
4. **TRUE GAP NEW CARDS ONLY ("newCards")**:
   - ONLY create a brand-new atomic Cloze card (\`{{c1::answer::cue?}}\`, <= 3 hidden words) for RED-highlighted or newly annotated testable concepts that are **NOT** already covered by any existing active or suspended card above!
   - Tag every card derived from a RED highlight with \`["high_yield::discussed_in_class", "source::gdoc_red"]\`. Max 18 new cards.

${redSectionText}

${editedNotesBlock ? `KEVIN'S EDITED GOOGLE DOC NOTES:\n${editedNotesBlock.slice(0, 22000)}\n` : ''}
${slideTextBlock ? `SLIDES / MATERIALS:\n${slideTextBlock.slice(0, 14000)}\n` : ''}
${panoptoSignals ? `PANOPTO SIGNALS:\n${panoptoSignals}\n` : ''}

EXISTING ANKI NOTES IN DECK (${rankedNotes.length} closest matches shown):
${existingPromptText.slice(0, 32000)}

Return ONLY raw valid JSON matching this schema:
{
  "summary": "2-sentence Smart Diff summary: existing cards updated/tagged, suspended in-house cards matched to unsuspend, non-discussed cards flagged low_yield, and true-gap new cards drafted.",
  "edits": [
    {
      "noteId": 123456,
      "afterFront": "Updated standalone front with {{c1::term::cue?}}",
      "afterExtra": "<b>Why:</b> ...<br><b>Class Pearl (Red):</b> ...",
      "reason": "Matched red highlight & enriched existing card in-place (FSRS preserved)",
      "slideNumber": 14,
      "addTags": "high_yield::discussed_in_class"
    }
  ],
  "unsuspend": [
    {
      "noteId": 456789,
      "reason": "Suspended in-house card directly matches red-highlighted point"
    }
  ],
  "outdated": [
    {
      "noteId": 789012,
      "reason": "Not among red-highlighted discussed points / low-yield background",
      "suggestedTag": "low_yield",
      "defaultAction": "suspend"
    }
  ],
  "newCards": [
    {
      "front": "Atomic Cloze card with {{c1::key answer::which mechanism?}}",
      "back": "",
      "extra": "<b>Why:</b> ...<br><b>ELI5:</b> ...",
      "slideNumber": 8,
      "tags": ["high_yield::discussed_in_class", "source::gdoc_red"]
    }
  ]
}`
      : `You are an expert Schulich Medicine Anki Deck Auditor comparing an existing in-house / upperclassman deck against THIS YEAR's lecture slides & Panopto exam signals.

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
   - Flag cards whose topic does NOT appear in this year's slides -> suggestedTag: "not_this_year", defaultAction: "suspend" (Kevin can switch to permanent delete in the Approval Inbox!).
   - Flag cards explicitly marked "[NOT TESTED]" in Panopto or exceeding the ~${activeCap} active cap -> suggestedTag: "low_yield", defaultAction: "suspend".
4. **NEW GAP CARDS ("newCards")**:
   - Every learning objective, highlighted slide, or Panopto "[EXAM SIGNAL]" missing from the existing deck gets an atomic Cloze card (<= 15 new cards per run) with {{c1::answer::cue?}}, concise Why + ELI5 in "extra", and "slideNumber".

${redSectionText ? `${redSectionText}\n\n` : ''}THIS YEAR'S SLIDES / NOTES:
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
        reason: ed.reason || (isPostEdit ? 'Enriched from edited/red Google Doc notes' : 'Updated to match slides'),
        addTags: ed.addTags || (isPostEdit ? 'high_yield::discussed_in_class' : 'edited'),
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
          ? ['high_yield::discussed_in_class', 'source::gdoc_red']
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
      ? `🔥 Post-Edit Smart Diff: ${sessionTitle} (${stagedEdits.length} edits · ${stagedUnsuspend.length} unsuspend · ${stagedNewCards.length} new · ${stagedOutdated.length} low-yield)`
      : `Slide Audit: ${sessionTitle} (${stagedEdits.length} edits · ${stagedUnsuspend.length} unsuspend · ${stagedOutdated.length} outdated · ${stagedNewCards.length} new)`;

    const { data: proposal, error: pErr } = await sb
      .from('anki_staged_proposals')
      .insert({
        proposal_type: 'deck_audit',
        title: proposalTitle,
        source_label: isPostEdit
          ? `Pass 2 Smart Diff (Google Doc + Red Highlights · ${aiRes.modelUsed})`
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
          `Audited ${rankedNotes.length} closest notes out of ${auditCoverage.totalIndexedCards.toLocaleString()} indexed cards against ${isPostEdit ? 'your edited Google Doc & red highlights' : "this year's slides"} (FSRS-safe: edits preserve card progress).`,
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
