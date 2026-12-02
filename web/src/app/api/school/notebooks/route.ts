import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  isMissingSchoolEngineTableError,
  parseGeminiJson,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import { NotebookStructuredJson, SlideAsset, TranscriptSegment } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, needsMigration: false, notebooks: [] });
    }

    const sp = req.nextUrl.searchParams;
    const sessionId = sp.get('sessionId') || '';
    const blockId = sp.get('blockId') || '';

    if (sessionId) {
      const [nbRes, sessRes, matRes] = await Promise.all([
        sb.from('school_notebooks').select('*').eq('session_id', sessionId).maybeSingle(),
        sb.from('school_sessions').select('*').eq('id', sessionId).maybeSingle(),
        sb
          .from('school_materials')
          .select('*')
          .eq('session_id', sessionId)
          .order('created_at', { ascending: true }),
      ]);

      if (nbRes.error && isMissingSchoolEngineTableError(nbRes.error)) {
        return NextResponse.json({ success: true, needsMigration: true, notebook: null });
      }

      return NextResponse.json({
        success: true,
        needsMigration: false,
        notebook: nbRes.data || null,
        session: sessRes.data || null,
        materials: matRes.data || [],
      });
    }

    let query = sb
      .from('school_notebooks')
      .select('id, session_id, block_id, title, is_completed, mcc_approaches, model_used, md_mirror_path, updated_at')
      .order('updated_at', { ascending: false })
      .limit(120);

    if (blockId) query = query.eq('block_id', blockId);

    const { data, error } = await query;
    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({ success: true, needsMigration: true, notebooks: [] });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, needsMigration: false, notebooks: data || [] });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load notebooks' },
      { status: 500 }
    );
  }
}

function buildPanoptoJumpUrl(baseUrl: string, startSecs?: number): string {
  if (!baseUrl || typeof startSecs !== 'number' || startSecs < 0) return baseUrl || '';
  return `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}start=${Math.floor(startSecs)}`;
}

export function renderNotebookToMarkdown(params: {
  title: string;
  aiJson: NotebookStructuredJson;
  userNotes: string;
  slideAnnotations: Record<string, string>;
  mccApproaches: string[];
}): string {
  const { title, aiJson, userNotes, slideAnnotations, mccApproaches } = params;
  const lines: string[] = [];
  lines.push(`# ${title}`);
  if (aiJson.meta) lines.push(`*${aiJson.meta}*`);
  if (mccApproaches.length > 0) {
    lines.push(`**MCC / Clinical Approaches:** ${mccApproaches.map((t) => `\`${t}\``).join(' · ')}`);
  }
  lines.push('');

  if (aiJson.objectives?.length) {
    lines.push('## Learning Objectives');
    for (const obj of aiJson.objectives) lines.push(`- ${obj}`);
    lines.push('');
  }

  if (aiJson.big_picture) {
    lines.push('## Big Picture');
    lines.push(aiJson.big_picture);
    lines.push('');
  }

  if (aiJson.eli5?.length) {
    lines.push('## Plain-English Breakdown (ELI5)');
    for (const [concept, exp] of aiJson.eli5) {
      lines.push(`- **${concept}:** ${exp}`);
    }
    lines.push('');
  }

  if (aiJson.terms?.length) {
    lines.push('## Terms Primer');
    for (const [term, def] of aiJson.terms) {
      lines.push(`- **${term}:** ${def}`);
    }
    lines.push('');
  }

  if (aiJson.dont_confuse?.length) {
    lines.push("## Don't Confuse");
    for (const item of aiJson.dont_confuse) lines.push(`- ${item}`);
    lines.push('');
  }

  if (aiJson.said_in_lecture?.length) {
    lines.push('## Said Out Loud in Panopto');
    for (const sig of aiJson.said_in_lecture) {
      const badge = sig.isNotTested ? '**[Not Tested]** ' : '';
      const cite = sig.panoptoUrl ? `([${sig.timeStr}](${sig.panoptoUrl}))` : `(${sig.timeStr})`;
      lines.push(`- ${badge}${sig.point} ${cite}`);
    }
    lines.push('');
  }

  if (aiJson.blocks?.length) {
    lines.push('## Detailed Lecture Notes');
    for (const blk of aiJson.blocks) {
      lines.push(`### ${blk.highYield ? '⚡ ' : ''}${blk.heading}${blk.isGapCheck ? ' (Gap Check)' : ''}`);
      for (const row of blk.rows || []) {
        for (const b of row.bullets || []) {
          const slCite = row.slideNumber ? ` *(Slide ${row.slideNumber})*` : '';
          lines.push(`- ${b}${slCite}`);
        }
        const ann = slideAnnotations[row.id] || (row.slideNumber ? slideAnnotations[`slide-${row.slideNumber}`] : '');
        if (ann?.trim()) {
          lines.push(`  > **My Note:** ${ann.trim().replace(/\n/g, '\n  > ')}`);
        }
      }
      const blkAnn = slideAnnotations[blk.id];
      if (blkAnn?.trim()) {
        lines.push(`> **My Section Notes:** ${blkAnn.trim().replace(/\n/g, '\n> ')}`);
      }
      lines.push('');
    }
  }

  if (aiJson.tables?.length) {
    lines.push('## Comparison Tables');
    for (const tbl of aiJson.tables) {
      lines.push(`### ${tbl.title}`);
      if (tbl.cols?.length) {
        lines.push(`| ${tbl.cols.join(' | ')} |`);
        lines.push(`| ${tbl.cols.map(() => '---').join(' | ')} |`);
        for (const r of tbl.rows || []) {
          lines.push(`| ${r.map((c) => String(c || '').replace(/\|/g, '\\|')).join(' | ')} |`);
        }
      }
      if (tbl.note) lines.push(`*Note: ${tbl.note}*`);
      lines.push('');
    }
  }

  if (userNotes?.trim()) {
    lines.push('## My Personal Notes & Clinical Pearls');
    lines.push(userNotes.trim());
    lines.push('');
  }

  return lines.join('\n');
}

export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      action?: 'generate' | 'save';
      session_id?: string;
      block_id?: string | null;
      title?: string;
      raw_source_text?: string;
      raw_transcript_text?: string;
      overrideModel?: string;
      // save fields
      ai_generated_json?: NotebookStructuredJson;
      user_notes_markdown?: string;
      slide_annotations?: Record<string, string>;
      is_completed?: boolean;
      mcc_approaches?: string[];
      md_mirror_path?: string;
      model_used?: string;
    };

    if (!body.session_id) {
      return NextResponse.json({ success: false, error: 'session_id is required.' }, { status: 400 });
    }

    if (body.action === 'generate') {
      const [sessRes, matsRes] = await Promise.all([
        sb.from('school_sessions').select('*').eq('id', body.session_id).maybeSingle(),
        sb.from('school_materials').select('*').eq('session_id', body.session_id),
      ]);

      const session = sessRes.data;
      const materials = matsRes.data || [];
      const title = body.title?.trim() || session?.title || 'Schulich Lecture Notebook';
      const panoptoUrl = session?.panopto_url || '';

      const allSlides: SlideAsset[] = [];
      const allTranscripts: TranscriptSegment[] = [];
      const docTexts: string[] = [];

      for (const m of materials) {
        if (Array.isArray(m.slides_json) && m.slides_json.length > 0) {
          allSlides.push(...(m.slides_json as SlideAsset[]));
        } else if (m.extracted_text && m.file_type !== 'transcript_srt' && m.file_type !== 'transcript_txt') {
          docTexts.push(String(m.extracted_text));
        }
        if (Array.isArray(m.transcript_segments) && m.transcript_segments.length > 0) {
          allTranscripts.push(...(m.transcript_segments as TranscriptSegment[]));
        }
      }

      const slideTextBlock =
        allSlides.length > 0
          ? allSlides
              .slice(0, 90)
              .map(
                (s) =>
                  `=== Slide ${s.slideNumber}${s.highlightScore && s.highlightScore > 50 ? ' [YELLOW HIGHLIGHTED]' : ''} ===\n${s.text}${s.ocrText ? `\n[Diagram/OCR]: ${s.ocrText}` : ''}`
              )
              .join('\n\n')
          : [body.raw_source_text || '', ...docTexts].filter(Boolean).join('\n\n');

      const transcriptBlock =
        allTranscripts.length > 0
          ? allTranscripts.map((t) => `[${t.timeStr}] ${t.text}`).join('\n')
          : body.raw_transcript_text || '';

      if (!slideTextBlock.trim() && !transcriptBlock.trim()) {
        return NextResponse.json(
          {
            success: false,
            error:
              'No lecture slides or transcript text found for this session yet. Ingest a file from OneDrive/Elentra or paste lecture content first.',
          },
          { status: 400 }
        );
      }

      const prompt = `You are a medical education specialist pre-writing comprehensive, editable lecture notes for a Western University (Schulich Medicine) student who watches recorded Panopto modules and annotates their slides.

LECTURE / MODULE TITLE: ${title}
SOURCE RULES:
1. Treat the attached Schulich slides and Panopto transcript as the strict source of truth. Use the lecturer's own thresholds, classifications, and numbers.
2. Mark any clarifying medical context NOT explicitly in the slides/transcript with a † symbol.
3. Extract ALL explicit exam signals from the Panopto transcript into "said_in_lecture" ("know this", "will be tested", "not tested", slide corrections, verbal mnemonics). Mark "not tested" items with "isNotTested": true.
4. Keep every bullet concise, bold the key medical term (**term**), and cite the slide number so the UI can display the matching cropped slide thumbnail beside it.
5. Include discipline-appropriate Comparison Tables whenever 2+ diseases, drugs, pathways, nerves, or tests could be confused.
6. Suggest 1-4 relevant Canadian MCC Presentation / Clinical Approach tags (e.g., "Approach to Fever", "Approach to Bleeding", "Chest Pain") for future clerkship lookup.

SLIDES / MODULE CONTENT:
${slideTextBlock.slice(0, 42000)}

PANOPTO TRANSCRIPT (if available):
${transcriptBlock.slice(0, 24000)}

Return ONLY raw valid JSON matching this exact schema:
{
  "title": "${title}",
  "meta": "Brief metadata summary (slides count, transcript status)",
  "mcc_approaches": ["Approach to ..."],
  "objectives": ["Verbatim learning objectives from slides"],
  "terms": [["Key Term", "1-line plain-English definition"]],
  "dont_confuse": ["**Entity A** (key feature) vs **Entity B** (key feature)"],
  "big_picture": "2-3 sentence synthesis of what this lecture is really about and how the mechanisms connect.",
  "eli5": [["Hardest concept", "1-2 plain-English sentences without losing clinical accuracy"]],
  "said_in_lecture": [
    {"point": "**Key exam signal** or slide correction from lecturer", "timeStr": "14:20", "startSecs": 860, "isNotTested": false}
  ],
  "blocks": [
    {
      "id": "blk-1",
      "heading": "Logical Section Heading in Lecture Order",
      "highYield": true,
      "isGapCheck": false,
      "rows": [
        {
          "id": "row-1-1",
          "bullets": ["**Key concept**: concise testable mechanism/clinical point (Slide 5)"],
          "slideNumber": 5
        }
      ]
    }
  ],
  "tables": [
    {
      "afterBlockIndex": 0,
      "title": "Compare: Entity A vs Entity B",
      "cols": ["Entity", "Mechanism", "Key Findings", "Treatment"],
      "rows": [["...", "...", "...", "..."]],
      "highlightRows": [0],
      "note": "High-yield discriminator"
    }
  ],
  "mermaid_maps": [
    {
      "title": "Pathogenesis / Diagnostic Flow",
      "why": "What clinical question this diagram answers",
      "mermaid": "flowchart TD\\n  A[\\"Trigger\\"] --> B[\\"Mechanism\\"]",
      "notes": ["Key takeaway"]
    }
  ],
  "objectives_map": [["Objective text", "Section heading where covered", "-"]],
  "mnemonics": [["Mnemonic", "What it encodes"]],
  "disagreements": ["Any slide vs transcript contradiction and resolution"],
  "unverified": ["Any unclear or image-only point to confirm while watching"]
}`;

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        overrideModel: body.overrideModel,
        input: prompt,
        temperature: 0.2,
        jsonMode: true,
      });

      const parsed = parseGeminiJson<NotebookStructuredJson & { mcc_approaches?: string[] }>(aiRes.text);
      const slideByNum = new Map<number, SlideAsset>();
      for (const s of allSlides) slideByNum.set(s.slideNumber, s);

      // Hydrate slide thumbnails & clickable Panopto timestamp jump URLs
      if (Array.isArray(parsed.blocks)) {
        parsed.blocks = parsed.blocks.map((blk, bIdx) => ({
          ...blk,
          id: blk.id || `blk-${bIdx + 1}`,
          rows: (blk.rows || []).map((row, rIdx) => {
            const matchedSlide = row.slideNumber ? slideByNum.get(Number(row.slideNumber)) : undefined;
            return {
              ...row,
              id: row.id || `row-${bIdx + 1}-${rIdx + 1}`,
              slideImageUrl: matchedSlide?.imageUrl || row.slideImageUrl,
              slideCaption: matchedSlide?.caption || (row.slideNumber ? `Slide ${row.slideNumber}` : undefined),
            };
          }),
        }));
      }

      if (Array.isArray(parsed.said_in_lecture)) {
        parsed.said_in_lecture = parsed.said_in_lecture.map((sig) => ({
          ...sig,
          panoptoUrl: buildPanoptoJumpUrl(panoptoUrl, sig.startSecs),
        }));
      }

      const mccTags = Array.isArray(parsed.mcc_approaches)
        ? parsed.mcc_approaches.map(String).filter(Boolean)
        : [];

      const { data: existingNb } = await sb
        .from('school_notebooks')
        .select('user_notes_markdown, slide_annotations, is_completed')
        .eq('session_id', body.session_id)
        .maybeSingle();

      const { data: savedNb, error: saveErr } = await sb
        .from('school_notebooks')
        .upsert(
          {
            session_id: body.session_id,
            block_id: body.block_id ?? session?.block_id ?? null,
            title,
            ai_generated_json: parsed,
            user_notes_markdown: existingNb?.user_notes_markdown || '',
            slide_annotations: existingNb?.slide_annotations || {},
            model_used: aiRes.modelUsed,
            is_completed: existingNb?.is_completed || false,
            mcc_approaches: mccTags,
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'session_id' }
        )
        .select('*')
        .single();

      if (saveErr) {
        return NextResponse.json({ success: false, error: saveErr.message }, { status: 500 });
      }

      // Mark session notes_ready + save objectives & MCC tags
      await sb
        .from('school_sessions')
        .update({
          objectives: parsed.objectives || session?.objectives || [],
          mcc_presentations: mccTags.length > 0 ? mccTags : session?.mcc_presentations || [],
          status_flags: {
            ...(session?.status_flags || {}),
            notes_ready: true,
          },
          updated_at: new Date().toISOString(),
        })
        .eq('id', body.session_id);

      // Index pre-written notebook into Clerkship Knowledge Vault
      const mdPreview = renderNotebookToMarkdown({
        title,
        aiJson: parsed,
        userNotes: existingNb?.user_notes_markdown || '',
        slideAnnotations: (existingNb?.slide_annotations as Record<string, string>) || {},
        mccApproaches: mccTags,
      });
      await sb
        .from('school_knowledge_chunks')
        .delete()
        .eq('source_id', savedNb.id)
        .eq('source_type', 'notebook');

      const embedding = await embedMultimodalContent({ text: mdPreview.slice(0, 10000) });
      await sb.from('school_knowledge_chunks').insert({
        block_id: savedNb.block_id,
        session_id: body.session_id,
        source_type: 'notebook',
        source_id: savedNb.id,
        title,
        subtitle: mccTags.length > 0 ? mccTags.join(' · ') : 'Pre-Written Lecture Notebook',
        content: mdPreview.slice(0, 12000),
        panopto_url: panoptoUrl,
        mcc_tags: mccTags,
        is_completed_source: Boolean(savedNb.is_completed),
        ...(embedding ? { embedding } : {}),
      });

      return NextResponse.json({
        success: true,
        notebook: savedNb,
        markdown: mdPreview,
        modelUsed: aiRes.modelUsed,
      });
    }

    // action === 'save' (user edits personal notes, inline slide annotations, or completion status)
    const { data: existing } = await sb
      .from('school_notebooks')
      .select('*')
      .eq('session_id', body.session_id)
      .maybeSingle();

    const nextTitle = body.title?.trim() || existing?.title || 'Lecture Notebook';
    const nextAiJson = body.ai_generated_json ?? existing?.ai_generated_json ?? {};
    const nextUserNotes = body.user_notes_markdown ?? existing?.user_notes_markdown ?? '';
    const nextSlideAnns = body.slide_annotations ?? existing?.slide_annotations ?? {};
    const nextCompleted =
      typeof body.is_completed === 'boolean' ? body.is_completed : Boolean(existing?.is_completed);
    const nextMcc = body.mcc_approaches ?? existing?.mcc_approaches ?? [];

    const { data: updatedNb, error: upErr } = await sb
      .from('school_notebooks')
      .upsert(
        {
          session_id: body.session_id,
          block_id: body.block_id ?? existing?.block_id ?? null,
          title: nextTitle,
          ai_generated_json: nextAiJson,
          user_notes_markdown: nextUserNotes,
          slide_annotations: nextSlideAnns,
          is_completed: nextCompleted,
          mcc_approaches: nextMcc,
          model_used: body.model_used ?? existing?.model_used ?? '',
          md_mirror_path: body.md_mirror_path ?? existing?.md_mirror_path ?? '',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'session_id' }
      )
      .select('*')
      .single();

    if (upErr) {
      return NextResponse.json({ success: false, error: upErr.message }, { status: 500 });
    }

    // Update completion flag across session & all its Clerkship Vault chunks!
    const { data: sess } = await sb
      .from('school_sessions')
      .select('status_flags, panopto_url')
      .eq('id', body.session_id)
      .maybeSingle();

    const hasAiNotes =
      Boolean(body.ai_generated_json) ||
      Boolean(nextAiJson && typeof nextAiJson === 'object' && Object.keys(nextAiJson).length > 0);

    await sb
      .from('school_sessions')
      .update({
        status_flags: {
          ...(sess?.status_flags || {}),
          ...(hasAiNotes ? { notes_ready: true } : {}),
          completed: nextCompleted,
        },
        mcc_presentations: nextMcc,
        updated_at: new Date().toISOString(),
      })
      .eq('id', body.session_id);

    await sb
      .from('school_knowledge_chunks')
      .update({ is_completed_source: nextCompleted, mcc_tags: nextMcc })
      .eq('session_id', body.session_id);

    const markdown = renderNotebookToMarkdown({
      title: nextTitle,
      aiJson: nextAiJson as NotebookStructuredJson,
      userNotes: nextUserNotes,
      slideAnnotations: nextSlideAnns as Record<string, string>,
      mccApproaches: nextMcc,
    });

    // If AI structured notes were supplied directly (e.g. from Antigravity Frontier MCP), re-index the notebook chunk too
    if (body.ai_generated_json) {
      await sb
        .from('school_knowledge_chunks')
        .delete()
        .eq('source_id', updatedNb.id)
        .eq('source_type', 'notebook');

      const nbEmb = await embedMultimodalContent({
        text: `${nextTitle}\n${nextMcc.join(', ')}\n${markdown.slice(0, 10000)}`,
      });
      await sb.from('school_knowledge_chunks').insert({
        block_id: updatedNb.block_id,
        session_id: body.session_id,
        source_type: 'notebook',
        source_id: updatedNb.id,
        title: nextTitle,
        subtitle: nextMcc.length > 0 ? nextMcc.join(' · ') : 'Structured Lecture Notes',
        content: markdown.slice(0, 14000),
        panopto_url: sess?.panopto_url || '',
        mcc_tags: nextMcc,
        is_completed_source: nextCompleted,
        ...(nbEmb ? { embedding: nbEmb } : {}),
      });
    }

    // Re-index personal annotations into Clerkship Vault so every typed pearl is instantly searchable!
    const combinedPersonal = [
      nextUserNotes,
      ...Object.entries(nextSlideAnns as Record<string, string>)
        .filter(([, v]) => String(v || '').trim())
        .map(([k, v]) => `[${k}] ${v}`),
    ]
      .filter(Boolean)
      .join('\n\n');

    await sb
      .from('school_knowledge_chunks')
      .delete()
      .eq('source_id', updatedNb.id)
      .eq('source_type', 'user_note');

    if (combinedPersonal.trim()) {
      const emb = await embedMultimodalContent({ text: `${nextTitle} Personal Notes\n${combinedPersonal}` });
      await sb.from('school_knowledge_chunks').insert({
        block_id: updatedNb.block_id,
        session_id: body.session_id,
        source_type: 'user_note',
        source_id: updatedNb.id,
        title: `${nextTitle} (My Notes)`,
        subtitle: nextMcc.length > 0 ? nextMcc.join(' · ') : 'Personal Annotations',
        content: combinedPersonal.slice(0, 12000),
        panopto_url: sess?.panopto_url || '',
        mcc_tags: nextMcc,
        is_completed_source: nextCompleted,
        ...(emb ? { embedding: emb } : {}),
      });
    }

    return NextResponse.json({
      success: true,
      notebook: updatedNb,
      markdown,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Notebook operation failed' },
      { status: 500 }
    );
  }
}
