import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { getTodayDateStr } from '@/lib/date-utils';
import { autoCheckGymHabitForDates, getOsSettings } from '@/lib/habit-automations';
import { getGoogleSheetsClient, SPREADSHEET_ID } from '@/lib/google-sheets';
import {
  calculateEpley1RM,
  isCardioExercise,
  isMissingWorkoutTableError,
  matchCanonicalWearableWorkout,
} from '@/lib/workout-progression';
import {
  loadBiometricsContext,
  loadRecentCanonicalWorkouts,
  loadWorkoutLogsFromDb,
  mapSessionRow,
} from '@/lib/workout-server';
import { ActiveWorkoutDraft, LiveExerciseBlock, WearableSessionLink } from '@/types/workout';

export const dynamic = 'force-dynamic';

function formatEasternClockHHMMSS(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    }).formatToParts(d);
    const h = parts.find((p) => p.type === 'hour')?.value || '12';
    const m = parts.find((p) => p.type === 'minute')?.value || '00';
    const s = parts.find((p) => p.type === 'second')?.value || '00';
    return `${h === '24' ? '00' : h}:${m}:${s}`;
  } catch {
    return '12:00:00';
  }
}

async function cancelNtfyForSession(sessionId: string): Promise<void> {
  try {
    const settings = await getOsSettings();
    const topic = settings.ntfy_topic?.trim();
    const server = (settings.ntfy_server || 'https://ntfy.sh').replace(/\/+$/, '');
    if (!topic) return;
    const seqId = `rest_${sessionId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36)}`;
    await fetch(`${server}/${encodeURIComponent(topic)}/${encodeURIComponent(seqId)}`, {
      method: 'DELETE',
    });
  } catch {
    // non-fatal
  }
}

/**
 * GET /api/workouts/sessions
 * Returns active in_progress session (if any) and recent completed sessions.
 * Also retroactively links any newly-synced Balance 2 / Fitbit Air `canonical_workouts`
 * onto recently completed lifting sessions that didn't have wearable data yet at finish time.
 */
export async function GET() {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const [sessionsRes, wearableWorkouts] = await Promise.all([
      sb
        .from('workout_sessions')
        .select('*')
        .neq('status', 'discarded')
        .order('started_at', { ascending: false })
        .limit(25),
      loadRecentCanonicalWorkouts(sb, 14),
    ]);

    if (sessionsRes.error) {
      if (isMissingWorkoutTableError(sessionsRes.error)) {
        return NextResponse.json({
          success: true,
          migrationRequired: true,
          activeSession: null,
          completedSessions: [],
        });
      }
      throw sessionsRes.error;
    }

    const mapped = ((sessionsRes.data || []) as Array<Record<string, unknown>>).map(mapSessionRow);
    const activeSession = mapped.find((s) => s.status === 'in_progress') || null;
    const completedSessions = mapped.filter((s) => s.status === 'completed');

    // Retroactively link Balance 2 / Fitbit Air HR & calories for recent unlinked sessions
    if (wearableWorkouts.length > 0) {
      for (const s of completedSessions.slice(0, 6)) {
        if (s.linkedCanonicalWorkoutKey || !s.endedAt) continue;
        const match = matchCanonicalWearableWorkout({
          startedAt: s.startedAt,
          endedAt: s.endedAt,
          totalVolumeLbs: s.totalVolumeLbs,
          canonicalWorkouts: wearableWorkouts,
        });
        if (match) {
          s.linkedCanonicalWorkoutKey = match.canonicalKey;
          s.wearableSnapshot = match;
          await sb
            .from('workout_sessions')
            .update({
              linked_canonical_workout_key: match.canonicalKey,
              wearable_snapshot: match,
              updated_at: new Date().toISOString(),
            })
            .eq('id', s.id);
        }
      }
    }

    return NextResponse.json({
      success: true,
      migrationRequired: false,
      activeSession,
      completedSessions,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * POST /api/workouts/sessions
 * Starts a new live `in_progress` workout session and captures a fresh snapshot
 * of today's Fitbit Air Readiness Score & biometrics.
 */
export async function POST(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const body = (await req.json()) as {
      templateId?: string | null;
      title?: string;
      splitDay?: string;
      draftState?: Partial<ActiveWorkoutDraft>;
    };

    const today = getTodayDateStr();
    const nowIso = new Date().toISOString();
    const bioCtx = await loadBiometricsContext(sb);

    const readinessScore = bioCtx.readiness?.score || null;
    const biometricsSnapshot = {
      readinessScore,
      readinessTier: bioCtx.readiness?.tier || null,
      ...bioCtx.biometricsToday,
    };

    const { data: inserted, error } = await sb
      .from('workout_sessions')
      .insert({
        template_id: body.templateId || null,
        date: today,
        split_day: String(body.splitDay || body.title || 'General Training').trim(),
        title: String(body.title || body.splitDay || 'Workout Session').trim(),
        status: 'in_progress',
        started_at: nowIso,
        readiness_score_at_start: readinessScore,
        biometrics_snapshot: biometricsSnapshot,
        draft_state: body.draftState || {},
      })
      .select('*')
      .single();

    if (error || !inserted) {
      if (isMissingWorkoutTableError(error)) {
        return NextResponse.json(
          {
            success: false,
            migrationRequired: true,
            error:
              'Run web/supabase_migrations/add_live_workout_tracker_tables.sql in Supabase first.',
          },
          { status: 400 }
        );
      }
      throw error || new Error('Failed to start workout session');
    }

    return NextResponse.json({
      success: true,
      session: mapSessionRow(inserted as Record<string, unknown>),
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

/**
 * PATCH /api/workouts/sessions
 * - action: 'autosave' (default): persists draft_state + running totals for reload/device resilience
 * - action: 'discard': marks session discarded and cancels pending rest notifications
 * - action: 'complete': commits all completed sets to `workout_logs`, detects PRs, mirrors to Sheets,
 *   auto-checks `Gym Workout` habit, links Balance 2/Fitbit Air HR & kcal, and cancels pending ntfy alert
 */
export async function PATCH(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ success: false, error: 'Supabase not configured.' }, { status: 500 });
  }

  try {
    const body = (await req.json()) as {
      sessionId?: string;
      action?: 'autosave' | 'complete' | 'discard';
      title?: string;
      splitDay?: string;
      notes?: string;
      exercises?: LiveExerciseBlock[];
      draftState?: Partial<ActiveWorkoutDraft>;
      startedAt?: string;
    };

    const sessionId = String(body.sessionId || '').trim();
    if (!sessionId) {
      return NextResponse.json({ success: false, error: 'sessionId is required.' }, { status: 400 });
    }

    const action = body.action || 'autosave';

    if (action === 'discard') {
      await cancelNtfyForSession(sessionId);
      const { error } = await sb
        .from('workout_sessions')
        .update({
          status: 'discarded',
          ended_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq('id', sessionId);
      if (error) throw error;
      return NextResponse.json({ success: true, discardedId: sessionId });
    }

    const exercises = Array.isArray(body.exercises) ? body.exercises : [];

    // Compute live volume & set totals across completed sets
    let totalVolumeLbs = 0;
    let totalCompletedSets = 0;
    const rpes: number[] = [];

    for (const ex of exercises) {
      const cardio = isCardioExercise(ex.exerciseName);
      for (const s of ex.sets || []) {
        if (!s.completed) continue;
        totalCompletedSets++;
        if (!cardio && s.setType !== 'warmup') {
          totalVolumeLbs += s.weightLbs === 0 ? 175.2 * s.reps : s.weightLbs * s.reps;
        }
        if (typeof s.rpe === 'number' && !Number.isNaN(s.rpe) && s.rpe > 0) {
          rpes.push(s.rpe);
        }
      }
    }

    const avgRpe =
      rpes.length > 0
        ? Math.round((rpes.reduce((a, b) => a + b, 0) / rpes.length) * 10) / 10
        : null;

    if (action === 'autosave') {
      const { data: updated, error } = await sb
        .from('workout_sessions')
        .update({
          title: body.title || undefined,
          split_day: body.splitDay || undefined,
          notes: body.notes ?? undefined,
          total_volume_lbs: Math.round(totalVolumeLbs),
          total_sets: totalCompletedSets,
          avg_rpe: avgRpe,
          draft_state: body.draftState || { exercises, notes: body.notes || '' },
          updated_at: new Date().toISOString(),
        })
        .eq('id', sessionId)
        .select('*')
        .single();

      if (error) throw error;
      return NextResponse.json({
        success: true,
        session: mapSessionRow(updated as Record<string, unknown>),
      });
    }

    // === COMPLETE WORKOUT ===
    const { data: existingSession, error: fetchErr } = await sb
      .from('workout_sessions')
      .select('*')
      .eq('id', sessionId)
      .single();

    if (fetchErr || !existingSession) {
      return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
    }

    const startedAtIso = body.startedAt || String(existingSession.started_at);
    const endedAtIso = new Date().toISOString();
    const durationMins = Math.max(
      1,
      Math.round((Date.parse(endedAtIso) - Date.parse(startedAtIso)) / 60000)
    );
    const sessionDate = String(existingSession.date || getTodayDateStr()).slice(0, 10);
    const splitDay = String(body.splitDay || existingSession.split_day || 'General Training').trim();
    const clockStamp = formatEasternClockHHMMSS(endedAtIso);

    // Load prior historical PRs per exercise before inserting this session
    const priorLogs = await loadWorkoutLogsFromDb(sb, 1500);
    const bestE1rmBefore = new Map<string, number>();
    const bestBwRepsBefore = new Map<string, number>();
    for (const l of priorLogs) {
      if (l.sessionId === sessionId) continue;
      const key = l.exercise.trim().toLowerCase();
      bestE1rmBefore.set(key, Math.max(bestE1rmBefore.get(key) || 0, l.estimated1RM || 0));
      if (l.weightLbs === 0) {
        bestBwRepsBefore.set(key, Math.max(bestBwRepsBefore.get(key) || 0, l.reps || 0));
      }
    }

    const dbRowsToInsert: Array<Record<string, unknown>> = [];
    const sheetsRowsToAppend: string[][] = [];
    const newPrs: Array<{ exercise: string; weightLbs: number; reps: number; estimated1RM: number }> = [];

    for (const ex of exercises) {
      const exName = String(ex.exerciseName || '').trim();
      if (!exName) continue;
      const key = exName.toLowerCase();
      let setIdx = 0;

      for (const s of ex.sets || []) {
        if (!s.completed) continue;
        setIdx++;
        const weight = Number(s.weightLbs) || 0;
        const reps = Math.max(0, Math.round(Number(s.reps) || 0));
        if (weight === 0 && reps === 0) continue;

        const e1rm = calculateEpley1RM(weight, reps);
        let isPr = false;

        if (s.setType !== 'warmup') {
          const prevE1rm = bestE1rmBefore.get(key) || 0;
          const prevBw = bestBwRepsBefore.get(key) || 0;
          if (weight > 0 && prevE1rm > 0 && e1rm > prevE1rm) {
            isPr = true;
            bestE1rmBefore.set(key, e1rm);
            newPrs.push({ exercise: exName, weightLbs: weight, reps, estimated1RM: e1rm });
          } else if (weight === 0 && prevBw > 0 && reps > prevBw) {
            isPr = true;
            bestBwRepsBefore.set(key, reps);
            newPrs.push({ exercise: exName, weightLbs: 0, reps, estimated1RM: 0 });
          }
        }

        dbRowsToInsert.push({
          session_id: sessionId,
          date: sessionDate,
          split_day: splitDay,
          exercise: exName,
          set_number: setIdx,
          set_type: s.setType || 'working',
          weight_lbs: weight,
          reps,
          rpe: typeof s.rpe === 'number' && !Number.isNaN(s.rpe) ? s.rpe : null,
          rest_secs: s.restSecs || ex.restSecs || null,
          is_pr: isPr,
          notes: ex.notes || null,
          estimated_1rm: e1rm,
          timestamp: clockStamp,
          duration_mins: 0,
          gym_duration_mins: durationMins,
          distance_km: 0,
        });

        sheetsRowsToAppend.push([
          sessionDate,
          splitDay,
          exName,
          String(setIdx),
          String(weight),
          String(reps),
          String(e1rm),
          clockStamp,
          '0',
          String(durationMins),
          '0',
        ]);
      }
    }

    // Remove any previously written rows for this sessionId (idempotent finish)
    await sb.from('workout_logs').delete().eq('session_id', sessionId);

    if (dbRowsToInsert.length > 0) {
      const { error: logErr } = await sb.from('workout_logs').insert(dbRowsToInsert);
      if (logErr) throw logErr;
    }

    // Attempt immediate link with Amazfit Balance 2 / Fitbit Air canonical_workouts
    const wearableWorkouts = await loadRecentCanonicalWorkouts(sb, 3);
    const wearableLink: WearableSessionLink | null = matchCanonicalWearableWorkout({
      startedAt: startedAtIso,
      endedAt: endedAtIso,
      totalVolumeLbs: Math.round(totalVolumeLbs),
      canonicalWorkouts: wearableWorkouts,
    });

    const { data: finalizedSession, error: finErr } = await sb
      .from('workout_sessions')
      .update({
        status: 'completed',
        title: body.title || existingSession.title,
        split_day: splitDay,
        ended_at: endedAtIso,
        duration_mins: durationMins,
        total_volume_lbs: Math.round(totalVolumeLbs),
        total_sets: dbRowsToInsert.length,
        avg_rpe: avgRpe,
        pr_count: newPrs.length,
        notes: body.notes ?? existingSession.notes,
        linked_canonical_workout_key: wearableLink?.canonicalKey || null,
        wearable_snapshot: wearableLink || {},
        draft_state: {},
        updated_at: endedAtIso,
      })
      .eq('id', sessionId)
      .select('*')
      .single();

    if (finErr) throw finErr;

    // Best-effort side effects: cancel pending ntfy rest alert, auto-check Gym Workout habit, mirror Sheets
    await Promise.allSettled([
      cancelNtfyForSession(sessionId),
      autoCheckGymHabitForDates([sessionDate]),
      (async () => {
        if (sheetsRowsToAppend.length === 0) return;
        const sheets = getGoogleSheetsClient();
        await sheets.spreadsheets.values.append({
          spreadsheetId: SPREADSHEET_ID,
          range: 'workout_logs!A:K',
          valueInputOption: 'USER_ENTERED',
          requestBody: { values: sheetsRowsToAppend },
        });
      })(),
    ]);

    return NextResponse.json({
      success: true,
      session: mapSessionRow(finalizedSession as Record<string, unknown>),
      setsLogged: dbRowsToInsert.length,
      newPrs,
      wearableLink,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
