import { SupabaseClient } from '@supabase/supabase-js';
import {
  inferStrengthDefaultsForExercise,
  isCardioExercise,
  resolveWorkoutMuscleGroup,
} from '@/lib/workout-progression';

export interface ExerciseCatalogItem {
  name: string;
  muscleGroup: string;
  equipment: string;
}

export const EXERCISE_LIBRARY: ExerciseCatalogItem[] = [
  // Chest
  { name: 'Bench Press (Smith Machine)', muscleGroup: 'Chest', equipment: 'Smith Machine' },
  { name: 'Bench Press (Barbell)', muscleGroup: 'Chest', equipment: 'Barbell' },
  { name: 'Incline Bench Press (Dumbbell)', muscleGroup: 'Chest', equipment: 'Dumbbell' },
  { name: 'Incline Bench Press (Smith Machine)', muscleGroup: 'Chest', equipment: 'Smith Machine' },
  { name: 'Cable Fly Crossovers', muscleGroup: 'Chest', equipment: 'Cable' },
  { name: 'Chest Press (Machine)', muscleGroup: 'Chest', equipment: 'Machine' },
  { name: 'Pec Deck Fly', muscleGroup: 'Chest', equipment: 'Machine' },
  // Shoulders
  { name: 'Lateral Raise (Cable)', muscleGroup: 'Shoulders', equipment: 'Cable' },
  { name: 'Lateral Raise (Dumbbell)', muscleGroup: 'Shoulders', equipment: 'Dumbbell' },
  { name: 'Seated Overhead Press (Dumbbell)', muscleGroup: 'Shoulders', equipment: 'Dumbbell' },
  { name: 'Overhead Press (Barbell)', muscleGroup: 'Shoulders', equipment: 'Barbell' },
  { name: 'Rear Delt Fly (Cable)', muscleGroup: 'Shoulders', equipment: 'Cable' },
  // Triceps
  { name: 'Cross-Body Cable Triceps Extension', muscleGroup: 'Triceps', equipment: 'Cable' },
  { name: 'Overhead Triceps Extension (Cable)', muscleGroup: 'Triceps', equipment: 'Cable' },
  { name: 'Triceps Pushdown (Rope)', muscleGroup: 'Triceps', equipment: 'Cable' },
  { name: 'Skull Crusher (EZ Bar)', muscleGroup: 'Triceps', equipment: 'Barbell' },
  { name: 'Dip (Weighted)', muscleGroup: 'Triceps', equipment: 'Bodyweight' },
  // Back
  { name: 'Bent Over Row (Barbell)', muscleGroup: 'Back', equipment: 'Barbell' },
  { name: 'Pull Up', muscleGroup: 'Back', equipment: 'Bodyweight' },
  { name: 'Straight Arm Lat Pulldown (Cable)', muscleGroup: 'Back', equipment: 'Cable' },
  { name: 'Face Pull', muscleGroup: 'Back', equipment: 'Cable' },
  { name: 'Shrug (Barbell)', muscleGroup: 'Back', equipment: 'Barbell' },
  { name: 'Lat Pulldown (Wide Grip)', muscleGroup: 'Back', equipment: 'Cable' },
  { name: 'Seated Cable Row', muscleGroup: 'Back', equipment: 'Cable' },
  { name: 'Chest-Supported Row (Machine)', muscleGroup: 'Back', equipment: 'Machine' },
  // Biceps
  { name: 'Spider Zottman Curl', muscleGroup: 'Biceps', equipment: 'Dumbbell' },
  { name: 'Seated Incline Curl (Dumbbell)', muscleGroup: 'Biceps', equipment: 'Dumbbell' },
  { name: 'Hammer Curl (Cable)', muscleGroup: 'Biceps', equipment: 'Cable' },
  { name: 'Hammer Curl (Dumbbell)', muscleGroup: 'Biceps', equipment: 'Dumbbell' },
  { name: 'Preacher Curl (EZ Bar)', muscleGroup: 'Biceps', equipment: 'Barbell' },
  { name: 'Bayesian Cable Curl', muscleGroup: 'Biceps', equipment: 'Cable' },
  // Quads
  { name: 'Squat (Barbell)', muscleGroup: 'Quads', equipment: 'Barbell' },
  { name: 'Bulgarian Split Squat (Dumbbell)', muscleGroup: 'Quads', equipment: 'Dumbbell' },
  { name: 'Leg Press', muscleGroup: 'Quads', equipment: 'Machine' },
  { name: 'Hack Squat', muscleGroup: 'Quads', equipment: 'Machine' },
  { name: 'Leg Extension (Machine)', muscleGroup: 'Quads', equipment: 'Machine' },
  // Hamstrings & Glutes
  { name: 'Romanian Deadlift (Barbell)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Barbell' },
  { name: 'Standing Leg Curls', muscleGroup: 'Hamstrings & Glutes', equipment: 'Machine' },
  { name: 'Romanian Deadlift (Dumbbell)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Dumbbell' },
  { name: 'Seated Leg Curl (Machine)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Machine' },
  { name: 'Lying Leg Curl (Machine)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Machine' },
  { name: 'Hip Thrust (Barbell)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Barbell' },
  // Calves
  { name: 'Standing Calf Raise (Barbell)', muscleGroup: 'Calves', equipment: 'Barbell' },
  { name: 'Standing Calf Raise (Dumbbell)', muscleGroup: 'Calves', equipment: 'Dumbbell' },
  { name: 'Standing Calf Raise (Machine)', muscleGroup: 'Calves', equipment: 'Machine' },
  { name: 'Seated Calf Raise', muscleGroup: 'Calves', equipment: 'Machine' },
  // Abs / Core
  { name: 'Hanging Knee Raise', muscleGroup: 'Abs/Core', equipment: 'Bodyweight' },
  { name: 'Cable Twist (Up to down)', muscleGroup: 'Abs/Core', equipment: 'Cable' },
  { name: 'Cable Crunch', muscleGroup: 'Abs/Core', equipment: 'Cable' },
  { name: 'Ab Wheel Rollout', muscleGroup: 'Abs/Core', equipment: 'Bodyweight' },
];

interface SeedTemplateSpec {
  name: string;
  splitDay: string;
  color: string;
  targetMuscles: string[];
  defaultRestSecs: number;
  sortOrder: number;
  fallbackExercises: string[];
}

const DEFAULT_SPLIT_SPECS: SeedTemplateSpec[] = [
  {
    name: 'Push',
    splitDay: 'Push (Chest/Shoulders/Triceps)',
    color: 'cyan',
    targetMuscles: ['Chest', 'Shoulders', 'Triceps'],
    defaultRestSecs: 150,
    sortOrder: 0,
    fallbackExercises: [
      'Bench Press (Smith Machine)',
      'Incline Bench Press (Dumbbell)',
      'Cable Fly Crossovers',
      'Lateral Raise (Cable)',
      'Cross-Body Cable Triceps Extension',
    ],
  },
  {
    name: 'Pull',
    splitDay: 'Pull (Back/Biceps)',
    color: 'emerald',
    targetMuscles: ['Back', 'Biceps'],
    defaultRestSecs: 150,
    sortOrder: 1,
    fallbackExercises: [
      'Bent Over Row (Barbell)',
      'Pull Up',
      'Straight Arm Lat Pulldown (Cable)',
      'Face Pull',
      'Shrug (Barbell)',
      'Spider Zottman Curl',
    ],
  },
  {
    name: 'Legs & Abs',
    splitDay: 'Legs & Abs (Thigh/Calf Focus)',
    color: 'purple',
    targetMuscles: ['Quads', 'Hamstrings & Glutes', 'Calves', 'Abs/Core'],
    defaultRestSecs: 180,
    sortOrder: 2,
    fallbackExercises: [
      'Squat (Barbell)',
      'Romanian Deadlift (Barbell)',
      'Bulgarian Split Squat (Dumbbell)',
      'Standing Leg Curls',
      'Standing Calf Raise (Barbell)',
      'Hanging Knee Raise',
      'Cable Twist (Up to down)',
    ],
  },
];

function classifySplitBucket(
  splitDay: string,
  muscleGroup: string
): 'Push' | 'Pull' | 'Legs & Abs' | null {
  const s = splitDay.toLowerCase();
  if (/push|chest|shoulder|tricep/.test(s)) return 'Push';
  if (/pull|back|bicep/.test(s)) return 'Pull';
  if (/leg|lower|squat|ab/.test(s)) return 'Legs & Abs';

  if (muscleGroup === 'Chest' || muscleGroup === 'Shoulders' || muscleGroup === 'Triceps') {
    return 'Push';
  }
  if (muscleGroup === 'Back' || muscleGroup === 'Biceps') return 'Pull';
  if (
    muscleGroup === 'Quads' ||
    muscleGroup === 'Hamstrings & Glutes' ||
    muscleGroup === 'Calves' ||
    muscleGroup === 'Abs/Core'
  ) {
    return 'Legs & Abs';
  }
  return null;
}

/**
 * Seeds (or refreshes when replaceExisting = true) Kevin's Push / Pull / Legs & Abs
 * templates from the MOST RECENT full session of each split in `workout_logs`,
 * preserving exact current exercises & set counts while excluding retired lifts and cardio.
 */
export async function seedWorkoutTemplatesFromHistory(
  sb: SupabaseClient,
  options: { replaceExisting?: boolean } = {}
): Promise<number> {
  const { data: existingTemplates, error: checkErr } = await sb
    .from('workout_templates')
    .select('id, name, split_day')
    .eq('is_archived', false);

  if (checkErr) {
    throw checkErr;
  }
  if (!options.replaceExisting && existingTemplates && existingTemplates.length > 0) {
    return 0;
  }

  // Fetch recent workout_logs newest first
  const { data: logs } = await sb
    .from('workout_logs')
    .select('date, split_day, exercise, set_number')
    .order('date', { ascending: false })
    .order('set_number', { ascending: true })
    .limit(1500);

  // Group rows by date + split bucket so we can pick the exact MOST RECENT full session per split
  const sessionsByBucket = new Map<
    string,
    Map<string, Map<string, number>>
  >();

  for (const row of logs || []) {
    const exercise = String(row.exercise || '').trim();
    if (!exercise || isCardioExercise(exercise)) continue;
    const muscleGroup = resolveWorkoutMuscleGroup(exercise);
    const bucket = classifySplitBucket(String(row.split_day || ''), muscleGroup);
    if (!bucket) continue;

    const d = String(row.date || '').slice(0, 10);
    if (!sessionsByBucket.has(bucket)) sessionsByBucket.set(bucket, new Map());
    const dateMap = sessionsByBucket.get(bucket)!;
    if (!dateMap.has(d)) dateMap.set(d, new Map());
    const exMap = dateMap.get(d)!;
    const setN = Number(row.set_number) || 1;
    exMap.set(exercise, Math.max(exMap.get(exercise) || 0, setN));
  }

  const existingByName = new Map(
    (existingTemplates || []).map((t) => [String(t.name).trim().toLowerCase(), String(t.id)])
  );

  let touchedTemplates = 0;

  for (const spec of DEFAULT_SPLIT_SPECS) {
    // Pick the newest date for this split that has >= 3 exercises (a full session)
    const dateMap = sessionsByBucket.get(spec.name);
    let latestExercises: Array<{ name: string; sets: number }> = [];

    if (dateMap && dateMap.size > 0) {
      const sortedDates = Array.from(dateMap.entries()).sort((a, b) => b[0].localeCompare(a[0]));
      const chosen =
        sortedDates.find(([, exMap]) => exMap.size >= 3) || sortedDates[0];

      if (chosen) {
        const [, exMap] = chosen;
        const scored = Array.from(exMap.entries()).map(([name, sets]) => {
          const d = inferStrengthDefaultsForExercise(name);
          const isAbs = d.muscleGroup === 'Abs/Core';
          const isPullUp = /pull up|chin up/i.test(name);
          const priority = isAbs
            ? 0
            : d.defaultRestSecs >= 180
            ? 5
            : isPullUp
            ? 4
            : d.defaultRestSecs >= 120
            ? 3
            : 2;
          return { name, sets: Math.max(2, Math.min(6, sets || d.targetSets)), priority };
        });
        scored.sort((a, b) => b.priority - a.priority);
        latestExercises = scored.map((s) => ({ name: s.name, sets: s.sets }));
      }
    }

    if (latestExercises.length === 0) {
      latestExercises = spec.fallbackExercises.map((name) => ({
        name,
        sets: inferStrengthDefaultsForExercise(name).targetSets,
      }));
    }

    let templateId = existingByName.get(spec.name.toLowerCase());
    if (templateId) {
      await sb
        .from('workout_templates')
        .update({
          split_day: spec.splitDay,
          target_muscles: spec.targetMuscles,
          default_rest_secs: spec.defaultRestSecs,
          color: spec.color,
          sort_order: spec.sortOrder,
          notes: 'Synced to your latest Hevy sessions with RPE double progression.',
          updated_at: new Date().toISOString(),
        })
        .eq('id', templateId);

      await sb.from('workout_template_exercises').delete().eq('template_id', templateId);
    } else {
      const { data: insertedTpl, error: tplErr } = await sb
        .from('workout_templates')
        .insert({
          name: spec.name,
          split_day: spec.splitDay,
          target_muscles: spec.targetMuscles,
          default_rest_secs: spec.defaultRestSecs,
          color: spec.color,
          sort_order: spec.sortOrder,
          notes: 'Synced to your latest Hevy sessions with RPE double progression.',
        })
        .select('id')
        .single();

      if (tplErr || !insertedTpl?.id) {
        throw tplErr || new Error(`Failed to seed template ${spec.name}`);
      }
      templateId = String(insertedTpl.id);
    }

    touchedTemplates++;

    const exerciseRows = latestExercises.map((ex, idx) => {
      const d = inferStrengthDefaultsForExercise(ex.name);
      return {
        template_id: templateId,
        exercise_name: ex.name,
        muscle_group: d.muscleGroup,
        sort_order: idx,
        target_sets: ex.sets,
        rep_range_min: d.repRangeMin,
        rep_range_max: d.repRangeMax,
        target_rpe: d.targetRpe,
        default_rest_secs: d.defaultRestSecs,
        weight_increment_lbs: d.weightIncrementLbs,
        progression_style: d.progressionStyle,
      };
    });

    if (exerciseRows.length > 0) {
      const { error: exErr } = await sb.from('workout_template_exercises').insert(exerciseRows);
      if (exErr) throw exErr;
    }
  }

  return touchedTemplates;
}
