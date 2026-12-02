import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  AVAILABLE_GEMINI_MODELS,
  DEFAULT_FREE_MODEL,
  isMissingSchoolEngineTableError,
} from '@/lib/gemini-client';
import { SchoolStudyProfile } from '@/types/school';

export const dynamic = 'force-dynamic';

const DEFAULT_PROFILE: SchoolStudyProfile = {
  id: 'default',
  student_name: 'Kevin Nguyen',
  school_name: 'Schulich School of Medicine & Dentistry (UWO)',
  program_year: 'M1',
  sleep_start: '23:00',
  sleep_end: '07:00',
  onedrive_root_path: 'C:\\Users\\Kevin\\OneDrive - The University of Western Ontario\\Schulich Medicine',
  gdrive_folder_id: '1QXJNIdtrUL5H1I8XsqRcbtjH7u957EBw',
  in_app_model: DEFAULT_FREE_MODEL,
  heavy_model: DEFAULT_FREE_MODEL,
  ocr_model: DEFAULT_FREE_MODEL,
  paid_api_enabled: false,
  use_google_search_grounding: false,
  notes_mirror_enabled: true,
  anki_active_cap: 65,
  dssg_style_exemplar: '',
  isgl_style_exemplar: '',
  never_do_rules: [
    'Never schedule study blocks between 11:00 PM and 7:00 AM',
    'Never overlap existing Google Calendar events or Elentra classes',
  ],
  desktop_last_seen_at: null,
  elentra_sso_status: 'disconnected',
};

export async function GET() {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({
        success: true,
        needsMigration: false,
        profile: DEFAULT_PROFILE,
        availableModels: AVAILABLE_GEMINI_MODELS,
      });
    }

    const { data, error } = await sb
      .from('school_study_profile')
      .select('*')
      .eq('id', 'default')
      .maybeSingle();

    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({
          success: true,
          needsMigration: true,
          profile: DEFAULT_PROFILE,
          availableModels: AVAILABLE_GEMINI_MODELS,
        });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      success: true,
      needsMigration: false,
      profile: (data as SchoolStudyProfile | null) || DEFAULT_PROFILE,
      availableModels: AVAILABLE_GEMINI_MODELS,
    });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to load study profile';
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
    }

    const body = (await req.json().catch(() => ({}))) as Partial<SchoolStudyProfile>;
    const allowedFields: Array<keyof SchoolStudyProfile> = [
      'student_name',
      'school_name',
      'program_year',
      'sleep_start',
      'sleep_end',
      'onedrive_root_path',
      'gdrive_folder_id',
      'in_app_model',
      'heavy_model',
      'ocr_model',
      'paid_api_enabled',
      'use_google_search_grounding',
      'notes_mirror_enabled',
      'anki_active_cap',
      'dssg_style_exemplar',
      'isgl_style_exemplar',
      'never_do_rules',
      'desktop_last_seen_at',
      'elentra_sso_status',
    ];

    const patch: Record<string, unknown> = {
      id: 'default',
      updated_at: new Date().toISOString(),
    };
    for (const key of allowedFields) {
      if (body[key] !== undefined) {
        patch[key] = body[key];
      }
    }

    const { data, error } = await sb
      .from('school_study_profile')
      .upsert(patch, { onConflict: 'id' })
      .select('*')
      .single();

    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({
          success: false,
          needsMigration: true,
          error: 'Run web/supabase_migrations/add_med_school_study_engine.sql in Supabase first.',
        });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, profile: data });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Failed to update study profile';
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }
}
