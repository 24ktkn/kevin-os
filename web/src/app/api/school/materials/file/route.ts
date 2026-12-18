import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { getGoogleDocsAndDriveClients } from '@/lib/google-docs-school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function extractDriveFileId(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (!s.startsWith('http')) return s;
  const m1 = s.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  if (m2) return m2[1];
  return '';
}

function guessMimeType(fileName: string, fileType?: string): string {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.pdf') || fileType === 'slides_pdf') return 'application/pdf';
  if (lower.endsWith('.pptx') || fileType === 'pptx') {
    return 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
  }
  if (lower.endsWith('.docx') || fileType === 'docx') {
    return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
  }
  if (lower.endsWith('.srt') || lower.endsWith('.vtt') || lower.endsWith('.txt')) {
    return 'text/plain; charset=utf-8';
  }
  return 'application/octet-stream';
}

/**
 * GET /api/school/materials/file?id=<materialId>&download=0|1
 * Authenticated server-side proxy that streams Kevin's original PDF / PPTX / DOCX
 * straight from his private Google Drive (or Supabase Storage) so files open smoothly
 * inside Kevin-OS on BOTH PC and iPhone Safari/PWA without third-party cookie prompts!
 */
export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ error: 'Database not configured' }, { status: 500 });
    }
    const materialId = (req.nextUrl.searchParams.get('id') || '').trim();
    const forceDownload = req.nextUrl.searchParams.get('download') === '1';
    if (!materialId) {
      return NextResponse.json({ error: 'Material id is required.' }, { status: 400 });
    }

    const { data: mat, error } = await sb
      .from('school_materials')
      .select('id, file_name, original_file_name, file_type, gdrive_file_id, local_path')
      .eq('id', materialId)
      .maybeSingle();

    if (error || !mat) {
      return NextResponse.json({ error: 'Material not found.' }, { status: 404 });
    }

    const fileName = String(mat.original_file_name || mat.file_name || 'document');
    const safeName = fileName.replace(/["\r\n]/g, '');
    const contentType = guessMimeType(fileName, mat.file_type);
    const disposition = `${forceDownload ? 'attachment' : 'inline'}; filename="${safeName}"`;

    // 1. Primary: Stream private file cleanly from Kevin's Google Drive using server OAuth token
    const driveFileId = extractDriveFileId(mat.gdrive_file_id || '');
    if (driveFileId) {
      const { drive, connected } = await getGoogleDocsAndDriveClients();
      if (connected && drive) {
        const res = await drive.files.get(
          { fileId: driveFileId, alt: 'media' },
          { responseType: 'arraybuffer' }
        );
        const bytes = Buffer.from(res.data as ArrayBuffer);
        return new NextResponse(bytes, {
          status: 200,
          headers: {
            'Content-Type': contentType,
            'Content-Disposition': disposition,
            'Content-Length': String(bytes.byteLength),
            'Cache-Control': 'private, max-age=3600',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }
    }

    // 2. Fallback: Proxy/redirect if stored at a direct HTTPS Supabase Storage URL
    if (mat.local_path && /^https?:\/\//i.test(mat.local_path)) {
      const upstream = await fetch(mat.local_path);
      if (upstream.ok) {
        const bytes = Buffer.from(await upstream.arrayBuffer());
        return new NextResponse(bytes, {
          status: 200,
          headers: {
            'Content-Type': upstream.headers.get('content-type') || contentType,
            'Content-Disposition': disposition,
            'Content-Length': String(bytes.byteLength),
            'Cache-Control': 'private, max-age=3600',
          },
        });
      }
    }

    return NextResponse.json(
      { error: 'Original file is not synced to Google Drive yet.' },
      { status: 404 }
    );
  } catch (err: unknown) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Failed to stream file from Google Drive' },
      { status: 500 }
    );
  }
}
