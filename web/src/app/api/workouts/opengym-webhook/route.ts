import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { getGoogleSheetsClient, SPREADSHEET_ID } from '@/lib/google-sheets';
import { autoCheckGymHabitForDates } from '@/lib/habit-automations';
import { getTodayDateStr } from '@/lib/date-utils';
import {
  calculateEpley1RM,
  isCardioExercise,
  matchCanonicalWearableWorkout,
} from '@/lib/workout-progression';
import { loadRecentCanonicalWorkouts, loadWorkoutLogsFromDb } from '@/lib/workout-server';
import { resolveMuscleGroup } from '../route';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export const SYSTEM_OPENGYM_CONFIG_UID = '__system_opengym_webhook_config__';
const KG_TO_LBS = 2.20462262185;

export interface OpenGymDeliveryRecord {
  deliveryId: string;
  eventType: string;
  receivedAt: string;
  ok: boolean;
  summary: string;
  test?: boolean;
  workoutId?: string;
}

interface StoredOpenGymConfig {
  signingSecret?: string;
  updatedAt?: string;
  totalSyncedWorkouts: number;
  totalSyncedWeighins: number;
  processedDeliveryIds: string[];
  processedWorkoutIds: string[];
  recentDeliveries: OpenGymDeliveryRecord[];
}

function defaultConfig(): StoredOpenGymConfig {
  return {
    totalSyncedWorkouts: 0,
    totalSyncedWeighins: 0,
    processedDeliveryIds: [],
    processedWorkoutIds: [],
    recentDeliveries: [],
  };
}

async function loadOpenGymConfig(): Promise<StoredOpenGymConfig> {
  const sb = supabaseAdmin || supabase;
  if (!sb) return defaultConfig();
  const { data } = await sb
    .from('school_items')
    .select('target_calendar')
    .eq('uid', SYSTEM_OPENGYM_CONFIG_UID)
    .maybeSingle();

  if (data?.target_calendar) {
    try {
      const parsed = JSON.parse(data.target_calendar) as Partial<StoredOpenGymConfig>;
      return {
        signingSecret: parsed.signingSecret || undefined,
        updatedAt: parsed.updatedAt || undefined,
        totalSyncedWorkouts: Number(parsed.totalSyncedWorkouts) || 0,
        totalSyncedWeighins: Number(parsed.totalSyncedWeighins) || 0,
        processedDeliveryIds: Array.isArray(parsed.processedDeliveryIds)
          ? parsed.processedDeliveryIds.slice(-200)
          : [],
        processedWorkoutIds: Array.isArray(parsed.processedWorkoutIds)
          ? parsed.processedWorkoutIds.slice(-200)
          : [],
        recentDeliveries: Array.isArray(parsed.recentDeliveries)
          ? parsed.recentDeliveries.slice(0, 20)
          : [],
      };
    } catch {
      return defaultConfig();
    }
  }
  return defaultConfig();
}

async function saveOpenGymConfig(cfg: StoredOpenGymConfig): Promise<void> {
  const sb = supabaseAdmin || supabase;
  if (!sb) throw new Error('Supabase not configured.');
  const payload = {
    uid: SYSTEM_OPENGYM_CONFIG_UID,
    title: 'System openGym Webhook Config',
    category: 'system',
    is_completed: false,
    is_scheduled: false,
    target_calendar: JSON.stringify({
      ...cfg,
      processedDeliveryIds: cfg.processedDeliveryIds.slice(-200),
      processedWorkoutIds: cfg.processedWorkoutIds.slice(-200),
      recentDeliveries: cfg.recentDeliveries.slice(0, 20),
      updatedAt: new Date().toISOString(),
    }),
    updated_at: new Date().toISOString(),
  };
  const { error } = await sb.from('school_items').upsert(payload, { onConflict: 'uid' });
  if (error) throw new Error(error.message);
}

function maskSecret(sec?: string): string | null {
  if (!sec || sec.length < 8) return sec ? '••••••••' : null;
  return `${sec.slice(0, 4)}••••••••${sec.slice(-4)}`;
}

/**
 * Verifies openGym's official `X-OpenGym-Signature: t=<unix>,v1=<hex>` header
 * using HMAC-SHA256 over `${t}.${rawBody}` with a ±5 minute replay window.
 */
function verifyOpenGymSignature(secret: string, rawBody: string, header: string | null): boolean {
  const m = /^t=(\d+),v1=([0-9a-f]{64})$/i.exec((header || '').trim());
  if (!m) return false;
  const ts = Number(m[1]);
  if (!Number.isFinite(ts) || Math.abs(Date.now() / 1000 - ts) > 300) return false;
  const want = crypto.createHmac('sha256', secret).update(`${m[1]}.${rawBody}`).digest();
  const got = Buffer.from(m[2], 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function toLbs(weight: number, unit?: string): number {
  if (!Number.isFinite(weight) || weight <= 0) return 0;
  const u = String(unit || 'lbs').toLowerCase();
  const lbs = u.startsWith('kg') ? weight * KG_TO_LBS : weight;
  return Math.round(lbs * 10) / 10;
}

function titleCaseExercise(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function inferSplitDay(workoutName: string, exerciseNames: string[]): string {
  const low = `${workoutName} ${exerciseNames.join(' ')}`.toLowerCase();
  if (/pull|back|bicep|row|lat/.test(workoutName.toLowerCase())) {
    return 'Pull (Back/Biceps)';
  }
  if (/leg|lower|squat|glute|quad|hamstring|calf/.test(workoutName.toLowerCase())) {
    return 'Legs & Abs (Thigh/Calf Focus)';
  }
  if (/push|chest|shoulder|tricep|bench/.test(workoutName.toLowerCase())) {
    return 'Push (Chest/Shoulders/Triceps)';
  }
  if (workoutName.trim()) return workoutName.trim();
  if (/squat|deadlift|lunge|leg press/.test(low)) return 'Legs & Abs (Thigh/Calf Focus)';
  if (/pull up|row|pulldown|curl/.test(low)) return 'Pull (Back/Biceps)';
  if (/bench|chest|tricep|lateral raise/.test(low)) return 'Push (Chest/Shoulders/Triceps)';
  return 'General Training';
}

function formatEasternClock(isoStr?: string): string {
  try {
    const d = isoStr ? new Date(isoStr) : new Date();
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

async function upsertBodyweightBiometric(dateStr: string, weightLbs: number): Promise<void> {
  const sb = supabaseAdmin || supabase;
  if (!sb || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr) || weightLbs < 60 || weightLbs > 400) return;
  const { data: existing } = await sb
    .from('biometrics')
    .select('date')
    .eq('date', dateStr)
    .maybeSingle();

  if (existing) {
    await sb
      .from('biometrics')
      .update({ bodyweight: weightLbs, updated_at: new Date().toISOString() })
      .eq('date', dateStr);
  } else {
    await sb.from('biometrics').insert({
      date: dateStr,
      bodyweight: weightLbs,
      updated_at: new Date().toISOString(),
    });
  }
}

export async function GET(req: NextRequest) {
  try {
    const cfg = await loadOpenGymConfig();
    const envSec = (process.env.OPENGYM_WEBHOOK_SECRET || '').trim();
    const activeSecret = cfg.signingSecret || envSec || '';
    const host = req.headers.get('host') || 'kevin-os-xr4m.vercel.app';
    const proto = host.includes('localhost') || host.startsWith('127.') ? 'http' : 'https';

    return NextResponse.json({
      success: true,
      configured: Boolean(activeSecret),
      secretSource: cfg.signingSecret ? 'saved_in_os' : envSec ? 'env' : 'none',
      secretMasked: maskSecret(activeSecret),
      webhookUrl: `${proto}://${host}/api/workouts/opengym-webhook`,
      totalSyncedWorkouts: cfg.totalSyncedWorkouts,
      totalSyncedWeighins: cfg.totalSyncedWeighins,
      recentDeliveries: cfg.recentDeliveries,
      updatedAt: cfg.updatedAt || null,
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load openGym config' },
      { status: 500 }
    );
  }
}

export async function PUT(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as { signingSecret?: string; clear?: boolean };
    const cfg = await loadOpenGymConfig();
    if (body.clear) {
      cfg.signingSecret = undefined;
    } else {
      const secret = String(body.signingSecret || '').trim();
      if (secret.length < 12) {
        return NextResponse.json(
          { success: false, error: 'Paste the full signing secret shown by openGym (at least 12 characters).' },
          { status: 400 }
        );
      }
      cfg.signingSecret = secret;
    }
    await saveOpenGymConfig(cfg);
    return NextResponse.json({
      success: true,
      configured: Boolean(cfg.signingSecret),
      secretMasked: maskSecret(cfg.signingSecret),
    });
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to save signing secret' },
      { status: 500 }
    );
  }
}

interface OpenGymSetSidePayload {
  weight?: number;
  reps?: number;
  seconds?: number;
  minutes?: number;
  distanceKm?: number;
  rpe?: number;
  rir?: number;
  warmup?: boolean;
}

interface OpenGymSetPayload extends OpenGymSetSidePayload {
  sides?: { left?: OpenGymSetSidePayload | number; right?: OpenGymSetSidePayload | number };
}

interface OpenGymExercisePayload {
  id?: string;
  name?: string;
  sets?: OpenGymSetPayload[];
}

interface OpenGymWebhookEnvelope {
  version?: number;
  id?: string;
  type?: string;
  test?: boolean;
  createdAt?: string;
  data?: {
    unit?: string;
    workout?: {
      id?: string;
      name?: string;
      date?: string;
      startedAt?: string;
      endedAt?: string;
      durationMin?: number;
      unit?: string;
      bodyweight?: number;
      totals?: { exercises?: number; sets?: number; reps?: number; volume?: number };
      exercises?: OpenGymExercisePayload[];
      records?: Array<{ id?: string; name?: string; weight?: number; reps?: number }>;
      note?: string;
    };
    records?: Array<{ id?: string; name?: string; weight?: number; reps?: number }>;
    weighin?: {
      date?: string;
      weight?: number;
      unit?: string;
    };
  };
}

export async function POST(req: NextRequest) {
  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return NextResponse.json({ ok: false, error: 'Supabase not configured' }, { status: 500 });
  }

  const rawBody = await req.text();
  const cfg = await loadOpenGymConfig();
  const expectedSecret = (cfg.signingSecret || process.env.OPENGYM_WEBHOOK_SECRET || '').trim();
  const sigHeader = req.headers.get('x-opengym-signature');

  if (!expectedSecret) {
    return NextResponse.json(
      {
        ok: false,
        error: 'openGym signing secret not saved in Kevin-OS yet. Paste it in /workouts -> openGym Live Sync first.',
      },
      { status: 401 }
    );
  }

  if (!verifyOpenGymSignature(expectedSecret, rawBody, sigHeader)) {
    return NextResponse.json(
      { ok: false, error: 'Invalid or expired X-OpenGym-Signature.' },
      { status: 401 }
    );
  }

  let envelope: OpenGymWebhookEnvelope;
  try {
    envelope = JSON.parse(rawBody) as OpenGymWebhookEnvelope;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body.' }, { status: 400 });
  }

  const eventType = String(req.headers.get('x-opengym-event') || envelope.type || 'unknown').trim();
  const deliveryId = String(
    req.headers.get('x-opengym-delivery') || envelope.id || `dlv_${Date.now()}`
  ).trim();
  const nowIso = new Date().toISOString();

  // Handle test events cleanly
  if (envelope.test) {
    cfg.recentDeliveries.unshift({
      deliveryId,
      eventType,
      receivedAt: nowIso,
      ok: true,
      test: true,
      summary: `Test webhook verified (${eventType})`,
    });
    await saveOpenGymConfig(cfg);
    return NextResponse.json({ ok: true, test: true, deliveryId });
  }

  // Idempotency guard against openGym retries
  if (cfg.processedDeliveryIds.includes(deliveryId)) {
    return NextResponse.json({ ok: true, duplicateDelivery: true, deliveryId });
  }

  try {
    let summary = `Received ${eventType}`;
    let workoutId: string | undefined;

    if (eventType === 'workout.finished' && envelope.data?.workout) {
      const w = envelope.data.workout;
      workoutId = w.id ? String(w.id) : undefined;
      const unit = w.unit || envelope.data.unit || 'lbs';
      const workoutDate = String(w.date || getTodayDateStr()).slice(0, 10);
      const startedAtIso = w.startedAt || nowIso;
      const endedAtIso = w.endedAt || nowIso;
      const durationMins = Math.max(
        1,
        Math.round(
          Number(w.durationMin) ||
            Math.max(1, (Date.parse(endedAtIso) - Date.parse(startedAtIso)) / 60000) ||
            45
        )
      );
      const exercises = Array.isArray(w.exercises) ? w.exercises : [];
      const exNames = exercises.map((e) => titleCaseExercise(e.name || '')).filter(Boolean);
      const splitDay = inferSplitDay(String(w.name || ''), exNames);
      const workoutTitle = String(w.name || splitDay).trim();
      const clockStamp = formatEasternClock(endedAtIso);
      const prNameSet = new Set(
        (w.records || []).map((r) => String(r.name || '').trim().toLowerCase()).filter(Boolean)
      );

      // Avoid double-importing the same workout ID if re-delivered with a new delivery ID
      if (workoutId && cfg.processedWorkoutIds.includes(workoutId)) {
        cfg.processedDeliveryIds.push(deliveryId);
        await saveOpenGymConfig(cfg);
        return NextResponse.json({ ok: true, duplicateWorkout: true, workoutId });
      }

      // Compute historical 1RMs for PR tagging in Kevin-OS
      const priorLogs = await loadWorkoutLogsFromDb(sb, 1500);
      const bestE1rmBefore = new Map<string, number>();
      for (const l of priorLogs) {
        const k = l.exercise.trim().toLowerCase();
        bestE1rmBefore.set(k, Math.max(bestE1rmBefore.get(k) || 0, l.estimated1RM || 0));
      }

      const dbRows: Array<Record<string, unknown>> = [];
      const sheetsRows: string[][] = [];
      let totalVolumeLbs = 0;
      const rpes: number[] = [];
      let prCount = 0;

      for (const ex of exercises) {
        const exName = titleCaseExercise(ex.name || '');
        if (!exName) continue;
        const exKey = exName.toLowerCase();
        const cardio = isCardioExercise(exName);
        let setNum = 0;

        for (const s of ex.sets || []) {
          setNum += 1;
          const leftSide = s.sides && typeof s.sides.left === 'object' ? s.sides.left : null;
          const rightSide = s.sides && typeof s.sides.right === 'object' ? s.sides.right : null;
          const rawWeight =
            Number(s.weight) ||
            Math.max(Number(leftSide?.weight) || 0, Number(rightSide?.weight) || 0);
          const weightLbs = toLbs(rawWeight, unit);

          let reps = Math.max(0, Math.round(Number(s.reps) || 0));
          if (reps === 0 && s.sides) {
            const leftReps = leftSide ? Number(leftSide.reps) || 0 : Number(s.sides.left) || 0;
            const rightReps = rightSide ? Number(rightSide.reps) || 0 : Number(s.sides.right) || 0;
            reps = Math.max(0, Math.round(Math.max(leftReps, rightReps)));
          }

          const rawMinutes =
            Number(s.minutes) ||
            Math.max(Number(leftSide?.minutes) || 0, Number(rightSide?.minutes) || 0);
          const rawSeconds =
            Number(s.seconds) ||
            Math.max(Number(leftSide?.seconds) || 0, Number(rightSide?.seconds) || 0);
          const durationSetMins =
            rawMinutes > 0
              ? Math.round(rawMinutes * 10) / 10
              : rawSeconds > 0
              ? Math.round((rawSeconds / 60) * 10) / 10
              : 0;
          const rawDistKm =
            Number(s.distanceKm) ||
            Math.max(Number(leftSide?.distanceKm) || 0, Number(rightSide?.distanceKm) || 0);
          const distanceKm = rawDistKm > 0 ? Math.round(rawDistKm * 100) / 100 : 0;

          if (weightLbs === 0 && reps === 0 && durationSetMins === 0 && distanceKm === 0) continue;

          const setType = s.warmup || leftSide?.warmup || rightSide?.warmup ? 'warmup' : 'working';
          const rawRpe = s.rpe ?? leftSide?.rpe ?? rightSide?.rpe;
          const rawRir = s.rir ?? leftSide?.rir ?? rightSide?.rir;
          let rpe: number | null = null;
          if (typeof rawRpe === 'number' && Number.isFinite(rawRpe) && rawRpe > 0) {
            rpe = Math.round(rawRpe * 10) / 10;
          } else if (typeof rawRir === 'number' && Number.isFinite(rawRir) && rawRir >= 0) {
            rpe = Math.round(Math.min(10, Math.max(5, 10 - rawRir)) * 10) / 10;
          }
          if (rpe !== null) rpes.push(rpe);

          const e1rm = calculateEpley1RM(weightLbs, reps);
          let isPr = false;
          if (setType !== 'warmup' && weightLbs > 0 && reps > 0) {
            const prevBest = bestE1rmBefore.get(exKey) || 0;
            if ((prevBest > 0 && e1rm > prevBest) || prNameSet.has(exKey)) {
              isPr = true;
              prCount += 1;
              bestE1rmBefore.set(exKey, Math.max(prevBest, e1rm));
              prNameSet.delete(exKey);
            }
          }

          if (!cardio && setType !== 'warmup') {
            totalVolumeLbs += weightLbs === 0 ? 175.2 * reps : weightLbs * reps;
          }

          dbRows.push({
            date: workoutDate,
            split_day: splitDay,
            exercise: exName,
            set_number: setNum,
            set_type: setType,
            weight_lbs: weightLbs,
            reps,
            rpe,
            is_pr: isPr,
            notes: w.note ? `[openGym] ${String(w.note).slice(0, 300)}` : '[openGym]',
            estimated_1rm: e1rm,
            timestamp: clockStamp,
            duration_mins: durationSetMins,
            gym_duration_mins: durationMins,
            distance_km: distanceKm,
          });

          sheetsRows.push([
            workoutDate,
            splitDay,
            exName,
            String(setNum),
            String(weightLbs),
            String(reps),
            String(e1rm),
            clockStamp,
            String(durationSetMins),
            String(durationMins),
            String(distanceKm),
          ]);
        }
      }

      const avgRpe =
        rpes.length > 0 ? Math.round((rpes.reduce((a, b) => a + b, 0) / rpes.length) * 10) / 10 : null;

      // Attempt automatic Amazfit Balance 2 / Fitbit Air wearable telemetry match!
      const wearableWorkouts = await loadRecentCanonicalWorkouts(sb, 3);
      const wearableLink = matchCanonicalWearableWorkout({
        startedAt: startedAtIso,
        endedAt: endedAtIso,
        totalVolumeLbs: Math.round(totalVolumeLbs),
        canonicalWorkouts: wearableWorkouts,
      });

      // Create completed workout_sessions row (best-effort if table exists)
      let createdSessionId: string | null = null;
      try {
        const { data: wsRow } = await sb
          .from('workout_sessions')
          .insert({
            date: workoutDate,
            split_day: splitDay,
            title: `${workoutTitle} (openGym)`,
            status: 'completed',
            started_at: startedAtIso,
            ended_at: endedAtIso,
            duration_mins: durationMins,
            total_volume_lbs: Math.round(totalVolumeLbs),
            total_sets: dbRows.length,
            avg_rpe: avgRpe,
            pr_count: prCount,
            notes: w.note ? String(w.note).slice(0, 500) : 'Synced automatically from openGym',
            linked_canonical_workout_key: wearableLink?.canonicalKey || null,
            wearable_snapshot: wearableLink || {},
            draft_state: { source: 'opengym', opengymWorkoutId: workoutId || null },
            updated_at: nowIso,
          })
          .select('id')
          .single();
        if (wsRow?.id) createdSessionId = String(wsRow.id);
      } catch {
        // non-fatal if workout_sessions table wasn't migrated
      }

      if (dbRows.length > 0) {
        const rowsWithSession = createdSessionId
          ? dbRows.map((r) => ({ ...r, session_id: createdSessionId }))
          : dbRows;
        const { error: insErr } = await sb.from('workout_logs').insert(rowsWithSession);
        if (insErr) {
          // Fallback without newer optional columns if schema is legacy
          const slimRows = dbRows.map((r) => ({
            date: r.date,
            split_day: r.split_day,
            exercise: r.exercise,
            set_number: r.set_number,
            weight_lbs: r.weight_lbs,
            reps: r.reps,
            estimated_1rm: r.estimated_1rm,
            timestamp: r.timestamp,
            duration_mins: r.duration_mins,
            gym_duration_mins: r.gym_duration_mins,
            distance_km: r.distance_km,
          }));
          await sb.from('workout_logs').insert(slimRows);
        }
      }

      // Side effects: auto-check Gym Workout habit, sync bodyweight if present, mirror Sheets
      const sideEffects: Array<Promise<unknown>> = [autoCheckGymHabitForDates([workoutDate])];
      if (Number(w.bodyweight) > 0) {
        sideEffects.push(upsertBodyweightBiometric(workoutDate, toLbs(Number(w.bodyweight), unit)));
      }
      if (sheetsRows.length > 0) {
        sideEffects.push(
          (async () => {
            const sheets = getGoogleSheetsClient();
            await sheets.spreadsheets.values.append({
              spreadsheetId: SPREADSHEET_ID,
              range: 'workout_logs!A:K',
              valueInputOption: 'USER_ENTERED',
              requestBody: { values: sheetsRows },
            });
          })()
        );
      }
      await Promise.allSettled(sideEffects);

      cfg.totalSyncedWorkouts += 1;
      if (workoutId) cfg.processedWorkoutIds.push(workoutId);
      const musclesHit = Array.from(new Set(exNames.map((n) => resolveMuscleGroup(n)))).slice(0, 3);
      summary = `Synced "${workoutTitle}" (${dbRows.length} sets · ${Math.round(totalVolumeLbs).toLocaleString()} lbs · ${durationMins}m${
        prCount > 0 ? ` · 🏆 ${prCount} PR` : ''
      }${musclesHit.length ? ` · ${musclesHit.join(', ')}` : ''}) + checked off Gym Habit`;
    } else if (eventType === 'weighin.logged' && envelope.data?.weighin) {
      const wi = envelope.data.weighin;
      const dateStr = String(wi.date || getTodayDateStr()).slice(0, 10);
      const lbs = toLbs(Number(wi.weight) || 0, wi.unit || envelope.data.unit || 'lbs');
      if (lbs > 0) {
        await upsertBodyweightBiometric(dateStr, lbs);
        cfg.totalSyncedWeighins += 1;
        summary = `Synced weigh-in: ${lbs} lbs on ${dateStr} → Biometrics`;
      }
    } else if (eventType === 'workout.pr') {
      const recs = envelope.data?.records || [];
      const unit = envelope.data?.unit || 'lbs';
      const names = recs
        .slice(0, 3)
        .map((r) => `${titleCaseExercise(r.name || 'Exercise')} (${toLbs(Number(r.weight) || 0, unit)} lbs × ${r.reps || 0})`)
        .join(', ');
      summary = `🏆 New PR recorded in openGym: ${names || 'Personal Record'}`;
    } else if (eventType === 'workout.started' && envelope.data?.workout) {
      workoutId = envelope.data.workout.id ? String(envelope.data.workout.id) : undefined;
      summary = `Started "${envelope.data.workout.name || 'Workout'}" in openGym`;
    }

    cfg.processedDeliveryIds.push(deliveryId);
    cfg.recentDeliveries.unshift({
      deliveryId,
      eventType,
      receivedAt: nowIso,
      ok: true,
      summary,
      workoutId,
    });
    await saveOpenGymConfig(cfg);

    return NextResponse.json({ ok: true, deliveryId, eventType, summary });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    cfg.recentDeliveries.unshift({
      deliveryId,
      eventType,
      receivedAt: nowIso,
      ok: false,
      summary: `Error: ${msg.slice(0, 160)}`,
    });
    await saveOpenGymConfig(cfg).catch(() => {});
    return NextResponse.json({ ok: false, error: msg }, { status: 500 });
  }
}
