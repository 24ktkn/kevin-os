export type SetType = 'warmup' | 'working' | 'drop' | 'failure';

export type ProgressionStyle =
  | 'double_progression'
  | 'linear_strength'
  | 'bodyweight_reps'
  | 'cardio';

export interface WorkoutLogEntry {
  id?: string;
  sessionId?: string | null;
  date: string; // YYYY-MM-DD
  splitDay: string; // Push, Pull, Legs, etc.
  exercise: string;
  setNumber: number;
  setType?: SetType;
  weightLbs: number;
  reps: number;
  rpe?: number | null;
  restSecs?: number | null;
  isPr?: boolean;
  notes?: string | null;
  estimated1RM: number;
  timestamp?: string;
  durationMins?: number;
  gymDurationMins?: number;
  distanceKm?: number;
  effectiveVolume: number;
  muscleGroup: string;
}

export interface MuscleRecoveryStatus {
  muscleGroup: string; // Quads, Hamstrings & Glutes, Calves, Chest, Back, Shoulders, Biceps, Triceps, Abs/Core
  lastTrainedDate: string | null;
  hoursElapsed: number | null;
  status: 'fresh' | 'recovering' | 'fatigued'; // >72h: fresh (green), 24-72h: recovering (orange), <24h: fatigued (red)
  lastExercises: string[];
}

export interface ExercisePR {
  exercise: string;
  maxWeightLbs: number;
  maxRepsAtMaxWeight: number;
  bestEstimated1RM: number;
  dateAchieved: string;
  muscleGroup: string;
}

export interface WearableSessionLink {
  canonicalKey: string;
  activityType: string;
  displayName: string;
  primarySource: string;
  durationMins: number;
  avgHr: number | null;
  maxHr: number | null;
  activeKcal: number | null;
  volumePerHrEfficiency: number | null;
}

export interface WorkoutAiDebrief {
  headline: string;
  summary: string;
  highlights: string[];
  nextSessionFocus: string;
  recoveryEstimateHours: number;
  wearableNote?: string;
  generatedAt: string;
  modelUsed?: string;
}

export interface WorkoutSessionSummary {
  sessionId?: string;
  date: string;
  splitDay: string;
  title?: string;
  exerciseCount: number;
  setCount: number;
  totalVolumeLbs: number;
  gymDurationMins: number;
  exercises: string[];
  avgRpe?: number | null;
  prCount?: number;
  readinessScoreAtStart?: number | null;
  wearable?: WearableSessionLink | null;
  aiDebrief?: WorkoutAiDebrief | null;
  notes?: string | null;
}

export interface WorkoutsResponseData {
  success: boolean;
  totalWorkouts: number;
  totalVolumeLbs: number;
  averageDurationMins: number;
  recentSessions: WorkoutSessionSummary[];
  muscleRecovery: MuscleRecoveryStatus[];
  personalRecords: ExercisePR[];
  recentLogs: WorkoutLogEntry[];
  error?: string;
}

export interface WorkoutTemplateExercise {
  id: string;
  templateId: string;
  exerciseName: string;
  muscleGroup: string;
  sortOrder: number;
  targetSets: number;
  repRangeMin: number;
  repRangeMax: number;
  targetRpe: number;
  defaultRestSecs: number;
  weightIncrementLbs: number;
  progressionStyle: ProgressionStyle;
  supersetGroup?: string | null;
  notes?: string | null;
}

export interface WorkoutTemplate {
  id: string;
  name: string;
  splitDay: string;
  targetMuscles: string[];
  defaultRestSecs: number;
  color: string;
  sortOrder: number;
  isArchived: boolean;
  notes?: string | null;
  exercises: WorkoutTemplateExercise[];
}

export interface LastSessionSetSnapshot {
  setNumber: number;
  weightLbs: number;
  reps: number;
  rpe: number | null;
  setType: SetType;
}

export interface ExerciseProgressionTarget {
  exerciseName: string;
  muscleGroup: string;
  action: 'increase_weight' | 'add_reps' | 'hold_deload' | 'maintain' | 'first_time';
  recommendedWeightLbs: number;
  recommendedReps: number;
  repRangeMin: number;
  repRangeMax: number;
  targetRpe: number;
  lastWeightLbs: number | null;
  lastReps: number | null;
  lastRpe: number | null;
  lastDate: string | null;
  lastSessionSets: LastSessionSetSnapshot[];
  bestE1RM: number;
  plateauSessions: number;
  isStalled: boolean;
  readinessAdjusted: boolean;
  reason: string;
}

export interface LiveSetEntry {
  id: string;
  setNumber: number;
  setType: SetType;
  weightLbs: number;
  reps: number;
  rpe: number | null;
  completed: boolean;
  completedAt?: string;
  restSecs?: number;
  isPr?: boolean;
  prevWeightLbs?: number | null;
  prevReps?: number | null;
  prevRpe?: number | null;
}

export interface LiveExerciseBlock {
  id: string;
  templateExerciseId?: string | null;
  exerciseName: string;
  muscleGroup: string;
  restSecs: number;
  repRangeMin: number;
  repRangeMax: number;
  targetRpe: number;
  weightIncrementLbs: number;
  progressionStyle: ProgressionStyle;
  notes: string;
  progression?: ExerciseProgressionTarget | null;
  sets: LiveSetEntry[];
}

export interface RestTimerState {
  active: boolean;
  endsAtMs: number;
  totalSecs: number;
  exerciseName: string;
  nextSetLabel: string;
  sequenceId: string;
}

export interface ActiveWorkoutDraft {
  sessionId: string;
  templateId: string | null;
  title: string;
  splitDay: string;
  date: string;
  startedAt: string;
  readinessScoreAtStart: number | null;
  biometricsSnapshot: Record<string, unknown>;
  notes: string;
  exercises: LiveExerciseBlock[];
  ntfyRestAlertsEnabled: boolean;
  wakeLockEnabled: boolean;
  restTimer: RestTimerState | null;
}

export interface RecentWearableActivity {
  canonicalKey: string;
  localDate: string;
  activityType: string;
  displayName: string;
  durationMins: number;
  avgHr: number | null;
  maxHr: number | null;
  activeKcal: number | null;
  primarySource: string;
  startTime: string;
  endTime: string;
}

export interface RecommendedSplitPlan {
  recommendedTemplateId: string | null;
  recommendedSplitName: string;
  readinessScore: number | null;
  readinessTier: 'Peak' | 'Good' | 'Moderate' | 'Recovery' | null;
  readinessHeadline: string | null;
  recentSportsWarning: string | null;
  rationale: string;
  biometricsToday: {
    sleepHours: number | null;
    deepSleepMins: number | null;
    remSleepMins: number | null;
    hrv: number | null;
    rhr: number | null;
    spo2: number | null;
    date: string | null;
  };
  recentWearableWorkouts: RecentWearableActivity[];
}

export interface WorkoutCoachProposalDiff {
  operation:
    | 'swap_exercise'
    | 'update_exercise_params'
    | 'add_exercise'
    | 'remove_exercise'
    | 'deload_template';
  templateId?: string;
  templateName?: string;
  targetExerciseName?: string;
  newExerciseName?: string;
  muscleGroup?: string;
  targetSets?: number;
  repRangeMin?: number;
  repRangeMax?: number;
  targetRpe?: number;
  defaultRestSecs?: number;
  weightIncrementLbs?: number;
  notes?: string;
}

export interface WorkoutCoachProposal {
  id: string;
  scope: 'routine_update' | 'deload' | 'exercise_swap' | 'volume_tweak' | 'rest_tweak';
  templateId: string | null;
  title: string;
  rationale: string;
  evidenceSummary: string | null;
  proposedDiff: WorkoutCoachProposalDiff;
  status: 'pending' | 'applied' | 'dismissed';
  createdAt: string;
  resolvedAt?: string | null;
}

export interface PreSessionCoachBrief {
  recommendedSplit: string;
  readinessTakeaway: string;
  adjustments: string[];
  focusCues: string[];
  generatedAt: string;
  modelUsed?: string;
}

export interface WorkoutSessionRecord {
  id: string;
  templateId: string | null;
  date: string;
  splitDay: string;
  title: string | null;
  status: 'in_progress' | 'completed' | 'discarded';
  startedAt: string;
  endedAt: string | null;
  durationMins: number;
  totalVolumeLbs: number;
  totalSets: number;
  avgRpe: number | null;
  prCount: number;
  readinessScoreAtStart: number | null;
  biometricsSnapshot: Record<string, unknown>;
  linkedCanonicalWorkoutKey: string | null;
  wearableSnapshot: WearableSessionLink | null;
  draftState: Partial<ActiveWorkoutDraft> | null;
  aiDebrief: WorkoutAiDebrief | null;
  notes: string | null;
}
