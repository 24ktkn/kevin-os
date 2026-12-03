import type {
  ExerciseProgressionTarget,
  MuscleRecoveryStatus,
  ProgressionStyle,
  RecentWearableActivity,
  RecommendedSplitPlan,
  WearableSessionLink,
  WorkoutLogEntry,
  WorkoutTemplate,
} from '@/types/workout';
import type { ReadinessResult } from '@/lib/readiness';

export interface InferredExerciseDefaults {
  muscleGroup: string;
  targetSets: number;
  repRangeMin: number;
  repRangeMax: number;
  targetRpe: number;
  defaultRestSecs: number;
  weightIncrementLbs: number;
  progressionStyle: ProgressionStyle;
}

const LOWER_BODY_MUSCLES = new Set(['Quads', 'Hamstrings & Glutes', 'Calves']);
const LOWER_BODY_SPORT_REGEX =
  /hockey|soccer|football|running|run|trail|cycl|bike|tennis|squash|basketball|pickleball/i;
const CARDIO_EXERCISE_REGEX = /cardio|treadmill|run|walk|bike|cycl|elliptical|rower|stair/i;
const SECONDARY_COMPOUND_REGEX =
  /incline bench|overhead press|shoulder press|bulgarian split squat|split squat|lunge|leg press|lat pulldown|straight arm|chest press|seated row|cable row|hip thrust|dip/i;
const PRIMARY_COMPOUND_REGEX =
  /squat \(barbell\)|back squat|front squat|bench press \(barbell\)|bench press \(smith|romanian deadlift|rdl|deadlift|bent over row \(barbell\)|barbell row|military press/i;
const BODYWEIGHT_REGEX = /pull up|chin up|push up|hanging knee raise|hanging leg raise|plank|dip/i;

export function isCardioExercise(exerciseName: string): boolean {
  return CARDIO_EXERCISE_REGEX.test(exerciseName.trim());
}

export function resolveWorkoutMuscleGroup(exerciseName: string): string {
  const exe = exerciseName.toLowerCase().trim();
  if (/knee raise|ab |crunch|woodchopper|twist|plank|leg raise|sit up|pallof/.test(exe)) {
    return 'Abs/Core';
  }
  if (/squat|leg press|lunge|quad|leg extension|hack squat/.test(exe)) {
    return /tricep/.test(exe) ? 'Triceps' : 'Quads';
  }
  if (/rdl|romanian|leg curl|hamstring|glute|hip thrust|good morning/.test(exe)) {
    return /bicep|hammer/.test(exe) ? 'Biceps' : 'Hamstrings & Glutes';
  }
  if (/calf|calves/.test(exe)) {
    return 'Calves';
  }
  if (/bench|push up|chest fly|incline press|cable fly|pec deck|chest press/.test(exe)) {
    return 'Chest';
  }
  if (/pull up|chin up|row|lat pull|pulldown|face pull|shrug|deadlift|pullover/.test(exe)) {
    return 'Back';
  }
  if (/shoulder press|overhead press|lateral raise|front raise|rear delt|arnold press|upright row|military press/.test(exe)) {
    return 'Shoulders';
  }
  if (/bicep|curl|preacher|hammer/.test(exe)) {
    return 'Biceps';
  }
  if (/tricep|skull crusher|pushdown|dip/.test(exe)) {
    return 'Triceps';
  }
  if (CARDIO_EXERCISE_REGEX.test(exe)) {
    return 'Cardio';
  }
  return 'Full Body';
}

/**
 * Strength + hypertrophy optimal defaults calibrated to double progression & rest timing:
 * - Heavy primary compounds: 8-10 reps @ RPE 8, 150-180s rest, +5 lbs jump
 * - Secondary / DB compounds: 8-12 reps @ RPE 8, 120s rest, +5 lbs jump
 * - Bodyweight strength: 6-12 reps @ RPE 8.5, 120s rest
 * - Isolations & cables: 10-12 reps @ RPE 8.5, 75s rest, +2.5-5 lbs jump
 */
export function inferStrengthDefaultsForExercise(exerciseName: string): InferredExerciseDefaults {
  const name = exerciseName.trim();
  const muscleGroup = resolveWorkoutMuscleGroup(name);

  if (CARDIO_EXERCISE_REGEX.test(name)) {
    return {
      muscleGroup: 'Cardio',
      targetSets: 1,
      repRangeMin: 15,
      repRangeMax: 30,
      targetRpe: 7.0,
      defaultRestSecs: 60,
      weightIncrementLbs: 0,
      progressionStyle: 'cardio',
    };
  }

  if (BODYWEIGHT_REGEX.test(name)) {
    return {
      muscleGroup,
      targetSets: 3,
      repRangeMin: 6,
      repRangeMax: 12,
      targetRpe: 8.5,
      defaultRestSecs: 120,
      weightIncrementLbs: 2.5,
      progressionStyle: 'bodyweight_reps',
    };
  }

  // Check secondary compounds BEFORE primary so "Incline Bench Press (Dumbbell)" gets secondary defaults
  if (SECONDARY_COMPOUND_REGEX.test(name)) {
    return {
      muscleGroup,
      targetSets: 3,
      repRangeMin: 8,
      repRangeMax: 12,
      targetRpe: 8.0,
      defaultRestSecs: 120,
      weightIncrementLbs: 5,
      progressionStyle: 'double_progression',
    };
  }

  if (PRIMARY_COMPOUND_REGEX.test(name)) {
    return {
      muscleGroup,
      targetSets: 4,
      repRangeMin: 8,
      repRangeMax: 10,
      targetRpe: 8.0,
      defaultRestSecs: 180,
      weightIncrementLbs: 5,
      progressionStyle: 'double_progression',
    };
  }

  const isLightCableRaise = /lateral raise|rear delt|face pull/i.test(name);
  return {
    muscleGroup,
    targetSets: 3,
    repRangeMin: 10,
    repRangeMax: 12,
    targetRpe: 8.5,
    defaultRestSecs: 75,
    weightIncrementLbs: isLightCableRaise ? 2.5 : 5,
    progressionStyle: 'double_progression',
  };
}

export function roundToPlateIncrement(weight: number, increment = 2.5): number {
  if (weight <= 0) return 0;
  const step = increment > 0 ? increment : 2.5;
  return Math.round(weight / step) * step;
}

export function calculateEpley1RM(weightLbs: number, reps: number): number {
  if (weightLbs <= 0 || reps <= 0) return 0;
  if (reps === 1) return Math.round(weightLbs * 10) / 10;
  return Math.round(weightLbs * (1 + reps / 30.0) * 10) / 10;
}

export interface ProgressionInput {
  exerciseName: string;
  muscleGroup?: string;
  repRangeMin?: number;
  repRangeMax?: number;
  targetRpe?: number;
  weightIncrementLbs?: number;
  progressionStyle?: ProgressionStyle;
  historyLogs: WorkoutLogEntry[];
  readinessScore?: number | null;
  recentLowerBodySportFatigue?: boolean;
}

interface SessionAggregate {
  date: string;
  topWeightLbs: number;
  minWorkingReps: number;
  avgWorkingReps: number;
  maxWorkingReps: number;
  avgRpe: number | null;
  bestE1RM: number;
  workingSetCount: number;
}

/**
 * RPE-aware Double Progression algorithm tailored for optimal strength & hypertrophy.
 * Automatically scales targets down if Fitbit Air readiness is low (<55) or if a heavy
 * lower-body sport (hockey/soccer) was logged in the last 30 hours.
 */
export function computeExerciseProgression(input: ProgressionInput): ExerciseProgressionTarget {
  const defaults = inferStrengthDefaultsForExercise(input.exerciseName);
  const muscleGroup = input.muscleGroup || defaults.muscleGroup;
  const repRangeMin = input.repRangeMin ?? defaults.repRangeMin;
  const repRangeMax = input.repRangeMax ?? defaults.repRangeMax;
  const baseTargetRpe = input.targetRpe ?? defaults.targetRpe;
  const increment = input.weightIncrementLbs ?? defaults.weightIncrementLbs;
  const style = input.progressionStyle ?? defaults.progressionStyle;

  const targetKey = input.exerciseName.trim().toLowerCase();
  const matchingWorkingSets = input.historyLogs.filter((l) => {
    if (l.exercise.trim().toLowerCase() !== targetKey) return false;
    if (l.setType === 'warmup') return false;
    return l.reps > 0 || l.weightLbs > 0;
  });

  if (matchingWorkingSets.length === 0) {
    return {
      exerciseName: input.exerciseName,
      muscleGroup,
      action: 'first_time',
      recommendedWeightLbs: 0,
      recommendedReps: repRangeMin,
      repRangeMin,
      repRangeMax,
      targetRpe: baseTargetRpe,
      lastWeightLbs: null,
      lastReps: null,
      lastRpe: null,
      lastDate: null,
      lastSessionSets: [],
      bestE1RM: 0,
      plateauSessions: 0,
      isStalled: false,
      readinessAdjusted: false,
      reason: `Establish baseline working sets in the ${repRangeMin}–${repRangeMax} rep range at RPE ${baseTargetRpe}.`,
    };
  }

  // Group working sets by session date (newest first)
  const byDate = new Map<string, WorkoutLogEntry[]>();
  for (const row of matchingWorkingSets) {
    const d = row.date.slice(0, 10);
    const arr = byDate.get(d) || [];
    arr.push(row);
    byDate.set(d, arr);
  }

  const sortedDateEntries = Array.from(byDate.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  const latestRawSets = [...(sortedDateEntries[0]?.[1] || [])].sort(
    (a, b) => a.setNumber - b.setNumber
  );
  const lastSessionSets = latestRawSets.map((s) => ({
    setNumber: s.setNumber,
    weightLbs: s.weightLbs,
    reps: s.reps,
    rpe: s.rpe ?? null,
    setType: s.setType || ('working' as const),
  }));

  const sessions: SessionAggregate[] = sortedDateEntries.map(([date, sets]) => {
      const topWeight = Math.max(...sets.map((s) => s.weightLbs || 0));
      // Top working sets (within 10% of top weight)
      const primarySets =
        topWeight > 0
          ? sets.filter((s) => s.weightLbs >= topWeight * 0.9)
          : sets;
      const effectiveSets = primarySets.length > 0 ? primarySets : sets;

      const repsArr = effectiveSets.map((s) => s.reps).filter((r) => r > 0);
      const rpeArr = effectiveSets
        .map((s) => s.rpe)
        .filter((r): r is number => typeof r === 'number' && !Number.isNaN(r) && r > 0);
      const bestE1RM = Math.max(
        ...sets.map((s) => s.estimated1RM || calculateEpley1RM(s.weightLbs, s.reps))
      );

      return {
        date,
        topWeightLbs: topWeight,
        minWorkingReps: repsArr.length > 0 ? Math.min(...repsArr) : 0,
        avgWorkingReps:
          repsArr.length > 0
            ? Math.round((repsArr.reduce((a, b) => a + b, 0) / repsArr.length) * 10) / 10
            : 0,
        maxWorkingReps: repsArr.length > 0 ? Math.max(...repsArr) : 0,
        avgRpe:
          rpeArr.length > 0
            ? Math.round((rpeArr.reduce((a, b) => a + b, 0) / rpeArr.length) * 10) / 10
            : null,
        bestE1RM,
        workingSetCount: effectiveSets.length,
      };
    });

  const latest = sessions[0];
  const latestTotalSets = latestRawSets.length;
  const allTimeBestE1RM = Math.max(...sessions.map((s) => s.bestE1RM));

  // Count consecutive sessions without beating prior best e1RM
  let plateauSessions = 0;
  for (let i = 0; i < sessions.length - 1; i++) {
    const curr = sessions[i].bestE1RM;
    const prev = sessions[i + 1].bestE1RM;
    if (curr <= prev + 0.5) {
      plateauSessions++;
    } else {
      break;
    }
  }
  const isStalled = sessions.length >= 3 && plateauSessions >= 2;

  const readiness = input.readinessScore ?? null;
  const isLowerBody = LOWER_BODY_MUSCLES.has(muscleGroup);
  const needsAutoRegulatedPullback =
    (readiness !== null && readiness > 0 && readiness < 55) ||
    (Boolean(input.recentLowerBodySportFatigue) && isLowerBody);

  // 1. Readiness / Hockey-Soccer Fatigue Auto-Regulation
  if (needsAutoRegulatedPullback) {
    const severeRecovery = readiness !== null && readiness > 0 && readiness < 45;
    const adjustedWeight =
      latest.topWeightLbs > 0
        ? severeRecovery
          ? roundToPlateIncrement(latest.topWeightLbs * 0.925, 2.5)
          : latest.topWeightLbs
        : 0;
    const adjustedReps = Math.max(repRangeMin, Math.min(repRangeMax, latest.minWorkingReps || repRangeMin));
    const reason =
      input.recentLowerBodySportFatigue && isLowerBody
        ? `Heavy lower-body sport logged in last 30h — hold ${adjustedWeight > 0 ? `${adjustedWeight} lbs` : 'bodyweight'} × ${adjustedReps} and cap effort at RPE 7.`
        : severeRecovery
        ? `Recovery priority (Readiness ${readiness}/100) — drop load ~7.5% to ${adjustedWeight} lbs, cap at RPE 7.`
        : `Low readiness (${readiness}/100) — hold weight cleanly at RPE 7–7.5 without pushing to failure.`;

    return {
      exerciseName: input.exerciseName,
      muscleGroup,
      action: 'hold_deload',
      recommendedWeightLbs: adjustedWeight,
      recommendedReps: adjustedReps,
      repRangeMin,
      repRangeMax,
      targetRpe: 7.0,
      lastWeightLbs: latest.topWeightLbs,
      lastReps: latest.maxWorkingReps,
      lastRpe: latest.avgRpe,
      lastDate: latest.date,
      lastSessionSets,
      bestE1RM: allTimeBestE1RM,
      plateauSessions,
      isStalled,
      readinessAdjusted: true,
      reason,
    };
  }

  // 2. Bodyweight movement progression (Pull Ups, Knee Raises)
  if (style === 'bodyweight_reps' && latest.topWeightLbs === 0) {
    if (latest.minWorkingReps >= repRangeMax && (latest.avgRpe === null || latest.avgRpe <= 8.5)) {
      return {
        exerciseName: input.exerciseName,
        muscleGroup,
        action: 'increase_weight',
        recommendedWeightLbs: 5,
        recommendedReps: repRangeMin,
        repRangeMin,
        repRangeMax,
        targetRpe: baseTargetRpe,
        lastWeightLbs: 0,
        lastReps: latest.maxWorkingReps,
        lastRpe: latest.avgRpe,
        lastDate: latest.date,
        lastSessionSets,
        bestE1RM: allTimeBestE1RM,
        plateauSessions,
        isStalled,
        readinessAdjusted: false,
        reason: `Hit ${latest.minWorkingReps}+ reps across working sets — ready to add +5 lbs or target ${latest.maxWorkingReps + 1} strict reps.`,
      };
    }

    const nextReps = Math.min(repRangeMax + 2, Math.max(repRangeMin, latest.minWorkingReps + 1));
    return {
      exerciseName: input.exerciseName,
      muscleGroup,
      action: 'add_reps',
      recommendedWeightLbs: 0,
      recommendedReps: nextReps,
      repRangeMin,
      repRangeMax,
      targetRpe: baseTargetRpe,
      lastWeightLbs: 0,
      lastReps: latest.maxWorkingReps,
      lastRpe: latest.avgRpe,
      lastDate: latest.date,
      lastSessionSets,
      bestE1RM: allTimeBestE1RM,
      plateauSessions,
      isStalled,
      readinessAdjusted: false,
      reason: `Push for ${nextReps} clean reps (last min set: ${latest.minWorkingReps} reps).`,
    };
  }

  // 3. RPE-Gated Double Progression for Weighted Lifts
  // Require >= 2 working sets at top weight (when session had >= 2 sets) before bumping weight,
  // so 1-top-set drop schemes (e.g. 25, 20, 20 or 10, 5, 5) first consolidate a 2nd set at top weight.
  const hasMultipleTopSets = latestTotalSets < 2 || latest.workingSetCount >= 2;
  const hitTopOfRange = latest.minWorkingReps >= repRangeMax && hasMultipleTopSets;
  const rpeReadyToProgress = latest.avgRpe === null || latest.avgRpe <= 8.5;
  const rpeWayTooEasy =
    latest.avgRpe !== null &&
    latest.avgRpe <= 6.5 &&
    latest.minWorkingReps >= repRangeMin &&
    hasMultipleTopSets;
  const rpeOvershot = latest.avgRpe !== null && latest.avgRpe >= 9.5;

  if ((hitTopOfRange && rpeReadyToProgress) || rpeWayTooEasy) {
    const bumpedWeight = roundToPlateIncrement(latest.topWeightLbs + increment, 2.5);
    const isPeak = readiness !== null && readiness >= 85;
    const reason = rpeWayTooEasy
      ? `Last session averaged RPE ${latest.avgRpe} (plenty in reserve) — jump +${increment} lbs to ${bumpedWeight} lbs × ${repRangeMin}.`
      : `Cleared ${repRangeMax} reps across ${latest.workingSetCount} top sets${latest.avgRpe ? ` @ RPE ${latest.avgRpe}` : ''} — level up top sets +${increment} lbs to ${bumpedWeight} lbs × ${repRangeMin}${isPeak ? ' (Peak readiness!)' : ''}.`;

    return {
      exerciseName: input.exerciseName,
      muscleGroup,
      action: 'increase_weight',
      recommendedWeightLbs: bumpedWeight,
      recommendedReps: repRangeMin,
      repRangeMin,
      repRangeMax,
      targetRpe: isPeak ? Math.min(8.5, baseTargetRpe + 0.5) : baseTargetRpe,
      lastWeightLbs: latest.topWeightLbs,
      lastReps: latest.maxWorkingReps,
      lastRpe: latest.avgRpe,
      lastDate: latest.date,
      lastSessionSets,
      bestE1RM: allTimeBestE1RM,
      plateauSessions,
      isStalled,
      readinessAdjusted: isPeak,
      reason,
    };
  }

  if (rpeOvershot) {
    return {
      exerciseName: input.exerciseName,
      muscleGroup,
      action: 'maintain',
      recommendedWeightLbs: latest.topWeightLbs,
      recommendedReps: Math.max(repRangeMin, latest.minWorkingReps),
      repRangeMin,
      repRangeMax,
      targetRpe: baseTargetRpe,
      lastWeightLbs: latest.topWeightLbs,
      lastReps: latest.maxWorkingReps,
      lastRpe: latest.avgRpe,
      lastDate: latest.date,
      lastSessionSets,
      bestE1RM: allTimeBestE1RM,
      plateauSessions,
      isStalled,
      readinessAdjusted: false,
      reason: `Last session hit RPE ${latest.avgRpe} — consolidate ${latest.topWeightLbs} lbs × ${Math.max(repRangeMin, latest.minWorkingReps)} at RPE ${baseTargetRpe} before loading up.`,
    };
  }

  // If only 1 set hit top weight (drop scheme like 25, 20, 20), recommend matching top weight on Set 2
  if (!hasMultipleTopSets && latest.topWeightLbs > 0) {
    const targetReps = Math.min(repRangeMax, Math.max(repRangeMin, latest.minWorkingReps));
    return {
      exerciseName: input.exerciseName,
      muscleGroup,
      action: 'maintain',
      recommendedWeightLbs: latest.topWeightLbs,
      recommendedReps: targetReps,
      repRangeMin,
      repRangeMax,
      targetRpe: baseTargetRpe,
      lastWeightLbs: latest.topWeightLbs,
      lastReps: latest.maxWorkingReps,
      lastRpe: latest.avgRpe,
      lastDate: latest.date,
      lastSessionSets,
      bestE1RM: allTimeBestE1RM,
      plateauSessions,
      isStalled,
      readinessAdjusted: false,
      reason: `Only 1 set hit ${latest.topWeightLbs} lbs last time — aim to hold ${latest.topWeightLbs} lbs × ${targetReps} for 2 sets before jumping +${increment} lbs.`,
    };
  }

  // Otherwise: add +1 rep within the target rep range
  const targetReps = Math.min(repRangeMax, Math.max(repRangeMin, latest.minWorkingReps + 1));
  return {
    exerciseName: input.exerciseName,
    muscleGroup,
    action: 'add_reps',
    recommendedWeightLbs: latest.topWeightLbs,
    recommendedReps: targetReps,
    repRangeMin,
    repRangeMax,
    targetRpe: baseTargetRpe,
    lastWeightLbs: latest.topWeightLbs,
    lastReps: latest.maxWorkingReps,
    lastRpe: latest.avgRpe,
    lastDate: latest.date,
    lastSessionSets,
    bestE1RM: allTimeBestE1RM,
    plateauSessions,
    isStalled,
    readinessAdjusted: false,
    reason: isStalled
      ? `Flat e1RM for ${plateauSessions + 1} sessions — aim for ${latest.topWeightLbs} lbs × ${targetReps} or ask AI Coach for a variation swap.`
      : `Stay at ${latest.topWeightLbs} lbs and build from ${latest.minWorkingReps} → ${targetReps} reps (cap ${repRangeMax} before adding +${increment} lbs).`,
  };
}

/**
 * Checks if Kevin logged a demanding lower-body sport (Hockey, Soccer, Running, etc.)
 * on his Fitbit Air or Amazfit Balance 2 within the past 30 hours.
 */
export function detectRecentLowerBodySport(
  recentWearableWorkouts: RecentWearableActivity[],
  nowMs = Date.now()
): RecentWearableActivity | null {
  const cutoffMs = nowMs - 30 * 60 * 60 * 1000;
  for (const w of recentWearableWorkouts) {
    const endMs = Date.parse(w.endTime || w.startTime || '');
    if (Number.isNaN(endMs) || endMs < cutoffMs) continue;
    const label = `${w.activityType} ${w.displayName}`.trim();
    if (LOWER_BODY_SPORT_REGEX.test(label) && w.durationMins >= 30) {
      return w;
    }
  }
  return null;
}

/**
 * Recommends today's optimal workout split by combining:
 * 1. Muscle Recovery Matrix (hours since stimulus)
 * 2. Fitbit Air Daily Readiness Score
 * 3. Recent watch-off Hockey/Soccer sessions from `canonical_workouts`
 */
export function computeRecommendedSplit(params: {
  templates: WorkoutTemplate[];
  muscleRecovery: MuscleRecoveryStatus[];
  readiness: ReadinessResult | null;
  biometricsToday: RecommendedSplitPlan['biometricsToday'];
  recentWearableWorkouts: RecentWearableActivity[];
  nowMs?: number;
}): RecommendedSplitPlan {
  const { templates, muscleRecovery, readiness, biometricsToday, recentWearableWorkouts } = params;
  const recoveryByMuscle = new Map(muscleRecovery.map((m) => [m.muscleGroup, m]));
  const recentSport = detectRecentLowerBodySport(recentWearableWorkouts, params.nowMs);

  const recentSportsWarning = recentSport
    ? `${recentSport.primarySource === 'fitbit_air' ? 'Fitbit Air' : 'Amazfit Balance 2'} logged ${recentSport.durationMins} min ${recentSport.displayName || recentSport.activityType} (${recentSport.localDate}) — lower-body fatigue factored in.`
    : null;

  const activeTemplates = templates.filter((t) => !t.isArchived && t.exercises.length > 0);
  if (activeTemplates.length === 0) {
    return {
      recommendedTemplateId: null,
      recommendedSplitName: 'Start Custom Workout',
      readinessScore: readiness?.score || null,
      readinessTier: readiness?.score ? readiness.tier : null,
      readinessHeadline: readiness?.headline || null,
      recentSportsWarning,
      rationale: 'Create or seed your Push / Pull / Legs templates to get automated daily split recommendations.',
      biometricsToday,
      recentWearableWorkouts: recentWearableWorkouts.slice(0, 6),
    };
  }

  let bestTemplate = activeTemplates[0];
  let bestScore = -Infinity;

  for (const tpl of activeTemplates) {
    const muscles =
      tpl.targetMuscles.length > 0
        ? tpl.targetMuscles
        : Array.from(new Set(tpl.exercises.map((e) => e.muscleGroup)));

    let score = 0;
    let freshCount = 0;
    let fatiguedCount = 0;
    let avgHours = 0;
    let counted = 0;

    for (const m of muscles) {
      const mr = recoveryByMuscle.get(m);
      if (!mr || mr.hoursElapsed === null) {
        score += 95;
        freshCount++;
        avgHours += 120;
        counted++;
      } else {
        avgHours += mr.hoursElapsed;
        counted++;
        if (mr.status === 'fresh') {
          score += Math.min(168, mr.hoursElapsed);
          freshCount++;
        } else if (mr.status === 'recovering') {
          score += mr.hoursElapsed * 0.45;
        } else {
          score -= 120;
          fatiguedCount++;
        }
      }
    }

    if (counted > 0) {
      score = score / counted + freshCount * 10 - fatiguedCount * 40;
      avgHours = avgHours / counted;
    }

    // Penalize Legs Day if Kevin played Hockey/Soccer in the last 30h
    const isLowerTemplate =
      /leg|lower/i.test(`${tpl.name} ${tpl.splitDay}`) ||
      muscles.some((m) => LOWER_BODY_MUSCLES.has(m));
    if (recentSport && isLowerTemplate) {
      score -= 85;
    }

    // Slight tie-breaker favoring older average stimulus
    score += Math.min(48, avgHours * 0.15);

    if (score > bestScore) {
      bestScore = score;
      bestTemplate = tpl;
    }
  }

  const bestMuscles =
    bestTemplate.targetMuscles.length > 0
      ? bestTemplate.targetMuscles
      : Array.from(new Set(bestTemplate.exercises.map((e) => e.muscleGroup)));

  const freshNames = bestMuscles.filter((m) => {
    const mr = recoveryByMuscle.get(m);
    return !mr || mr.status === 'fresh';
  });

  const parts: string[] = [];
  if (freshNames.length > 0) {
    parts.push(`${freshNames.slice(0, 3).join(', ')} are fresh (>72h recovered)`);
  }
  if (recentSportsWarning) {
    parts.push('upper-body prioritized after recent sport load');
  }
  if (readiness && readiness.score > 0) {
    if (readiness.score >= 85) {
      parts.push(`Peak Readiness (${readiness.score}) — ideal day to push top-set strength PRs`);
    } else if (readiness.score < 55) {
      parts.push(`Recovery Readiness (${readiness.score}) — targets auto-regulated to RPE 7`);
    } else {
      parts.push(`Readiness ${readiness.score}/100 (${readiness.tier})`);
    }
  }

  return {
    recommendedTemplateId: bestTemplate.id,
    recommendedSplitName: bestTemplate.name,
    readinessScore: readiness?.score || null,
    readinessTier: readiness?.score ? readiness.tier : null,
    readinessHeadline: readiness?.headline || null,
    recentSportsWarning,
    rationale: parts.join(' • ') || `Best recovered split for today based on your training history.`,
    biometricsToday,
    recentWearableWorkouts: recentWearableWorkouts.slice(0, 6),
  };
}

/**
 * Matches a completed Kevin-OS lifting session [startedAt, endedAt] against
 * Amazfit Balance 2 / Fitbit Air records in `canonical_workouts` to attach HR & calories.
 */
export function matchCanonicalWearableWorkout(params: {
  startedAt: string;
  endedAt: string;
  totalVolumeLbs: number;
  canonicalWorkouts: RecentWearableActivity[];
}): WearableSessionLink | null {
  const sStart = Date.parse(params.startedAt);
  const sEnd = Date.parse(params.endedAt);
  if (Number.isNaN(sStart) || Number.isNaN(sEnd) || sEnd <= sStart) return null;

  const bufferMs = 45 * 60 * 1000; // Allow 45 min slack for starting watch slightly early/late
  let bestMatch: { w: RecentWearableActivity; score: number } | null = null;

  for (const w of params.canonicalWorkouts) {
    const wStart = Date.parse(w.startTime);
    const wEnd = Date.parse(w.endTime);
    if (Number.isNaN(wStart) || Number.isNaN(wEnd)) continue;

    // Must overlap or fall inside buffered window
    if (wEnd < sStart - bufferMs || wStart > sEnd + bufferMs) continue;

    const overlapMs = Math.max(0, Math.min(sEnd, wEnd) - Math.max(sStart, wStart));
    const shorterMs = Math.max(1, Math.min(sEnd - sStart, Math.max(60000, wEnd - wStart)));
    const overlapRatio = overlapMs / shorterMs;

    const isStrengthLike = /strength|weight|lift|gym|workout|cross|functional|training/i.test(
      `${w.activityType} ${w.displayName}`
    );
    const hasHr = w.avgHr !== null && w.avgHr > 0;
    const score = overlapRatio * 100 + (isStrengthLike ? 35 : 0) + (hasHr ? 20 : 0) + (w.primarySource === 'amazfit_balance_2' ? 10 : 0);

    if (overlapRatio >= 0.15 || (isStrengthLike && Math.abs(wStart - sStart) <= bufferMs)) {
      if (!bestMatch || score > bestMatch.score) {
        bestMatch = { w, score };
      }
    }
  }

  if (!bestMatch) return null;
  const w = bestMatch.w;
  const volumePerHrEfficiency =
    w.avgHr && w.avgHr > 0 && params.totalVolumeLbs > 0
      ? Math.round((params.totalVolumeLbs / w.avgHr) * 10) / 10
      : null;

  return {
    canonicalKey: w.canonicalKey,
    activityType: w.activityType,
    displayName: w.displayName || w.activityType,
    primarySource: w.primarySource,
    durationMins: w.durationMins,
    avgHr: w.avgHr,
    maxHr: w.maxHr,
    activeKcal: w.activeKcal,
    volumePerHrEfficiency,
  };
}

export interface BarbellPlateBreakdown {
  targetWeightLbs: number;
  achievableWeightLbs: number;
  barWeightLbs: number;
  platesPerSide: Array<{ weight: number; count: number }>;
}

export function calculateBarbellPlates(
  targetWeightLbs: number,
  barWeightLbs = 45
): BarbellPlateBreakdown {
  const plateSizes = [45, 35, 25, 10, 5, 2.5];
  if (targetWeightLbs <= barWeightLbs) {
    return {
      targetWeightLbs,
      achievableWeightLbs: barWeightLbs,
      barWeightLbs,
      platesPerSide: [],
    };
  }

  let remainingPerSide = (targetWeightLbs - barWeightLbs) / 2;
  const platesPerSide: Array<{ weight: number; count: number }> = [];

  for (const plate of plateSizes) {
    const count = Math.floor((remainingPerSide + 0.0001) / plate);
    if (count > 0) {
      platesPerSide.push({ weight: plate, count });
      remainingPerSide -= count * plate;
    }
  }

  const loadedPerSide = platesPerSide.reduce((sum, p) => sum + p.weight * p.count, 0);
  return {
    targetWeightLbs,
    achievableWeightLbs: barWeightLbs + loadedPerSide * 2,
    barWeightLbs,
    platesPerSide,
  };
}

export function isMissingWorkoutTableError(err: unknown): boolean {
  const msg = String(
    err instanceof Error
      ? err.message
      : (err as { message?: string; code?: string })?.message ||
          (err as { code?: string })?.code ||
          ''
  );
  return /does not exist|relation .* does not exist|schema cache|42P01|PGRST205|Could not find the table/i.test(
    msg
  );
}
