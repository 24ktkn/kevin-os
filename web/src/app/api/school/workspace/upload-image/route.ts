import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

const ALLOWED_MIME_TO_EXT: Record<string, { ext: string; mime: string }> = {
  'image/png': { ext: 'png', mime: 'image/png' },
  'image/jpeg': { ext: 'jpg', mime: 'image/jpeg' },
  'image/jpg': { ext: 'jpg', mime: 'image/jpeg' },
  'image/gif': { ext: 'gif', mime: 'image/gif' },
};

/**
 * POST /api/school/workspace/upload-image
 * Uploads a pasted screenshot or photo into Kevin's public Supabase Storage `school-slides`
 * bucket so it renders instantly inside Notebook Workspace AND embeds natively into his
 * Master Semester Google Doc via Google Docs `insertInlineImage`!
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
    }

    const formData = await req.formData();
    const file = formData.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ success: false, error: 'Image file is required.' }, { status: 400 });
    }

    if (file.size > 15 * 1024 * 1024) {
      return NextResponse.json(
        { success: false, error: 'Image is too large (max 15 MB).' },
        { status: 400 }
      );
    }

    const rawMime = String(file.type || '').toLowerCase();
    const mapped =
      ALLOWED_MIME_TO_EXT[rawMime] ||
      (/\.(jpe?g)$/i.test(file.name)
        ? { ext: 'jpg', mime: 'image/jpeg' }
        : /\.gif$/i.test(file.name)
        ? { ext: 'gif', mime: 'image/gif' }
        : { ext: 'png', mime: 'image/png' });

    const rawSession = String(formData.get('sessionId') || 'general')
      .replace(/[^a-zA-Z0-9_-]+/g, '')
      .slice(0, 48) || 'general';
    const rawLabel = String(formData.get('label') || file.name || 'Screenshot')
      .replace(/\.[a-zA-Z0-9]+$/, '')
      .replace(/[\[\]()\r\n]+/g, ' ')
      .trim()
      .slice(0, 80) || 'Screenshot';

    const rand = Math.random().toString(36).slice(2, 8);
    const storagePath = `note-images/${rawSession}/${Date.now()}-${rand}.${mapped.ext}`;
    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    const { error: uploadErr } = await sb.storage.from('school-slides').upload(storagePath, buffer, {
      contentType: mapped.mime,
      upsert: true,
    });

    if (uploadErr) {
      return NextResponse.json(
        { success: false, error: `Could not upload image: ${uploadErr.message}` },
        { status: 500 }
      );
    }

    const { data: pub } = sb.storage.from('school-slides').getPublicUrl(storagePath);
    const imageUrl = pub?.publicUrl || '';
    if (!imageUrl) {
      return NextResponse.json(
        { success: false, error: 'Storage uploaded image but returned no public URL.' },
        { status: 500 }
      );
    }

    return NextResponse.json({
      success: true,
      imageUrl,
      label: rawLabel,
      markdown: `![${rawLabel}](${imageUrl})`,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Image upload failed.' },
      { status: 500 }
    );
  }
}
