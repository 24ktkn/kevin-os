import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { autoCheckGymHabitForDates } from '@/lib/habit-automations';
import { getCalendarDateString } from '@/lib/date-utils';
import { calculateEstimated1RM, resolveMuscleGroup } from '../route';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const KG_TO_LBS = 2.20462262185;

function csvEscape(val: string | number | null | undefined): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toLbs(weight: number, unit?: string): number {
  if (!Number.isFinite(weight) || weight <= 0) return 0;
  const u = String(unit || 'lbs').toLowerCase();
  return Math.round((u.startsWith('kg') ? weight * KG_TO_LBS : weight) * 10) / 10;
}

function formatHevyTime(dateStr: string, clock = '12:00:00', addMins = 0): string {
  // Format: "26 Oct 2026, 12:00" — standard Hevy CSV timestamp that openGym's Hevy importer parses cleanly
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const base = new Date(`${dateStr}T${/^\d{2}:\d{2}/.test(clock) ? clock.slice(0, 5) : '12:00'}:00Z`);
  if (Number.isNaN(base.getTime())) return `${dateStr} 12:00`;
  const d = new Date(base.getTime() + addMins * 60_000);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mon = months[d.getUTCMonth()];
  const yyyy = d.getUTCFullYear();
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dd} ${mon} ${yyyy}, ${hh}:${mm}`;
}

/**
 * GET /api/workouts/opengym-sync?format=hevy_csv
 * Exports Kevin's entire Kevin-OS workout history as a Hevy-compatible CSV
 * so he can seed openGym in 1 click (Settings -> Integrations -> Import a file -> Hevy CSV)!
 */
export async function GET() {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
  }

  try {
    const { data: rows, error } = await sb
      .from('workout_logs')
      .select('*')
      .order('date', { ascending: true })
      .order('set_number', { ascending: true })
      .limit(10000);

    if (error) throw error;
    const logs = (rows || []) as Array<Record<string, unknown>>;

    const header = [
      'title',
      'start_time',
      'end_time',
      'description',
      'exercise_title',
      'superset_id',
      'exercise_notes',
      'set_index',
      'set_type',
      'weight_lbs',
      'reps',
      'distance_km',
      'duration_seconds',
      'rpe',
    ].join(',');

    const lines = [header];
    for (const r of logs) {
      const dateStr = String(r.date || '').slice(0, 10);
      const exercise = String(r.exercise || '').trim();
      if (!dateStr || !exercise) continue;
      const splitDay = String(r.split_day || 'Workout').trim();
      const clock = String(r.timestamp || '12:00:00');
      const gymDur = Math.max(15, Math.min(240, Number(r.gym_duration_mins) || 60));
      const setIdx = Math.max(0, (Number(r.set_number) || 1) - 1);
      const rawType = String(r.set_type || 'normal').toLowerCase();
      const setType = rawType === 'working' ? 'normal' : rawType;
      const weightLbs = Number(r.weight_lbs) || 0;
      const reps = Number(r.reps) || 0;
      const distKm = Number(r.distance_km) || 0;
      const durSecs = Math.round((Number(r.duration_mins) || 0) * 60);
      const rpe = r.rpe !== null && r.rpe !== undefined ? Number(r.rpe) : '';

      lines.push(
        [
          csvEscape(splitDay),
          csvEscape(formatHevyTime(dateStr, clock, 0)),
          csvEscape(formatHevyTime(dateStr, clock, gymDur)),
          csvEscape('Exported from Kevin-OS'),
          csvEscape(exercise),
          '',
          csvEscape(r.notes ? String(r.notes) : ''),
          String(setIdx),
          csvEscape(setType),
          String(weightLbs),
          String(reps),
          distKm > 0 ? String(distKm) : '',
          durSecs > 0 ? String(durSecs) : '',
          rpe !== '' ? String(rpe) : '',
        ].join(',')
      );
    }

    const csv = lines.join('\n');
    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="kevin-os-workouts-for-opengym.csv"`,
      },
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Export failed' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/workouts/opengym-sync
 * Imports an openGym full JSON backup (`{ history/workouts, bodyweights/weighins, unit }`)
 * cleanly into Kevin-OS `workout_logs` + `biometrics` with deduplication + Gym Habit checkoff.
 */
export async function POST(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured' }, { status: 500 });
  }

  try {
    const body = (await req.json()) as { jsonContent?: string };
    if (!body.jsonContent || typeof body.jsonContent !== 'string') {
      return NextResponse.json({ success: false, error: 'No openGym JSON content provided.' }, { status: 400 });
    }

    const parsed = JSON.parse(body.jsonContent) as Record<string, unknown>;
    const rootUnit = String(
      parsed.unit || (parsed.settings as Record<string, unknown> | undefined)?.unit || 'lbs'
    );

    const rawWorkouts = (
      Array.isArray(parsed.history)
        ? parsed.history
        : Array.isArray(parsed.workouts)
        ? parsed.workouts
        : Array.isArray(parsed.sessions)
        ? parsed.sessions
        : []
    ) as Array<Record<string, unknown>>;

    const rawWeighins = (
      Array.isArray(parsed.bodyweight)
        ? parsed.bodyweight
        : Array.isArray(parsed.bodyweights)
        ? parsed.bodyweights
        : Array.isArray(parsed.weighins)
        ? parsed.weighins
        : Array.isArray(parsed.weights)
        ? parsed.weights
        : []
    ) as Array<Record<string, unknown>>;

    const customExNameById = new Map<string, string>();
    if (Array.isArray(parsed.customEx)) {
      for (const c of parsed.customEx as Array<Record<string, unknown>>) {
        if (c?.id && c?.name) customExNameById.set(String(c.id), String(c.name));
      }
    }

    // Load existing dedup keys
    const existingKeys = new Set<string>();
    const { data: existingRows } = await sb.from('workout_logs').select('date, exercise, set_number');
    for (const r of existingRows || []) {
      existingKeys.add(`${r.date}|${String(r.exercise).toLowerCase()}|${r.set_number}`);
    }

    const rowsToInsert: Array<Record<string, unknown>> = [];
    const uniqueDates = new Set<string>();
    let skippedSets = 0;

    for (const w of rawWorkouts) {
      const rawDate = w.d || w.date || w.startedAt || w.endedAt || (typeof w.start === 'number' ? new Date(w.start).toISOString() : '');
      const dateStr = getCalendarDateString(String(rawDate || ''));
      if (!dateStr) continue;
      const wUnit = String(w.unit || rootUnit);
      const wName = String(w.name || w.routineName || 'openGym Workout').trim();
      const computedMin =
        typeof w.start === 'number' && typeof w.end === 'number' && w.end > w.start
          ? Math.round((w.end - w.start) / 60000)
          : 0;
      const gymDur = Math.max(15, Math.min(240, Number(w.durationMin || w.duration || computedMin) || 60));
      const exercises = Array.isArray(w.exercises)
        ? (w.exercises as Array<Record<string, unknown>>)
        : Array.isArray(w.entries)
        ? (w.entries as Array<Record<string, unknown>>)
        : [];

      for (const ex of exercises) {
        const exName = String(
          ex.name || ex.exerciseName || (ex.id ? customExNameById.get(String(ex.id)) : '') || ex.id || ''
        ).trim();
        if (!exName) continue;
        const muscle = resolveMuscleGroup(exName);
        const splitDay =
          /pull|back|bicep/i.test(wName) || muscle === 'Back' || muscle === 'Biceps'
            ? 'Pull (Back/Biceps)'
            : /leg|lower|squat|ab/i.test(wName) ||
              ['Quads', 'Hamstrings & Glutes', 'Calves', 'Abs/Core'].includes(muscle)
            ? 'Legs & Abs (Thigh/Calf Focus)'
            : /push|chest|shoulder|tricep/i.test(wName) ||
              ['Chest', 'Shoulders', 'Triceps'].includes(muscle)
            ? 'Push (Chest/Shoulders/Triceps)'
            : wName;

        let setNum = 0;
        const sets = Array.isArray(ex.sets) ? (ex.sets as Array<Record<string, unknown>>) : [];
        for (const s of sets) {
          const sides = (s.sides && typeof s.sides === 'object' ? (s.sides as Record<string, Record<string, unknown>>) : null);
          const sL = sides?.L || sides?.left || null;
          const sR = sides?.R || sides?.right || null;
          const isDone = sides
            ? sL?.done !== false || sR?.done !== false
            : s.done !== false && s.completed !== false;
          if (!isDone) continue;
          setNum += 1;
          const rawWeight =
            Number(s.weight ?? s.w) ||
            Math.max(Number(sL?.weight ?? sL?.w) || 0, Number(sR?.weight ?? sR?.w) || 0);
          const weightLbs = toLbs(rawWeight, wUnit);
          const rawReps =
            Number(s.reps ?? s.r) ||
            Math.max(Number(sL?.reps ?? sL?.r) || 0, Number(sR?.reps ?? sR?.r) || 0);
          const reps = Math.max(0, Math.round(rawReps));
          const rawSec = Number(s.seconds ?? s.sec) || 0;
          const rawMin = Number(s.minutes ?? s.min) || 0;
          const rawKm = Number(s.distanceKm ?? s.km) || 0;
          if (weightLbs === 0 && reps === 0 && rawSec === 0 && rawMin === 0 && rawKm === 0) continue;

          const dedup = `${dateStr}|${exName.toLowerCase()}|${setNum}`;
          if (existingKeys.has(dedup)) {
            skippedSets += 1;
            continue;
          }
          existingKeys.add(dedup);

          rowsToInsert.push({
            date: dateStr,
            split_day: splitDay,
            exercise: exName,
            set_number: setNum,
            weight_lbs: weightLbs,
            reps,
            estimated_1rm: calculateEstimated1RM(weightLbs, reps),
            timestamp: '12:00:00',
            duration_mins: rawMin > 0 ? Math.round(rawMin * 10) / 10 : rawSec > 0 ? Math.round((rawSec / 60) * 10) / 10 : 0,
            gym_duration_mins: gymDur,
            distance_km: rawKm,
          });
          uniqueDates.add(dateStr);
        }
      }
    }

    if (rowsToInsert.length > 0) {
      for (let i = 0; i < rowsToInsert.length; i += 400) {
        const { error: insErr } = await sb.from('workout_logs').insert(rowsToInsert.slice(i, i + 400));
        if (insErr) throw insErr;
      }
    }

    let weighinsSynced = 0;
    for (const wi of rawWeighins) {
      const dateStr = getCalendarDateString(String(wi.d || wi.date || ''));
      const lbs = toLbs(Number(wi.w ?? wi.weight ?? wi.value) || 0, String(wi.unit || rootUnit));
      if (!dateStr || lbs < 60 || lbs > 400) continue;
      const { data: exBio } = await sb.from('biometrics').select('date').eq('date', dateStr).maybeSingle();
      if (exBio) {
        await sb.from('biometrics').update({ bodyweight: lbs, updated_at: new Date().toISOString() }).eq('date', dateStr);
      } else {
        await sb.from('biometrics').insert({ date: dateStr, bodyweight: lbs, updated_at: new Date().toISOString() });
      }
      weighinsSynced += 1;
    }

    if (uniqueDates.size > 0) {
      await autoCheckGymHabitForDates(Array.from(uniqueDates)).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      insertedSets: rowsToInsert.length,
      skippedSets,
      workoutDates: uniqueDates.size,
      weighinsSynced,
      message: `Imported ${rowsToInsert.length} new set(s) across ${uniqueDates.size} workout date(s)${
        weighinsSynced > 0 ? ` + ${weighinsSynced} weigh-in(s)` : ''
      }${skippedSets > 0 ? ` (${skippedSets} duplicate sets skipped)` : ''}!`,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to parse openGym JSON' },
      { status: 500 }
    );
  }
}
