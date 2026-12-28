import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { extractText, getDocumentProxy } from 'unpdf';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { SchoolMaterialType, SlideAsset } from '@/types/school';
import { POST as ingestMaterialPost } from '@/app/api/school/materials/route';
import {
  getGoogleDocsAndDriveClients,
  uploadBufferToSchulichDrive,
} from '@/lib/google-docs-school';
import {
  classifySchulichSession,
  resolveCourseFolderName,
} from '@/lib/schulich-curriculum';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const ALLOWED_EXTS = new Set(['.pdf', '.pptx', '.docx', '.srt', '.vtt', '.txt']);

function getExt(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

function sanitizeFileName(name: string): string {
  return name.replace(/[^a-zA-Z0-9._ -]/g, '_').replace(/\s+/g, '_').slice(0, 140) || 'material';
}

function inferMaterialType(ext: string, category: string, fileName = ''): SchoolMaterialType {
  const fn = fileName.toLowerCase();
  if (ext === '.srt' || ext === '.vtt') return 'transcript_srt';
  if (ext === '.txt') {
    if (/module[\s_-]*(content|text|notes)/i.test(fn)) return 'module_txt';
    return 'transcript_txt';
  }
  if (ext === '.pptx') return 'pptx';
  if (ext === '.docx') {
    if (category === 'dssg') return 'dssg_guide';
    if (/\bcase\s*reports?\b|\breadings?\b|\barticles?\b|\bfollow[\s-]*up\b/i.test(fn)) return 'reading';
    if (/\bnotes?\b|\bhandouts?\b|\bsummar(y|ies)\b|\bstudy\s*guide\b/i.test(fn)) return 'handout';
    return 'docx';
  }
  if (/\bcase\s*reports?\b|\bcase\s*presentations?\b|\breadings?\b|\barticles?\b|\bfollow[\s-]*up\b/i.test(fn) && !/\bslides?\b/i.test(fn)) {
    return 'reading';
  }
  if (/\bhandouts?\b|\bnotes?\b|\bsummar(y|ies)\b|\bstudy\s*guide\b/i.test(fn) && !/\bslides?\b/i.test(fn)) {
    return 'handout';
  }
  if (category === 'dssg') return 'dssg_guide';
  if (category === 'isgl') return 'isgl_module';
  if (category === 'anatomy') return 'anatomy_lab';
  if (category === 'practice') return 'practice_qs';
  if (category === 'reading') return 'reading';
  return 'slides_pdf';
}

async function extractPdfSlidesFromBuffer(buf: Buffer): Promise<{
  fullText: string;
  slides: SlideAsset[];
}> {
  try {
    const uint8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
    const pdf = await getDocumentProxy(uint8);
    const { text: pages } = await extractText(pdf, { mergePages: false });
    const pageArray = Array.isArray(pages) ? pages : [String(pages || '')];
    const slides: SlideAsset[] = pageArray.map((pg, idx) => {
      const clean = String(pg || '').replace(/\s+/g, ' ').trim();
      return {
        slideNumber: idx + 1,
        text: clean,
        isDiagram: clean.length < 110,
      };
    });
    const fullText = slides.map((s) => `[Slide ${s.slideNumber}]\n${s.text}`).join('\n\n');
    return { fullText, slides };
  } catch (err) {
    console.warn('[Upload] PDF extraction warning:', err);
    return { fullText: '', slides: [] };
  }
}

async function extractPptxSlidesFromBuffer(buf: Buffer): Promise<{
  fullText: string;
  slides: SlideAsset[];
}> {
  try {
    const zip = await JSZip.loadAsync(buf);
    const slideEntries = Object.keys(zip.files)
      .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
      .sort((a, b) => {
        const na = parseInt(a.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
        const nb = parseInt(b.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
        return na - nb;
      });

    const slides: SlideAsset[] = [];
    for (let i = 0; i < slideEntries.length; i += 1) {
      const xml = await zip.files[slideEntries[i]].async('string');
      const parts: string[] = [];
      const regex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
      let m: RegExpExecArray | null;
      while ((m = regex.exec(xml)) !== null) {
        const t = m[1]
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .trim();
        if (t) parts.push(t);
      }
      const text = parts.join(' ').replace(/\s+/g, ' ').trim();
      slides.push({
        slideNumber: i + 1,
        text,
        isDiagram: text.length < 90,
      });
    }
    const fullText = slides.map((s) => `[Slide ${s.slideNumber}]\n${s.text}`).join('\n\n');
    return { fullText, slides };
  } catch (err) {
    console.warn('[Upload] PPTX extraction warning:', err);
    return { fullText: '', slides: [] };
  }
}

async function extractDocxFromBuffer(buf: Buffer): Promise<string> {
  try {
    const res = await mammoth.extractRawText({ buffer: buf });
    return String(res.value || '').trim();
  } catch (err) {
    console.warn('[Upload] DOCX extraction warning:', err);
    return '';
  }
}

/**
 * GET /api/school/materials/upload?action=signed_url&sessionId=...&fileName=...
 * Generates a Supabase Storage signed upload URL so even large 10-40 MB PDFs/PPTXs
 * bypass Vercel's 4.5 MB request body cap cleanly!
 */
export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }
    const sp = req.nextUrl.searchParams;
    const fileName = (sp.get('fileName') || '').trim();
    const sessionId = (sp.get('sessionId') || 'general').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!fileName) {
      return NextResponse.json({ success: false, error: 'fileName is required.' }, { status: 400 });
    }

    const ext = getExt(fileName);
    if (!ALLOWED_EXTS.has(ext)) {
      return NextResponse.json(
        { success: false, error: `Unsupported file type (${ext || 'unknown'}). Upload PDF, PPTX, DOCX, SRT, VTT, or TXT.` },
        { status: 400 }
      );
    }

    const storagePath = `uploads/${sessionId}/${Date.now()}-${sanitizeFileName(fileName)}`;
    const { data, error } = await sb.storage.from('school-slides').createSignedUploadUrl(storagePath);
    if (error || !data) {
      return NextResponse.json(
        { success: false, error: error?.message || 'Could not create signed upload URL.' },
        { status: 500 }
      );
    }

    const { data: pub } = sb.storage.from('school-slides').getPublicUrl(storagePath);

    return NextResponse.json({
      success: true,
      storagePath,
      signedUrl: data.signedUrl,
      token: data.token,
      publicUrl: pub?.publicUrl || '',
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Signed URL failed' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/school/materials/upload
 * Supports two seamless flows:
 * 1) Direct multipart/form-data upload (for files <= 3.8 MB)
 * 2) JSON finalize after direct browser upload to Supabase Storage signedUrl (for large 4-50 MB PDFs/PPTXs!)
 * Parses PDF/PPTX/DOCX/SRT/VTT/TXT, stores clickable download URL, links directly to session_id,
 * and indexes into the Clerkship Knowledge Vault.
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const contentType = req.headers.get('content-type') || '';
    let buffer: Buffer;
    let fileName = '';
    let sessionId: string | null = null;
    let blockId: string | null = null;
    let category = 'lecture';
    let publicUrl = '';
    let panoptoUrl = '';

    if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file');
      if (!(file instanceof File)) {
        return NextResponse.json({ success: false, error: 'No file attached.' }, { status: 400 });
      }
      fileName = file.name || 'document.pdf';
      const ext = getExt(fileName);
      if (!ALLOWED_EXTS.has(ext)) {
        return NextResponse.json(
          { success: false, error: `Unsupported file type (${ext}). Supported: PDF, PPTX, DOCX, SRT, VTT, TXT.` },
          { status: 400 }
        );
      }

      sessionId = String(formData.get('sessionId') || '').trim() || null;
      blockId = String(formData.get('blockId') || '').trim() || null;
      category = String(formData.get('category') || 'lecture').trim() || 'lecture';
      panoptoUrl = String(formData.get('panoptoUrl') || '').trim();

      const arrBuf = await file.arrayBuffer();
      buffer = Buffer.from(arrBuf);

      // Upload original file to Supabase Storage so it is directly downloadable from the session card!
      const storagePath = `uploads/${(sessionId || 'general').replace(/[^a-zA-Z0-9_-]/g, '')}/${Date.now()}-${sanitizeFileName(fileName)}`;
      const { error: upErr } = await sb.storage.from('school-slides').upload(storagePath, buffer, {
        contentType: file.type || 'application/octet-stream',
        upsert: true,
      });
      if (!upErr) {
        const { data: pub } = sb.storage.from('school-slides').getPublicUrl(storagePath);
        publicUrl = pub?.publicUrl || '';
      }
    } else {
      // Finalize flow after signed URL upload
      const body = (await req.json().catch(() => ({}))) as {
        storagePath?: string;
        publicUrl?: string;
        fileName?: string;
        sessionId?: string | null;
        blockId?: string | null;
        category?: string;
        panoptoUrl?: string;
        mirrorOnly?: boolean;
      };
      if (!body.storagePath || !body.fileName) {
        return NextResponse.json(
          { success: false, error: 'storagePath and fileName are required.' },
          { status: 400 }
        );
      }
      fileName = body.fileName;
      sessionId = body.sessionId || null;
      blockId = body.blockId || null;
      category = body.category || 'lecture';
      panoptoUrl = body.panoptoUrl || '';
      publicUrl = body.publicUrl || '';

      const { data: blob, error: dlErr } = await sb.storage
        .from('school-slides')
        .download(body.storagePath);
      if (dlErr || !blob) {
        return NextResponse.json(
          { success: false, error: dlErr?.message || 'Could not read uploaded file from Storage.' },
          { status: 500 }
        );
      }
      buffer = Buffer.from(await blob.arrayBuffer());
      if (!publicUrl) {
        const { data: pub } = sb.storage.from('school-slides').getPublicUrl(body.storagePath);
        publicUrl = pub?.publicUrl || '';
      }

      if (body.mirrorOnly) {
        const mirrorExt = getExt(fileName);
        const mirrorType = inferMaterialType(mirrorExt, category, fileName);
        let gdriveLink = '';
        try {
          const { drive, connected } = await getGoogleDocsAndDriveClients();
          if (connected && drive) {
            let termFolder = 'Principles of Medicine';
            let effectiveCat = category;
            let sessTitleForFolder = '';
            if (sessionId) {
              const { data: sessRow } = await sb
                .from('school_sessions')
                .select('session_date, title, category')
                .eq('id', sessionId)
                .maybeSingle();
              if (sessRow) {
                const p = classifySchulichSession(sessRow.session_date, sessRow.title);
                termFolder =
                  p.semesterKey === 'fall-2026' ? 'Foundations of Medicine' : 'Principles of Medicine';
                sessTitleForFolder = sessRow.title || '';
                if (!effectiveCat || effectiveCat === 'lecture') {
                  effectiveCat = sessRow.category || effectiveCat;
                }
              }
            }
            const courseFolder = resolveCourseFolderName(effectiveCat, mirrorType, fileName, sessTitleForFolder);
            const mimeByExt: Record<string, string> = {
              '.pdf': 'application/pdf',
              '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
              '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
              '.srt': 'text/plain',
              '.vtt': 'text/vtt',
              '.txt': 'text/plain',
            };
            const up = await uploadBufferToSchulichDrive({
              drive,
              folderSegments: ['First Year', termFolder, courseFolder],
              fileName,
              mimeType: mimeByExt[mirrorExt] || 'application/octet-stream',
              buffer,
            });
            gdriveLink = up.webViewLink || up.fileId || '';
          }
        } catch (driveErr) {
          console.warn('[Upload] mirrorOnly Drive upload skipped:', driveErr);
        }
        return NextResponse.json({ success: true, gdriveLink, publicUrl });
      }
    }

    const ext = getExt(fileName);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const fileType = inferMaterialType(ext, category, fileName);

    let extractedText = '';
    let slides: SlideAsset[] = [];
    let rawSrt = '';

    if (ext === '.pdf') {
      const parsed = await extractPdfSlidesFromBuffer(buffer);
      extractedText = parsed.fullText;
      slides = parsed.slides;
    } else if (ext === '.pptx') {
      const parsed = await extractPptxSlidesFromBuffer(buffer);
      extractedText = parsed.fullText;
      slides = parsed.slides;
    } else if (ext === '.docx') {
      extractedText = await extractDocxFromBuffer(buffer);
    } else if (ext === '.srt' || ext === '.vtt') {
      rawSrt = buffer.toString('utf8');
      extractedText = rawSrt;
    } else {
      extractedText = buffer.toString('utf8');
    }

    // Mirror uploaded file cleanly into Kevin's exact 7 flat course folders in Google Drive:
    // First Year / <Term> / (Anatomy | Clinical Skills | DSSG | ISGL | Lecture Slides | Practice | Readings)
    let gdriveLink = '';
    try {
      const { drive, connected } = await getGoogleDocsAndDriveClients();
      if (connected && drive) {
        let termFolder = 'Principles of Medicine';
        let effectiveCat = category;
        let sessTitleForFolder = '';
        if (sessionId) {
          const { data: sessRow } = await sb
            .from('school_sessions')
            .select('session_date, title, category')
            .eq('id', sessionId)
            .maybeSingle();
          if (sessRow) {
            const p = classifySchulichSession(sessRow.session_date, sessRow.title);
            termFolder =
              p.semesterKey === 'fall-2026' ? 'Foundations of Medicine' : 'Principles of Medicine';
            sessTitleForFolder = sessRow.title || '';
            if (!effectiveCat || effectiveCat === 'lecture') {
              effectiveCat = sessRow.category || effectiveCat;
            }
          }
        }
        const courseFolder = resolveCourseFolderName(effectiveCat, fileType, fileName, sessTitleForFolder);
        const folderSegments = ['First Year', termFolder, courseFolder];
        const mimeByExt: Record<string, string> = {
          '.pdf': 'application/pdf',
          '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
          '.srt': 'text/plain',
          '.vtt': 'text/vtt',
          '.txt': 'text/plain',
        };
        const up = await uploadBufferToSchulichDrive({
          drive,
          folderSegments,
          fileName,
          mimeType: mimeByExt[ext] || 'application/octet-stream',
          buffer,
        });
        gdriveLink = up.webViewLink || up.fileId || '';
      }
    } catch (driveErr) {
      console.warn('[Upload] Optional Google Drive mirror skipped:', driveErr);
    }

    // Delegate persistence + Vault multimodal indexing to /api/school/materials
    const ingestReq = new NextRequest('http://localhost:3000/api/school/materials', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        session_id: sessionId,
        block_id: blockId,
        file_name: fileName,
        original_file_name: fileName,
        file_type: fileType,
        category,
        sha256_hash: `${sessionId || 'any'}-${sha256.slice(0, 32)}`,
        local_path: publicUrl,
        gdrive_file_id: gdriveLink,
        extracted_text: extractedText,
        raw_srt: rawSrt || undefined,
        panopto_url: panoptoUrl || undefined,
        slides: slides.length > 0 ? slides : undefined,
        runVisionOcrOnDiagrams: false,
        indexToVault: true,
      }),
    });

    const ingestRes = await ingestMaterialPost(ingestReq);
    const ingestJson = await ingestRes.json();
    if (!ingestJson?.success) {
      return NextResponse.json(
        { success: false, error: ingestJson?.error || 'Could not save uploaded material.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      material: ingestJson.material,
      publicUrl,
      gdriveLink,
      slideCount: slides.length,
      extractedChars: extractedText.length,
      indexedChunks: ingestJson.indexedChunks || 0,
      message: `Uploaded & indexed "${fileName}"${slides.length > 0 ? ` (${slides.length} slides)` : ''}${gdriveLink ? ' + saved to Google Drive' : ''}.`,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'File upload failed' },
      { status: 500 }
    );
  }
}
