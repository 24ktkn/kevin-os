import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  fetchAllAnkiCards,
  findPotentialDuplicateCard,
  isMissingAnkiTableError,
  stripClozeMarkup,
} from '@/lib/anki-utils';
import { parseGeminiJson, runGeminiInteraction } from '@/lib/gemini-client';
import {
  AnkiCard,
  StagedCardEditDiff,
  StagedNewCardDraft,
  StagedOutdatedCardRef,
} from '@/types/anki';
import { SlideAsset } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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
 * Audits an existing in-house Schulich Anki deck (e.g. CLim, Daniel Li, Cadaver Lab)
 * against THIS year's lecture slides and Panopto exam signals, staging all proposed edits,
 * cropped slide JPEG attachments, outdated/not-tested suspend-or-delete candidates, and
 * missing high-yield gap cards into the 1-Click Approval Inbox (`anki_staged_proposals`).
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      session_id?: string | null;
      session_title?: string;
      deckPrefix?: string;
      raw_slides_text?: string;
      activeCap?: number;
      overrideModel?: string;
    };

    const deckPrefix = (body.deckPrefix || '').trim();
    if (!deckPrefix && !body.session_id) {
      return NextResponse.json(
        { success: false, error: 'Select a target Anki deck or Schulich session to audit.' },
        { status: 400 }
      );
    }

    // 1. Load existing cards from the target Schulich deck
    const { data: deckCards, error: cErr } = await fetchAllAnkiCards<AnkiCard>(
      'card_id, note_id, deck_name, model_name, front_html, front_text, back_text, extra_text, tags, suspended',
      deckPrefix ? { deckPrefix } : {}
    );
    if (cErr) {
      if (isMissingAnkiTableError(cErr)) {
        return NextResponse.json({ success: false, needsMigration: true, error: 'Anki tables not migrated yet.' });
      }
      return NextResponse.json({ success: false, error: 'Failed to load Anki cards.' }, { status: 500 });
    }

    // 2. Load this year's slides, slide thumbnails, and Panopto signals for the session
    let sessionTitle = body.session_title || deckPrefix || 'Schulich Lecture';
    let slideTextBlock = (body.raw_slides_text || '').trim();
    const slideByNum = new Map<number, SlideAsset>();
    let panoptoSignals = '';

    if (body.session_id) {
      const [sessRes, matRes, nbRes] = await Promise.all([
        sb.from('school_sessions').select('title, session_code').eq('id', body.session_id).maybeSingle(),
        sb.from('school_materials').select('file_name, extracted_text, slides_json').eq('session_id', body.session_id),
        sb.from('school_notebooks').select('ai_generated_json').eq('session_id', body.session_id).maybeSingle(),
      ]);
      if (sessRes.data?.title) sessionTitle = sessRes.data.title;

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

      const nbJson = nbRes.data?.ai_generated_json as { said_in_lecture?: Array<{ point: string; isNotTested?: boolean; timeStr?: string }> } | null;
      if (nbJson?.said_in_lecture?.length) {
        panoptoSignals = nbJson.said_in_lecture
          .map((s) => `- ${s.isNotTested ? '[NOT TESTED] ' : '[EXAM SIGNAL] '}${s.point} (${s.timeStr || ''})`)
          .join('\n');
      }
    }

    if (!slideTextBlock) {
      return NextResponse.json(
        {
          success: false,
          error: 'No slide content found for this session. Ingest the lecture PDF via OneDrive/Desktop or paste slide text first.',
        },
        { status: 400 }
      );
    }

    // Deduplicate existing cards by note_id (max 90 notes per audit call to keep precision razor sharp)
    const uniqueNotes = new Map<number, AnkiCard>();
    for (const c of deckCards) {
      if (!uniqueNotes.has(c.note_id)) uniqueNotes.set(c.note_id, c);
    }
    const existingList = Array.from(uniqueNotes.values()).slice(0, 90);
    const activeCap = Math.min(120, Math.max(20, body.activeCap || 65));

    const existingPromptText =
      existingList.length > 0
        ? existingList
            .map(
              (c) =>
                `[noteId=${c.note_id} | ${c.suspended ? 'SUSPENDED' : 'ACTIVE'} | tags=${(c.tags || []).join(',')}]\nFRONT: ${c.front_text.slice(0, 320)}\nEXTRA: ${c.extra_text.slice(0, 220)}`
            )
            .join('\n---\n')
        : 'No existing cards in this deck yet — draft high-yield Cloze cards from scratch for this lecture.';

    const prompt = `You are an expert Schulich Medicine Anki Deck Auditor comparing an existing in-house / upperclassman deck against THIS YEAR's lecture slides & Panopto exam signals.

LECTURE: ${sessionTitle}
TARGET DECK: ${deckPrefix || 'Schulich'}
ACTIVE CARD BUDGET CAP: ~${activeCap} cards/lecture

AUDIT CHECKLIST:
1. **EDITS ("edits")**:
   - Fix typos, outdated facts/numbers vs. THIS YEAR's slides, and mechanistically inaccurate phrasing.
   - Replace night-mode-breaking bright yellow highlights with clean semantic emphasis.
   - Upgrade Cloze syntax to include a non-leaking question cue on every cloze: {{c1::answer::cue?}} (<= 3 hidden words; KEEP original c1/c2 numbers so existing FSRS progress survives!).
   - In "afterExtra", include concise **Why:** (mechanism/clinical distinction) + **ELI5:** (plain English) + matching "slideNumber" so Kevin-OS attaches the exact cropped slide JPEG!
   - Only include notes that actually benefit from an edit or slide attachment.
2. **OUTDATED / NOT TESTED / LOW-YIELD ("outdated")**:
   - Flag cards whose topic does NOT appear in this year's slides -> suggestedTag: "not_this_year", defaultAction: "suspend" (Kevin can switch to permanent delete in the Approval Inbox!).
   - Flag cards explicitly marked "[NOT TESTED]" in Panopto or exceeding the ~${activeCap} active cap -> suggestedTag: "low_yield", defaultAction: "suspend".
3. **NEW GAP CARDS ("newCards")**:
   - Every learning objective, highlighted slide, or Panopto "[EXAM SIGNAL]" missing from the existing deck gets an atomic Cloze card (<= 15 new cards per run) with {{c1::answer::cue?}}, concise Why + ELI5 in "extra", and "slideNumber".

THIS YEAR'S SLIDES:
${slideTextBlock.slice(0, 32000)}

${panoptoSignals ? `PANOPTO SAID-OUT-LOUD SIGNALS:\n${panoptoSignals}\n` : ''}

EXISTING ANKI NOTES IN DECK (${existingList.length} shown):
${existingPromptText.slice(0, 24000)}

Return ONLY raw valid JSON matching this schema:
{
  "summary": "2-sentence audit overview: facts fixed, outdated cards flagged, missing gap cards drafted.",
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
    const targetDeck = deckPrefix || 'Schulich';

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
        afterFront: ed.afterFront?.trim() || orig.front_html,
        beforeExtra: orig.extra_text,
        afterExtra: ed.afterExtra?.trim() || orig.extra_text,
        reason: ed.reason || 'Updated against this year’s slides',
        addTags: ed.addTags || 'edited',
        slideNumber: ed.slideNumber,
        slideImageUrl: slideRef?.imageUrl,
        slideLabel: ed.slideNumber ? `${sessionTitle.slice(0, 40)} · Slide ${ed.slideNumber}` : undefined,
      });
    }

    const stagedOutdated: StagedOutdatedCardRef[] = [];
    for (const od of parsed.outdated || []) {
      const orig = uniqueNotes.get(Number(od.noteId));
      if (!orig) continue;
      stagedOutdated.push({
        cardId: orig.card_id,
        noteId: orig.note_id,
        deckName: orig.deck_name,
        frontSnippet: orig.front_text.slice(0, 180),
        reason: od.reason || 'Not covered in this year’s lecture',
        suggestedTag: od.suggestedTag === 'low_yield' ? 'low_yield' : 'not_this_year',
        defaultAction: od.defaultAction === 'delete' ? 'delete' : 'suspend',
      });
    }

    const stagedNewCards: StagedNewCardDraft[] = (parsed.newCards || [])
      .filter((c) => c && typeof c.front === 'string' && c.front.trim().length > 6)
      .slice(0, 18)
      .map((c) => {
        const slideRef = c.slideNumber ? slideByNum.get(Number(c.slideNumber)) : undefined;
        return {
          deckName: targetDeck,
          modelName: /\{\{c\d+::/.test(c.front) ? 'Cloze' : 'Basic',
          front: c.front.trim(),
          back: (c.back || '').trim(),
          extra: (c.extra || '').trim(),
          tags: Array.from(new Set(['new', 'gapfill', ...(c.tags || [])])),
          slideNumber: c.slideNumber,
          slideImageUrl: slideRef?.imageUrl,
          slideLabel: c.slideNumber ? `${sessionTitle.slice(0, 40)} · Slide ${c.slideNumber}` : undefined,
          duplicateWarning: findPotentialDuplicateCard(stripClozeMarkup(c.front), deckCards),
        };
      });

    const { data: proposal, error: pErr } = await sb
      .from('anki_staged_proposals')
      .insert({
        proposal_type: 'deck_audit',
        title: `Slide Audit: ${sessionTitle} (${stagedEdits.length} edits · ${stagedOutdated.length} outdated · ${stagedNewCards.length} new)`,
        source_label: `In-House Deck Auditor (${aiRes.modelUsed})`,
        deck_name: targetDeck,
        reasoning:
          parsed.summary ||
          `Audited ${existingList.length} existing cards against this year’s slides for ${sessionTitle}.`,
        payload: {
          sessionTitle,
          edits: stagedEdits,
          outdated: stagedOutdated,
          cards: stagedNewCards,
        },
        status: 'pending',
      })
      .select('*')
      .single();

    if (pErr) {
      return NextResponse.json({ success: false, error: pErr.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      proposal,
      counts: {
        auditedNotes: existingList.length,
        edits: stagedEdits.length,
        outdated: stagedOutdated.length,
        newCards: stagedNewCards.length,
      },
      modelUsed: aiRes.modelUsed,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Anki deck audit failed' },
      { status: 500 }
    );
  }
}
