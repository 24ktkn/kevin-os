import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  isMissingSchoolEngineTableError,
  parseGeminiJson,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import {
  ACTIVE_COURSE_NAME,
  ACTIVE_SEMESTER_KEY,
  classifySchulichSession,
  isArchivedSemesterAnkiDeck,
} from '@/lib/schulich-curriculum';
import { buildSummaryPptxUint8Array, SummarySlideSpec } from '@/lib/pptx-builder';
import { SchoolQuestion, SlideAsset, TranscriptSegment } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

interface SourceContextBlock {
  sourceKey: string;
  label: string;
  kind: 'slides' | 'transcript' | 'module_txt' | 'reading' | 'doc' | 'gdoc_notes';
  sessionId: string;
  blockId?: string | null;
  semesterKey?: string;
  sessionTitle: string;
  blockName: string;
  weekNumber: number;
  panoptoUrl?: string;
  redHighlights?: string[];
  text: string;
  wordCount: number;
}

/**
 * GET /api/school/studio
 * Returns the complete Semester -> Block -> Week -> Session -> Selectable Sources tree
 * for Kevin's NotebookLM-style Study Studio (no 50/300 source limit!).
 */
export async function GET() {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, sessions: [], totalSources: 0 });
    }

    // Fetch all sessions paginated (handles 667+ Elentra events cleanly!)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const allSessions: any[] = [];
    let offset = 0;
    while (true) {
      const { data, error } = await sb
        .from('school_sessions')
        .select('id, block_id, title, category, session_date, week_number, elentra_url, panopto_url, status_flags')
        .order('session_date', { ascending: true })
        .range(offset, offset + 499);
      if (error) {
        if (isMissingSchoolEngineTableError(error)) {
          return NextResponse.json({ success: true, needsMigration: true, sessions: [], totalSources: 0 });
        }
        return NextResponse.json({ success: false, error: error.message }, { status: 500 });
      }
      if (!data || data.length === 0) break;
      allSessions.push(...data);
      if (data.length < 500) break;
      offset += 500;
    }

    const [matsRes, nbsRes] = await Promise.all([
      sb
        .from('school_materials')
        .select('id, session_id, file_name, file_type, category, page_count, extracted_text, updated_at')
        .order('created_at', { ascending: true })
        .limit(1000),
      sb
        .from('school_notebooks')
        .select('id, session_id, title, user_notes_markdown, ai_generated_json, is_completed, md_mirror_path, updated_at')
        .limit(1000),
    ]);

    const matsBySession = new Map<
      string,
      Array<{
        id: string;
        fileName: string;
        fileType: string;
        pageCount: number;
        charCount: number;
        wordCount: number;
      }>
    >();

    let totalSources = 0;
    for (const m of matsRes.data || []) {
      if (!m.session_id) continue;
      const txt = String(m.extracted_text || '');
      const chars = txt.length;
      const words = txt.trim() ? txt.trim().split(/\s+/).length : 0;
      const list = matsBySession.get(m.session_id) || [];
      list.push({
        id: m.id,
        fileName: m.file_name,
        fileType: m.file_type,
        pageCount: Number(m.page_count) || 0,
        charCount: chars,
        wordCount: words,
      });
      matsBySession.set(m.session_id, list);
      totalSources += 1;
    }

    const nbBySession = new Map<
      string,
      {
        id: string;
        charCount: number;
        wordCount: number;
        redCount: number;
        tabUrl: string;
      }
    >();

    for (const nb of nbsRes.data || []) {
      if (!nb.session_id) continue;
      const md = String(nb.user_notes_markdown || '').trim();
      const redArr = Array.isArray(nb.ai_generated_json?.red_highlights)
        ? (nb.ai_generated_json.red_highlights as string[])
        : [];
      if (!md && redArr.length === 0) continue;
      const words = md ? md.split(/\s+/).length : 0;
      nbBySession.set(nb.session_id, {
        id: nb.id,
        charCount: md.length,
        wordCount: words,
        redCount: redArr.length,
        tabUrl: String(nb.md_mirror_path || ''),
      });
      totalSources += 1;
    }

    const catalog = allSessions
      .map((s) => {
        const placement = classifySchulichSession(s.session_date, s.title);
        const materials = matsBySession.get(s.id) || [];
        const notebook = nbBySession.get(s.id) || null;
        return {
          id: s.id,
          title: s.title,
          category: s.category,
          sessionDate: s.session_date,
          semesterKey: placement.semesterKey,
          academicYear: placement.academicYearLabel,
          blockName: placement.blockName,
          blockShortCode: placement.blockShortCode,
          weekNumber: s.week_number || placement.semesterWeekNumber,
          weekRangeLabel: placement.weekRangeLabel,
          isCompleted: Boolean(s.status_flags?.completed),
          panoptoUrl: s.panopto_url || '',
          materials,
          notebook,
          sourceCount: materials.length + (notebook ? 1 : 0),
        };
      })
      .filter((s) => s.sourceCount > 0);

    return NextResponse.json({
      success: true,
      sessions: catalog,
      totalSources,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load Study Studio catalog' },
      { status: 500 }
    );
  }
}

async function assembleCheckedSources(params: {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  sb: any;
  materialIds: string[];
  notebookSessionIds: string[];
  maxTotalChars?: number;
  currentSemesterOnly?: boolean;
}): Promise<{ blocks: SourceContextBlock[]; redHighlightsAll: string[]; totalWords: number; skippedPriorSemesterCount: number }> {
  const { sb, materialIds, notebookSessionIds, maxTotalChars = 260_000, currentSemesterOnly = false } = params;
  const blocks: SourceContextBlock[] = [];
  const redHighlightsAll: string[] = [];
  let skippedPriorSemesterCount = 0;

  const [matsRes, nbsRes] = await Promise.all([
    materialIds.length > 0
      ? sb
          .from('school_materials')
          .select('id, session_id, file_name, file_type, extracted_text, slides_json, transcript_segments')
          .in('id', materialIds)
      : Promise.resolve({ data: [] }),
    notebookSessionIds.length > 0
      ? sb
          .from('school_notebooks')
          .select('id, session_id, title, user_notes_markdown, ai_generated_json')
          .in('session_id', notebookSessionIds)
      : Promise.resolve({ data: [] }),
  ]);

  const sessionIdsNeeded = Array.from(
    new Set([
      ...(matsRes.data || []).map((m: { session_id?: string }) => m.session_id).filter(Boolean),
      ...(nbsRes.data || []).map((n: { session_id?: string }) => n.session_id).filter(Boolean),
    ])
  ) as string[];

  const sessionMetaMap = new Map<
    string,
    { title: string; blockId: string | null; semesterKey: string; blockName: string; weekNumber: number; panoptoUrl: string }
  >();
  if (sessionIdsNeeded.length > 0) {
    const { data: sessRows } = await sb
      .from('school_sessions')
      .select('id, block_id, title, session_date, week_number, panopto_url')
      .in('id', sessionIdsNeeded);
    for (const s of sessRows || []) {
      const p = classifySchulichSession(s.session_date, s.title);
      sessionMetaMap.set(s.id, {
        title: s.title,
        blockId: s.block_id || null,
        semesterKey: p.semesterKey,
        blockName: p.blockName,
        weekNumber: s.week_number || p.semesterWeekNumber,
        panoptoUrl: s.panopto_url || '',
      });
    }
  }

  // 1. Add Google Doc notes + RED highlights FIRST (highest priority!)
  for (const nb of nbsRes.data || []) {
    const meta = sessionMetaMap.get(nb.session_id) || {
      title: nb.title || 'Session Notes',
      blockId: null,
      semesterKey: ACTIVE_SEMESTER_KEY,
      blockName: 'Schulich',
      weekNumber: 1,
      panoptoUrl: '',
    };
    if (currentSemesterOnly && meta.semesterKey === 'fall-2026') {
      skippedPriorSemesterCount += 1;
      continue;
    }
    const redArr = Array.isArray(nb.ai_generated_json?.red_highlights)
      ? (nb.ai_generated_json.red_highlights as string[])
      : [];
    for (const r of redArr) {
      redHighlightsAll.push(`[${meta.title}] ${r}`);
    }
    const md = String(nb.user_notes_markdown || '').trim();
    if (!md && redArr.length === 0) continue;

    const lines: string[] = [];
    if (redArr.length > 0) {
      lines.push('🔥 [DISCUSSED IN CLASS — MARKED RED / HIGH IMPORTANCE]:');
      for (const r of redArr) lines.push(`- ${r}`);
      lines.push('');
    }
    if (md) lines.push(md);
    const full = lines.join('\n');
    blocks.push({
      sourceKey: `note:${nb.session_id}`,
      label: `${meta.title} (Google Doc Notes)`,
      kind: 'gdoc_notes',
      sessionId: nb.session_id,
      blockId: meta.blockId,
      semesterKey: meta.semesterKey,
      sessionTitle: meta.title,
      blockName: meta.blockName,
      weekNumber: meta.weekNumber,
      panoptoUrl: meta.panoptoUrl,
      redHighlights: redArr,
      text: full,
      wordCount: full.split(/\s+/).length,
    });
  }

  // 2. Add checked materials (slides, transcripts, module text, docs, readings)
  for (const m of matsRes.data || []) {
    const meta = sessionMetaMap.get(m.session_id) || {
      title: m.file_name,
      blockId: null,
      semesterKey: ACTIVE_SEMESTER_KEY,
      blockName: 'Schulich',
      weekNumber: 1,
      panoptoUrl: '',
    };
    if (currentSemesterOnly && meta.semesterKey === 'fall-2026') {
      skippedPriorSemesterCount += 1;
      continue;
    }

    let text = '';
    let kind: SourceContextBlock['kind'] = 'doc';

    if (m.file_type === 'transcript_srt' || m.file_type === 'transcript_txt') {
      kind = 'transcript';
      const segs = Array.isArray(m.transcript_segments) ? (m.transcript_segments as TranscriptSegment[]) : [];
      text =
        segs.length > 0
          ? segs.map((seg) => `[${seg.timeStr}] ${seg.text}`).join('\n')
          : String(m.extracted_text || '');
    } else if (m.file_type === 'module_txt') {
      kind = 'module_txt';
      text = String(m.extracted_text || '');
    } else if (m.file_type === 'reading') {
      kind = 'reading';
      text = String(m.extracted_text || '');
    } else if (Array.isArray(m.slides_json) && m.slides_json.length > 0) {
      kind = 'slides';
      text = (m.slides_json as SlideAsset[])
        .map((sl) => `[Slide ${sl.slideNumber}] ${sl.text}${sl.ocrText ? ` | OCR: ${sl.ocrText}` : ''}`)
        .join('\n');
    } else {
      kind = m.file_type === 'slides_pdf' || m.file_type === 'pptx' ? 'slides' : 'doc';
      text = String(m.extracted_text || '');
    }

    text = text.trim();
    if (!text) continue;

    blocks.push({
      sourceKey: `mat:${m.id}`,
      label: m.file_name,
      kind,
      sessionId: m.session_id || '',
      blockId: meta.blockId,
      semesterKey: meta.semesterKey,
      sessionTitle: meta.title,
      blockName: meta.blockName,
      weekNumber: meta.weekNumber,
      panoptoUrl: meta.panoptoUrl,
      text,
      wordCount: text.split(/\s+/).length,
    });
  }

  // Fairly budget across checked sources so every selected source stays represented inside Gemini's context!
  const totalRawChars = blocks.reduce((sum, b) => sum + b.text.length, 0);
  if (totalRawChars > maxTotalChars && blocks.length > 0) {
    const perSourceCap = Math.max(2500, Math.floor(maxTotalChars / blocks.length));
    for (const b of blocks) {
      if (b.text.length > perSourceCap) {
        b.text = `${b.text.slice(0, perSourceCap)}\n...[truncated for context budget]`;
      }
    }
  }

  const totalWords = blocks.reduce((sum, b) => sum + b.wordCount, 0);
  return { blocks, redHighlightsAll: Array.from(new Set(redHighlightsAll)), totalWords, skippedPriorSemesterCount };
}

function formatSourcesPromptPayload(blocks: SourceContextBlock[], prioritizeRed: boolean): string {
  const ordered = [...blocks].sort((a, b) => {
    const rank = (k: SourceContextBlock['kind']) =>
      k === 'gdoc_notes' ? 0 : k === 'slides' ? 1 : k === 'module_txt' ? 2 : k === 'transcript' ? 3 : k === 'doc' ? 4 : 5;
    return rank(a.kind) - rank(b.kind);
  });

  return ordered
    .map(
      (b, idx) =>
        `<<<SOURCE S${idx + 1} | ${b.label} | ${b.blockName} Week ${b.weekNumber} | Session: ${b.sessionTitle} | Type: ${b.kind}${
          prioritizeRed && b.redHighlights?.length ? ` | HAS ${b.redHighlights.length} RED DISCUSSED-IN-CLASS HIGHLIGHTS` : ''
        }>>>\n${b.text}\n<<<END S${idx + 1}>>>`
    )
    .join('\n\n');
}

/**
 * POST /api/school/studio
 * NotebookLM-style multi-source Studio actions:
 *  - ask: Strict Sources-Only (or optional +Guidelines) grounded Q&A with clickable citations
 *  - generate_summary: High-Yield Master Study Guide / Cheat Sheet
 *  - generate_slides: Structured summary slide deck JSON
 *  - download_pptx: Streams a real styled PowerPoint (.pptx) binary from generated slides!
 *  - generate_quiz: Generates NBME/MCCQE MCQs strictly from checked sources & saves straight to Q-Bank!
 *  - generate_flashcards: Generates duplicate-checked Anki flashcards & stages into Anki Studio Inbox!
 *  - export_notebooklm_bundle: Merges checked sources into 1 clean mega-Markdown for Google NotebookLM!
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      action?:
        | 'ask'
        | 'generate_summary'
        | 'generate_slides'
        | 'download_pptx'
        | 'generate_quiz'
        | 'generate_flashcards'
        | 'export_notebooklm_bundle';
      materialIds?: string[];
      notebookSessionIds?: string[];
      strictSourcesOnly?: boolean;
      prioritizeRed?: boolean;
      question?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      focusTopic?: string;
      slideCount?: number;
      quizCount?: number;
      cardCount?: number;
      deckName?: string;
      overrideModel?: string;
      // download_pptx
      deckTitle?: string;
      slides?: SummarySlideSpec[];
    };

    // Action: Download real .pptx file built cleanly via JSZip
    if (body.action === 'download_pptx') {
      const deckTitle = (body.deckTitle || 'Kevin-OS Summary Deck').trim();
      const slides = Array.isArray(body.slides) ? body.slides : [];
      if (slides.length === 0) {
        return NextResponse.json({ success: false, error: 'slides array is required.' }, { status: 400 });
      }
      const bytes = await buildSummaryPptxUint8Array(deckTitle, slides);
      const safeName = deckTitle.replace(/[^a-zA-Z0-9._ -]+/g, '').trim().replace(/\s+/g, '_') || 'Summary_Deck';
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          'Content-Disposition': `attachment; filename="${safeName}.pptx"`,
        },
      });
    }

    const materialIds = Array.isArray(body.materialIds) ? body.materialIds : [];
    const notebookSessionIds = Array.isArray(body.notebookSessionIds) ? body.notebookSessionIds : [];

    if (materialIds.length === 0 && notebookSessionIds.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Check at least one source on the left panel first.' },
        { status: 400 }
      );
    }

    const strictSourcesOnly = body.strictSourcesOnly !== false;
    const prioritizeRed = body.prioritizeRed !== false;
    const enforceCurrentSemester =
      body.action === 'generate_quiz' || body.action === 'generate_flashcards';

    const { blocks, redHighlightsAll, totalWords, skippedPriorSemesterCount } = await assembleCheckedSources({
      sb,
      materialIds,
      notebookSessionIds,
      currentSemesterOnly: enforceCurrentSemester,
    });

    if (blocks.length === 0 && skippedPriorSemesterCount > 0) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Only Fall 2026 Archive sources were checked — quiz & flashcard generation is scoped strictly to your current semester (Winter 2027). Select Winter 2027 sources on the left.',
        },
        { status: 400 }
      );
    }

    if (blocks.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Selected sources have no extracted text yet.' },
        { status: 400 }
      );
    }

    // Action: Export Mega-Bundle .md for Google NotebookLM (merges 50-300 raw files into 1 source!)
    if (body.action === 'export_notebooklm_bundle') {
      const header = [
        `# Kevin-OS Merged Study Bundle (${blocks.length} Sources · ~${totalWords.toLocaleString()} Words)`,
        `> Exported ${new Date().toISOString().slice(0, 10)} · Fits as **1 single source** in Google NotebookLM (500,000-word limit per source).`,
        '',
      ];
      if (redHighlightsAll.length > 0) {
        header.push('## 🔥 PRIORITY #1 — CONCEPTS MARKED RED / DISCUSSED IN CLASS');
        for (const r of redHighlightsAll) {
          header.push(`- **[DISCUSSED IN CLASS — HIGH IMPORTANCE]** ${r}`);
        }
        header.push('');
      }
      const sections = blocks.map(
        (b) =>
          `---\n\n# ${b.label}\n*${b.blockName} · Week ${b.weekNumber} · ${b.sessionTitle} (${b.kind})*\n\n${b.text}`
      );
      const markdown = [...header, ...sections].join('\n\n');
      return NextResponse.json({
        success: true,
        markdown,
        filename: `KevinOS-NotebookLM-Bundle-${blocks.length}sources.md`,
        sourceCount: blocks.length,
        wordCount: totalWords,
        redHighlightCount: redHighlightsAll.length,
      });
    }

    const sourcesPayload = formatSourcesPromptPayload(blocks, prioritizeRed);
    const sourceCatalogIndex = blocks.map((b, i) => ({
      refId: `S${i + 1}`,
      label: b.label,
      kind: b.kind,
      sessionId: b.sessionId,
      sessionTitle: b.sessionTitle,
      blockName: b.blockName,
      weekNumber: b.weekNumber,
      panoptoUrl: b.panoptoUrl || '',
    }));

    // Action 1: Strict Sources-Only Grounded Q&A Chat
    if (body.action === 'ask') {
      const question = (body.question || '').trim();
      if (!question) {
        return NextResponse.json({ success: false, error: 'Question is required.' }, { status: 400 });
      }

      const groundingRule = strictSourcesOnly
        ? `STRICT SOURCES-ONLY RULE (MANDATORY — ZERO HALLUCINATION):
- Answer EXCLUSIVELY using facts explicitly present in the provided <<<SOURCE S1..SN>>> documents below.
- DO NOT add outside medical facts, drug doses, or guidelines that are not written in these sources.
- If part or all of the question is NOT answered in the provided sources, state clearly: "Not covered in your selected sources."
- Cite every key claim inline using exact brackets like [S1 · Slide 12], [S2 · 14:20], or [S3 · RED Note].`
        : `GROUNDED + GUIDELINES MODE:
- Anchor your answer primarily to the provided <<<SOURCE S1..SN>>> documents with inline citations [S1 · Slide N] / [S2 · mm:ss].
- If you supplement with outside Canadian clinical guidelines (CCS/CTS/CAG/MCC), explicitly label those additions as [Outside Source].`;

      const historyStr = (body.history || [])
        .slice(-10)
        .map((h) => `${h.role === 'user' ? 'Kevin' : 'Studio AI'}: ${h.text}`)
        .join('\n\n');

      const prompt = `${groundingRule}
${prioritizeRed && redHighlightsAll.length > 0 ? '\nHIGHLIGHT PRIORITY: Concepts marked 🔥 [DISCUSSED IN CLASS — MARKED RED] are Kevin\'s top-priority examinable points — call them out prominently when relevant!\n' : ''}
Return ONLY a valid JSON object matching this exact schema (no markdown fences):
{
  "answer": "Crisp, scannable Markdown answer with inline citations like [S1 · Slide 4] or [S2 · 08:15]. Use bullet points & Markdown tables when comparing 3+ items.",
  "notCovered": false,
  "citations": [
    {
      "refId": "S1",
      "location": "Slide 4 or 08:15 or Notes",
      "quote": "Short exact verbatim snippet (max 160 chars) supporting the claim"
    }
  ]
}

PROVIDED SOURCES:
${sourcesPayload}

${historyStr ? `CONVERSATION SO FAR:\n${historyStr}\n\n` : ''}KEVIN'S QUESTION:
${question}`;

      const aiRes = await runGeminiInteraction({
        tier: 'in_app',
        overrideModel: body.overrideModel,
        input: prompt,
        temperature: strictSourcesOnly ? 0.1 : 0.25,
      });

      const parsed = parseGeminiJson<{
        answer?: string;
        notCovered?: boolean;
        citations?: Array<{ refId?: string; location?: string; quote?: string }>;
      }>(aiRes.text);

      const answer = parsed?.answer?.trim() || aiRes.text.trim();
      const citations = (parsed?.citations || [])
        .slice(0, 10)
        .map((c) => {
          const meta = sourceCatalogIndex.find((s) => s.refId === c.refId) || sourceCatalogIndex[0];
          return {
            refId: c.refId || meta?.refId || 'S1',
            label: meta?.label || 'Source',
            sessionId: meta?.sessionId || '',
            sessionTitle: meta?.sessionTitle || '',
            panoptoUrl: meta?.panoptoUrl || '',
            location: c.location || '',
            quote: c.quote || '',
          };
        });

      return NextResponse.json({
        success: true,
        answer,
        notCovered: Boolean(parsed?.notCovered),
        citations,
        sourcesUsed: blocks.length,
        modelUsed: aiRes.modelUsed,
      });
    }

    // Action 2: Generate High-Yield Summary Notes / Study Guide
    if (body.action === 'generate_summary') {
      const focus = (body.focusTopic || '').trim();
      const prompt = `You are Kevin Nguyen's Schulich Medicine Study Studio.
Create a crisp, high-yield **Master Summary Study Guide** synthesized EXCLUSIVELY from the provided sources below.
${focus ? `SPECIFIC FOCUS REQUESTED BY KEVIN: ${focus}\n` : ''}${
        prioritizeRed && redHighlightsAll.length > 0
          ? 'Give top priority and a dedicated 🔥 **Discussed-in-Class (Red Highlights)** callout section to concepts marked RED.\n'
          : ''
      }
FORMAT RULES:
1. Start with a concise **# Summary Study Guide** title.
2. Include **## Big Picture & Core Mechanisms** (scannable bullets with **bolded key terms** and inline source citations like \`[S1 · Slide N]\`).
3. Include **## Compare & Contrast High-Yield Tables** (Markdown tables for drugs, differentials, pathways, or presentations found in the sources).
4. Include **## Classic Exam Traps & Don't Confuse**.
5. Do NOT invent facts outside the provided sources. Output pure Markdown only (no JSON, no wrapping code fences).

PROVIDED SOURCES:
${sourcesPayload}`;

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        overrideModel: body.overrideModel,
        input: prompt,
        temperature: 0.2,
      });

      return NextResponse.json({
        success: true,
        markdown: aiRes.text.trim(),
        sourcesUsed: blocks.length,
        modelUsed: aiRes.modelUsed,
      });
    }

    // Action 3: Generate Summary Slide Deck (structured JSON -> visual preview + downloadable .pptx!)
    if (body.action === 'generate_slides') {
      const slideCount = Math.min(20, Math.max(5, Number(body.slideCount) || 10));
      const focus = (body.focusTopic || '').trim();

      const prompt = `You are Kevin Nguyen's Schulich Medicine Study Studio.
Create a crisp, visual **${slideCount}-slide High-Yield Review Presentation** synthesized EXCLUSIVELY from the provided sources below.
${focus ? `FOCUS TOPIC: ${focus}\n` : ''}${
        prioritizeRed && redHighlightsAll.length > 0
          ? 'Emphasize concepts marked RED / Discussed in Class prominently across the slides.\n'
          : ''
      }
Return ONLY valid JSON (no markdown fences):
{
  "deckTitle": "Crisp Title for the Review Deck",
  "slides": [
    {
      "title": "Slide 1 Title (Cover Slide)",
      "subtitle": "Block/Week scope & key themes covered",
      "bullets": ["Theme 1", "Theme 2", "Theme 3"],
      "pearl": "",
      "citation": "S1, S2"
    },
    {
      "title": "Focused Concept Title",
      "bullets": [
        "Short, punchy scannable bullet (max 18 words each, 4-6 bullets per slide)",
        "Include exact thresholds, channels, drug classes, or mechanisms from sources"
      ],
      "pearl": "One-sentence high-yield clinical pearl or exam trap from the sources",
      "citation": "S1 · Slide 8"
    }
  ]
}

PROVIDED SOURCES:
${sourcesPayload}`;

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        overrideModel: body.overrideModel,
        input: prompt,
        temperature: 0.2,
      });

      const parsed = parseGeminiJson<{ deckTitle?: string; slides?: SummarySlideSpec[] }>(aiRes.text);
      const slides = Array.isArray(parsed?.slides) ? parsed.slides : [];
      if (slides.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Could not parse generated slides — please retry.' },
          { status: 500 }
        );
      }

      return NextResponse.json({
        success: true,
        deckTitle: parsed?.deckTitle || 'Kevin-OS High-Yield Review Deck',
        slides,
        sourcesUsed: blocks.length,
        modelUsed: aiRes.modelUsed,
      });
    }

    // Action 4: Generate Practice Quiz (NBME/MCCQE MCQs strictly from checked sources -> saved to Question Bank!)
    if (body.action === 'generate_quiz') {
      const count = Math.min(20, Math.max(3, Number(body.quizCount) || 8));
      const focus = (body.focusTopic || '').trim();
      const firstBlock = blocks[0];

      const prompt = `You are a Canadian medical school exam writer (Schulich UWO / MCCQE / NBME style).
Write ${count} high-yield clinical vignette / 2nd-order multiple-choice questions strictly grounded in the provided sources below.
${focus ? `FOCUS TOPIC: ${focus}\n` : ''}${
        prioritizeRed && redHighlightsAll.length > 0
          ? 'Prioritize testing concepts marked RED / Discussed in Class!\n'
          : ''
      }
Return ONLY valid JSON array (no markdown fences):
[
  {
    "topic": "Specific concept topic (e.g. Cardiac Action Potential)",
    "objective": "Tested objective",
    "stem": "2-4 sentence realistic clinical vignette or mechanistic question grounded ONLY in the sources.",
    "options": [["A", "..."], ["B", "..."], ["C", "..."], ["D", "..."], ["E", "..."]],
    "answer_keys": ["B"],
    "explanation": "Why the correct answer is right (citing exact source & slide/timestamp).",
    "distractor_notes": {"A": "Why A is wrong", "C": "Why C is wrong", "D": "Why D is wrong", "E": "Why E is wrong"},
    "ref": "Source filename · Slide N or mm:ss",
    "mcc_presentation": "Relevant MCC clinical presentation or mechanism"
  }
]

PROVIDED SOURCES:
${sourcesPayload}`;

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        overrideModel: body.overrideModel,
        input: prompt,
        temperature: 0.25,
      });

      const rawQs = parseGeminiJson<
        Array<{
          topic?: string;
          objective?: string;
          stem?: string;
          options?: Array<[string, string]>;
          answer_keys?: string[];
          explanation?: string;
          distractor_notes?: Record<string, string>;
          ref?: string;
          mcc_presentation?: string;
        }>
      >(aiRes.text);

      if (!Array.isArray(rawQs) || rawQs.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Could not parse generated quiz questions — please retry.' },
          { status: 500 }
        );
      }

      const toInsert = rawQs
        .filter((q) => q.stem && Array.isArray(q.options) && q.options.length >= 2)
        .map((q) => ({
          block_id: firstBlock.blockId || null,
          session_id: firstBlock.sessionId || null,
          source: 'ai_nbme',
          course_name: `${ACTIVE_COURSE_NAME} (${firstBlock.blockName})`,
          week_label: `Week ${firstBlock.weekNumber}`,
          topic: q.topic || firstBlock.sessionTitle,
          objective: q.objective || '',
          stem: String(q.stem || '').trim(),
          options_json: q.options,
          answer_keys: Array.isArray(q.answer_keys) && q.answer_keys.length > 0 ? q.answer_keys : ['A'],
          is_multi_select: Array.isArray(q.answer_keys) && q.answer_keys.length > 1,
          explanation: q.explanation || '',
          distractor_notes: q.distractor_notes || {},
          ref: q.ref || firstBlock.label,
          mcc_presentation: q.mcc_presentation || '',
        }));

      const { data: savedQs, error: insErr } = await sb
        .from('school_questions')
        .insert(toInsert)
        .select('*');

      if (insErr) {
        // Still return questions even if DB insert hits a schema issue
        return NextResponse.json({
          success: true,
          savedToQbank: false,
          questions: toInsert.map((q) => ({ id: crypto.randomUUID(), ...q })),
          warning: insErr.message,
        });
      }

      return NextResponse.json({
        success: true,
        savedToQbank: true,
        questions: (savedQs || []) as SchoolQuestion[],
        count: (savedQs || []).length,
        modelUsed: aiRes.modelUsed,
      });
    }

    // Action 5: Generate Duplicate-Checked Anki Flashcards -> Stage straight into Anki Studio Inbox!
    if (body.action === 'generate_flashcards') {
      const count = Math.min(25, Math.max(4, Number(body.cardCount) || 12));
      const focus = (body.focusTopic || '').trim();
      const firstBlock = blocks[0];
      const deckName = (body.deckName || `PoM1::${firstBlock.blockName}`).trim();

      // Pull existing ACTIVE (non-suspended, non-archived-semester) deck snippets to prevent duplicate Anki cards!
      let existingCardsSummary = '';
      try {
        const { data: existingCards } = await sb
          .from('anki_cards')
          .select('deck_name, front_text')
          .eq('suspended', false)
          .ilike('deck_name', `%${firstBlock.blockName.slice(0, 10)}%`)
          .limit(100);
        const activeCurrentCards = (existingCards || []).filter(
          (c: { deck_name?: string }) => !isArchivedSemesterAnkiDeck(c.deck_name)
        );
        if (activeCurrentCards.length > 0) {
          existingCardsSummary = activeCurrentCards
            .slice(0, 80)
            .map((c: { front_text?: string }) => String(c.front_text || '').replace(/\s+/g, ' ').slice(0, 110))
            .filter(Boolean)
            .join('\n');
        }
      } catch {
        // non-fatal
      }

      const prompt = `You are Kevin Nguyen's Schulich Medicine Anki card architect (AnKing / Cloze-deletion style).
Create up to ${count} atomic, high-yield Cloze (or Basic) flashcards strictly grounded in the provided sources below.
${focus ? `FOCUS TOPIC: ${focus}\n` : ''}${
        prioritizeRed && redHighlightsAll.length > 0
          ? 'PRIORITY #1: Turn EVERY concept marked RED / Discussed in Class into sharp cloze cards tagged "high_yield::discussed_in_class"!\n'
          : ''
      }
${
  existingCardsSummary
    ? `AVOID DUPLICATES — DO NOT recreate cards already covered by these existing deck cards:\n${existingCardsSummary.slice(0, 5000)}\n`
    : ''
}
Return ONLY valid JSON array (no markdown fences):
[
  {
    "modelName": "Cloze",
    "front": "During Phase 0 of the ventricular cardiac action potential, rapid depolarization is driven by {{c1::voltage-gated Na+ channel influx}}.",
    "back": "",
    "extra": "Source: Granton Slides · Slide 6 | Contrast with SA node (Phase 0 = L-type Ca2+).",
    "tags": ["schulich", "${firstBlock.blockName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}", "study_studio"],
    "priority": "red_discussed | high_yield"
  }
]

PROVIDED SOURCES:
${sourcesPayload}`;

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        overrideModel: body.overrideModel,
        input: prompt,
        temperature: 0.2,
      });

      const rawCards = parseGeminiJson<
        Array<{
          modelName?: string;
          front?: string;
          back?: string;
          extra?: string;
          tags?: string[];
          priority?: string;
        }>
      >(aiRes.text);

      const cleanCards = (Array.isArray(rawCards) ? rawCards : [])
        .filter((c) => c.front && c.front.trim().length >= 8)
        .map((c) => ({
          deckName,
          modelName: c.modelName === 'Basic' || !/\{\{c\d+::/.test(c.front || '') ? 'Basic' : 'Cloze',
          front: String(c.front || '').trim(),
          back: String(c.back || '').trim(),
          extra: String(c.extra || '').trim(),
          tags: Array.isArray(c.tags) ? c.tags : ['study_studio'],
        }));

      if (cleanCards.length === 0) {
        return NextResponse.json(
          { success: false, error: 'Could not parse generated flashcards — please retry.' },
          { status: 500 }
        );
      }

      // Stage safely into Anki Studio Approval Inbox (`anki_staged_proposals`)!
      const { data: stagedRow, error: stageErr } = await sb
        .from('anki_staged_proposals')
        .insert({
          proposal_type: 'new_cards',
          deck_name: deckName,
          title: `Study Studio: ${focus || firstBlock.sessionTitle} (${cleanCards.length} cards)`,
          rationale: `Generated strictly from ${blocks.length} selected source(s) in Study Studio${
            redHighlightsAll.length > 0 ? ` (${redHighlightsAll.length} red highlights prioritized)` : ''
          }.`,
          payload: { cards: cleanCards },
          status: 'pending',
        })
        .select('id')
        .maybeSingle();

      return NextResponse.json({
        success: true,
        cards: cleanCards,
        stagedProposalId: stagedRow?.id || null,
        stagedOk: !stageErr,
        deckName,
        modelUsed: aiRes.modelUsed,
        message: stageErr
          ? `Generated ${cleanCards.length} cards (could not stage to Anki Inbox: ${stageErr.message}).`
          : `Staged ${cleanCards.length} flashcards into Anki Studio Approval Inbox (${deckName})!`,
      });
    }

    return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Study Studio error' },
      { status: 500 }
    );
  }
}
