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
  { name: 'Chest Press (Machine)', muscleGroup: 'Chest', equipment: 'Machine' },
  { name: 'Cable Fly (High to Low)', muscleGroup: 'Chest', equipment: 'Cable' },
  { name: 'Pec Deck Fly', muscleGroup: 'Chest', equipment: 'Machine' },
  // Shoulders
  { name: 'Seated Overhead Press (Dumbbell)', muscleGroup: 'Shoulders', equipment: 'Dumbbell' },
  { name: 'Overhead Press (Barbell)', muscleGroup: 'Shoulders', equipment: 'Barbell' },
  { name: 'Lateral Raise (Cable)', muscleGroup: 'Shoulders', equipment: 'Cable' },
  { name: 'Lateral Raise (Dumbbell)', muscleGroup: 'Shoulders', equipment: 'Dumbbell' },
  { name: 'Rear Delt Fly (Cable)', muscleGroup: 'Shoulders', equipment: 'Cable' },
  // Triceps
  { name: 'Overhead Triceps Extension (Cable)', muscleGroup: 'Triceps', equipment: 'Cable' },
  { name: 'Triceps Pushdown (Rope)', muscleGroup: 'Triceps', equipment: 'Cable' },
  { name: 'Skull Crusher (EZ Bar)', muscleGroup: 'Triceps', equipment: 'Barbell' },
  { name: 'Dip (Weighted)', muscleGroup: 'Triceps', equipment: 'Bodyweight' },
  // Back
  { name: 'Bent Over Row (Barbell)', muscleGroup: 'Back', equipment: 'Barbell' },
  { name: 'Pull Up', muscleGroup: 'Back', equipment: 'Bodyweight' },
  { name: 'Lat Pulldown (Wide Grip)', muscleGroup: 'Back', equipment: 'Cable' },
  { name: 'Seated Cable Row', muscleGroup: 'Back', equipment: 'Cable' },
  { name: 'Chest-Supported Row (Machine)', muscleGroup: 'Back', equipment: 'Machine' },
  { name: 'Face Pull', muscleGroup: 'Back', equipment: 'Cable' },
  // Biceps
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
  { name: 'Romanian Deadlift (Dumbbell)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Dumbbell' },
  { name: 'Seated Leg Curl (Machine)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Machine' },
  { name: 'Lying Leg Curl (Machine)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Machine' },
  { name: 'Hip Thrust (Barbell)', muscleGroup: 'Hamstrings & Glutes', equipment: 'Barbell' },
  // Calves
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
      'Seated Overhead Press (Dumbbell)',
      'Lateral Raise (Cable)',
      'Overhead Triceps Extension (Cable)',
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
      'Face Pull',
      'Seated Incline Curl (Dumbbell)',
      'Hammer Curl (Cable)',
    ],
  },
  {
    name: 'Legs & Abs',
    splitDay: 'Legs & Abs',
    color: 'purple',
    targetMuscles: ['Quads', 'Hamstrings & Glutes', 'Calves', 'Abs/Core'],
    defaultRestSecs: 180,
    sortOrder: 2,
    fallbackExercises: [
      'Squat (Barbell)',
      'Romanian Deadlift (Barbell)',
      'Bulgarian Split Squat (Dumbbell)',
      'Standing Calf Raise (Dumbbell)',
      'Hanging Knee Raise',
      'Cable Twist (Up to down)',
    ],
  },
];

function classifySplitBucket(splitDay: string, muscleGroup: string): 'Push' | 'Pull' | 'Legs & Abs' | null {
  const s = splitDay.toLowerCase();
  if (/push|chest|shoulder|tricep/.test(s)) return 'Push';
  if (/pull|back|bicep/.test(s)) return 'Pull';
  if (/leg|lower|squat|ab/.test(s)) return 'Legs & Abs';

  if (muscleGroup === 'Chest' || muscleGroup === 'Shoulders' || muscleGroup === 'Triceps') return 'Push';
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
 * Seeds Kevin's Push / Pull / Legs & Abs templates directly from his existing
 * Supabase `workout_logs` history when `workout_templates` is empty.
 */
export async function seedWorkoutTemplatesFromHistory(sb: SupabaseClient): Promise<number> {
  const { data: existing, error: checkErr } = await sb
    .from('workout_templates')
    .select('id')
    .limit(1);

  if (checkErr) {
    throw checkErr;
  }
  if (existing && existing.length > 0) {
    return 0;
  }

  // Inspect existing historical workout_logs to discover Kevin's real exercises & typical set counts
  const { data: logs } = await sb
    .from('workout_logs')
    .select('date, split_day, exercise, set_number')
    .order('date', { ascending: false })
    .limit(1000);

  const bucketStats = new Map<
    string,
    Map<string, { sessions: Set<string>; maxSetsPerSession: Map<string, number> }>
  >();

  for (const row of logs || []) {
    const exercise = String(row.exercise || '').trim();
    if (!exercise || isCardioExercise(exercise)) continue;
    const muscleGroup = resolveWorkoutMuscleGroup(exercise);
    const bucket = classifySplitBucket(String(row.split_day || ''), muscleGroup);
    if (!bucket) continue;

    let exeMap = bucketStats.get(bucket);
    if (!exeMap) {
      exeMap = new Map();
      bucketStats.set(bucket, exeMap);
    }

    let stats = exeMap.get(exercise);
    if (!stats) {
      stats = { sessions: new Set(), maxSetsPerSession: new Map() };
      exeMap.set(exercise, stats);
    }

    const d = String(row.date || '').slice(0, 10);
    stats.sessions.add(d);
    const setN = Number(row.set_number) || 1;
    stats.maxSetsPerSession.set(d, Math.max(stats.maxSetsPerSession.get(d) || 0, setN));
  }

  let createdTemplates = 0;

  for (const spec of DEFAULT_SPLIT_SPECS) {
    const { data: insertedTpl, error: tplErr } = await sb
      .from('workout_templates')
      .insert({
        name: spec.name,
        split_day: spec.splitDay,
        target_muscles: spec.targetMuscles,
        default_rest_secs: spec.defaultRestSecs,
        color: spec.color,
        sort_order: spec.sortOrder,
        notes: 'Auto-seeded from your workout history with strength-optimal double progression.',
      })
      .select('id')
      .single();

    if (tplErr || !insertedTpl?.id) {
      throw tplErr || new Error(`Failed to seed template ${spec.name}`);
    }
    createdTemplates++;

    const discovered = bucketStats.get(spec.name);
    let exercisesToSeed: Array<{ name: string; sets: number }> = [];

    if (discovered && discovered.size > 0) {
      // Order heavy compounds first, then by historical session frequency
      const scored = Array.from(discovered.entries()).map(([name, st]) => {
        const defaults = inferStrengthDefaultsForExercise(name);
        const setCounts = Array.from(st.maxSetsPerSession.values()).sort((a, b) => a - b);
        const medianSets =
          setCounts.length > 0 ? setCounts[Math.floor(setCounts.length / 2)] : defaults.targetSets;
        const compoundPriority =
          defaults.defaultRestSecs >= 180
            ? 3
            : defaults.defaultRestSecs >= 120
            ? 2
            : 1;
        return {
          name,
          sets: Math.max(2, Math.min(5, medianSets || defaults.targetSets)),
          freq: st.sessions.size,
          compoundPriority,
        };
      });

      scored.sort((a, b) => {
        if (b.compoundPriority !== a.compoundPriority) return b.compoundPriority - a.compoundPriority;
        return b.freq - a.freq;
      });

      exercisesToSeed = scored.slice(0, 8).map((s) => ({ name: s.name, sets: s.sets }));
    } else {
      exercisesToSeed = spec.fallbackExercises.map((name) => ({
        name,
        sets: inferStrengthDefaultsForExercise(name).targetSets,
      }));
    }

    const exerciseRows = exercisesToSeed.map((ex, idx) => {
      const d = inferStrengthDefaultsForExercise(ex.name);
      return {
        template_id: insertedTpl.id,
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

  return createdTemplates;
}
