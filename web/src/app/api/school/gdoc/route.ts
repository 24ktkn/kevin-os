import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import {
  GDOCS_OAUTH_SCOPES,
  ParsedGdocSessionSection,
  SemesterMasterDocConfig,
  deleteSessionSectionFromTab,
  ensureBlockDocCapacityForWeek,
  getAllDocumentIdsForSemester,
  getGoogleDocsAndDriveClients,
  initializeSemesterMasterDoc,
  loadSemesterGdocStore,
  readSemesterDocWithRedHighlights,
  readSessionSectionFromTab,
  resolveTargetDocAndTab,
  saveSemesterGdocStore,
  updateSessionHeadingBannerInTab,
  upsertSessionSectionInTab,
} from '@/lib/google-docs-school';
import {
  DEDICATED_WORKSPACE_TABS,
  SCHULICH_2026_2027_BLOCKS,
  classifySchulichSession,
  formatOneNoteHeadingTitle,
  getBlockReviewSectionTitles,
} from '@/lib/schulich-curriculum';
import { cleanTaskTitle, titlesMatch } from '@/lib/date-utils';
import {
  sanitizePrewrittenNoteMarkdown,
  stripLeadingLinksHeader,
} from '@/lib/note-markdown-utils';
import { POST as ankiAuditPost } from '@/app/api/anki/audit/route';
import { SlideAsset, TranscriptSegment } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/school/gdoc
 * Returns Google Docs/Drive connection status + configured Master Semester Docs & Block/Week tabs.
 */
export async function GET() {
  try {
    const [clients, store] = await Promise.all([
      getGoogleDocsAndDriveClients(),
      loadSemesterGdocStore(),
    ]);

    const authUrl = clients.clientId
      ? `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
          clients.clientId
        )}&redirect_uri=${encodeURIComponent(
          'https://developers.google.com/oauthplayground'
        )}&response_type=code&scope=${encodeURIComponent(
          GDOCS_OAUTH_SCOPES
        )}&access_type=offline&prompt=consent`
      : '';

    return NextResponse.json({
      success: true,
      connected: clients.connected,
      authUrl,
      docs: store.bySemester || {},
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load Google Doc config' },
      { status: 500 }
    );
  }
}

function resolveTabForSession(
  docCfg: SemesterMasterDocConfig,
  blockShortCode: string,
  weekNumber: number,
  sessionMeta?: { elentra_uid?: string | null; category?: string | null; title?: string | null }
): { documentId: string; tabId: string; tabTitle: string; tabUrl: string } | null {
  return resolveTargetDocAndTab(docCfg, blockShortCode, weekNumber, sessionMeta);
}

/**
 * Ensures Kevin's 4 dedicated workspace cards (Nicole's Notes, Clinical Skills, Anatomy, ISGL)
 * AND each Block's 3 PT/Exam Review pages (PT Review, Weekly Quizzes, Practice Questions)
 * exist cleanly in `school_sessions` so he can upload PDFs/Word docs onto them side-by-side!
 */
async function ensureDedicatedAndReviewSessions(
  sb: NonNullable<typeof supabaseAdmin>,
  semesterKey: 'winter-2027' | 'fall-2026'
) {
  const semBlocks = SCHULICH_2026_2027_BLOCKS.filter((b) => b.semesterKey === semesterKey);
  const anchorDate = semesterKey === 'fall-2026' ? '2026-08-31' : '2027-01-04';
  const { data: dbBlocks } = await sb.from('school_blocks').select('id, short_code');
  const blockIdByCode = new Map<string, string>();
  for (const b of dbBlocks || []) {
    if (b.short_code && b.id) blockIdByCode.set(String(b.short_code).toLowerCase(), String(b.id));
  }

  const rows: Array<Record<string, unknown>> = [];

  // 1. 4 Dedicated Top-Level Tabs
  for (const def of DEDICATED_WORKSPACE_TABS) {
    rows.push({
      elentra_uid: `dedicated:${semesterKey}:${def.key}`,
      block_id: null,
      session_code: def.key.toUpperCase(),
      week_number: 0,
      title: def.title,
      category: def.defaultCategory,
      lecturer: '',
      session_date: anchorDate,
      duration_mins: 60,
      elentra_url: '',
      panopto_url: '',
      panopto_delivery_id: '',
      objectives: [def.subtitle],
      mcc_presentations: [],
      anki_deck_name: '',
      updated_at: new Date().toISOString(),
    });
  }

  // 2. Per-Block PT / Exam Review 3 Pages (PT Review, Weekly Quizzes, Practice Questions — NO weekly lecture questions!)
  for (const blk of semBlocks) {
    const blkId = blockIdByCode.get(blk.shortCode.toLowerCase()) || null;
    const secTitles = getBlockReviewSectionTitles(blk.shortCode);
    const slugKeys = ['pt_review', 'weekly_quizzes', 'practice_questions'];
    secTitles.forEach((secTitle, idx) => {
      rows.push({
        elentra_uid: `ptreview:${semesterKey}:${blk.shortCode.toLowerCase()}:${slugKeys[idx]}`,
        block_id: blkId,
        session_code: `${blk.shortCode.toUpperCase()}-PT`,
        week_number: 0,
        title: secTitle,
        category: 'practice',
        lecturer: '',
        session_date: blk.startDate,
        duration_mins: 60,
        elentra_url: '',
        panopto_url: '',
        panopto_delivery_id: '',
        objectives: [],
        mcc_presentations: [],
        anki_deck_name: blk.ankiBaseDeck,
        updated_at: new Date().toISOString(),
      });
    });
  }

  for (const r of rows) {
    // Use ignoreDuplicates so we NEVER overwrite Kevin's completion status/tags on existing rows!
    await sb
      .from('school_sessions')
      .upsert(r, { onConflict: 'elentra_uid', ignoreDuplicates: true });
  }
}

/**
 * POST /api/school/gdoc
 * Actions:
 * - init_semester_doc: creates/links Master Semester Google Doc & builds Block -> Week subtabs
 * - write_session_notes: pre-writes slide-aligned OneNote-ready notes (or DSSG/ISGL answers) straight to the matching Week subtab + runs coupled Anki audit!
 * - sync_from_gdoc: reads all tabs, detects RED text/highlights ("Discussed in Class"), syncs OneNote prefix completion flips, and indexes into Clerkship Vault!
 * - export_notebooklm: exports clean Markdown with explicit [DISCUSSED IN CLASS — HIGH IMPORTANCE] red-highlight callouts for NotebookLM!
 * - audit_anki_from_red: generates Priority #1 high_yield::discussed_in_class Anki proposals from red-marked Google Doc notes!
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      action?:
        | 'init_semester_doc'
        | 'write_session_notes'
        | 'sync_from_gdoc'
        | 'export_notebooklm'
        | 'audit_anki_from_red'
        | 'audit_anki_from_notes'
        | 'pull_session_section'
        | 'save_workspace_notes'
        | 'sync_session_heading'
        | 'delete_session_notes';
      semesterKey?: 'winter-2027' | 'fall-2026' | 'all';
      blockShortCode?: string;
      existingDocumentId?: string;
      sessionId?: string;
      customMarkdown?: string;
      customInstructions?: string;
      runAnkiAudit?: boolean;
      deckFilter?: string;
      overrideModel?: string;
      excludeMaterialIds?: string[];
      // export_notebooklm filters
      blockName?: string;
      weekNumber?: number;
    };

    const rawSemKey = body.semesterKey || 'winter-2027';
    const semesterKey: 'winter-2027' | 'fall-2026' = rawSemKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';

    // 1. Initialize / Upgrade Per-Block Google Docs for a Semester (idempotent — adds any missing block/dedicated/PT/Week docs & tabs!)
    if (body.action === 'init_semester_doc') {
      const { docs, drive, connected, error } = await getGoogleDocsAndDriveClients();
      if (!connected || !docs || !drive) {
        return NextResponse.json(
          { success: false, needsAuth: true, error: error || 'Connect Google Docs & Drive first.' },
          { status: 401 }
        );
      }

      const config = await initializeSemesterMasterDoc({
        docs,
        drive,
        semesterKey,
      });

      await ensureDedicatedAndReviewSessions(sb, semesterKey);

      const docCount = getAllDocumentIdsForSemester(config).length;
      const dedicatedCount = Object.keys(config.dedicatedTabs || {}).length;
      const totalTabs =
        dedicatedCount +
        Object.values(config.blocks).reduce(
          (sum, b) => sum + (b.reviewTab ? 1 : 0) + Object.keys(b.weeks).length,
          0
        );

      return NextResponse.json({
        success: true,
        doc: config,
        docCount,
        totalTabs,
        message: `Per-Block Google Docs ready (${docCount} separate block docs, ${totalTabs} total tabs)!`,
      });
    }

    // 2. Write Pre-Written Notes for a Session into the Exact Block -> Week Subtab (+ Coupled Anki Audit!)
    if (body.action === 'write_session_notes') {
      if (!body.sessionId) {
        return NextResponse.json({ success: false, error: 'sessionId is required.' }, { status: 400 });
      }

      const { docs, drive, connected, error } = await getGoogleDocsAndDriveClients();
      if (!connected || !docs) {
        return NextResponse.json(
          { success: false, needsAuth: true, error: error || 'Connect Google Docs & Drive first.' },
          { status: 401 }
        );
      }

      const [sessRes, matsRes, store] = await Promise.all([
        sb.from('school_sessions').select('*').eq('id', body.sessionId).maybeSingle(),
        sb
          .from('school_materials')
          .select('*')
          .eq('session_id', body.sessionId)
          .order('created_at', { ascending: true }),
        loadSemesterGdocStore(),
      ]);

      const session = sessRes.data;
      if (!session) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }

      const placement = classifySchulichSession(session.session_date, session.title);
      const targetSem: 'winter-2027' | 'fall-2026' =
        placement.semesterKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';
      const docCfg = store.bySemester[targetSem];
      if (!docCfg) {
        return NextResponse.json(
          {
            success: false,
            needsInit: true,
            error: `Initialize the ${targetSem === 'winter-2027' ? 'Winter 2027' : 'Fall 2026'} Master Google Doc first.`,
          },
          { status: 400 }
        );
      }

      const targetTab = resolveTabForSession(
        docCfg,
        placement.blockShortCode,
        session.week_number || placement.semesterWeekNumber,
        session
      );
      if (!targetTab) {
        return NextResponse.json(
          { success: false, error: `Could not locate tab for ${placement.blockName} Week ${placement.semesterWeekNumber}.` },
          { status: 400 }
        );
      }

      const allMaterials = matsRes.data || [];
      const excludeSet = new Set(
        Array.isArray(body.excludeMaterialIds)
          ? body.excludeMaterialIds.map((id) => String(id || '').trim()).filter(Boolean)
          : []
      );
      const materials = excludeSet.size > 0 ? allMaterials.filter((m) => !excludeSet.has(m.id)) : allMaterials;
      const isCompleted = Boolean(session.status_flags?.completed);
      const headingTitle = formatOneNoteHeadingTitle(session.title, session.category, isCompleted);

      // Build clickable resource header links (Elentra, Slides in Drive/Storage, Panopto)
      const resourceLinks: string[] = [];
      if (session.elentra_url) resourceLinks.push(`[Elentra](${session.elentra_url})`);
      if (session.panopto_url) resourceLinks.push(`[Panopto](${session.panopto_url})`);
      for (const m of materials) {
        const href = m.gdrive_file_id
          ? /^https?:\/\//i.test(m.gdrive_file_id)
            ? m.gdrive_file_id
            : `https://drive.google.com/file/d/${m.gdrive_file_id}/view`
          : m.local_path && /^https?:\/\//i.test(m.local_path)
          ? m.local_path
          : '';
        if (href) {
          resourceLinks.push(`[${m.file_name}](${href})`);
        }
      }

      let noteBodyMarkdown = (body.customMarkdown || '').trim();
      let modelUsed = body.customMarkdown ? 'antigravity-frontier' : 'gemini-4-hydrogen';
      let headingOnlyNoFiles = false;

      if (!noteBodyMarkdown) {
        // Cleanly separate Core Slides/Notes, Embedded Module Web Text, Panopto Transcripts, Supplemental Readings,
        // AND build a verified catalog of rendered slide figure imageUrls so Gemini can embed key visuals inline!
        const slideBlocks: string[] = [];
        const moduleTextBlocks: string[] = [];
        const transcriptBlocks: string[] = [];
        const readingBlocks: string[] = [];
        const visualFigureCatalog: Array<{ slideNumber: number; fileName: string; hint: string; imageUrl: string; isDiagram: boolean }> = [];
        const validSlideImageUrls = new Set<string>();

        for (const m of materials) {
          if (m.file_type === 'module_txt') {
            if (m.extracted_text) {
              moduleTextBlocks.push(`=== Embedded Module Content (${m.file_name}) ===\n${String(m.extracted_text).slice(0, 18000)}`);
            }
          } else if (m.file_type === 'reading') {
            const readingText =
              m.extracted_text ||
              (Array.isArray(m.slides_json)
                ? (m.slides_json as SlideAsset[]).map((sl) => sl.text).join('\n')
                : '');
            if (readingText) {
              readingBlocks.push(`=== Supplemental Reading / Case (${m.file_name}) ===\n${String(readingText).slice(0, 10000)}`);
            }
          } else if (Array.isArray(m.slides_json) && m.slides_json.length > 0) {
            slideBlocks.push(`=== Slide Deck: ${m.file_name} ===`);
            for (const sl of (m.slides_json as SlideAsset[]).slice(0, 90)) {
              slideBlocks.push(
                `[Slide ${sl.slideNumber}] ${sl.text}${sl.ocrText ? ` | Diagram OCR: ${sl.ocrText}` : ''}`
              );
              if (sl.imageUrl && /^https?:\/\//i.test(sl.imageUrl)) {
                validSlideImageUrls.add(sl.imageUrl);
                const cleanHint = String(sl.text || sl.caption || `Slide ${sl.slideNumber}`)
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 110);
                // Skip obvious title / conflict-of-interest / contact slides when suggesting diagrams
                if (!/conflict of interest|disclosure|e-?mail|questions\??$/i.test(cleanHint)) {
                  visualFigureCatalog.push({
                    slideNumber: sl.slideNumber,
                    fileName: m.file_name,
                    hint: cleanHint,
                    imageUrl: sl.imageUrl,
                    isDiagram: Boolean(sl.isDiagram),
                  });
                }
              }
            }
          } else if (m.extracted_text && m.file_type !== 'transcript_srt' && m.file_type !== 'transcript_txt') {
            slideBlocks.push(`=== Companion Notes / Handout: ${m.file_name} ===\n${String(m.extracted_text).slice(0, 24000)}`);
          }

          if (Array.isArray(m.transcript_segments) && m.transcript_segments.length > 0) {
            for (const seg of (m.transcript_segments as TranscriptSegment[]).slice(0, 140)) {
              transcriptBlocks.push(`[${seg.timeStr}] ${seg.text}`);
            }
          } else if (m.file_type === 'transcript_txt' && m.extracted_text) {
            transcriptBlocks.push(String(m.extracted_text).slice(0, 22000));
          }
        }

        const hasAttachedSourceContent =
          materials.length > 0 &&
          (slideBlocks.length > 0 ||
            moduleTextBlocks.length > 0 ||
            transcriptBlocks.length > 0 ||
            readingBlocks.length > 0);

        if (!hasAttachedSourceContent) {
          // No attached slides/files -> skip AI note generation completely and just create the styled
          // Google Doc heading + Page 1 Quick Jump link so Kevin can type his own notes directly!
          headingOnlyNoFiles = true;
          noteBodyMarkdown = '';
          modelUsed = 'heading-only';
        } else {

        const isGroupAssignment =
          session.category === 'dssg' ||
          session.category === 'isgl' ||
          session.category === 'assignment' ||
          /\b(dssg|isgl|case of the week|cotw)\b/i.test(String(session.title || ''));
        const combinedPrimaryParts = [
          slideBlocks.length > 0 ? slideBlocks.join('\n').slice(0, 44000) : '',
          moduleTextBlocks.length > 0 ? moduleTextBlocks.join('\n\n').slice(0, 14000) : '',
        ].filter(Boolean);

        // For DSSG / ISGL question assignments, also pull up to 3 relevant recent slide decks from the same block
        // so answers can ground directly in Kevin's Schulich lectures alongside authoritative medical sources!
        let relatedBlockSlidesContext = '';
        if (isGroupAssignment && session.block_id) {
          try {
            const { data: relMats } = await sb
              .from('school_materials')
              .select('file_name, extracted_text')
              .eq('block_id', session.block_id)
              .neq('session_id', session.id)
              .in('file_type', ['slides_pdf', 'pptx', 'handout'])
              .order('updated_at', { ascending: false })
              .limit(3);
            if (Array.isArray(relMats) && relMats.length > 0) {
              relatedBlockSlidesContext = `\nRELATED ${placement.blockName.toUpperCase()} SCHULICH LECTURE CONTEXT (cite if relevant):\n${relMats
                .map((rm) => `=== ${rm.file_name} ===\n${String(rm.extracted_text || '').slice(0, 3500)}`)
                .join('\n\n')}`;
            }
          } catch {
            // non-fatal
          }
        }

        const sourceContext =
          combinedPrimaryParts.length > 0
            ? combinedPrimaryParts.join('\n\n')
            : `No slide or assignment file uploaded yet — directly answer the core clinical questions and learning objectives for "${session.title}" in ${placement.blockName} (Schulich Medicine UWO / MCC). Mark any case-specific facts needing confirmation with [Verify in case handout].`;

        const supplementalContext =
          readingBlocks.length > 0
            ? `\nSUPPLEMENTAL READINGS / CASE REPORTS (secondary context — prioritize lecture slides, companion handouts, module text & Panopto transcript for core examinable content):\n${readingBlocks.join('\n\n').slice(0, 10000)}`
            : '';

        const visualCatalogContext =
          visualFigureCatalog.length > 0
            ? `\nAVAILABLE VISUAL SLIDE FIGURES (real uploaded slide images — embed 2 to 4 of the highest-yield diagram/chart/waveform/anatomy slides inline using EXACT markdown \`![Clear Short Figure Title](EXACT_URL)\`):\n${visualFigureCatalog
                .slice(0, 28)
                .map(
                  (v) =>
                    `- [Slide ${v.slideNumber}]${v.isDiagram ? ' (DIAGRAM/FIGURE)' : ''} "${v.hint}" -> ${v.imageUrl}`
                )
                .join('\n')}`
            : '';

        const extraSteering = body.customInstructions?.trim()
          ? `\nKEVIN'S SPECIFIC REWRITE INSTRUCTIONS (FOLLOW CLOSELY):\n${body.customInstructions.trim()}\n`
          : '';

        const prompt = isGroupAssignment
          ? `You are an expert clinical medical educator answering Kevin Nguyen's ${session.category.toUpperCase()} assignment questions (Schulich Medicine UWO, ${placement.blockName}, Week ${session.week_number || placement.semesterWeekNumber}) with maximum medical rigor and clarity.

ASSIGNMENT / CASE TITLE: ${session.title}
ASSIGNMENT DOCUMENT, CASE VIGNETTE & QUESTIONS:
${sourceContext}${supplementalContext}${relatedBlockSlidesContext}${visualCatalogContext}${extraSteering}

STRICT DSSG / ISGL QUESTION-ANSWERING RULES (FOLLOW EVERY SINGLE ONE):
1. **ACTUALLY ANSWER EVERY QUESTION THOROUGHLY — DO NOT JUST SUMMARIZE THE CASE!**
   - Identify every numbered/lettered question, discussion prompt, task, or learning objective in the attached document and write a complete, clinically accurate, exam-ready answer to each one in exact order.
   - If the document has a brief case stem before the questions, include at most a 2–3 bullet \`> [!info] Case Snapshot\` at the top, then go straight into answering the numbered questions.
2. **NUMBERED QUESTION HEADINGS (REQUIRED):**
   - Do NOT output an H1 (#) title.
   - Give EVERY question its own clear numbered heading: \`## 1. [Question or Topic]\`, \`## 2. [Question or Topic]\` (and \`### 1a. ...\`, \`### 1b. ...\` for multi-part sub-questions). Never wrap headings in bold (\`## **...**\`).
3. **BULLET-POINT ANSWERS WITH BOLDED IMPORTANT TERMS (REQUIRED):**
   - Answer every question in crisp, well-organized **bullet points** (with nested sub-bullets for pathophysiology/mechanisms, ranked differentials, diagnostic workup, lab cutoffs, pharmacology, and Canadian management guidelines such as CCS, CTS, CAG, CUA, Hypertension Canada, CPS, and MCC).
   - **Bold all important medical terms**, diagnoses, mechanisms, key thresholds, drug classes, and red flags so Kevin can scan and speak effortlessly during small group.
4. **REPUTABLE SOURCES FOR ANSWERS (REQUIRED):**
   - At the end of each numbered question (or inline where specific guidelines apply), include a concise **Sources:** bullet citing reputable, authoritative clinical references — e.g., Canadian guidelines (CCS, CTS, CAG, CUA, CMAJ, CPS/RxTx, Hypertension Canada, MCC Objectives), UpToDate, StatPearls / NCBI Bookshelf, Merck Manual Professional, or Schulich lecture slides when referenced.
   - Use clickable Markdown links \`[Source Name](https://...)\` ONLY for real, verified canonical URLs (or Google Search grounded URLs) — NEVER fabricate broken or guessed links; write clean named citations (e.g., *UpToDate — Acute Coronary Syndrome*, *CCS 2024 Dyslipidemia Guidelines*) if an exact URL isn't verified.
5. **CONCISE SUMMARY & KEY TAKE-HOME POINTS AT THE END (REQUIRED):**
   - Always finish with a \`> [!tip] Summary & Key Take-Home Points\` callout containing **4–6 high-yield bullets** summarizing the core takeaways, must-not-miss diagnoses, and clinical red flags for rapid recall in small group.
6. **CLEAN VISUAL TYPOGRAPHY (CRITICAL):**
   - NEVER use LaTeX math (\`$K^+$\`, \`\\approx\`, \`\\text{}\`). Use plain Unicode (\`K⁺\`, \`Na⁺\`, \`Ca²⁺\`, \`≈\`, \`→\`, \`≥\`, \`≤\`).
   - Include a crisp Markdown comparison table (\`| Column | Column |\`) if a question explicitly compares differentials, tests, or drug classes, and embed 1–2 relevant visual figures from AVAILABLE VISUAL SLIDE FIGURES only if genuinely illuminating (NEVER invent image URLs).
   - Keep body text clean black Markdown (NO \`<red>\` tags — Kevin marks what his group actually discussed in RED during class!). Output pure Markdown only.`
          : `You are writing Kevin Nguyen's medical school study notes (Schulich Medicine UWO, ${placement.blockName}, Week ${session.week_number || placement.semesterWeekNumber}) directly emulating **Maggie's Med Notes** — calm, breathable, super organized, deeply clear on mechanisms, and visually supported — blended with **Kevin's slide + transcript detail**.

SESSION: ${session.title} (${session.category})
PRIMARY SLIDES, PROFESSOR HANDOUT NOTES & EMBEDDED MODULE CONTENT:
${sourceContext}
${transcriptBlocks.length > 0 ? `\nPANOPTO SPOKEN TRANSCRIPT (mine every concrete explanation, clinical warning, example, and number!):\n${transcriptBlocks.join('\n').slice(0, 24000)}` : ''}${supplementalContext}${visualCatalogContext}${extraSteering}

CRITICAL ORGANIZATION & CLARITY RULES (EMULATE MAGGIE'S MED NOTES):
1. **CLEAN, CALM ARCHITECTURE — NEVER CONVOLUTED OR BUSY:**
   - Do NOT output an H1 (#) title.
   - Start cleanly with \`> [!check] Objectives\` listing the lecture learning objectives as crisp bullets.
   - If the lecture contrasts two big concepts (e.g. cardiac vs. skeletal muscle), place ONE concise \`> [!tip] ...\` callout right below Objectives.
   - Organize the entire note into **3 to 5 logical top-level sections (\`## Topic Name\`)** following the natural teaching arc — just like Maggie's Med Notes (*e.g., \`## Cardiac Action Potential\`, \`## Phases of the Cardiac Action Potential\`, \`## Cardiac Pacemaker Cells\`, \`## Electrical Conduction System of the Heart\`*).
   - Use \`### Subtopic\` ONLY when breaking out named sub-components (e.g., \`### Phase 0 — Depolarization\`, \`### Phase 1 — Early Repolarization\`, \`### Artificial Pacemakers\`). NEVER stack multiple headings back-to-back, NEVER number headings (\`1.\`, \`2.\`), and NEVER wrap headings in bold (\`## **Title**\`).
   - Avoid excessive blank lines, horizontal rules (\`---\`), or repetitive end-of-note "Summary" fluff that just repeats the body.
2. **RICH MECHANISTIC DETAIL (NO ROTE SUMMARIZATION):**
   - Explain the physiological/clinical *why* in clear, natural 1–3 sentence paragraphs paired with clean nested bullets — preserving ALL teachable details from slides, professor companion handouts, AND the Panopto transcript (exact mV, mEq/L, timing in seconds, intrinsic bpm rates, Na⁺/K⁺ 3-out/2-in net charge effect, clinical examples like heart transplant denervation, subclavian pacemaker/ICD leads, and local anesthetic Na⁺ channel blockade).
   - Use **bold** selectively on key concepts & numbers so the page scans effortlessly.
   - Include **1–2 targeted Maggie callouts** where truly high-yield:
     - \`> [!warning] ...\` for critical patient safety warnings or exam traps spoken by the lecturer (e.g., *BE CAREFUL WITH POTASSIUM — bolus causes cardiac arrest, give slowly over hours*).
     - \`> [!info] Clinical Relevance\` for key clinical correlates from the handout/transcript.
3. **ZERO CLUTTER / ZERO RANDOM SYMBOLS (CRITICAL):**
   - **NEVER use LaTeX math** (\`$K^+$\`, \`$Na^+$\`, \`$\\approx 140\\text{ mEq/L}$\`, \`\\mathbf{}\`). Always write clean plain Unicode: \`K⁺\`, \`Na⁺\`, \`Ca²⁺\`, \`-90 mV\`, \`≈ 140 mEq/L\`, \`→\`.
   - **NEVER sprinkle \`[Slide N]\` or \`[mm:ss]\` numbers inside sentences or bullets.** Keep the prose 100% clean and readable (just like Maggie's Med Notes).
4. **CLEAN VISUAL SUPPORTS (EMBEDDED FIGURES + 1–2 TABLES):**
   - From AVAILABLE VISUAL SLIDE FIGURES above, embed **2 to 4** of the cleanest **diagram, graph, waveform, or anatomy** slides directly beneath the section they explain using exact Markdown:
     \`![Clear Short Figure Title](EXACT_URL_FROM_CATALOG)\`
     *(Pick visual diagrams/graphs ONLY — skip text-only/objective/title slides, and NEVER invent or modify a URL!)*
   - Include **1 (at most 2) crisp Markdown comparison tables** (\`| Phase | Voltage | Channels | Key Event |\`) where a table genuinely clarifies multi-phase or side-by-side concepts.
5. **OPTIONAL CLOSING (ONLY IF PRESENT IN SOURCE):**
   - Only if the uploaded module actually contains embedded self-check quiz questions, add a short \`## Module Practice Questions\` section with each question, correct answer, and 1-sentence rationale.
   - Keep all text clean black Markdown (NO \`<red>\` tags — Kevin highlights discussed-in-class points red himself). Output pure Markdown only.`;

        const aiRes = await runGeminiInteraction({
          tier: isGroupAssignment ? 'flagship' : 'heavy',
          overrideModel: body.overrideModel,
          input: prompt,
          temperature: 0.2,
          thinkingLevel: isGroupAssignment ? 'high' : undefined,
          enableGoogleSearch: isGroupAssignment,
        });
        let cleanedBody = sanitizePrewrittenNoteMarkdown(aiRes.text, validSlideImageUrls);
        // Append verified Google Search grounded sources if the flagship search tool returned live links
        if (isGroupAssignment && aiRes.groundedSources.length > 0 && !/##\s*Verified Web Sources/i.test(cleanedBody)) {
          const srcLines = aiRes.groundedSources
            .slice(0, 8)
            .map((s) => `- [${s.title}](${s.url})`)
            .join('\n');
          cleanedBody = `${cleanedBody}\n\n## Verified References\n${srcLines}`;
        }
        noteBodyMarkdown = cleanedBody;
        modelUsed = aiRes.modelUsed;
        }
      }

      const fullSectionMarkdown = [
        `# ${headingTitle}`,
        resourceLinks.length > 0
          ? `**Links:** ${resourceLinks.join(' · ')} · *${placement.blockName} · Week ${session.week_number || placement.semesterWeekNumber}*`
          : `*${placement.blockName} · Week ${session.week_number || placement.semesterWeekNumber}*`,
        '',
        noteBodyMarkdown,
        '',
      ].join('\n');

      // Whole-week seamless auto-split guard: if this Block doc would cross 820k chars,
      // automatically split on a whole-week boundary (never mid-week!) into Part N before writing!
      let activeDocId = targetTab.documentId;
      let activeTabId = targetTab.tabId;
      let splitNotice = '';
      if (drive) {
        try {
          const cap = await ensureBlockDocCapacityForWeek({
            docs,
            drive,
            semesterKey: targetSem,
            blockShortCode: placement.blockShortCode,
            targetWeekNumber: session.week_number || placement.semesterWeekNumber,
            targetDocumentId: targetTab.documentId,
            targetTabId: targetTab.tabId,
            targetTabTitle: targetTab.tabTitle,
            incomingChars: fullSectionMarkdown.length,
          });
          activeDocId = cap.documentId;
          activeTabId = cap.tabId;
          if (cap.splitNotice) splitNotice = cap.splitNotice;
        } catch (capErr) {
          console.warn('[GDoc AutoSplit] Capacity check skipped:', capErr);
        }
      }

      // Write (or update in-place) cleanly on its own page with styled chapter banner + Week Quick Jump Index!
      const writeRes = await upsertSessionSectionInTab({
        docs,
        documentId: activeDocId,
        tabId: activeTabId,
        sessionTitle: session.title,
        weekTitle: targetTab.tabTitle,
        fullSectionMarkdown,
      });

      // Record Google Doc link + notes copy in school_notebooks + index into Clerkship Knowledge Vault
      const { data: nbRow } = await sb
        .from('school_notebooks')
        .upsert(
          {
            session_id: session.id,
            block_id: session.block_id || null,
            title: session.title,
            user_notes_markdown: noteBodyMarkdown,
            md_mirror_path: writeRes.tabUrl,
            model_used: modelUsed,
            is_completed: isCompleted,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'session_id' }
        )
        .select('*')
        .single();

      await sb
        .from('school_sessions')
        .update({
          status_flags: {
            ...(session.status_flags || {}),
            notes_ready: true,
          },
          updated_at: new Date().toISOString(),
        })
        .eq('id', session.id);

      // Re-index into Clerkship Knowledge Vault immediately (only when note has body content)
      if (nbRow?.id) {
        await sb
          .from('school_knowledge_chunks')
          .delete()
          .eq('source_id', nbRow.id)
          .eq('source_type', 'notebook');
        if (noteBodyMarkdown.trim().length > 0) {
          const emb = await embedMultimodalContent({
            text: `${session.title} (${placement.blockName} Week ${session.week_number || placement.semesterWeekNumber})\n${noteBodyMarkdown.slice(0, 10000)}`,
          });
          await sb.from('school_knowledge_chunks').insert({
            block_id: session.block_id || null,
            session_id: session.id,
            source_type: 'notebook',
            source_id: nbRow.id,
            title: session.title,
            subtitle: `${placement.blockName} · Week ${session.week_number || placement.semesterWeekNumber} · Google Doc`,
            content: noteBodyMarkdown.slice(0, 14000),
            panopto_url: writeRes.tabUrl,
            is_completed_source: isCompleted,
            ...(emb ? { embedding: emb } : {}),
          });
        }
      }

      // Coupled Anki Deck Audit (skip when creating a blank heading-only stub!)
      let ankiAuditSummary: Record<string, unknown> | null = null;
      if (!headingOnlyNoFiles && body.runAnkiAudit !== false && noteBodyMarkdown.trim().length > 0) {
        try {
          const auditReq = new NextRequest('http://localhost:3000/api/anki/audit', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              session_id: session.id,
              session_title: session.title,
              deckPrefix: body.deckFilter || session.anki_deck_name || '',
              raw_slides_text: noteBodyMarkdown.slice(0, 18000),
            }),
          });
          const auditRes = await ankiAuditPost(auditReq);
          ankiAuditSummary = await auditRes.json();
        } catch (auditErr) {
          ankiAuditSummary = {
            success: false,
            warning: auditErr instanceof Error ? auditErr.message : 'Anki audit skipped',
          };
        }
      }

      const auditCounts = (ankiAuditSummary as { counts?: { auditedNotes?: number; totalIndexedCards?: number } } | null)?.counts;
      const auditCoverageSuffix = ankiAuditSummary?.success
        ? ` + Anki audit read ${auditCounts?.auditedNotes || 0}/${(auditCounts?.totalIndexedCards || 0).toLocaleString()} indexed cards & staged results in Approval Inbox!`
        : '!';

      return NextResponse.json({
        success: true,
        headingOnly: headingOnlyNoFiles,
        tabUrl: writeRes.tabUrl,
        tabTitle: targetTab.tabTitle,
        headingTitle,
        modelUsed,
        ankiAudit: ankiAuditSummary,
        autoSplitNotice: splitNotice || undefined,
        message: headingOnlyNoFiles
          ? `Created heading & Quick Jump link for "${headingTitle}" in Google Doc (${targetTab.tabTitle}) — no files attached, ready for you to type your own notes!${
              splitNotice ? ` ${splitNotice}` : ''
            }`
          : `Wrote "${headingTitle}" into Google Doc (${targetTab.tabTitle}) using ${modelUsed}${auditCoverageSuffix}${
              splitNotice ? ` ${splitNotice}` : ''
            }`,
      });
    }

    // 2B. Delete a Session's Pre-Written Note cleanly from BOTH Google Docs AND Kevin-OS (so Kevin can rewrite fresh!)
    if (body.action === 'delete_session_notes') {
      if (!body.sessionId) {
        return NextResponse.json({ success: false, error: 'sessionId is required.' }, { status: 400 });
      }

      const [sessRes, nbRes, store] = await Promise.all([
        sb.from('school_sessions').select('*').eq('id', body.sessionId).maybeSingle(),
        sb.from('school_notebooks').select('id').eq('session_id', body.sessionId).maybeSingle(),
        loadSemesterGdocStore(),
      ]);

      const session = sessRes.data;
      if (!session) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }

      let deletedFromGdoc = false;
      try {
        const { docs, connected } = await getGoogleDocsAndDriveClients();
        const placement = classifySchulichSession(session.session_date, session.title);
        const targetSem: 'winter-2027' | 'fall-2026' =
          placement.semesterKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';
        const docCfg = store.bySemester[targetSem];
        if (connected && docs && docCfg) {
          const targetTab = resolveTabForSession(
            docCfg,
            placement.blockShortCode,
            session.week_number || placement.semesterWeekNumber,
            session
          );
          if (targetTab) {
            const delRes = await deleteSessionSectionFromTab({
              docs,
              documentId: targetTab.documentId,
              tabId: targetTab.tabId,
              sessionTitle: session.title,
              weekTitle: targetTab.tabTitle,
            });
            deletedFromGdoc = delRes.deleted;
          }
        }
      } catch (gErr) {
        console.warn('[GDoc Delete] Non-fatal Google Docs delete warning:', gErr);
      }

      if (nbRes.data?.id) {
        await sb
          .from('school_knowledge_chunks')
          .delete()
          .eq('source_id', nbRes.data.id)
          .eq('source_type', 'notebook');
        await sb.from('school_notebooks').delete().eq('id', nbRes.data.id);
      } else {
        await sb
          .from('school_knowledge_chunks')
          .delete()
          .eq('session_id', session.id)
          .eq('source_type', 'notebook');
      }

      await sb
        .from('school_sessions')
        .update({
          status_flags: {
            ...(session.status_flags || {}),
            notes_ready: false,
          },
          updated_at: new Date().toISOString(),
        })
        .eq('id', session.id);

      return NextResponse.json({
        success: true,
        deletedFromGdoc,
        message: deletedFromGdoc
          ? `Deleted pre-written note for "${session.title}" from Kevin-OS & your Master Google Doc — ready to Pre-Write fresh!`
          : `Cleared note for "${session.title}" from Kevin-OS — ready to Pre-Write fresh!`,
      });
    }

    // 3. Sync Per-Block Google Docs BACK into Kevin-OS (Full Text Edits + Red-Highlight Detection + Vault Re-Index + Completion Flips!)
    if (body.action === 'sync_from_gdoc') {
      const { docs, drive, connected, error } = await getGoogleDocsAndDriveClients();
      if (!connected || !docs) {
        return NextResponse.json(
          { success: false, needsAuth: true, error: error || 'Connect Google Docs & Drive first.' },
          { status: 401 }
        );
      }

      const store = await loadSemesterGdocStore();
      const targetSemesters: Array<'winter-2027' | 'fall-2026'> =
        rawSemKey === 'all' ? ['winter-2027', 'fall-2026'] : [semesterKey];

      const docEntries: Array<{
        semester: 'winter-2027' | 'fall-2026';
        documentId: string;
        label: string;
        blockShortCode?: string;
      }> = [];
      for (const sem of targetSemesters) {
        const cfg = store.bySemester[sem];
        if (!cfg) continue;
        for (const entry of getAllDocumentIdsForSemester(cfg)) {
          if (
            body.blockShortCode &&
            entry.blockShortCode &&
            entry.blockShortCode.toLowerCase() !== body.blockShortCode.toLowerCase()
          ) {
            continue;
          }
          docEntries.push({ semester: sem, ...entry });
        }
      }

      if (docEntries.length === 0) {
        return NextResponse.json(
          { success: false, error: `No Google Docs initialized for ${rawSemKey}.` },
          { status: 400 }
        );
      }

      const allParsedSections: ParsedGdocSessionSection[] = [];
      let totalTabsRead = 0;
      let totalRedHighlights = 0;

      for (const entry of docEntries) {
        try {
          const res = await readSemesterDocWithRedHighlights({
            docs,
            documentId: entry.documentId,
            blockLabelOverride: entry.label,
          });
          allParsedSections.push(...res.sections);
          totalTabsRead += res.totalTabsRead;
          totalRedHighlights += res.totalRedHighlights;
        } catch (readErr) {
          console.warn(`[GDoc Sync] Could not read ${entry.label} (${entry.documentId}):`, readErr);
        }
      }

      // Load ALL sessions cleanly (paginated so Fall 2026 + Winter 2027 are both included!)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const sessionRows: any[] = [];
      for (let off = 0; off < 2500; off += 500) {
        const { data: batch } = await sb
          .from('school_sessions')
          .select('id, block_id, title, status_flags, week_number, session_date')
          .range(off, off + 499);
        if (!batch || batch.length === 0) break;
        sessionRows.push(...batch);
        if (batch.length < 500) break;
      }

      let matchedSessions = 0;
      let indexedChunks = 0;
      let redHighlightChunks = 0;
      let completionsSynced = 0;

      for (const sec of allParsedSections) {
        // Match heading to a Kevin-OS session (prefer same weekNumber when multiple blocks share a title like "Weekly Quizzes"!)
        const exactWeekMatch = sessionRows.find(
          (s) =>
            (titlesMatch(s.title, sec.cleanTitle) || cleanTaskTitle(s.title) === cleanTaskTitle(sec.cleanTitle)) &&
            ((sec.weekNumber && Number(s.week_number) === sec.weekNumber) ||
              (!sec.weekNumber && Number(s.week_number) === 0))
        );
        const matchedSess =
          exactWeekMatch ||
          sessionRows.find(
            (s) =>
              titlesMatch(s.title, sec.cleanTitle) ||
              cleanTaskTitle(s.title) === cleanTaskTitle(sec.cleanTitle)
          );

        const sessionId = matchedSess?.id || null;
        const blockId = matchedSess?.block_id || null;

        if (matchedSess) {
          matchedSessions += 1;
          if (
            sec.isCompletedFromPrefix !== null &&
            Boolean(matchedSess.status_flags?.completed) !== sec.isCompletedFromPrefix
          ) {
            await sb
              .from('school_sessions')
              .update({
                status_flags: {
                  ...(matchedSess.status_flags || {}),
                  completed: sec.isCompletedFromPrefix,
                  notes_ready: true,
                },
                updated_at: new Date().toISOString(),
              })
              .eq('id', matchedSess.id);
            completionsSynced += 1;
          }

          const { data: existingNb } = await sb
            .from('school_notebooks')
            .select('id, ai_generated_json')
            .eq('session_id', matchedSess.id)
            .maybeSingle();

          const { data: upsertedNb } = await sb
            .from('school_notebooks')
            .upsert(
              {
                session_id: matchedSess.id,
                block_id: blockId,
                title: matchedSess.title,
                user_notes_markdown: sec.richMarkdown || sec.fullText,
                ai_generated_json: {
                  ...(existingNb?.ai_generated_json || {}),
                  red_highlights: sec.redHighlights,
                  discussed_in_class_red: sec.redHighlights,
                  gdoc_document_id: sec.documentId,
                  gdoc_tab_id: sec.tabId,
                  gdoc_tab_url: sec.tabUrl,
                },
                md_mirror_path: sec.tabUrl,
                is_completed: sec.isCompletedFromPrefix ?? Boolean(matchedSess.status_flags?.completed),
                updated_at: new Date().toISOString(),
              },
              { onConflict: 'session_id' }
            )
            .select('id')
            .maybeSingle();

          // Clean any older notebook chunks for this notebook row so Vault stays deduplicated and fresh!
          if (upsertedNb?.id) {
            await sb.from('school_knowledge_chunks').delete().eq('source_id', upsertedNb.id);
          }
        }

        // Re-index section into Clerkship Knowledge Vault (multi-chunk for long verbatim notes!)
        const sourceIdKey = `gdoc:${sec.documentId}:${sec.tabId}:${cleanTaskTitle(sec.cleanTitle).slice(0, 40)}`;
        await sb.from('school_knowledge_chunks').delete().eq('source_id', sourceIdKey);

        const baseTags = [
          sec.blockTitle,
          ...(sec.weekNumber ? [`Week ${sec.weekNumber}`] : []),
          ...(sec.redHighlights.length > 0 ? ['discussed_in_class', 'high_importance'] : []),
        ];

        const emb =
          indexedChunks < 25
            ? await embedMultimodalContent({
                text: `${sec.cleanTitle} (${sec.blockTitle} ${sec.weekTitle})\n${sec.fullText.slice(0, 9000)}`,
              })
            : null;

        const { error: insErr } = await sb.from('school_knowledge_chunks').insert({
          block_id: blockId,
          session_id: sessionId,
          source_type: 'notebook',
          source_id: sourceIdKey,
          title: sec.rawHeading || sec.cleanTitle,
          subtitle: `${sec.blockTitle} · ${sec.weekTitle}${sec.redHighlights.length > 0 ? ` · 🔥 ${sec.redHighlights.length} Red Highlights` : ''}`,
          content: sec.notebookLmMarkdown.slice(0, 14000),
          panopto_url: sec.tabUrl,
          mcc_tags: baseTags,
          is_completed_source: sec.isCompletedFromPrefix === true,
          ...(emb ? { embedding: emb } : {}),
        });
        if (!insErr) indexedChunks += 1;

        if (sec.redHighlights.length > 0) {
          const redSourceId = `${sourceIdKey}:red`;
          await sb.from('school_knowledge_chunks').delete().eq('source_id', redSourceId);
          const redBody = sec.redHighlights.map((r) => `- [DISCUSSED IN CLASS] ${r}`).join('\n');
          const redEmb =
            redHighlightChunks < 20
              ? await embedMultimodalContent({
                  text: `HIGH IMPORTANCE DISCUSSED IN CLASS: ${sec.cleanTitle}\n${redBody}`,
                })
              : null;

          const { error: rErr } = await sb.from('school_knowledge_chunks').insert({
            block_id: blockId,
            session_id: sessionId,
            source_type: 'user_note',
            source_id: redSourceId,
            title: `🔥 [Discussed in Class] ${sec.cleanTitle}`,
            subtitle: `${sec.blockTitle} · ${sec.weekTitle} · Red High-Importance Notes`,
            content: redBody.slice(0, 10000),
            panopto_url: sec.tabUrl,
            mcc_tags: ['discussed_in_class', 'high_importance', sec.blockTitle],
            is_completed_source: true,
            ...(redEmb ? { embedding: redEmb } : {}),
          });
          if (!rErr) redHighlightChunks += 1;
        }
      }

      // Refresh timestamps on synced semester configs
      for (const sem of targetSemesters) {
        const cfg = store.bySemester[sem];
        if (cfg) {
          cfg.lastSyncedAt = new Date().toISOString();
          if (targetSemesters.length === 1 && !body.blockShortCode) {
            cfg.totalRedHighlights = totalRedHighlights;
          }
          store.bySemester[sem] = cfg;
        }
      }
      await saveSemesterGdocStore(store);

      return NextResponse.json({
        success: true,
        docsSynced: docEntries.length,
        totalTabsRead,
        sectionsFound: allParsedSections.length,
        matchedSessions,
        indexedChunks,
        totalRedHighlights,
        redHighlightChunks,
        completionsSynced,
        message: `Synced ${docEntries.length} Google Doc${docEntries.length === 1 ? '' : 's'} (${allParsedSections.length} sections, ${totalRedHighlights} RED highlights boosted in Vault, ${completionsSynced} status updates)!`,
      });
    }

    // 4. Export Clean NotebookLM Markdown Bundle with Explicit Red-Highlight Priority Callouts
    if (body.action === 'export_notebooklm') {
      const { docs, drive, connected, error } = await getGoogleDocsAndDriveClients();
      if (!connected || !docs) {
        return NextResponse.json(
          { success: false, needsAuth: true, error: error || 'Connect Google Docs & Drive first.' },
          { status: 401 }
        );
      }

      const store = await loadSemesterGdocStore();
      const docCfg = store.bySemester[semesterKey];
      if (!docCfg) {
        return NextResponse.json({ success: false, error: 'Master Google Doc not initialized yet.' }, { status: 400 });
      }

      const entries = getAllDocumentIdsForSemester(docCfg).filter((e) =>
        body.blockName ? e.label.toLowerCase().includes(body.blockName.toLowerCase()) : true
      );
      const sections: ParsedGdocSessionSection[] = [];
      for (const entry of entries) {
        const res = await readSemesterDocWithRedHighlights({
          docs,
          documentId: entry.documentId,
          blockLabelOverride: entry.label,
        });
        sections.push(...res.sections);
      }

      let filteredSections = sections;
      if (body.blockName) {
        const bLow = body.blockName.toLowerCase();
        filteredSections = filteredSections.filter((s) => s.blockTitle.toLowerCase().includes(bLow));
      }
      if (typeof body.weekNumber === 'number') {
        filteredSections = filteredSections.filter((s) => s.weekNumber === body.weekNumber);
      }

      const headerLines = [
        `# ${docCfg.title} — NotebookLM Priority Export`,
        `> **INSTRUCTION FOR NOTEBOOKLM:** Lines and sections tagged **[DISCUSSED IN CLASS — HIGH IMPORTANCE]** were explicitly highlighted in RED by Kevin during live Schulich classes, DSSGs, and ISGLs. Weight these concepts as **Priority #1 exam-relevant material** above general background notes. Online module sections (\`*\` / \`**\`) are high-yield in full.`,
        '',
      ];

      const bodyMd = filteredSections
        .map((s) => `---\n*Block: ${s.blockTitle} · ${s.weekTitle}*\n\n${s.notebookLmMarkdown}`)
        .join('\n\n');

      const fullExport = `${headerLines.join('\n')}\n${bodyMd}`;
      const redCount = filteredSections.reduce((sum, s) => sum + s.redHighlights.length, 0);

      return NextResponse.json({
        success: true,
        sectionCount: filteredSections.length,
        redHighlightCount: redCount,
        filename: `${semesterKey}${body.blockName ? `-${body.blockName.replace(/[^a-zA-Z0-9]+/g, '_')}` : ''}${body.weekNumber ? `-Week${body.weekNumber}` : ''}-NotebookLM.md`,
        markdown: fullExport,
      });
    }

    // 5. Pass 2 Post-Edit Smart Diff: Reconcile ALL Edited Notes (Black + Optional Red) & Recurring Concepts against Existing Anki Deck!
    if (body.action === 'audit_anki_from_red' || body.action === 'audit_anki_from_notes') {
      const { docs, connected, error } = await getGoogleDocsAndDriveClients();
      const store = await loadSemesterGdocStore();
      const docCfg = store.bySemester[semesterKey];

      let targetSections: ParsedGdocSessionSection[] = [];
      let sessionTitleForAudit = `${body.blockName || semesterKey}${body.weekNumber ? ` Week ${body.weekNumber}` : ''}`;
      let fallbackNotebookMarkdown = '';

      // If targeting a single session, read its Google Doc section (and load Kevin-OS saved notebook markdown as fallback so black-text edits always work!)
      if (body.sessionId) {
        const [{ data: sessRow }, { data: nbRow }] = await Promise.all([
          sb
            .from('school_sessions')
            .select('id, title, week_number, anki_deck_name, session_date, category, elentra_uid')
            .eq('id', body.sessionId)
            .maybeSingle(),
          sb
            .from('school_notebooks')
            .select('user_notes_markdown')
            .eq('session_id', body.sessionId)
            .maybeSingle(),
        ]);

        if (nbRow?.user_notes_markdown) {
          fallbackNotebookMarkdown = String(nbRow.user_notes_markdown).trim();
        }

        if (sessRow) {
          sessionTitleForAudit = sessRow.title;
          if (connected && docs && docCfg) {
            const placement = classifySchulichSession(sessRow.session_date, sessRow.title);
            const targetTab = resolveTabForSession(
              docCfg,
              placement.blockShortCode,
              sessRow.week_number || placement.semesterWeekNumber,
              sessRow
            );
            if (targetTab) {
              const parsed = await readSemesterDocWithRedHighlights({
                docs,
                documentId: targetTab.documentId,
                blockLabelOverride: placement.blockName,
              });
              const exactSec = parsed.sections.filter(
                (s) =>
                  titlesMatch(sessRow.title, s.cleanTitle) ||
                  cleanTaskTitle(sessRow.title) === cleanTaskTitle(s.cleanTitle)
              );
              targetSections = exactSec.length > 0 ? exactSec : parsed.sections;
            }
          }
        }
      } else {
        if (!connected || !docs) {
          return NextResponse.json(
            { success: false, needsAuth: true, error: error || 'Connect Google Docs & Drive first.' },
            { status: 401 }
          );
        }
        if (!docCfg) {
          return NextResponse.json({ success: false, error: 'Master Google Doc not initialized yet.' }, { status: 400 });
        }
        const entries = getAllDocumentIdsForSemester(docCfg).filter((e) =>
          body.blockName ? e.label.toLowerCase().includes(body.blockName.toLowerCase()) : true
        );
        for (const entry of entries) {
          const parsed = await readSemesterDocWithRedHighlights({
            docs,
            documentId: entry.documentId,
            blockLabelOverride: entry.label,
          });
          targetSections.push(...parsed.sections);
        }
        if (body.weekNumber) {
          targetSections = targetSections.filter((s) => s.weekNumber === body.weekNumber);
        }
        if (body.blockName) {
          const bLow = body.blockName.toLowerCase();
          targetSections = targetSections.filter((s) => s.blockTitle.toLowerCase().includes(bLow));
        }
      }

      const combinedRed = Array.from(
        new Set(targetSections.flatMap((s) => s.redHighlights))
      );
      const gdocNotes = targetSections
        .map((s) => `### ${s.rawHeading || s.cleanTitle}\n${s.fullText}`)
        .join('\n\n')
        .trim();
      const combinedNotes = (gdocNotes || fallbackNotebookMarkdown).slice(0, 24000);

      if (combinedRed.length === 0 && !combinedNotes.trim()) {
        return NextResponse.json({
          success: false,
          error:
            'No edited notes found in this scope yet. Add or save notes in Kevin-OS or Google Docs first!',
        });
      }

      // Delegate to our FSRS-safe 4-Way Smart Diff Anki Auditor (Black + Optional Red + Cross-Block Recurrence!)
      const auditReq = new NextRequest('http://localhost:3000/api/anki/audit', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mode: 'post_edit_red',
          session_id: body.sessionId || null,
          session_title: sessionTitleForAudit,
          deckPrefix: body.deckFilter?.trim() || '',
          edited_notes_text: combinedNotes,
          red_highlights: combinedRed,
          overrideModel: body.overrideModel,
        }),
      });

      const auditRes = await ankiAuditPost(auditReq);
      const auditJson = await auditRes.json();
      if (!auditRes.ok || !auditJson?.success) {
        return NextResponse.json(
          { success: false, error: auditJson?.error || 'Smart Notes → Anki diff failed.' },
          { status: auditRes.status || 500 }
        );
      }

      const recurringCount = Array.isArray(auditJson.auditCoverage?.recurringTopics)
        ? auditJson.auditCoverage.recurringTopics.length
        : 0;
      const redSuffix = combinedRed.length > 0 ? ` · ${combinedRed.length} red note(s) gently boosted` : '';

      return NextResponse.json({
        success: true,
        ...auditJson,
        redHighlightCount: combinedRed.length,
        message: `Notes → Anki Diff staged (read ${auditJson.counts?.auditedNotes || 0}/${(auditJson.counts?.totalIndexedCards || 0).toLocaleString()} indexed cards · ${recurringCount} recurring themes prioritized${redSuffix}): ${auditJson.counts?.edits || 0} in-place edit(s), ${auditJson.counts?.unsuspend || 0} unsuspend(s), ${auditJson.counts?.outdated || 0} outdated/irrelevant (Suspend/Delete), and ${auditJson.counts?.newCards || 0} gap card(s) in Approval Inbox!`,
      });
    }

    // 6. Pull a Single Session's Live Section from Master Google Doc (preserving <red>...</red> spans!)
    if (body.action === 'pull_session_section') {
      if (!body.sessionId) {
        return NextResponse.json({ success: false, error: 'sessionId is required.' }, { status: 400 });
      }
      const [sessRes, nbRes, store, clients] = await Promise.all([
        sb.from('school_sessions').select('*').eq('id', body.sessionId).maybeSingle(),
        sb.from('school_notebooks').select('*').eq('session_id', body.sessionId).maybeSingle(),
        loadSemesterGdocStore(),
        getGoogleDocsAndDriveClients(),
      ]);
      const session = sessRes.data;
      if (!session) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }
      const placement = classifySchulichSession(session.session_date, session.title);
      const targetSem: 'winter-2027' | 'fall-2026' =
        placement.semesterKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';
      const docCfg = store.bySemester[targetSem];
      const targetTab = docCfg
        ? resolveTabForSession(
            docCfg,
            placement.blockShortCode,
            session.week_number || placement.semesterWeekNumber,
            session
          )
        : null;

      if (clients.connected && clients.docs && docCfg && targetTab) {
        try {
          const pulled = await readSessionSectionFromTab({
            docs: clients.docs,
            documentId: targetTab.documentId,
            tabId: targetTab.tabId,
            sessionTitle: session.title,
          });
          if (pulled.found && pulled.markdown) {
            const cleanPulledMd = stripLeadingLinksHeader(pulled.markdown);
            const prevMd = stripLeadingLinksHeader(String(nbRes.data?.user_notes_markdown || '').trim());

            // Preserve Kevin's rich structured Markdown (callouts > [!tip], tables | |, slide figure captions)
            // when the Google Doc text wasn't actually edited externally!
            const normalizeForCompare = (s: string) =>
              s
                .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
                .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
                .replace(/^>\s*\[![a-z]+\]\s*/gim, '')
                .replace(/<\/?red>|<\/?mark[^>]*>/gi, '')
                .replace(/[✅💡⚠️🩺#*>`|\-•]/g, ' ')
                .replace(/\s+/g, ' ')
                .trim()
                .toLowerCase();

            const prevRedCount = (prevMd.match(/<red>/gi) || []).length;
            const pulledRedCount = pulled.redHighlights.length;
            const prevHasRichStruct = /^>\s*\[!|^\|.+\|$/m.test(prevMd);
            const samePlainContent =
              prevMd.length > 0 && normalizeForCompare(prevMd) === normalizeForCompare(cleanPulledMd);

            if (samePlainContent && prevHasRichStruct && pulledRedCount <= prevRedCount) {
              return NextResponse.json({
                success: true,
                source: 'workspace_rich',
                syncedChangesToVault: false,
                markdown: prevMd,
                redHighlights: pulled.redHighlights,
                tabUrl: pulled.tabUrl,
                tabTitle: targetTab.tabTitle,
                documentId: targetTab.documentId,
                tabId: targetTab.tabId,
              });
            }

            const changedInGdoc = cleanPulledMd !== prevMd;

            const { data: savedNb } = await sb
              .from('school_notebooks')
              .upsert(
                {
                  session_id: session.id,
                  block_id: session.block_id || null,
                  title: session.title,
                  user_notes_markdown: cleanPulledMd,
                  md_mirror_path: pulled.tabUrl,
                  ai_generated_json: {
                    ...(nbRes.data?.ai_generated_json || {}),
                    red_highlights: pulled.redHighlights,
                    discussed_in_class_red: pulled.redHighlights,
                    gdoc_document_id: targetTab.documentId,
                    gdoc_tab_id: targetTab.tabId,
                    gdoc_tab_url: pulled.tabUrl,
                  },
                  updated_at: new Date().toISOString(),
                },
                { onConflict: 'session_id' }
              )
              .select('id')
              .maybeSingle();

            // Auto-sync any edits/RED annotations Kevin made in Google Docs straight into Clerkship Vault!
            if (changedInGdoc && savedNb?.id) {
              await sb.from('school_knowledge_chunks').delete().eq('source_id', savedNb.id);
              const plain = cleanPulledMd.replace(/<\/?red>/gi, '');
              const chunks: Array<Record<string, unknown>> = [];
              if (pulled.redHighlights.length > 0) {
                chunks.push({
                  block_id: session.block_id || null,
                  session_id: session.id,
                  source_type: 'user_note',
                  source_id: savedNb.id,
                  title: `🔥 [Discussed in Class] ${session.title}`,
                  subtitle: `${targetTab.tabTitle} · Priority #1 RED Highlights`,
                  content: `[DISCUSSED IN CLASS — RED HIGHLIGHTS]\n${pulled.redHighlights.map((r) => `- ${r}`).join('\n')}`.slice(0, 10000),
                  panopto_url: pulled.tabUrl,
                  is_completed_source: true,
                });
              }
              for (let off = 0; off < plain.length && chunks.length < 8; off += 6000) {
                const piece = plain.slice(off, off + 6000).trim();
                if (!piece) continue;
                chunks.push({
                  block_id: session.block_id || null,
                  session_id: session.id,
                  source_type: 'notebook',
                  source_id: savedNb.id,
                  title: session.title,
                  subtitle: `${targetTab.tabTitle} · Synced from Google Docs`,
                  content: piece,
                  panopto_url: pulled.tabUrl,
                  is_completed_source: Boolean(session.status_flags?.completed),
                });
              }
              if (chunks.length > 0) {
                await sb.from('school_knowledge_chunks').insert(chunks);
              }
            }

            return NextResponse.json({
              success: true,
              source: 'google_doc',
              syncedChangesToVault: changedInGdoc,
              markdown: cleanPulledMd,
              redHighlights: pulled.redHighlights,
              tabUrl: pulled.tabUrl,
              tabTitle: targetTab.tabTitle,
              documentId: targetTab.documentId,
              tabId: targetTab.tabId,
            });
          }
        } catch {
          // fall back gracefully to local Supabase notebook
        }
      }

      const fallbackMd = String(nbRes.data?.user_notes_markdown || '');
      const fallbackRed = Array.isArray(nbRes.data?.ai_generated_json?.red_highlights)
        ? (nbRes.data.ai_generated_json.red_highlights as string[])
        : [];
      return NextResponse.json({
        success: true,
        source: fallbackMd ? 'supabase' : 'empty',
        markdown: fallbackMd,
        redHighlights: fallbackRed,
        tabUrl: nbRes.data?.md_mirror_path || targetTab?.tabUrl || '',
        tabTitle: targetTab?.tabTitle || `${placement.blockName} → Week ${session.week_number || placement.semesterWeekNumber}`,
        documentId: targetTab?.documentId || docCfg?.documentId || '',
        tabId: targetTab?.tabId || '',
      });
    }

    // 7. Save In-App Workspace Notes & <red>...</red> Highlights -> Supabase + Clerkship Vault + Live Master Google Doc!
    if (body.action === 'save_workspace_notes') {
      if (!body.sessionId) {
        return NextResponse.json({ success: false, error: 'sessionId is required.' }, { status: 400 });
      }
      const markdown = String(body.customMarkdown ?? '').trim();
      const [sessRes, nbRes, store, clients] = await Promise.all([
        sb.from('school_sessions').select('*').eq('id', body.sessionId).maybeSingle(),
        sb.from('school_notebooks').select('*').eq('session_id', body.sessionId).maybeSingle(),
        loadSemesterGdocStore(),
        getGoogleDocsAndDriveClients(),
      ]);
      const session = sessRes.data;
      if (!session) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }

      // Extract all <red>...</red> spans so they immediately power Anki Priority #1 & Clerkship Vault!
      const redMatches: string[] = [];
      const redRx = /<red>([\s\S]+?)<\/red>/gi;
      let rm: RegExpExecArray | null;
      while ((rm = redRx.exec(markdown)) !== null) {
        const cleanRed = rm[1].replace(/\*\*|\*/g, '').replace(/\s+/g, ' ').trim();
        if (cleanRed.length >= 3) redMatches.push(cleanRed);
      }
      const uniqueRed = Array.from(new Set(redMatches));

      const placement = classifySchulichSession(session.session_date, session.title);
      const targetSem: 'winter-2027' | 'fall-2026' =
        placement.semesterKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';
      const docCfg = store.bySemester[targetSem];
      const targetTab = docCfg
        ? resolveTabForSession(
            docCfg,
            placement.blockShortCode,
            session.week_number || placement.semesterWeekNumber,
            session
          )
        : null;

      let gdocSynced = false;
      let gdocError = '';
      let splitNotice = '';
      let tabUrl = targetTab?.tabUrl || nbRes.data?.md_mirror_path || '';

      if (clients.connected && clients.docs && docCfg && targetTab && markdown) {
        try {
          const isCompleted = Boolean(session.status_flags?.completed);
          const headingTitle = formatOneNoteHeadingTitle(session.title, session.category, isCompleted);
          const fullSectionMarkdown = [
            `# ${headingTitle}`,
            `*${placement.blockName} · Week ${session.week_number || placement.semesterWeekNumber}*`,
            '',
            markdown,
            '',
          ].join('\n');

          let activeDocId = targetTab.documentId;
          let activeTabId = targetTab.tabId;
          if (clients.drive) {
            try {
              const cap = await ensureBlockDocCapacityForWeek({
                docs: clients.docs,
                drive: clients.drive,
                semesterKey: targetSem,
                blockShortCode: placement.blockShortCode,
                targetWeekNumber: session.week_number || placement.semesterWeekNumber,
                targetDocumentId: targetTab.documentId,
                targetTabId: targetTab.tabId,
                targetTabTitle: targetTab.tabTitle,
                incomingChars: fullSectionMarkdown.length,
              });
              activeDocId = cap.documentId;
              activeTabId = cap.tabId;
              if (cap.splitNotice) splitNotice = cap.splitNotice;
            } catch (capErr) {
              console.warn('[GDoc AutoSplit] Capacity check skipped:', capErr);
            }
          }

          const upRes = await upsertSessionSectionInTab({
            docs: clients.docs,
            documentId: activeDocId,
            tabId: activeTabId,
            sessionTitle: session.title,
            weekTitle: targetTab.tabTitle,
            fullSectionMarkdown,
          });
          gdocSynced = true;
          tabUrl = upRes.tabUrl;
        } catch (err) {
          gdocError = err instanceof Error ? err.message : 'Google Doc sync failed';
        }
      }

      const { data: savedNb, error: saveErr } = await sb
        .from('school_notebooks')
        .upsert(
          {
            session_id: session.id,
            block_id: session.block_id || null,
            title: session.title,
            user_notes_markdown: markdown,
            md_mirror_path: tabUrl,
            is_completed: Boolean(session.status_flags?.completed),
            ai_generated_json: {
              ...(nbRes.data?.ai_generated_json || {}),
              red_highlights: uniqueRed,
            },
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'session_id' }
        )
        .select('*')
        .single();

      if (saveErr) {
        return NextResponse.json({ success: false, error: saveErr.message }, { status: 500 });
      }

      // Update Clerkship Knowledge Vault chunks immediately so OneNote Search & Study Studio see the edits right away!
      if (savedNb?.id && markdown) {
        await sb.from('school_knowledge_chunks').delete().eq('source_id', savedNb.id);
        const plainForSearch = markdown.replace(/<\/?red>/gi, '');
        const vaultChunks: Array<Record<string, unknown>> = [];
        if (uniqueRed.length > 0) {
          const redText = `HIGH IMPORTANCE DISCUSSED IN CLASS (${session.title}):\n${uniqueRed.map((r) => `- ${r}`).join('\n')}`;
          const emb = await embedMultimodalContent({ text: redText });
          vaultChunks.push({
            block_id: session.block_id || null,
            session_id: session.id,
            source_type: 'note',
            source_id: savedNb.id,
            title: `${session.title} (Discussed in Class — RED)`,
            subtitle: `${placement.blockName} · Week ${session.week_number || placement.semesterWeekNumber} · Priority #1`,
            content: redText.slice(0, 6000),
            is_completed_source: true,
            ...(emb ? { embedding: emb } : {}),
          });
        }
        const embMain = await embedMultimodalContent({
          text: `${session.title}\n${plainForSearch.slice(0, 5000)}`,
        });
        vaultChunks.push({
          block_id: session.block_id || null,
          session_id: session.id,
          source_type: 'note',
          source_id: savedNb.id,
          title: `${session.title} (Google Doc Notes)`,
          subtitle: `${placement.blockName} · Week ${session.week_number || placement.semesterWeekNumber}`,
          content: plainForSearch.slice(0, 6000),
          is_completed_source: Boolean(session.status_flags?.completed),
          ...(embMain ? { embedding: embMain } : {}),
        });
        await sb.from('school_knowledge_chunks').insert(vaultChunks);
      }

      await sb
        .from('school_sessions')
        .update({
          status_flags: {
            ...(session.status_flags || {}),
            notes_ready: Boolean(markdown),
          },
          updated_at: new Date().toISOString(),
        })
        .eq('id', session.id);

      const embeddedImageCount = (markdown.match(/^!\[[^\]]*\]\(https?:\/\/[^\s)]+\)$/gm) || []).length;

      return NextResponse.json({
        success: true,
        gdocSynced,
        gdocError: gdocError || undefined,
        autoSplitNotice: splitNotice || undefined,
        tabUrl,
        redHighlightCount: uniqueRed.length,
        embeddedImageCount,
        redHighlights: uniqueRed,
        message: gdocSynced
          ? `Saved & synced directly to Block Google Doc (${uniqueRed.length} red highlight${uniqueRed.length === 1 ? '' : 's'}${embeddedImageCount > 0 ? ` · ${embeddedImageCount} embedded image${embeddedImageCount === 1 ? '' : 's'}` : ''})!${splitNotice ? ` ${splitNotice}` : ''}`
          : `Saved to Kevin-OS & Clerkship Vault (${uniqueRed.length} red highlights)${gdocError ? ` · Google Doc warning: ${gdocError}` : ''}.`,
      });
    }

    // 8. Sync ONLY a Session's Heading Label & Green (Complete) / Red (Incomplete) Banner in Master Google Doc!
    if (body.action === 'sync_session_heading') {
      if (!body.sessionId) {
        return NextResponse.json({ success: false, error: 'sessionId is required.' }, { status: 400 });
      }
      const [sessRes, store, clients] = await Promise.all([
        sb.from('school_sessions').select('*').eq('id', body.sessionId).maybeSingle(),
        loadSemesterGdocStore(),
        getGoogleDocsAndDriveClients(),
      ]);
      const session = sessRes.data;
      if (!session) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }
      if (!clients.connected || !clients.docs) {
        return NextResponse.json({ success: true, updated: false });
      }
      const placement = classifySchulichSession(session.session_date, session.title);
      const targetSem: 'winter-2027' | 'fall-2026' =
        placement.semesterKey === 'fall-2026' ? 'fall-2026' : 'winter-2027';
      const docCfg = store.bySemester[targetSem];
      const targetTab = docCfg
        ? resolveTabForSession(
            docCfg,
            placement.blockShortCode,
            session.week_number || placement.semesterWeekNumber,
            session
          )
        : null;
      if (!docCfg || !targetTab) {
        return NextResponse.json({ success: true, updated: false });
      }

      const isCompleted = Boolean(session.status_flags?.completed);
      const newHeadingTitle = formatOneNoteHeadingTitle(session.title, session.category, isCompleted);
      const upd = await updateSessionHeadingBannerInTab({
        docs: clients.docs,
        documentId: targetTab.documentId,
        tabId: targetTab.tabId,
        sessionTitle: session.title,
        newHeadingTitle,
        weekTitle: targetTab.tabTitle,
      });

      if (upd.updated) {
        await sb
          .from('school_notebooks')
          .update({
            md_mirror_path: upd.tabUrl,
            is_completed: isCompleted,
            updated_at: new Date().toISOString(),
          })
          .eq('session_id', session.id);
      }

      return NextResponse.json({
        success: true,
        updated: upd.updated,
        tabUrl: upd.tabUrl,
        headingTitle: newHeadingTitle,
      });
    }

    return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Google Docs operation failed' },
      { status: 500 }
    );
  }
}
