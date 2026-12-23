import { SupabaseClient } from '@supabase/supabase-js';
import { getTimezoneOffsetStr } from '@/lib/date-utils';
import { computeDailyReadiness, ReadinessResult } from '@/lib/readiness';
import {
  calculateEpley1RM,
  isCardioExercise,
  resolveWorkoutMuscleGroup,
} from '@/lib/workout-progression';
import {
  MuscleRecoveryStatus,
  ProgressionStyle,
  RecentWearableActivity,
  RecommendedSplitPlan,
  SetType,
  WearableSessionLink,
  WorkoutAiDebrief,
  WorkoutLogEntry,
  WorkoutSessionRecord,
  WorkoutTemplate,
  WorkoutTemplateExercise,
} from '@/types/workout';

const TRACKED_MUSCLES = [
  'Chest',
  'Back',
  'Quads',
  'Hamstrings & Glutes',
  'Shoulders',
  'Biceps',
  'Triceps',
  'Abs/Core',
  'Calves',
];

export async function loadWorkoutLogsFromDb(
  sb: SupabaseClient,
  limit = 1500
): Promise<WorkoutLogEntry[]> {
  const { data: rows, error } = await sb
    .from('workout_logs')
    .select('*')
    .order('date', { ascending: false })
    .limit(limit);

  if (error || !rows) return [];

  const logs: WorkoutLogEntry[] = rows.map((r, i) => {
    const exercise = String(r.exercise || '').trim();
    const weight = parseFloat(String(r.weight_lbs ?? '0')) || 0;
    const reps = parseInt(String(r.reps ?? '0'), 10) || 0;
    const cardio = isCardioExercise(exercise);
    const effectiveVol = cardio ? 0 : weight === 0 ? 175.2 * reps : weight * reps;
    const muscleGroup = resolveWorkoutMuscleGroup(exercise);
    const rawSetType = String(r.set_type || 'working');
    const setType: SetType =
      rawSetType === 'warmup' || rawSetType === 'drop' || rawSetType === 'failure'
        ? rawSetType
        : 'working';
    const rpeVal = r.rpe !== null && r.rpe !== undefined ? Number(r.rpe) : null;

    return {
      id: r.id ? String(r.id) : `${r.date}_${exercise}_${r.set_number}_${i}`,
      sessionId: r.session_id ? String(r.session_id) : null,
      date: String(r.date || '').slice(0, 10),
      splitDay: String(r.split_day || 'General Training'),
      exercise,
      setNumber: parseInt(String(r.set_number ?? '1'), 10) || 1,
      setType,
      weightLbs: weight,
      reps,
      rpe: rpeVal !== null && !Number.isNaN(rpeVal) ? rpeVal : null,
      restSecs:
        r.rest_secs !== null && r.rest_secs !== undefined ? Number(r.rest_secs) : null,
      isPr: Boolean(r.is_pr),
      notes: r.notes ? String(r.notes) : null,
      estimated1RM:
        parseFloat(String(r.estimated_1rm ?? '0')) || calculateEpley1RM(weight, reps),
      timestamp: r.timestamp ? String(r.timestamp) : '',
      durationMins: parseFloat(String(r.duration_mins ?? '0')) || 0,
      gymDurationMins: parseFloat(String(r.gym_duration_mins ?? '60')) || 60,
      distanceKm: parseFloat(String(r.distance_km ?? '0')) || 0,
      effectiveVolume: Math.round(effectiveVol),
      muscleGroup,
    };
  });

  logs.sort((a, b) => {
    const cmp = b.date.localeCompare(a.date);
    if (cmp !== 0) return cmp;
    return a.setNumber - b.setNumber;
  });

  return logs;
}

export function computeMuscleRecoveryFromLogs(
  logsNewestFirst: WorkoutLogEntry[],
  now = new Date()
): MuscleRecoveryStatus[] {
  const muscleMap = new Map<string, WorkoutLogEntry[]>();
  for (const log of logsNewestFirst) {
    if (log.setType === 'warmup') continue;
    const arr = muscleMap.get(log.muscleGroup) || [];
    arr.push(log);
    muscleMap.set(log.muscleGroup, arr);
  }

  return TRACKED_MUSCLES.map((muscle) => {
    const setsOfMuscle = muscleMap.get(muscle) || [];
    if (setsOfMuscle.length === 0) {
      return {
        muscleGroup: muscle,
        lastTrainedDate: null,
        hoursElapsed: null,
        status: 'fresh',
        lastExercises: [],
      };
    }

    const mostRecentSet = setsOfMuscle[0];
    let hoursElapsed: number | null = null;
    try {
      const tzOffset = getTimezoneOffsetStr(mostRecentSet.date);
      const timeStr =
        mostRecentSet.timestamp && /^\d{2}:\d{2}(:\d{2})?$/.test(mostRecentSet.timestamp)
          ? mostRecentSet.timestamp.length === 5
            ? `${mostRecentSet.timestamp}:00`
            : mostRecentSet.timestamp
          : '12:00:00';
      const sDate = new Date(`${mostRecentSet.date}T${timeStr}${tzOffset}`);
      const diffMs = now.getTime() - sDate.getTime();
      hoursElapsed = Math.max(0, Math.floor(diffMs / (1000 * 60 * 60)));
    } catch {
      hoursElapsed = null;
    }

    let status: 'fresh' | 'recovering' | 'fatigued' = 'fresh';
    if (hoursElapsed !== null) {
      if (hoursElapsed < 24) status = 'fatigued';
      else if (hoursElapsed <= 72) status = 'recovering';
      else status = 'fresh';
    }

    const recentExercises: string[] = [];
    const seen = new Set<string>();
    for (const s of setsOfMuscle) {
      if (s.date !== mostRecentSet.date) break;
      if (!seen.has(s.exercise)) {
        seen.add(s.exercise);
        recentExercises.push(s.exercise);
      }
    }

    return {
      muscleGroup: muscle,
      lastTrainedDate: mostRecentSet.date,
      hoursElapsed,
      status,
      lastExercises: recentExercises,
    };
  });
}

export async function loadBiometricsContext(sb: SupabaseClient): Promise<{
  readiness: ReadinessResult | null;
  biometricsToday: RecommendedSplitPlan['biometricsToday'];
  recentBiometricsRows: Array<Record<string, unknown>>;
}> {
  try {
    const { data: bioRows } = await sb
      .from('biometrics')
      .select(
        'date, sleep_hours, deep_sleep_mins, rem_sleep_mins, sleep_efficiency, hrv, rhr, spo2_pct, skin_temp_delta_c, steps, workout_duration, workout_calories'
      )
      .order('date', { ascending: false })
      .limit(16);

    const rows = (bioRows || []) as Array<Record<string, unknown>>;
    if (rows.length === 0) {
      return {
        readiness: null,
        biometricsToday: {
          sleepHours: null,
          deepSleepMins: null,
          remSleepMins: null,
          hrv: null,
          rhr: null,
          spo2: null,
          date: null,
        },
        recentBiometricsRows: [],
      };
    }

    const readiness = computeDailyReadiness(
      rows.map((r) => ({
        date: String(r.date || ''),
        sleep_hours: r.sleep_hours !== null ? Number(r.sleep_hours) : null,
        deep_sleep_mins: r.deep_sleep_mins !== null && r.deep_sleep_mins !== undefined ? Number(r.deep_sleep_mins) : null,
        rem_sleep_mins: r.rem_sleep_mins !== null && r.rem_sleep_mins !== undefined ? Number(r.rem_sleep_mins) : null,
        sleep_efficiency: r.sleep_efficiency !== null && r.sleep_efficiency !== undefined ? Number(r.sleep_efficiency) : null,
        hrv: r.hrv !== null ? Number(r.hrv) : null,
        rhr: r.rhr !== null ? Number(r.rhr) : null,
        steps: r.steps !== null ? Number(r.steps) : null,
        workout_duration: r.workout_duration !== null ? Number(r.workout_duration) : null,
        workout_calories: r.workout_calories !== null ? Number(r.workout_calories) : null,
        spo2_pct: r.spo2_pct !== null && r.spo2_pct !== undefined ? Number(r.spo2_pct) : null,
        skin_temp_delta_c: r.skin_temp_delta_c !== null && r.skin_temp_delta_c !== undefined ? Number(r.skin_temp_delta_c) : null,
      }))
    );

    const latestWithData =
      rows.find(
        (r) =>
          Number(r.sleep_hours || 0) > 0 ||
          Number(r.hrv || 0) > 0 ||
          Number(r.rhr || 0) > 0
      ) || rows[0];

    return {
      readiness,
      biometricsToday: {
        sleepHours:
          latestWithData.sleep_hours !== null && latestWithData.sleep_hours !== undefined
            ? Number(latestWithData.sleep_hours)
            : null,
        deepSleepMins:
          latestWithData.deep_sleep_mins !== null && latestWithData.deep_sleep_mins !== undefined
            ? Number(latestWithData.deep_sleep_mins)
            : null,
        remSleepMins:
          latestWithData.rem_sleep_mins !== null && latestWithData.rem_sleep_mins !== undefined
            ? Number(latestWithData.rem_sleep_mins)
            : null,
        hrv:
          latestWithData.hrv !== null && latestWithData.hrv !== undefined
            ? Number(latestWithData.hrv)
            : null,
        rhr:
          latestWithData.rhr !== null && latestWithData.rhr !== undefined
            ? Number(latestWithData.rhr)
            : null,
        spo2:
          latestWithData.spo2_pct !== null && latestWithData.spo2_pct !== undefined
            ? Number(latestWithData.spo2_pct)
            : null,
        date: latestWithData.date ? String(latestWithData.date).slice(0, 10) : null,
      },
      recentBiometricsRows: rows,
    };
  } catch {
    return {
      readiness: null,
      biometricsToday: {
        sleepHours: null,
        deepSleepMins: null,
        remSleepMins: null,
        hrv: null,
        rhr: null,
        spo2: null,
        date: null,
      },
      recentBiometricsRows: [],
    };
  }
}

export async function loadRecentCanonicalWorkouts(
  sb: SupabaseClient,
  days = 14
): Promise<RecentWearableActivity[]> {
  try {
    const since = new Date(Date.now() - days * 86400 * 1000).toISOString().slice(0, 10);
    const { data, error } = await sb
      .from('canonical_workouts')
      .select(
        'canonical_key, local_date, activity_type, display_name, start_time, end_time, duration_sec, active_kcal, avg_hr, max_hr, primary_source'
      )
      .gte('local_date', since)
      .order('start_time', { ascending: false })
      .limit(50);

    if (error || !data) return [];

    return data.map((w) => ({
      canonicalKey: String(w.canonical_key),
      localDate: String(w.local_date).slice(0, 10),
      activityType: String(w.activity_type || 'Workout'),
      displayName: String(w.display_name || w.activity_type || 'Workout'),
      durationMins: Math.max(1, Math.round((Number(w.duration_sec) || 0) / 60)),
      avgHr: w.avg_hr !== null && w.avg_hr !== undefined ? Math.round(Number(w.avg_hr)) : null,
      maxHr: w.max_hr !== null && w.max_hr !== undefined ? Math.round(Number(w.max_hr)) : null,
      activeKcal:
        w.active_kcal !== null && w.active_kcal !== undefined
          ? Math.round(Number(w.active_kcal))
          : null,
      primarySource: String(w.primary_source || 'other'),
      startTime: String(w.start_time),
      endTime: String(w.end_time),
    }));
  } catch {
    return [];
  }
}

export function mapTemplateRows(
  templateRows: Array<Record<string, unknown>>,
  exerciseRows: Array<Record<string, unknown>>
): WorkoutTemplate[] {
  const exByTemplate = new Map<string, WorkoutTemplateExercise[]>();
  for (const r of exerciseRows) {
    const tplId = String(r.template_id);
    const styleRaw = String(r.progression_style || 'double_progression');
    const progressionStyle: ProgressionStyle =
      styleRaw === 'linear_strength' ||
      styleRaw === 'bodyweight_reps' ||
      styleRaw === 'cardio'
        ? styleRaw
        : 'double_progression';

    const item: WorkoutTemplateExercise = {
      id: String(r.id),
      templateId: tplId,
      exerciseName: String(r.exercise_name),
      muscleGroup: String(r.muscle_group || resolveWorkoutMuscleGroup(String(r.exercise_name))),
      sortOrder: Number(r.sort_order) || 0,
      targetSets: Number(r.target_sets) || 3,
      repRangeMin: Number(r.rep_range_min) || 6,
      repRangeMax: Number(r.rep_range_max) || 10,
      targetRpe: Number(r.target_rpe) || 8.0,
      defaultRestSecs: Number(r.default_rest_secs) || 120,
      weightIncrementLbs: Number(r.weight_increment_lbs) || 5.0,
      progressionStyle,
      supersetGroup: r.superset_group ? String(r.superset_group) : null,
      notes: r.notes ? String(r.notes) : null,
    };

    const arr = exByTemplate.get(tplId) || [];
    arr.push(item);
    exByTemplate.set(tplId, arr);
  }

  for (const arr of exByTemplate.values()) {
    arr.sort((a, b) => a.sortOrder - b.sortOrder);
  }

  return templateRows
    .map((t) => ({
      id: String(t.id),
      name: String(t.name),
      splitDay: String(t.split_day),
      targetMuscles: Array.isArray(t.target_muscles) ? t.target_muscles.map(String) : [],
      defaultRestSecs: Number(t.default_rest_secs) || 120,
      color: String(t.color || 'cyan'),
      sortOrder: Number(t.sort_order) || 0,
      isArchived: Boolean(t.is_archived),
      notes: t.notes ? String(t.notes) : null,
      exercises: exByTemplate.get(String(t.id)) || [],
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder);
}

export function mapSessionRow(r: Record<string, unknown>): WorkoutSessionRecord {
  const rawWearable = r.wearable_snapshot as Record<string, unknown> | null;
  const wearableSnapshot: WearableSessionLink | null =
    rawWearable && typeof rawWearable === 'object' && rawWearable.canonicalKey
      ? (rawWearable as unknown as WearableSessionLink)
      : null;

  const rawDebrief = r.ai_debrief as Record<string, unknown> | null;
  const aiDebrief: WorkoutAiDebrief | null =
    rawDebrief && typeof rawDebrief === 'object' && rawDebrief.headline
      ? (rawDebrief as unknown as WorkoutAiDebrief)
      : null;

  const statusRaw = String(r.status || 'in_progress');
  const status: WorkoutSessionRecord['status'] =
    statusRaw === 'completed' || statusRaw === 'discarded' ? statusRaw : 'in_progress';

  return {
    id: String(r.id),
    templateId: r.template_id ? String(r.template_id) : null,
    date: String(r.date || '').slice(0, 10),
    splitDay: String(r.split_day || 'General Training'),
    title: r.title ? String(r.title) : null,
    status,
    startedAt: String(r.started_at || new Date().toISOString()),
    endedAt: r.ended_at ? String(r.ended_at) : null,
    durationMins: Number(r.duration_mins) || 0,
    totalVolumeLbs: Number(r.total_volume_lbs) || 0,
    totalSets: Number(r.total_sets) || 0,
    avgRpe: r.avg_rpe !== null && r.avg_rpe !== undefined ? Number(r.avg_rpe) : null,
    prCount: Number(r.pr_count) || 0,
    readinessScoreAtStart:
      r.readiness_score_at_start !== null && r.readiness_score_at_start !== undefined
        ? Number(r.readiness_score_at_start)
        : null,
    biometricsSnapshot:
      r.biometrics_snapshot && typeof r.biometrics_snapshot === 'object'
        ? (r.biometrics_snapshot as Record<string, unknown>)
        : {},
    linkedCanonicalWorkoutKey: r.linked_canonical_workout_key
      ? String(r.linked_canonical_workout_key)
      : null,
    wearableSnapshot,
    draftState:
      r.draft_state && typeof r.draft_state === 'object'
        ? (r.draft_state as WorkoutSessionRecord['draftState'])
        : null,
    aiDebrief,
    notes: r.notes ? String(r.notes) : null,
  };
}
