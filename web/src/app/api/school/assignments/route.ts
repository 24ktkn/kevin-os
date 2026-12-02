import { NextRequest, NextResponse } from 'next/server';
import { Document, HeadingLevel, Packer, Paragraph, TextRun, ExternalHyperlink } from 'docx';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  isMissingSchoolEngineTableError,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import { AssignmentCitation, SchoolAssignment } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, needsMigration: false, assignments: [] });
    }

    const sp = req.nextUrl.searchParams;
    const type = sp.get('type') || '';
    const blockId = sp.get('blockId') || '';

    let query = sb
      .from('school_assignments')
      .select('*')
      .order('updated_at', { ascending: false })
      .limit(100);

    if (type && type !== 'all') query = query.eq('assignment_type', type);
    if (blockId) query = query.eq('block_id', blockId);

    const { data, error } = await query;
    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({ success: true, needsMigration: true, assignments: [] });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, needsMigration: false, assignments: data || [] });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load assignments' },
      { status: 500 }
    );
  }
}

/**
 * Converts Kevin's structured Markdown (headings, bullets, **bold terms**, [links](url))
 * into a crisp, ready-to-submit Microsoft Word .docx binary buffer.
 */
async function buildDocxBufferFromMarkdown(title: string, markdown: string): Promise<Buffer> {
  const children: Paragraph[] = [
    new Paragraph({
      text: title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 200 },
    }),
  ];

  const parseInlineRuns = (line: string): Array<TextRun | ExternalHyperlink> => {
    const runs: Array<TextRun | ExternalHyperlink> = [];
    // Tokenize markdown links [label](url) and **bold** spans
    const tokenRegex = /(\[[^\]]+\]\(https?:\/\/[^)]+\)|\*\*[^*]+\*\*)/g;
    let lastIdx = 0;
    let match: RegExpExecArray | null;

    while ((match = tokenRegex.exec(line)) !== null) {
      if (match.index > lastIdx) {
        runs.push(new TextRun({ text: line.slice(lastIdx, match.index), size: 22 }));
      }
      const token = match[0];
      if (token.startsWith('[')) {
        const lm = token.match(/^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/);
        if (lm) {
          runs.push(
            new ExternalHyperlink({
              link: lm[2],
              children: [
                new TextRun({
                  text: lm[1],
                  style: 'Hyperlink',
                  color: '0B63CE',
                  underline: {},
                  size: 22,
                }),
              ],
            })
          );
        }
      } else if (token.startsWith('**')) {
        runs.push(new TextRun({ text: token.slice(2, -2), bold: true, size: 22 }));
      }
      lastIdx = match.index + token.length;
    }

    if (lastIdx < line.length) {
      runs.push(new TextRun({ text: line.slice(lastIdx), size: 22 }));
    }
    return runs.length > 0 ? runs : [new TextRun({ text: line, size: 22 })];
  };

  for (const rawLine of markdown.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      children.push(new Paragraph({ text: '', spacing: { after: 80 } }));
      continue;
    }

    if (line.startsWith('### ')) {
      children.push(
        new Paragraph({
          text: line.slice(4).replace(/\*\*/g, ''),
          heading: HeadingLevel.HEADING_3,
          spacing: { before: 160, after: 80 },
        })
      );
    } else if (line.startsWith('## ')) {
      children.push(
        new Paragraph({
          text: line.slice(3).replace(/\*\*/g, ''),
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 220, after: 100 },
        })
      );
    } else if (line.startsWith('# ')) {
      children.push(
        new Paragraph({
          text: line.slice(2).replace(/\*\*/g, ''),
          heading: HeadingLevel.HEADING_1,
          spacing: { before: 240, after: 120 },
        })
      );
    } else if (/^\s*[-*•]\s+/.test(line)) {
      const indentSpaces = line.match(/^(\s*)/)?.[1]?.length || 0;
      const level = Math.min(2, Math.floor(indentSpaces / 2));
      const cleanBullet = line.replace(/^\s*[-*•]\s+/, '');
      children.push(
        new Paragraph({
          bullet: { level },
          children: parseInlineRuns(cleanBullet),
          spacing: { after: 60 },
        })
      );
    } else {
      children.push(
        new Paragraph({
          children: parseInlineRuns(line),
          spacing: { after: 100 },
        })
      );
    }
  }

  const doc = new Document({
    sections: [{ children }],
  });
  return Packer.toBuffer(doc);
}

function extractInlineUrls(markdown: string): AssignmentCitation[] {
  const cites: AssignmentCitation[] = [];
  const seen = new Set<string>();
  const regex = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(markdown)) !== null) {
    if (!seen.has(m[2])) {
      seen.add(m[2]);
      cites.push({ label: m[1], url: m[2], type: 'web' });
    }
  }
  return cites;
}

export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      action?: 'draft' | 'save' | 'export_docx' | 'create';
      id?: string;
      session_id?: string | null;
      block_id?: string | null;
      title?: string;
      assignment_type?: SchoolAssignment['assignment_type'];
      due_date?: string | null;
      source_material_id?: string | null;
      prompt_text?: string;
      draft_markdown?: string;
      user_edited_markdown?: string;
      citations?: AssignmentCitation[];
      model_used?: string;
      status?: SchoolAssignment['status'];
      md_mirror_path?: string;
      overrideModel?: string;
    };

    if (body.action === 'export_docx') {
      const title = body.title?.trim() || 'Schulich Assignment Prep';
      let md = body.user_edited_markdown || '';
      if (!md && body.id) {
        const { data: row } = await sb
          .from('school_assignments')
          .select('title, user_edited_markdown, draft_markdown')
          .eq('id', body.id)
          .maybeSingle();
        if (row) md = row.user_edited_markdown || row.draft_markdown || '';
      }
      const buffer = await buildDocxBufferFromMarkdown(title, md);
      const safeFile = title.replace(/[^a-zA-Z0-9._ -]/g, '').trim() || 'assignment';
      return new NextResponse(new Uint8Array(buffer), {
        status: 200,
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          'Content-Disposition': `attachment; filename="${safeFile}.docx"`,
        },
      });
    }

    if (body.action === 'draft') {
      const title = body.title?.trim() || 'DSSG / ISGL Study Prep';
      const assignmentType = body.assignment_type || 'dssg';

      // Fetch style exemplars & relevant recent Schulich lecture materials
      const [profileRes, sourceMatRes, relatedSlidesRes] = await Promise.all([
        sb
          .from('school_study_profile')
          .select('dssg_style_exemplar, isgl_style_exemplar')
          .eq('id', 'default')
          .maybeSingle(),
        body.source_material_id
          ? sb.from('school_materials').select('extracted_text, file_name').eq('id', body.source_material_id).maybeSingle()
          : Promise.resolve({ data: null }),
        body.block_id
          ? sb
              .from('school_materials')
              .select('file_name, extracted_text')
              .eq('block_id', body.block_id)
              .in('file_type', ['slides_pdf', 'pptx'])
              .order('updated_at', { ascending: false })
              .limit(4)
          : Promise.resolve({ data: [] }),
      ]);

      const promptText = (body.prompt_text || sourceMatRes.data?.extracted_text || '').trim();
      if (!promptText) {
        return NextResponse.json(
          { success: false, error: 'Paste the DSSG/ISGL case questions or attach a source material first.' },
          { status: 400 }
        );
      }

      const exemplar =
        assignmentType === 'isgl'
          ? profileRes.data?.isgl_style_exemplar || ''
          : profileRes.data?.dssg_style_exemplar || '';

      const relatedSlideContext = (relatedSlidesRes.data || [])
        .map((m) => `### Lecture Slide File: ${m.file_name}\n${String(m.extracted_text || '').slice(0, 4500)}`)
        .join('\n\n');

      const prompt = `You are a clinical medical education assistant preparing thorough, exam-ready ${assignmentType.toUpperCase()} study prep notes for a Western University (Schulich Medicine) student.

ASSIGNMENT TITLE: ${title}
TYPE: ${assignmentType.toUpperCase()}

STRICT FORMATTING REQUIREMENTS (KEVIN'S EXACT STYLE):
1. Organize cleanly with clear Markdown **Headings** (\`##\`, \`###\`) matching each case prompt, learning objective, or question in order.
2. Answer in crisp, high-yield **bulleted form** (with sub-bullets for mechanisms, differentials, workup, and management).
3. **Bold all key medical terms**, diagnoses, lab thresholds, drug classes, red flags, and pathophysiologic mechanisms.
4. Provide **source citations & clickable links** for answers:
   - Cite relevant Schulich lecture slides first when supported (e.g., *[Lecture Slide: FileName]*).
   - Include authoritative Canadian/medical clinical references as Markdown links \`[Source Name](https://...)\` (e.g. StatPearls NCBI Bookshelf, Canadian Task Force / CPS / CMAJ / Hypertension Canada / MCC Objectives) — ONLY include real, canonical URLs you are confident exist (never fabricate broken links).
5. Include a concise **"Key Takeaways & Red Flags"** summary box at the end for rapid small-group recall.
${exemplar ? `\nKEVIN'S PREVIOUS FORMATTING EXEMPLAR (MATCH THIS STYLE CLOSELY):\n${exemplar.slice(0, 4000)}\n` : ''}
ASSIGNMENT / CASE PROMPT:
${promptText.slice(0, 26000)}

${relatedSlideContext ? `RELATED SCHULICH LECTURE SLIDES CONTEXT:\n${relatedSlideContext.slice(0, 16000)}` : ''}

Return clean Markdown ready to edit, copy to OneNote, or export to Word (.docx).`;

      const aiRes = await runGeminiInteraction({
        tier: 'heavy',
        overrideModel: body.overrideModel,
        input: prompt,
        enableGoogleSearch: true,
        temperature: 0.2,
      });

      const mergedCitations: AssignmentCitation[] = [
        ...aiRes.groundedSources.map((s) => ({ label: s.title, url: s.url, type: 'web' as const })),
        ...extractInlineUrls(aiRes.text),
      ];
      // Deduplicate citations by URL
      const uniqueCites: AssignmentCitation[] = [];
      const seenUrls = new Set<string>();
      for (const c of mergedCitations) {
        const key = c.url || c.label;
        if (!seenUrls.has(key)) {
          seenUrls.add(key);
          uniqueCites.push(c);
        }
      }

      const rowPayload = {
        ...(body.id ? { id: body.id } : {}),
        session_id: body.session_id || null,
        block_id: body.block_id || null,
        title,
        assignment_type: assignmentType,
        due_date: body.due_date || null,
        source_material_id: body.source_material_id || null,
        prompt_text: promptText,
        draft_markdown: aiRes.text,
        user_edited_markdown: aiRes.text,
        citations_json: uniqueCites,
        status: 'drafted' as const,
        model_used: aiRes.modelUsed,
        updated_at: new Date().toISOString(),
      };

      const { data: saved, error: sErr } = await sb
        .from('school_assignments')
        .upsert(rowPayload, { onConflict: 'id' })
        .select('*')
        .single();

      if (sErr) {
        return NextResponse.json({ success: false, error: sErr.message }, { status: 500 });
      }

      // Index into Clerkship Knowledge Vault
      await sb
        .from('school_knowledge_chunks')
        .delete()
        .eq('source_id', saved.id)
        .eq('source_type', 'assignment');
      const emb = await embedMultimodalContent({ text: `${title}\n${aiRes.text.slice(0, 10000)}` });
      await sb.from('school_knowledge_chunks').insert({
        block_id: saved.block_id,
        session_id: saved.session_id,
        source_type: 'assignment',
        source_id: saved.id,
        title,
        subtitle: `${assignmentType.toUpperCase()} Study Prep`,
        content: aiRes.text.slice(0, 12000),
        is_completed_source: false,
        ...(emb ? { embedding: emb } : {}),
      });

      return NextResponse.json({
        success: true,
        assignment: saved,
        modelUsed: aiRes.modelUsed,
      });
    }

    // action === 'save' | 'create'
    if (!body.id && !body.title?.trim()) {
      return NextResponse.json({ success: false, error: 'Title or assignment id required.' }, { status: 400 });
    }

    const patch: Record<string, unknown> = {
      ...(body.id ? { id: body.id } : {}),
      ...(body.title ? { title: body.title.trim() } : {}),
      ...(body.assignment_type ? { assignment_type: body.assignment_type } : {}),
      ...(body.due_date !== undefined ? { due_date: body.due_date } : {}),
      ...(body.prompt_text !== undefined ? { prompt_text: body.prompt_text } : {}),
      ...(body.draft_markdown !== undefined ? { draft_markdown: body.draft_markdown } : {}),
      ...(body.user_edited_markdown !== undefined ? { user_edited_markdown: body.user_edited_markdown } : {}),
      ...(body.citations !== undefined
        ? { citations: body.citations }
        : body.draft_markdown || body.user_edited_markdown
        ? { citations: extractInlineUrls(body.user_edited_markdown || body.draft_markdown || '') }
        : {}),
      ...(body.model_used !== undefined ? { model_used: body.model_used } : {}),
      ...(body.status ? { status: body.status } : {}),
      ...(body.md_mirror_path !== undefined ? { md_mirror_path: body.md_mirror_path } : {}),
      ...(body.session_id !== undefined ? { session_id: body.session_id } : {}),
      ...(body.block_id !== undefined ? { block_id: body.block_id } : {}),
      updated_at: new Date().toISOString(),
    };

    const { data: saved, error: saveErr } = await sb
      .from('school_assignments')
      .upsert(patch, { onConflict: 'id' })
      .select('*')
      .single();

    if (saveErr) {
      return NextResponse.json({ success: false, error: saveErr.message }, { status: 500 });
    }

    // Keep Clerkship Knowledge Vault in sync when reviewed/edited
    if (saved && (saved.user_edited_markdown || saved.draft_markdown)) {
      const content = saved.user_edited_markdown || saved.draft_markdown;
      const isComplete = saved.status === 'reviewed' || saved.status === 'submitted';
      await sb
        .from('school_knowledge_chunks')
        .delete()
        .eq('source_id', saved.id)
        .eq('source_type', 'assignment');
      const emb = await embedMultimodalContent({ text: `${saved.title}\n${content.slice(0, 10000)}` });
      await sb.from('school_knowledge_chunks').insert({
        block_id: saved.block_id,
        session_id: saved.session_id,
        source_type: 'assignment',
        source_id: saved.id,
        title: saved.title,
        subtitle: `${String(saved.assignment_type || 'dssg').toUpperCase()} · ${saved.status}`,
        content: content.slice(0, 12000),
        is_completed_source: isComplete,
        ...(emb ? { embedding: emb } : {}),
      });
    }

    return NextResponse.json({ success: true, assignment: saved });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Assignment action failed' },
      { status: 500 }
    );
  }
}
