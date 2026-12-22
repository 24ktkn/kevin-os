import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  isMissingSchoolEngineTableError,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import { SchoolMaterialType, SlideAsset, TranscriptSegment } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GET /api/school/materials
 * Lists ingested slides, transcripts, DSSG/ISGL guides, readings, and practice Q files.
 */
export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, needsMigration: false, materials: [] });
    }

    const sp = req.nextUrl.searchParams;
    const sessionId = sp.get('sessionId') || '';
    const blockId = sp.get('blockId') || '';
    const fileType = sp.get('fileType') || '';
    const limit = Math.min(200, Math.max(1, parseInt(sp.get('limit') || '100', 10) || 100));

    let query = sb
      .from('school_materials')
      .select(
        'id, session_id, block_id, file_name, original_file_name, file_type, category, sha256_hash, local_path, gdrive_file_id, storage_prefix, page_count, slides_json, transcript_segments, processed_at, created_at, updated_at'
      )
      .order('updated_at', { ascending: false })
      .limit(limit);

    if (sessionId) query = query.eq('session_id', sessionId);
    if (blockId) query = query.eq('block_id', blockId);
    if (fileType && fileType !== 'all') query = query.eq('file_type', fileType);

    const { data, error } = await query;
    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({ success: true, needsMigration: true, materials: [] });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, needsMigration: false, materials: data || [] });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to list materials' },
      { status: 500 }
    );
  }
}

async function uploadSlideJpegToStorage(
  sb: NonNullable<typeof supabaseAdmin>,
  storagePath: string,
  base64Jpeg: string
): Promise<string> {
  try {
    const cleanB64 = base64Jpeg.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(cleanB64, 'base64');
    const { error } = await sb.storage.from('school-slides').upload(storagePath, buffer, {
      contentType: 'image/jpeg',
      upsert: true,
    });
    if (error) return '';
    const { data } = sb.storage.from('school-slides').getPublicUrl(storagePath);
    return data?.publicUrl || '';
  } catch {
    return '';
  }
}

function parseTimestampToSecs(ts: string): number | null {
  const parts = ts.trim().split(':').map((p) => parseInt(p, 10));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

function parseSrtToSegments(rawSrt: string): TranscriptSegment[] {
  const normalized = rawSrt.replace(/\r\n/g, '\n').trim();
  const rawCues: Array<{ startSecs: number; text: string }> = [];

  if (normalized.includes('-->')) {
    // Format 1: Standard SRT / VTT
    const blocks = normalized.split(/\n\s*\n/);
    for (const blk of blocks) {
      const lines = blk.split('\n').map((l) => l.trim()).filter(Boolean);
      const timeLineIdx = lines.findIndex((l) => l.includes('-->'));
      if (timeLineIdx === -1) continue;
      const m = lines[timeLineIdx].match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
      if (!m) continue;
      const startSecs = parseTimestampToSecs(m[1]);
      if (startSecs === null) continue;
      const text = lines
        .slice(timeLineIdx + 1)
        .join(' ')
        .replace(/<[^>]+>/g, '')
        .replace(/\s+/g, ' ')
        .trim();
      if (text) rawCues.push({ startSecs, text });
    }
  } else {
    // Format 2 & 3: Raw copy-pasted Panopto Captions with timestamps!
    // Supports:
    //   "0:04\nWelcome everyone..."
    //   "Welcome everyone...\n0:04"
    //   "0:04 Welcome everyone..."
    //   "[01:15] Welcome everyone..."
    const lines = normalized.split('\n').map((l) => l.trim()).filter(Boolean);
    const tsOnlyRe = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?$/;
    const tsLeadRe = /^\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?\s+(.+)$/;
    const tsTrailRe = /^(.+?)\s+\[?(\d{1,2}:\d{2}(?::\d{2})?)\]?$/;

    let pendingSecs: number | null = null;
    let pendingTextLines: string[] = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const lead = line.match(tsLeadRe);
      if (lead) {
        const secs = parseTimestampToSecs(lead[1]);
        if (secs !== null) {
          rawCues.push({ startSecs: secs, text: lead[2].trim() });
          pendingSecs = null;
          pendingTextLines = [];
          continue;
        }
      }

      const only = line.match(tsOnlyRe);
      if (only) {
        const secs = parseTimestampToSecs(only[1]);
        if (secs !== null) {
          // Panopto sometimes places timestamp AFTER the caption text, or BEFORE it
          if (pendingTextLines.length > 0 && pendingSecs === null) {
            rawCues.push({ startSecs: secs, text: pendingTextLines.join(' ').trim() });
            pendingTextLines = [];
          } else {
            if (pendingSecs !== null && pendingTextLines.length > 0) {
              rawCues.push({ startSecs: pendingSecs, text: pendingTextLines.join(' ').trim() });
              pendingTextLines = [];
            }
            pendingSecs = secs;
          }
          continue;
        }
      }

      const trail = line.match(tsTrailRe);
      if (trail && trail[1].length >= 4) {
        const secs = parseTimestampToSecs(trail[2]);
        if (secs !== null) {
          rawCues.push({ startSecs: secs, text: trail[1].trim() });
          pendingSecs = null;
          pendingTextLines = [];
          continue;
        }
      }

      pendingTextLines.push(line);
      if (pendingSecs !== null) {
        rawCues.push({ startSecs: pendingSecs, text: pendingTextLines.join(' ').trim() });
        pendingSecs = null;
        pendingTextLines = [];
      }
    }
    if (pendingTextLines.length > 0) {
      rawCues.push({ startSecs: pendingSecs ?? 0, text: pendingTextLines.join(' ').trim() });
    }
  }

  // Group into ~55-second readable paragraphs with [mm:ss] timestamps
  const segments: TranscriptSegment[] = [];
  let bucketStart = -1;
  let bucketTexts: string[] = [];

  const flush = () => {
    if (bucketStart < 0 || bucketTexts.length === 0) return;
    const mm = String(Math.floor(bucketStart / 60)).padStart(2, '0');
    const ss = String(bucketStart % 60).padStart(2, '0');
    segments.push({
      timeStr: `${mm}:${ss}`,
      startSecs: bucketStart,
      text: bucketTexts.join(' ').trim(),
    });
    bucketTexts = [];
  };

  for (const cue of rawCues) {
    if (bucketStart < 0) {
      bucketStart = cue.startSecs;
    } else if (cue.startSecs - bucketStart >= 55) {
      flush();
      bucketStart = cue.startSecs;
    }
    bucketTexts.push(cue.text);
  }
  flush();
  return segments;
}

/**
 * POST /api/school/materials
 * Ingests a slide deck, document, or Panopto transcript (from Electron Desktop App or Web upload),
 * uploads compressed slide JPEGs to Supabase Storage, optionally runs Gemini Vision OCR on
 * diagram-heavy slides, and indexes multimodal chunks into `school_knowledge_chunks`.
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      session_id?: string | null;
      block_id?: string | null;
      session_title?: string;
      file_name?: string;
      original_file_name?: string;
      file_type?: SchoolMaterialType;
      category?: string;
      sha256_hash?: string;
      local_path?: string;
      gdrive_file_id?: string;
      extracted_text?: string;
      raw_srt?: string;
      panopto_url?: string;
      panopto_delivery_id?: string;
      slides?: Array<{
        slideNumber: number;
        text?: string;
        imageBase64?: string;
        imageUrl?: string;
        highlightScore?: number;
        isDiagram?: boolean;
        caption?: string;
      }>;
      runVisionOcrOnDiagrams?: boolean;
      indexToVault?: boolean;
    };

    const fileName = (body.file_name || body.original_file_name || '').trim();
    if (!fileName) {
      return NextResponse.json({ success: false, error: 'file_name is required.' }, { status: 400 });
    }

    const rawSha256 =
      body.sha256_hash ||
      crypto
        .createHash('sha256')
        .update(`${fileName}|${body.local_path || ''}|${(body.extracted_text || body.raw_srt || '').slice(0, 4000)}`)
        .digest('hex');

    // Resolve block_id (active block fallback)
    let blockId = body.block_id || null;
    if (!blockId) {
      const { data: activeBlock } = await sb
        .from('school_blocks')
        .select('id')
        .eq('is_active', true)
        .limit(1)
        .maybeSingle();
      blockId = activeBlock?.id || null;
    }

    // Protect existing session linkage AND prevent cross-session sha256 collisions:
    //  1) If background watcher sends no session_id, preserve existingMat.session_id.
    //  2) If a DIFFERENT session explicitly attaches a file with the same raw hash, scope the hash per-session
    //     so attaching to Session B NEVER steals the row off Session A!
    let sha256 = rawSha256;
    let sessionId = body.session_id || null;
    const { data: existingMat } = await sb
      .from('school_materials')
      .select('id, session_id')
      .eq('sha256_hash', rawSha256)
      .maybeSingle();

    if (!sessionId && existingMat?.session_id) {
      sessionId = existingMat.session_id;
    } else if (sessionId && existingMat?.session_id && existingMat.session_id !== sessionId) {
      sha256 = crypto.createHash('sha256').update(`${rawSha256}:${sessionId}`).digest('hex');
    }

    // Resolve or auto-create session_id if session_title provided
    if (!sessionId && body.session_title?.trim()) {
      const cleanTitle = body.session_title.trim();
      const { data: existingSession } = await sb
        .from('school_sessions')
        .select('id')
        .ilike('title', `%${cleanTitle.slice(0, 48)}%`)
        .limit(1)
        .maybeSingle();

      if (existingSession?.id) {
        sessionId = existingSession.id;
      } else {
        const { data: createdSession } = await sb
          .from('school_sessions')
          .insert({
            block_id: blockId,
            title: cleanTitle,
            category: body.category || 'lecture',
            panopto_url: body.panopto_url || '',
            panopto_delivery_id: body.panopto_delivery_id || '',
            status_flags: {
              pulled: true,
              captions_ready: Boolean(body.raw_srt),
              captions_pending: false,
              notes_ready: false,
              assignment_drafted: false,
              anki_audited: false,
              oc_ready: false,
              completed: false,
            },
          })
          .select('id')
          .single();
        sessionId = createdSession?.id || null;
      }
    }

    // Process slides: upload JPEGs + optional Vision OCR on low-text/diagram slides
    const safePrefix = `${blockId || 'general'}/${sha256.slice(0, 12)}`;
    const processedSlides: SlideAsset[] = [];
    const inputSlides = Array.isArray(body.slides) ? body.slides : [];

    for (let i = 0; i < inputSlides.length; i += 1) {
      const sl = inputSlides[i];
      const slideNum = sl.slideNumber || i + 1;
      let imageUrl = sl.imageUrl || '';
      if (!imageUrl && sl.imageBase64) {
        imageUrl = await uploadSlideJpegToStorage(
          sb,
          `${safePrefix}/slide-${String(slideNum).padStart(3, '0')}.jpg`,
          sl.imageBase64
        );
      }

      let ocrText = '';
      const rawText = (sl.text || '').trim();
      const needsVisionOcr =
        Boolean(body.runVisionOcrOnDiagrams) &&
        Boolean(sl.imageBase64 || imageUrl) &&
        (sl.isDiagram || rawText.length < 120) &&
        i < 12; // Guard per-request latency

      if (needsVisionOcr) {
        try {
          let cleanB64 = sl.imageBase64
            ? sl.imageBase64.replace(/^data:[^;]+;base64,/, '')
            : '';
          if (!cleanB64 && imageUrl) {
            const imgRes = await fetch(imageUrl);
            if (imgRes.ok) {
              cleanB64 = Buffer.from(await imgRes.arrayBuffer()).toString('base64');
            }
          }
          if (cleanB64) {
            const ocrRes = await runGeminiInteraction({
              tier: 'ocr',
              input: [
                {
                  type: 'text',
                  text: 'Extract all medical labels, table values, arrows, diagram annotations, highlighted text, and clinical findings from this lecture slide concisely as plain text.',
                },
                {
                  type: 'image',
                  data: cleanB64,
                  mime_type: 'image/jpeg',
                },
              ],
              temperature: 0.1,
            });
            ocrText = ocrRes.text.trim();
          }
        } catch {
          // Non-fatal OCR skip
        }
      }

      processedSlides.push({
        slideNumber: slideNum,
        text: rawText,
        ocrText: ocrText || undefined,
        imageUrl: imageUrl || undefined,
        highlightScore: sl.highlightScore || 0,
        isDiagram: Boolean(sl.isDiagram || (rawText.length < 90 && imageUrl)),
        caption: sl.caption || `${fileName.replace(/\.[^.]+$/, '')} · Slide ${slideNum}`,
      });
    }

    const transcriptSegments = body.raw_srt ? parseSrtToSegments(body.raw_srt) : [];
    const combinedText =
      body.extracted_text?.trim() ||
      (processedSlides.length > 0
        ? processedSlides
            .map(
              (s) =>
                `=== Slide ${s.slideNumber} ===\n${s.text}${s.ocrText ? `\n[Diagram/OCR]: ${s.ocrText}` : ''}`
            )
            .join('\n\n')
        : transcriptSegments.map((seg) => `[${seg.timeStr}] ${seg.text}`).join('\n'));

    const { data: materialRow, error: mErr } = await sb
      .from('school_materials')
      .upsert(
        {
          session_id: sessionId,
          block_id: blockId,
          file_name: fileName,
          original_file_name: body.original_file_name || fileName,
          file_type: body.file_type || (body.raw_srt ? 'transcript_srt' : 'slides_pdf'),
          category: body.category || 'lecture',
          sha256_hash: sha256,
          local_path: body.local_path || '',
          gdrive_file_id: body.gdrive_file_id || '',
          storage_prefix: safePrefix,
          page_count: processedSlides.length || transcriptSegments.length,
          extracted_text: combinedText,
          slides_json: processedSlides,
          transcript_segments: transcriptSegments,
          processed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'sha256_hash' }
      )
      .select('*')
      .single();

    if (mErr) {
      if (isMissingSchoolEngineTableError(mErr)) {
        return NextResponse.json({
          success: false,
          needsMigration: true,
          error: 'Run add_med_school_study_engine.sql migration first.',
        });
      }
      return NextResponse.json({ success: false, error: mErr.message }, { status: 500 });
    }

    // Update session status flags
    if (sessionId) {
      const { data: existingSess } = await sb
        .from('school_sessions')
        .select('status_flags')
        .eq('id', sessionId)
        .maybeSingle();
      await sb
        .from('school_sessions')
        .update({
          ...(body.panopto_url ? { panopto_url: body.panopto_url } : {}),
          ...(body.panopto_delivery_id ? { panopto_delivery_id: body.panopto_delivery_id } : {}),
          status_flags: {
            ...(existingSess?.status_flags || {}),
            pulled: true,
            ...(transcriptSegments.length > 0 ? { captions_ready: true, captions_pending: false } : {}),
          },
          updated_at: new Date().toISOString(),
        })
        .eq('id', sessionId);
    }

    // Index into Clerkship Knowledge Vault with Free-Tier multimodal gemini-embedding-2
    let indexedChunks = 0;
    if (body.indexToVault !== false && materialRow?.id) {
      // Remove stale chunks for this material before re-indexing
      await sb.from('school_knowledge_chunks').delete().eq('source_id', materialRow.id);

      const chunksToInsert: Array<Record<string, unknown>> = [];

      if (processedSlides.length > 0) {
        for (let i = 0; i < processedSlides.length; i += 1) {
          const sl = processedSlides[i];
          const chunkContent = [sl.text, sl.ocrText ? `[Slide OCR] ${sl.ocrText}` : '']
            .filter(Boolean)
            .join('\n')
            .trim();
          const rawB64 = inputSlides[i]?.imageBase64;
          if (!chunkContent && !rawB64) continue;

          // Multimodal embedding: text + slide image in one unified vector space!
          const embedding =
            i < 30
              ? await embedMultimodalContent({
                  text: `${fileName} Slide ${sl.slideNumber}\n${chunkContent}`,
                  imageBase64: rawB64,
                })
              : null;

          chunksToInsert.push({
            block_id: blockId,
            session_id: sessionId,
            source_type: 'slide',
            source_id: materialRow.id,
            title: fileName.replace(/\.[^.]+$/, ''),
            subtitle: `Slide ${sl.slideNumber}`,
            content: chunkContent.slice(0, 6000),
            slide_number: sl.slideNumber,
            image_url: sl.imageUrl || '',
            panopto_url: body.panopto_url || '',
            is_completed_source: false,
            ...(embedding ? { embedding } : {}),
          });
        }
      } else if (transcriptSegments.length > 0) {
        for (let i = 0; i < transcriptSegments.length; i += 3) {
          const slice = transcriptSegments.slice(i, i + 3);
          const first = slice[0];
          const text = slice.map((s) => `[${s.timeStr}] ${s.text}`).join(' ');
          const embedding =
            chunksToInsert.length < 25
              ? await embedMultimodalContent({ text: `${fileName} ${first.timeStr}\n${text}` })
              : null;
          const jumpUrl = body.panopto_url
            ? `${body.panopto_url}${body.panopto_url.includes('?') ? '&' : '?'}start=${first.startSecs}`
            : '';

          chunksToInsert.push({
            block_id: blockId,
            session_id: sessionId,
            source_type: 'transcript',
            source_id: materialRow.id,
            title: fileName.replace(/\.[^.]+$/, ''),
            subtitle: `Panopto ${first.timeStr}`,
            content: text.slice(0, 6000),
            panopto_url: jumpUrl,
            is_completed_source: false,
            ...(embedding ? { embedding } : {}),
          });
        }
      } else if (combinedText) {
        const chunkSize = 2400;
        for (let offset = 0; offset < combinedText.length && chunksToInsert.length < 25; offset += chunkSize) {
          const piece = combinedText.slice(offset, offset + chunkSize).trim();
          if (!piece) continue;
          const embedding = await embedMultimodalContent({ text: `${fileName}\n${piece}` });
          chunksToInsert.push({
            block_id: blockId,
            session_id: sessionId,
            source_type: body.category === 'dssg' || body.category === 'isgl' ? 'assignment' : 'slide',
            source_id: materialRow.id,
            title: fileName.replace(/\.[^.]+$/, ''),
            subtitle: body.file_type === 'module_txt' ? `Module Text · Part ${chunksToInsert.length + 1}` : `Part ${chunksToInsert.length + 1}`,
            content: piece,
            is_completed_source: false,
            ...(embedding ? { embedding } : {}),
          });
        }
      }

      if (chunksToInsert.length > 0) {
        const { error: chunkErr } = await sb.from('school_knowledge_chunks').insert(chunksToInsert);
        if (!chunkErr) indexedChunks = chunksToInsert.length;
      }
    }

    return NextResponse.json({
      success: true,
      material: materialRow,
      sessionId,
      slideCount: processedSlides.length,
      transcriptSegmentsCount: transcriptSegments.length,
      indexedChunks,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Material ingestion failed' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      id?: string;
      targetSessionId?: string;
    };

    const id = String(body.id || '').trim();
    const targetSessionId = String(body.targetSessionId || '').trim();
    if (!id || !targetSessionId) {
      return NextResponse.json(
        { success: false, error: 'Both material id and targetSessionId are required.' },
        { status: 400 }
      );
    }

    const { data: targetSession, error: sessErr } = await sb
      .from('school_sessions')
      .select('id, block_id, title, week_number')
      .eq('id', targetSessionId)
      .maybeSingle();

    if (sessErr || !targetSession) {
      return NextResponse.json(
        { success: false, error: sessErr?.message || 'Target lecture/module session not found.' },
        { status: 404 }
      );
    }

    const nowIso = new Date().toISOString();
    const { data: updated, error: updErr } = await sb
      .from('school_materials')
      .update({
        session_id: targetSession.id,
        block_id: targetSession.block_id || null,
        updated_at: nowIso,
      })
      .eq('id', id)
      .select('id, session_id, block_id, file_name')
      .single();

    if (updErr) {
      return NextResponse.json({ success: false, error: updErr.message }, { status: 500 });
    }

    // Keep Clerkship Vault chunks & Study Studio in sync with the new lecture assignment
    await sb
      .from('school_knowledge_chunks')
      .update({
        session_id: targetSession.id,
        block_id: targetSession.block_id || null,
      })
      .eq('source_id', id);

    return NextResponse.json({
      success: true,
      material: updated,
      targetSession,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to reassign material' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }
    const id = req.nextUrl.searchParams.get('id') || '';
    if (!id) {
      return NextResponse.json({ success: false, error: 'Material id is required.' }, { status: 400 });
    }

    await sb.from('school_knowledge_chunks').delete().eq('source_id', id);
    const { error } = await sb.from('school_materials').delete().eq('id', id);
    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, deletedId: id });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to delete material' },
      { status: 500 }
    );
  }
}
