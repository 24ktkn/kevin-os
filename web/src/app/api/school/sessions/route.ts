import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { isMissingSchoolEngineTableError } from '@/lib/gemini-client';
import { CurriculumSessionCategory, SchoolEvent } from '@/types/school';
import { GET as fetchElentraGet } from '@/app/api/school/fetch/route';

export const dynamic = 'force-dynamic';

function inferSchulichCategory(summary: string, baseCategory?: string): CurriculumSessionCategory {
  const s = summary.toLowerCase();
  if (/\bdssg\b|case of the week|\bcotw\b|\bcow\b|small group/i.test(s)) return 'dssg';
  if (/\bisgl\b/i.test(s)) return 'isgl';
  if (/\banatomy\b|cadaver|dissection|bell\s*ringer/i.test(s)) return 'anatomy';
  if (/clinical skills|\bcs1\b|\bcs2\b|\btosce\b|\bosce\b|interview/i.test(s)) return 'clinical_skills';
  if (/reading|pre-?read/i.test(s)) return 'reading';
  if (/quiz|practice|jeopardy|review session|consolidation/i.test(s)) return 'practice';
  if (baseCategory === 'module' || /^\(\s*\d+\s*mins?\s*\)/i.test(s)) return 'module';
  if (baseCategory === 'assignment' || /\bassignment\b|\bdue\b/i.test(s)) return 'assignment';
  return 'lecture';
}

function extractWeekNumber(summary: string): number | null {
  const m = summary.match(/\b(?:week|wk|w)\s*0?(\d{1,2})\b/i);
  return m ? parseInt(m[1], 10) : null;
}

function extractFirstUrl(text: string): string {
  const m = text.match(/https?:\/\/[^\s<>"')]+/i);
  return m ? m[0] : '';
}

export async function GET(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    if (!sb) {
      return NextResponse.json({ success: true, needsMigration: false, sessions: [] });
    }

    const sp = req.nextUrl.searchParams;
    const blockId = sp.get('blockId') || '';
    const category = sp.get('category') || '';
    const startDate = sp.get('startDate') || '';
    const endDate = sp.get('endDate') || '';
    const q = (sp.get('q') || '').trim().toLowerCase();
    const limit = Math.min(300, Math.max(1, parseInt(sp.get('limit') || '150', 10) || 150));

    let query = sb
      .from('school_sessions')
      .select('*')
      .order('session_date', { ascending: true })
      .limit(limit);

    if (blockId) query = query.eq('block_id', blockId);
    if (category && category !== 'all') query = query.eq('category', category);
    if (startDate) query = query.gte('session_date', startDate);
    if (endDate) query = query.lte('session_date', endDate);

    const { data, error } = await query;
    if (error) {
      if (isMissingSchoolEngineTableError(error)) {
        return NextResponse.json({ success: true, needsMigration: true, sessions: [] });
      }
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    let sessions = data || [];
    if (q) {
      sessions = sessions.filter((s) =>
        `${s.title} ${s.session_code} ${s.lecturer} ${s.category}`.toLowerCase().includes(q)
      );
    }

    return NextResponse.json({ success: true, needsMigration: false, sessions });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load sessions' },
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
      action?: 'sync_from_elentra' | 'upsert';
      block_id?: string | null;
      startDate?: string;
      endDate?: string;
      session?: {
        id?: string;
        block_id?: string | null;
        elentra_uid?: string | null;
        session_code?: string;
        week_number?: number | null;
        title: string;
        category?: CurriculumSessionCategory;
        lecturer?: string;
        session_date?: string | null;
        duration_mins?: number;
        elentra_url?: string;
        panopto_url?: string;
        panopto_delivery_id?: string;
        objectives?: string[];
        mcc_presentations?: string[];
        anki_deck_name?: string;
        status_flags?: Record<string, boolean>;
      };
    };

    if (body.action === 'sync_from_elentra') {
      const icsRes = await fetchElentraGet(new NextRequest('http://localhost:3000/api/school/fetch'));
      const icsData = await icsRes.json();
      const events: SchoolEvent[] = Array.isArray(icsData?.events) ? icsData.events : [];

      let targetBlockId = body.block_id || null;
      if (!targetBlockId) {
        const { data: activeBlock } = await sb
          .from('school_blocks')
          .select('id')
          .eq('is_active', true)
          .limit(1)
          .maybeSingle();
        targetBlockId = activeBlock?.id || null;
      }

      const filtered = events.filter((ev) => {
        const dStr = String(ev.dateObj || '').slice(0, 10);
        if (body.startDate && dStr < body.startDate) return false;
        if (body.endDate && dStr > body.endDate) return false;
        return true;
      });

      const rows = filtered.map((ev, idx) => {
        const descUrl = extractFirstUrl(ev.description || '');
        const isPanopto = /panopto/i.test(descUrl);
        return {
          block_id: targetBlockId,
          elentra_uid: ev.uid,
          session_code: `S${String(idx + 1).padStart(2, '0')}`,
          week_number: extractWeekNumber(ev.summary),
          title: ev.summary,
          category: inferSchulichCategory(ev.summary, ev.category),
          session_date: String(ev.dateObj || '').slice(0, 10),
          duration_mins: ev.duration || 60,
          elentra_url: !isPanopto ? descUrl : '',
          panopto_url: isPanopto ? descUrl : '',
          updated_at: new Date().toISOString(),
        };
      });

      let upserted = 0;
      for (let i = 0; i < rows.length; i += 100) {
        const chunk = rows.slice(i, i + 100);
        const { error } = await sb
          .from('school_sessions')
          .upsert(chunk, { onConflict: 'elentra_uid' });
        if (error) {
          if (isMissingSchoolEngineTableError(error)) {
            return NextResponse.json({
              success: false,
              needsMigration: true,
              error: 'Run add_med_school_study_engine.sql migration first.',
            });
          }
          return NextResponse.json({ success: false, error: error.message }, { status: 500 });
        }
        upserted += chunk.length;
      }

      return NextResponse.json({
        success: true,
        syncedCount: upserted,
        message: `Synced ${upserted} Schulich Elentra sessions into Kevin-OS Knowledge Engine.`,
      });
    }

    const s = body.session;
    if (!s?.title?.trim()) {
      return NextResponse.json({ success: false, error: 'Session title is required.' }, { status: 400 });
    }

    const payload = {
      ...(s.id ? { id: s.id } : {}),
      block_id: s.block_id ?? body.block_id ?? null,
      elentra_uid: s.elentra_uid || null,
      session_code: s.session_code || '',
      week_number: s.week_number ?? extractWeekNumber(s.title),
      title: s.title.trim(),
      category: s.category || inferSchulichCategory(s.title),
      lecturer: s.lecturer || '',
      session_date: s.session_date || null,
      duration_mins: s.duration_mins || 60,
      elentra_url: s.elentra_url || '',
      panopto_url: s.panopto_url || '',
      panopto_delivery_id: s.panopto_delivery_id || '',
      objectives: s.objectives || [],
      mcc_presentations: s.mcc_presentations || [],
      anki_deck_name: s.anki_deck_name || '',
      ...(s.status_flags ? { status_flags: s.status_flags } : {}),
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await sb
      .from('school_sessions')
      .upsert(payload, s.elentra_uid ? { onConflict: 'elentra_uid' } : { onConflict: 'id' })
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, session: data });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save session' },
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
      status_flags?: Record<string, boolean>;
      panopto_url?: string;
      panopto_delivery_id?: string;
      elentra_url?: string;
      objectives?: string[];
      mcc_presentations?: string[];
      anki_deck_name?: string;
    };

    if (!body.id) {
      return NextResponse.json({ success: false, error: 'Session id is required.' }, { status: 400 });
    }

    const { data: existing } = await sb
      .from('school_sessions')
      .select('status_flags')
      .eq('id', body.id)
      .maybeSingle();

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.status_flags) {
      patch.status_flags = {
        ...(existing?.status_flags || {}),
        ...body.status_flags,
      };
    }
    if (body.panopto_url !== undefined) patch.panopto_url = body.panopto_url;
    if (body.panopto_delivery_id !== undefined) patch.panopto_delivery_id = body.panopto_delivery_id;
    if (body.elentra_url !== undefined) patch.elentra_url = body.elentra_url;
    if (body.objectives !== undefined) patch.objectives = body.objectives;
    if (body.mcc_presentations !== undefined) patch.mcc_presentations = body.mcc_presentations;
    if (body.anki_deck_name !== undefined) patch.anki_deck_name = body.anki_deck_name;

    const { data, error } = await sb
      .from('school_sessions')
      .update(patch)
      .eq('id', body.id)
      .select('*')
      .single();

    if (error) {
      return NextResponse.json({ success: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({ success: true, session: data });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to update session' },
      { status: 500 }
    );
  }
}
