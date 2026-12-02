import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { isMissingSchoolEngineTableError } from '@/lib/gemini-client';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, needsMigration: false, blocks: [] });
    }

    const { data, error } = await sb
      .from('school_blocks')
      .select('*')
      .order('is_active', { ascending: false })
      .order('created_at', { ascending: false });

    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({ success: true, needsMigration: true, blocks: [] });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, needsMigration: false, blocks: data || [] });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load blocks' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as {
      academic_year?: string;
      name?: string;
      short_code?: string;
      folder_subpath?: string;
      start_date?: string;
      end_date?: string;
      is_active?: boolean;
      anki_base_deck?: string;
    };

    if (!body.name?.trim()) {
      return NextResponse.json({ success: false, error: 'Block name is required.' }, { status: 400 });
    }

    const { data, error } = await sb
      .from('school_blocks')
      .upsert(
        {
          academic_year: body.academic_year?.trim() || 'First Year',
          name: body.name.trim(),
          short_code:
            body.short_code?.trim() ||
            body.name
              .trim()
              .split(/\s+/)
              .map((w) => w[0])
              .join('')
              .toUpperCase()
              .slice(0, 6),
          folder_subpath: body.folder_subpath?.trim() || '',
          start_date: body.start_date || null,
          end_date: body.end_date || null,
          is_active: body.is_active ?? true,
          anki_base_deck: body.anki_base_deck?.trim() || '',
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'academic_year,name' }
      )
      .select('*')
      .single();

    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({ success: false, needsMigration: true, error: 'Migration required.' });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, block: data });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save block' },
      { status: 500 }
    );
  }
}
