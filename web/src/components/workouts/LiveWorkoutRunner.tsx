'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Award,
  Bell,
  BellOff,
  Check,
  CheckCircle2,
  Disc,
  Dumbbell,
  Flame,
  HeartPulse,
  Minus,
  Plus,
  RefreshCw,
  Search,
  SkipForward,
  Sparkles,
  Sun,
  Timer,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import {
  buildRestSequenceId,
  formatDurationClock,
  playRestCompleteChime,
  playSetCompleteTick,
  saveActiveWorkoutDraftLocal,
  unlockWorkoutAudio,
} from '@/lib/workout-audio';
import {
  calculateBarbellPlates,
  calculateEpley1RM,
  inferStrengthDefaultsForExercise,
} from '@/lib/workout-progression';
import { ExerciseCatalogItem } from '@/lib/workout-seeder';
import {
  ActiveWorkoutDraft,
  ExercisePR,
  ExerciseProgressionTarget,
  LiveExerciseBlock,
  LiveSetEntry,
  SetType,
  WearableSessionLink,
  WorkoutAiDebrief,
} from '@/types/workout';

interface CompletedSessionSummaryModal {
  sessionId: string;
  title: string;
  splitDay: string;
  durationMins: number;
  totalVolumeLbs: number;
  setsLogged: number;
  avgRpe: number | null;
  newPrs: Array<{ exercise: string; weightLbs: number; reps: number; estimated1RM: number }>;
  wearableLink: WearableSessionLink | null;
}

interface LiveWorkoutRunnerProps {
  draft: ActiveWorkoutDraft;
  onDraftChange: (next: ActiveWorkoutDraft | null) => void;
  personalRecords: ExercisePR[];
  progressionByExercise: Record<string, ExerciseProgressionTarget>;
  exerciseLibrary: ExerciseCatalogItem[];
  onWorkoutCompleted: () => Promise<void> | void;
}

const RPE_OPTIONS: Array<{ val: number; hint: string; tone: string }> = [
  { val: 6, hint: '4 RIR', tone: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  { val: 6.5, hint: '3.5', tone: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  { val: 7, hint: '3 RIR', tone: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40' },
  { val: 7.5, hint: '2.5', tone: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' },
  { val: 8, hint: '2 RIR', tone: 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40' },
  { val: 8.5, hint: '1.5', tone: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40' },
  { val: 9, hint: '1 RIR', tone: 'bg-amber-500/20 text-amber-200 border-amber-500/40' },
  { val: 9.5, hint: '0.5', tone: 'bg-orange-500/20 text-orange-200 border-orange-500/40' },
  { val: 10, hint: 'Max', tone: 'bg-rose-500/25 text-rose-200 border-rose-500/45' },
];

const REST_PRESETS = [60, 75, 90, 120, 150, 180];

function nextSetType(curr: SetType): SetType {
  if (curr === 'working') return 'warmup';
  if (curr === 'warmup') return 'drop';
  if (curr === 'drop') return 'failure';
  return 'working';
}

function rpeBadgeColor(rpe: number | null): string {
  if (rpe === null) return 'bg-zinc-900 border-zinc-700 text-zinc-400';
  if (rpe <= 7.5) return 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300';
  if (rpe <= 8.5) return 'bg-cyan-500/20 border-cyan-500/45 text-cyan-200';
  if (rpe <= 9) return 'bg-amber-500/20 border-amber-500/45 text-amber-200';
  return 'bg-rose-500/25 border-rose-500/50 text-rose-200';
}

export default function LiveWorkoutRunner({
  draft,
  onDraftChange,
  personalRecords,
  progressionByExercise,
  exerciseLibrary,
  onWorkoutCompleted,
}: LiveWorkoutRunnerProps) {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [restExpiredBanner, setRestExpiredBanner] = useState<string | null>(null);
  const [ntfyStatusText, setNtfyStatusText] = useState<string | null>(null);
  const [openRpeTarget, setOpenRpeTarget] = useState<{ exId: string; setId: string } | null>(null);
  const [plateCalcWeight, setPlateCalcWeight] = useState<number | null>(null);
  const [exercisePickerMode, setExercisePickerMode] = useState<
    { type: 'add' } | { type: 'swap'; exId: string } | null
  >(null);
  const [pickerSearch, setPickerSearch] = useState('');
  const [showFinishConfirm, setShowFinishConfirm] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [autosaveState, setAutosaveState] = useState<'saved' | 'saving' | 'offline'>('saved');

  // Post-workout celebration + AI debrief state
  const [completedSummary, setCompletedSummary] = useState<CompletedSessionSummaryModal | null>(
    null
  );
  const [debriefLoading, setDebriefLoading] = useState(false);
  const [aiDebrief, setAiDebrief] = useState<WorkoutAiDebrief | null>(null);

  const restChimeFiredForEndsAtRef = useRef<number | null>(null);
  const wakeLockRef = useRef<{ release: () => Promise<void> } | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);

  // Build O(1) historical PR lookup
  const prByExercise = useMemo(() => {
    const map = new Map<string, ExercisePR>();
    for (const pr of personalRecords) {
      map.set(pr.exercise.trim().toLowerCase(), pr);
    }
    return map;
  }, [personalRecords]);

  // 1-second wall-clock ticker for elapsed workout time + rest countdown
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 500);
    return () => window.clearInterval(id);
  }, []);

  // Screen Wake Lock while workout is active (with visibilitychange re-acquisition for iOS)
  useEffect(() => {
    let active = true;
    const acquire = async () => {
      if (!draft.wakeLockEnabled) return;
      try {
        const nav = navigator as Navigator & {
          wakeLock?: { request: (type: 'screen') => Promise<{ release: () => Promise<void> }> };
        };
        if (nav.wakeLock) {
          const lock = await nav.wakeLock.request('screen');
          if (active) wakeLockRef.current = lock;
          else await lock.release();
        }
      } catch {
        // Wake lock unavailable or denied
      }
    };

    const release = async () => {
      if (wakeLockRef.current) {
        try {
          await wakeLockRef.current.release();
        } catch {
          // ignore
        }
        wakeLockRef.current = null;
      }
    };

    if (draft.wakeLockEnabled) {
      acquire();
    } else {
      release();
    }

    const onVis = () => {
      if (document.visibilityState === 'visible' && draft.wakeLockEnabled) {
        acquire();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVis);
      release();
    };
  }, [draft.wakeLockEnabled]);

  // Persist to localStorage instantly + debounced Supabase autosave
  useEffect(() => {
    saveActiveWorkoutDraftLocal(draft);

    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
    }
    autosaveTimerRef.current = window.setTimeout(async () => {
      setAutosaveState('saving');
      try {
        const res = await fetch('/api/workouts/sessions', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            sessionId: draft.sessionId,
            action: 'autosave',
            title: draft.title,
            splitDay: draft.splitDay,
            notes: draft.notes,
            exercises: draft.exercises,
            draftState: draft,
          }),
        });
        setAutosaveState(res.ok ? 'saved' : 'offline');
      } catch {
        setAutosaveState('offline');
      }
    }, 2200);

    return () => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    };
  }, [draft]);

  // Fire foreground Web Audio chime when wall-clock rest timer reaches 0
  const restRemainingSecs = useMemo(() => {
    if (!draft.restTimer?.active || !draft.restTimer.endsAtMs) return 0;
    return Math.max(0, Math.ceil((draft.restTimer.endsAtMs - nowMs) / 1000));
  }, [draft.restTimer, nowMs]);

  useEffect(() => {
    if (
      draft.restTimer?.active &&
      draft.restTimer.endsAtMs &&
      nowMs >= draft.restTimer.endsAtMs &&
      restChimeFiredForEndsAtRef.current !== draft.restTimer.endsAtMs
    ) {
      restChimeFiredForEndsAtRef.current = draft.restTimer.endsAtMs;
      playRestCompleteChime();
      setRestExpiredBanner(`${draft.restTimer.exerciseName} • ${draft.restTimer.nextSetLabel}`);
      onDraftChange({ ...draft, restTimer: null });
      window.setTimeout(() => setRestExpiredBanner(null), 9000);
    }
  }, [draft, nowMs, onDraftChange]);

  // Schedule / update ntfy.sh delayed push alert
  const scheduleNtfyRestAlert = useCallback(
    async (params: {
      delaySecs: number;
      sequenceId: string;
      exerciseName: string;
      nextSetLabel: string;
    }) => {
      if (!draft.ntfyRestAlertsEnabled || params.delaySecs < 10) return;
      try {
        const res = await fetch('/api/workouts/rest-alert', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(params),
        });
        const json = await res.json().catch(() => ({}));
        if (json.success) {
          setNtfyStatusText(`Lock-screen push armed (${params.delaySecs}s)`);
        } else if (json.skipped) {
          setNtfyStatusText('Foreground timer only (no ntfy topic)');
        }
      } catch {
        setNtfyStatusText('Foreground timer active (push offline)');
      }
    },
    [draft.ntfyRestAlertsEnabled]
  );

  const cancelNtfyRestAlert = useCallback(async (sequenceId?: string) => {
    if (!sequenceId) return;
    setNtfyStatusText(null);
    try {
      await fetch(`/api/workouts/rest-alert?sequenceId=${encodeURIComponent(sequenceId)}`, {
        method: 'DELETE',
      });
    } catch {
      // non-fatal
    }
  }, []);

  const startRestTimer = useCallback(
    (secs: number, exerciseName: string, nextSetLabel: string, baseDraft: ActiveWorkoutDraft) => {
      const clamped = Math.max(15, Math.min(600, Math.round(secs)));
      const endsAtMs = Date.now() + clamped * 1000;
      const sequenceId = buildRestSequenceId(baseDraft.sessionId);
      setRestExpiredBanner(null);

      const nextDraft: ActiveWorkoutDraft = {
        ...baseDraft,
        restTimer: {
          active: true,
          endsAtMs,
          totalSecs: clamped,
          exerciseName,
          nextSetLabel,
          sequenceId,
        },
      };
      onDraftChange(nextDraft);
      if (baseDraft.ntfyRestAlertsEnabled) {
        scheduleNtfyRestAlert({ delaySecs: clamped, sequenceId, exerciseName, nextSetLabel });
      }
    },
    [onDraftChange, scheduleNtfyRestAlert]
  );

  const adjustRestTimer = (deltaSecs: number) => {
    if (!draft.restTimer?.active) return;
    unlockWorkoutAudio();
    const currentRemaining = Math.max(0, Math.ceil((draft.restTimer.endsAtMs - Date.now()) / 1000));
    const nextRemaining = currentRemaining + deltaSecs;

    if (nextRemaining <= 0) {
      cancelNtfyRestAlert(draft.restTimer.sequenceId);
      onDraftChange({ ...draft, restTimer: null });
      return;
    }

    const nextEndsAtMs = Date.now() + nextRemaining * 1000;
    const nextTotal = Math.max(draft.restTimer.totalSecs, nextRemaining);
    onDraftChange({
      ...draft,
      restTimer: {
        ...draft.restTimer,
        endsAtMs: nextEndsAtMs,
        totalSecs: nextTotal,
      },
    });
    if (draft.ntfyRestAlertsEnabled) {
      scheduleNtfyRestAlert({
        delaySecs: nextRemaining,
        sequenceId: draft.restTimer.sequenceId,
        exerciseName: draft.restTimer.exerciseName,
        nextSetLabel: draft.restTimer.nextSetLabel,
      });
    }
  };

  const skipRestTimer = () => {
    if (draft.restTimer?.sequenceId) {
      cancelNtfyRestAlert(draft.restTimer.sequenceId);
    }
    setRestExpiredBanner(null);
    onDraftChange({ ...draft, restTimer: null });
  };

  // Compute live workout KPIs
  const liveStats = useMemo(() => {
    let completedSets = 0;
    let totalSets = 0;
    let totalVolumeLbs = 0;
    const rpes: number[] = [];
    let livePrs = 0;

    for (const ex of draft.exercises) {
      for (const s of ex.sets) {
        totalSets++;
        if (s.completed) {
          completedSets++;
          if (s.setType !== 'warmup') {
            totalVolumeLbs += s.weightLbs === 0 ? 175.2 * s.reps : s.weightLbs * s.reps;
          }
          if (s.rpe !== null && s.rpe > 0) rpes.push(s.rpe);
          if (s.isPr) livePrs++;
        }
      }
    }

    const avgRpe =
      rpes.length > 0
        ? Math.round((rpes.reduce((a, b) => a + b, 0) / rpes.length) * 10) / 10
        : null;

    return {
      completedSets,
      totalSets,
      totalVolumeLbs: Math.round(totalVolumeLbs),
      avgRpe,
      livePrs,
    };
  }, [draft.exercises]);

  const elapsedSecs = Math.max(0, Math.floor((nowMs - Date.parse(draft.startedAt)) / 1000));

  // Mutators
  const updateSet = (exId: string, setId: string, patch: Partial<LiveSetEntry>) => {
    onDraftChange({
      ...draft,
      exercises: draft.exercises.map((ex) =>
        ex.id !== exId
          ? ex
          : {
              ...ex,
              sets: ex.sets.map((s) => (s.id !== setId ? s : { ...s, ...patch })),
            }
      ),
    });
  };

  const toggleSetCompleted = (ex: LiveExerciseBlock, setEntry: LiveSetEntry) => {
    unlockWorkoutAudio();
    const markingComplete = !setEntry.completed;

    let isPr = false;
    if (markingComplete && setEntry.setType !== 'warmup') {
      const existingPr = prByExercise.get(ex.exerciseName.trim().toLowerCase());
      const e1rm = calculateEpley1RM(setEntry.weightLbs, setEntry.reps);
      if (existingPr) {
        if (setEntry.weightLbs > 0 && existingPr.bestEstimated1RM > 0 && e1rm > existingPr.bestEstimated1RM) {
          isPr = true;
        } else if (
          setEntry.weightLbs === 0 &&
          existingPr.maxWeightLbs === 0 &&
          setEntry.reps > existingPr.maxRepsAtMaxWeight
        ) {
          isPr = true;
        }
      }
    }

    const updatedExercises = draft.exercises.map((block) =>
      block.id !== ex.id
        ? block
        : {
            ...block,
            sets: block.sets.map((s) =>
              s.id !== setEntry.id
                ? s
                : {
                    ...s,
                    completed: markingComplete,
                    completedAt: markingComplete ? new Date().toISOString() : undefined,
                    restSecs: markingComplete ? ex.restSecs : undefined,
                    isPr: markingComplete ? isPr : false,
                  }
            ),
          }
    );

    const nextDraft: ActiveWorkoutDraft = { ...draft, exercises: updatedExercises };

    if (markingComplete) {
      playSetCompleteTick();
      // Find next incomplete set in this exercise or next exercise for crisp notification copy
      const updatedBlock = updatedExercises.find((b) => b.id === ex.id);
      const nextSetInEx = updatedBlock?.sets.find((s) => !s.completed);
      let nextExerciseName = ex.exerciseName;
      let nextLabel = '';

      if (nextSetInEx) {
        nextLabel = `Set ${nextSetInEx.setNumber} of ${updatedBlock?.sets.length || 0} (${
          nextSetInEx.weightLbs > 0 ? `${nextSetInEx.weightLbs} lbs` : 'BW'
        } × ${nextSetInEx.reps} @ RPE ${ex.targetRpe})`;
      } else {
        const exIdx = updatedExercises.findIndex((b) => b.id === ex.id);
        const nextBlock = updatedExercises.slice(exIdx + 1).find((b) => b.sets.some((s) => !s.completed));
        if (nextBlock) {
          const firstNextSet = nextBlock.sets.find((s) => !s.completed);
          nextExerciseName = nextBlock.exerciseName;
          nextLabel = `Start Set ${firstNextSet?.setNumber || 1} (${
            firstNextSet && firstNextSet.weightLbs > 0 ? `${firstNextSet.weightLbs} lbs` : 'BW'
          } × ${firstNextSet?.reps || nextBlock.repRangeMin})`;
        }
      }

      if (nextLabel) {
        // Warmup sets get shorter 60s rest; working/drop/failure use exercise restSecs
        const restForSet = setEntry.setType === 'warmup' ? Math.min(60, ex.restSecs) : ex.restSecs;
        startRestTimer(restForSet, nextExerciseName, nextLabel, nextDraft);
      } else {
        // Final set of entire workout completed — cancel any active rest timer!
        if (draft.restTimer?.sequenceId) cancelNtfyRestAlert(draft.restTimer.sequenceId);
        onDraftChange({ ...nextDraft, restTimer: null });
      }
    } else {
      onDraftChange(nextDraft);
    }
  };

  const addSetToExercise = (exId: string) => {
    onDraftChange({
      ...draft,
      exercises: draft.exercises.map((ex) => {
        if (ex.id !== exId) return ex;
        const last = ex.sets[ex.sets.length - 1];
        const nextNum = ex.sets.length + 1;
        return {
          ...ex,
          sets: [
            ...ex.sets,
            {
              id: `set_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
              setNumber: nextNum,
              setType: 'working',
              weightLbs: last ? last.weightLbs : ex.progression?.recommendedWeightLbs || 0,
              reps: last ? last.reps : ex.progression?.recommendedReps || ex.repRangeMin,
              rpe: null,
              completed: false,
              prevWeightLbs: last?.prevWeightLbs ?? null,
              prevReps: last?.prevReps ?? null,
              prevRpe: last?.prevRpe ?? null,
            },
          ],
        };
      }),
    });
  };

  const removeSetFromExercise = (exId: string, setId: string) => {
    onDraftChange({
      ...draft,
      exercises: draft.exercises.map((ex) => {
        if (ex.id !== exId || ex.sets.length <= 1) return ex;
        const remaining = ex.sets
          .filter((s) => s.id !== setId)
          .map((s, idx) => ({ ...s, setNumber: idx + 1 }));
        return { ...ex, sets: remaining };
      }),
    });
  };

  const applyProgressionTargetToExercise = (exId: string) => {
    onDraftChange({
      ...draft,
      exercises: draft.exercises.map((ex) => {
        if (ex.id !== exId || !ex.progression) return ex;
        const workingWeights = ex.sets
          .filter((s) => s.setType !== 'warmup')
          .map((s) => s.weightLbs || 0);
        const maxSetWeight = workingWeights.length > 0 ? Math.max(...workingWeights) : 0;
        const hasPyramidScheme =
          maxSetWeight > 0 && workingWeights.some((w) => w > 0 && w < maxSetWeight * 0.9);

        return {
          ...ex,
          targetRpe: ex.progression.targetRpe,
          sets: ex.sets.map((s) => {
            if (s.completed || s.setType === 'warmup') return s;
            // On pyramid / ramp schemes (e.g. 115, 135, 135, 115), only upgrade top working sets
            if (hasPyramidScheme && s.weightLbs > 0 && s.weightLbs < maxSetWeight * 0.9) {
              return s;
            }
            return {
              ...s,
              weightLbs: ex.progression!.recommendedWeightLbs,
              reps: ex.progression!.recommendedReps,
            };
          }),
        };
      }),
    });
  };

  const moveExercise = (idx: number, dir: -1 | 1) => {
    const nextIdx = idx + dir;
    if (nextIdx < 0 || nextIdx >= draft.exercises.length) return;
    const copy = [...draft.exercises];
    const [item] = copy.splice(idx, 1);
    copy.splice(nextIdx, 0, item);
    onDraftChange({ ...draft, exercises: copy });
  };

  const removeExercise = (exId: string) => {
    onDraftChange({
      ...draft,
      exercises: draft.exercises.filter((e) => e.id !== exId),
    });
  };

  const updateExerciseRest = (exId: string, secs: number) => {
    onDraftChange({
      ...draft,
      exercises: draft.exercises.map((e) => (e.id === exId ? { ...e, restSecs: secs } : e)),
    });
  };

  const updateExerciseNotes = (exId: string, notes: string) => {
    onDraftChange({
      ...draft,
      exercises: draft.exercises.map((e) => (e.id === exId ? { ...e, notes } : e)),
    });
  };

  const createLiveBlockForExercise = (exName: string): LiveExerciseBlock => {
    const clean = exName.trim();
    const d = inferStrengthDefaultsForExercise(clean);
    const prog = progressionByExercise[clean] || null;
    const prevSets = prog?.lastSessionSets || [];
    const setCount = prevSets.length > 0 ? prevSets.length : d.targetSets;
    const fallbackWeight = prog?.lastWeightLbs ?? prog?.recommendedWeightLbs ?? 0;
    const fallbackReps = prog?.lastReps ?? prog?.recommendedReps ?? d.repRangeMin;

    return {
      id: `ex_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      exerciseName: clean,
      muscleGroup: prog?.muscleGroup || d.muscleGroup,
      restSecs: d.defaultRestSecs,
      repRangeMin: prog?.repRangeMin ?? d.repRangeMin,
      repRangeMax: prog?.repRangeMax ?? d.repRangeMax,
      targetRpe: prog?.targetRpe ?? d.targetRpe,
      weightIncrementLbs: d.weightIncrementLbs,
      progressionStyle: d.progressionStyle,
      notes: '',
      progression: prog,
      sets: Array.from({ length: setCount }, (_, i) => {
        const lastSet = prevSets[i] || prevSets[prevSets.length - 1] || null;
        return {
          id: `set_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 5)}`,
          setNumber: i + 1,
          setType: lastSet?.setType || 'working',
          weightLbs: lastSet ? lastSet.weightLbs : fallbackWeight,
          reps: lastSet ? lastSet.reps : fallbackReps,
          rpe: null,
          completed: false,
          prevWeightLbs: lastSet ? lastSet.weightLbs : prog?.lastWeightLbs ?? null,
          prevReps: lastSet ? lastSet.reps : prog?.lastReps ?? null,
          prevRpe: lastSet ? lastSet.rpe : prog?.lastRpe ?? null,
        };
      }),
    };
  };

  const handleSelectPickerExercise = (exName: string) => {
    if (!exercisePickerMode || !exName.trim()) return;
    const newBlock = createLiveBlockForExercise(exName);

    if (exercisePickerMode.type === 'add') {
      onDraftChange({
        ...draft,
        exercises: [...draft.exercises, newBlock],
      });
    } else {
      onDraftChange({
        ...draft,
        exercises: draft.exercises.map((e) => (e.id === exercisePickerMode.exId ? newBlock : e)),
      });
    }
    setExercisePickerMode(null);
    setPickerSearch('');
  };

  const handleFinishWorkout = async () => {
    setFinishing(true);
    try {
      if (draft.restTimer?.sequenceId) {
        await cancelNtfyRestAlert(draft.restTimer.sequenceId);
      }

      const res = await fetch('/api/workouts/sessions', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sessionId: draft.sessionId,
          action: 'complete',
          title: draft.title,
          splitDay: draft.splitDay,
          notes: draft.notes,
          exercises: draft.exercises,
          startedAt: draft.startedAt,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to finish workout');
      }

      const summary: CompletedSessionSummaryModal = {
        sessionId: draft.sessionId,
        title: draft.title,
        splitDay: draft.splitDay,
        durationMins: json.session?.durationMins || Math.max(1, Math.round(elapsedSecs / 60)),
        totalVolumeLbs: json.session?.totalVolumeLbs || liveStats.totalVolumeLbs,
        setsLogged: json.setsLogged || liveStats.completedSets,
        avgRpe: json.session?.avgRpe ?? liveStats.avgRpe,
        newPrs: json.newPrs || [],
        wearableLink: json.wearableLink || null,
      };

      setShowFinishConfirm(false);
      setCompletedSummary(summary);
      saveActiveWorkoutDraftLocal(null);
      await onWorkoutCompleted();

      // Auto-trigger Gemini post-workout debrief asynchronously
      setDebriefLoading(true);
      fetch('/api/workouts/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'post_workout', sessionId: summary.sessionId }),
      })
        .then((r) => r.json())
        .then((d) => {
          if (d.success && d.debrief) setAiDebrief(d.debrief);
        })
        .catch(() => {})
        .finally(() => setDebriefLoading(false));
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Error saving workout');
    } finally {
      setFinishing(false);
    }
  };

  const handleDiscardWorkout = async () => {
    if (!window.confirm('Discard this active workout session? Unsaved sets will be deleted.')) return;
    setDiscarding(true);
    try {
      if (draft.restTimer?.sequenceId) {
        await cancelNtfyRestAlert(draft.restTimer.sequenceId);
      }
      await fetch('/api/workouts/sessions', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId: draft.sessionId, action: 'discard' }),
      });
    } catch {
      // still clear locally
    } finally {
      setDiscarding(false);
      saveActiveWorkoutDraftLocal(null);
      onDraftChange(null);
    }
  };

  const combinedCatalog = useMemo(() => {
    const seen = new Set<string>();
    const items: ExerciseCatalogItem[] = [];
    for (const key of Object.keys(progressionByExercise)) {
      const lower = key.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        items.push({
          name: key,
          muscleGroup: progressionByExercise[key].muscleGroup,
          equipment: 'History',
        });
      }
    }
    for (const lib of exerciseLibrary) {
      const lower = lib.name.toLowerCase();
      if (!seen.has(lower)) {
        seen.add(lower);
        items.push(lib);
      }
    }
    const q = pickerSearch.trim().toLowerCase();
    if (!q) return items.slice(0, 24);
    return items
      .filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.muscleGroup.toLowerCase().includes(q) ||
          i.equipment.toLowerCase().includes(q)
      )
      .slice(0, 24);
  }, [exerciseLibrary, pickerSearch, progressionByExercise]);

  // Show Post-Workout Celebration & AI Debrief Card before exiting runner
  if (completedSummary) {
    return (
      <div className="max-w-2xl mx-auto p-5 sm:p-6 rounded-2xl bg-[#13141D] border border-emerald-500/35 shadow-2xl space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-[11px] font-bold text-emerald-300 mb-2">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Session Saved · Gym Workout Habit Checked
            </div>
            <h2 className="text-2xl font-black text-white">{completedSummary.title} Complete!</h2>
            <p className="text-xs text-zinc-400 mt-0.5">{completedSummary.splitDay}</p>
          </div>
          <button
            type="button"
            onClick={() => {
              setCompletedSummary(null);
              onDraftChange(null);
            }}
            className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-extrabold text-zinc-950 cursor-pointer"
          >
            Done
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="p-3 rounded-xl bg-zinc-900/90 border border-zinc-800">
            <div className="text-[10px] font-bold uppercase text-zinc-500">Duration</div>
            <div className="text-lg font-black text-amber-400">{completedSummary.durationMins}m</div>
          </div>
          <div className="p-3 rounded-xl bg-zinc-900/90 border border-zinc-800">
            <div className="text-[10px] font-bold uppercase text-zinc-500">Volume</div>
            <div className="text-lg font-black text-emerald-400">
              {completedSummary.totalVolumeLbs.toLocaleString()} lbs
            </div>
          </div>
          <div className="p-3 rounded-xl bg-zinc-900/90 border border-zinc-800">
            <div className="text-[10px] font-bold uppercase text-zinc-500">Sets Logged</div>
            <div className="text-lg font-black text-white">{completedSummary.setsLogged}</div>
          </div>
          <div className="p-3 rounded-xl bg-zinc-900/90 border border-zinc-800">
            <div className="text-[10px] font-bold uppercase text-zinc-500">Avg RPE</div>
            <div className="text-lg font-black text-cyan-400">
              {completedSummary.avgRpe !== null ? completedSummary.avgRpe : '—'}
            </div>
          </div>
        </div>

        {completedSummary.newPrs.length > 0 && (
          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/30 space-y-2">
            <div className="text-xs font-extrabold uppercase tracking-wider text-amber-300 flex items-center gap-1.5">
              <Award className="h-4 w-4" />
              New Personal Records ({completedSummary.newPrs.length})
            </div>
            <div className="flex flex-wrap gap-2">
              {completedSummary.newPrs.map((pr, idx) => (
                <span
                  key={idx}
                  className="text-xs font-bold px-2.5 py-1 rounded-lg bg-amber-500/20 text-amber-100 border border-amber-400/30"
                >
                  {pr.exercise}: {pr.weightLbs > 0 ? `${pr.weightLbs} × ${pr.reps}` : `${pr.reps} reps`}
                  {pr.estimated1RM > 0 ? ` (${pr.estimated1RM} e1RM)` : ''}
                </span>
              ))}
            </div>
          </div>
        )}

        {/* Linked Amazfit Balance 2 / Fitbit Air Card */}
        <div className="p-3.5 rounded-xl bg-[#0D0E15] border border-zinc-800 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2.5">
            <HeartPulse className="h-5 w-5 text-rose-400 shrink-0" />
            <div>
              <div className="text-xs font-bold text-white">
                {completedSummary.wearableLink
                  ? `Linked to ${completedSummary.wearableLink.primarySource === 'amazfit_balance_2' ? 'Amazfit Balance 2' : 'Fitbit Air'} Telemetry`
                  : 'Wearable HR & Calories Auto-Link Ready'}
              </div>
              <div className="text-[11px] text-zinc-400">
                {completedSummary.wearableLink
                  ? `${completedSummary.wearableLink.avgHr ? `Avg ${completedSummary.wearableLink.avgHr} bpm` : ''}${completedSummary.wearableLink.maxHr ? ` · Max ${completedSummary.wearableLink.maxHr} bpm` : ''}${completedSummary.wearableLink.activeKcal ? ` · ${completedSummary.wearableLink.activeKcal} kcal` : ''}`
                  : 'When your Balance 2 / Fitbit Air syncs via Google Health, HR & active kcal will attach to this session automatically.'}
              </div>
            </div>
          </div>
        </div>

        {/* Gemini Post-Workout Debrief */}
        <div className="p-4 rounded-xl bg-gradient-to-br from-indigo-950/50 to-cyan-950/30 border border-indigo-500/30 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-extrabold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
              <Sparkles className="h-4 w-4" />
              AI Strength Coach Debrief
            </div>
            {debriefLoading && (
              <span className="text-[11px] text-cyan-300 flex items-center gap-1">
                <RefreshCw className="h-3 w-3 animate-spin" /> Analyzing sets &amp; biometrics...
              </span>
            )}
          </div>

          {aiDebrief ? (
            <div className="space-y-2.5">
              <div className="text-sm font-bold text-white">{aiDebrief.headline}</div>
              <p className="text-xs text-zinc-300 leading-relaxed">{aiDebrief.summary}</p>
              {aiDebrief.highlights.length > 0 && (
                <ul className="space-y-1 text-xs text-zinc-300 list-disc pl-4">
                  {aiDebrief.highlights.map((h, i) => (
                    <li key={i}>{h}</li>
                  ))}
                </ul>
              )}
              <div className="p-2.5 rounded-lg bg-cyan-500/10 border border-cyan-500/20 text-xs text-cyan-100">
                <strong className="text-cyan-300">Next Session Focus:</strong> {aiDebrief.nextSessionFocus}
              </div>
              {aiDebrief.wearableNote && (
                <div className="text-[11px] text-zinc-400 italic">{aiDebrief.wearableNote}</div>
              )}
            </div>
          ) : (
            !debriefLoading && (
              <p className="text-xs text-zinc-400">
                Session logged! Your updated progression targets will be ready next time you start this split.
              </p>
            )
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-36">
      {/* Sticky Live HUD */}
      <div className="sticky top-0 z-30 -mx-4 sm:mx-0 px-4 sm:px-5 py-3.5 bg-[#0F1018]/95 backdrop-blur-xl border-b sm:border border-emerald-500/30 sm:rounded-2xl shadow-xl shadow-black/50 space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-pulse shrink-0" />
              <h2 className="text-base sm:text-lg font-black text-white truncate">{draft.title}</h2>
              <span className="font-mono text-xs font-bold px-2 py-0.5 rounded-lg bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                {formatDurationClock(elapsedSecs)}
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-zinc-400 mt-0.5 flex-wrap">
              <span>
                <strong className="text-emerald-400">{liveStats.totalVolumeLbs.toLocaleString()}</strong> lbs
              </span>
              <span>
                <strong className="text-white">{liveStats.completedSets}</strong>/{liveStats.totalSets} sets
              </span>
              {liveStats.avgRpe !== null && (
                <span>
                  Avg RPE <strong className="text-cyan-300">{liveStats.avgRpe}</strong>
                </span>
              )}
              {liveStats.livePrs > 0 && (
                <span className="text-amber-300 font-bold">🏆 {liveStats.livePrs} PR</span>
              )}
              <span className="text-[10px] text-zinc-500">
                {autosaveState === 'saving'
                  ? 'Syncing...'
                  : autosaveState === 'saved'
                  ? 'Saved'
                  : 'Local draft'}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setShowFinishConfirm(true)}
              className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-xs font-black text-zinc-950 shadow-lg shadow-emerald-500/25 cursor-pointer"
            >
              Finish
            </button>
            <button
              type="button"
              onClick={handleDiscardWorkout}
              disabled={discarding}
              title="Discard workout"
              className="p-2 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-rose-500/40 text-zinc-400 hover:text-rose-400 cursor-pointer"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Live Session Controls Bar */}
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5">
          <button
            type="button"
            onClick={() => {
              unlockWorkoutAudio();
              const nextEnabled = !draft.ntfyRestAlertsEnabled;
              if (!nextEnabled && draft.restTimer?.sequenceId) {
                cancelNtfyRestAlert(draft.restTimer.sequenceId);
              }
              onDraftChange({ ...draft, ntfyRestAlertsEnabled: nextEnabled });
            }}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold shrink-0 transition cursor-pointer ${
              draft.ntfyRestAlertsEnabled
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-zinc-900 border-zinc-800 text-zinc-400'
            }`}
          >
            {draft.ntfyRestAlertsEnabled ? (
              <Bell className="h-3 w-3" />
            ) : (
              <BellOff className="h-3 w-3" />
            )}
            <span>Lock-Screen Push: {draft.ntfyRestAlertsEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => onDraftChange({ ...draft, wakeLockEnabled: !draft.wakeLockEnabled })}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold shrink-0 transition cursor-pointer ${
              draft.wakeLockEnabled
                ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
                : 'bg-zinc-900 border-zinc-800 text-zinc-400'
            }`}
          >
            <Sun className="h-3 w-3" />
            <span>Screen Awake: {draft.wakeLockEnabled ? 'ON' : 'OFF'}</span>
          </button>

          <button
            type="button"
            onClick={() => setPlateCalcWeight(185)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 hover:border-purple-500/40 text-[11px] font-bold text-purple-300 shrink-0 cursor-pointer"
          >
            <Disc className="h-3 w-3" />
            <span>Plates</span>
          </button>

          {draft.readinessScoreAtStart !== null && (
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[11px] font-semibold text-zinc-300 shrink-0">
              <HeartPulse className="h-3 w-3 text-rose-400" />
              Readiness {draft.readinessScoreAtStart}/100
            </span>
          )}
        </div>
      </div>

      {/* Rest Complete Alert Banner (Foreground) */}
      {restExpiredBanner && (
        <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-500/25 to-cyan-500/25 border border-emerald-400/60 flex items-center justify-between gap-3 animate-pulse">
          <div className="flex items-center gap-2.5">
            <Flame className="h-5 w-5 text-emerald-300 shrink-0" />
            <div>
              <div className="text-xs font-black uppercase tracking-wider text-emerald-200">
                Rest Complete — Start Next Set!
              </div>
              <div className="text-xs text-white font-semibold">{restExpiredBanner}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setRestExpiredBanner(null)}
            className="p-1.5 rounded-lg bg-black/30 text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Exercise Cards */}
      <div className="space-y-4">
        {draft.exercises.map((ex, exIdx) => {
          const prog = ex.progression;
          const stepInc = ex.weightIncrementLbs > 0 && ex.weightIncrementLbs <= 2.5 ? 2.5 : 5;

          return (
            <div
              key={ex.id}
              className="rounded-2xl bg-[#13141D] border border-zinc-800/90 overflow-hidden shadow-lg"
            >
              {/* Exercise Header */}
              <div className="px-4 py-3.5 border-b border-zinc-800/70 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm sm:text-base font-black text-white">
                      {ex.exerciseName}
                    </h3>
                    <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-cyan-300">
                      {ex.muscleGroup}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 mt-1 flex-wrap text-[11px] text-zinc-400">
                    <span>
                      Range <strong className="text-zinc-200">{ex.repRangeMin}–{ex.repRangeMax}</strong> reps
                    </span>
                    <span>·</span>
                    <span>
                      Target <strong className="text-cyan-300">RPE {ex.targetRpe}</strong>
                    </span>
                    <span>·</span>
                    <label className="inline-flex items-center gap-1 text-zinc-300">
                      <Timer className="h-3 w-3 text-amber-400" />
                      <select
                        value={ex.restSecs}
                        onChange={(e) => updateExerciseRest(ex.id, Number(e.target.value))}
                        className="bg-zinc-900 border border-zinc-800 rounded-md px-1.5 py-0.5 text-[11px] font-semibold text-amber-300 focus:outline-none"
                      >
                        {REST_PRESETS.map((sec) => (
                          <option key={sec} value={sec}>
                            {formatDurationClock(sec)} rest
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setPlateCalcWeight(
                        ex.sets[0]?.weightLbs || prog?.recommendedWeightLbs || 135
                      )
                    }
                    title="Barbell plate calculator"
                    className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-purple-300 hover:border-purple-500/40 cursor-pointer"
                  >
                    <Disc className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setExercisePickerMode({ type: 'swap', exId: ex.id })}
                    title="Swap exercise"
                    className="px-2 py-1 rounded-lg bg-zinc-900 border border-zinc-800 text-[10px] font-bold text-zinc-300 hover:text-white cursor-pointer"
                  >
                    Swap
                  </button>
                  <button
                    type="button"
                    onClick={() => moveExercise(exIdx, -1)}
                    disabled={exIdx === 0}
                    className="p-1.5 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveExercise(exIdx, 1)}
                    disabled={exIdx === draft.exercises.length - 1}
                    className="p-1.5 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white disabled:opacity-25 cursor-pointer"
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeExercise(ex.id)}
                    title="Remove exercise"
                    className="p-1.5 rounded-lg bg-rose-500/10 text-rose-400 hover:bg-rose-500/20 cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              {/* Progressive Overload Target Strip */}
              {prog && (
                <div
                  className={`px-4 py-2 border-b border-zinc-800/60 flex items-center justify-between gap-2 flex-wrap text-[11px] ${
                    prog.action === 'increase_weight'
                      ? 'bg-emerald-500/10 text-emerald-200'
                      : prog.action === 'hold_deload'
                      ? 'bg-amber-500/10 text-amber-200'
                      : prog.action === 'add_reps'
                      ? 'bg-cyan-500/10 text-cyan-200'
                      : 'bg-indigo-500/10 text-indigo-200'
                  }`}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {prog.action === 'hold_deload' ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                    ) : (
                      <TrendingUp className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate font-semibold">
                      {prog.action === 'increase_weight'
                        ? `Level Up Target: ${prog.recommendedWeightLbs} lbs × ${prog.recommendedReps} @ RPE ${prog.targetRpe}`
                        : prog.action === 'hold_deload'
                        ? `Auto-Regulated: ${prog.recommendedWeightLbs > 0 ? `${prog.recommendedWeightLbs} lbs` : 'BW'} × ${prog.recommendedReps} @ RPE ${prog.targetRpe}`
                        : prog.action === 'add_reps'
                        ? `Next Goal: ${prog.recommendedWeightLbs > 0 ? `${prog.recommendedWeightLbs} lbs` : 'BW'} × ${prog.recommendedReps} @ RPE ${prog.targetRpe}`
                        : prog.reason}
                    </span>
                    {prog.isStalled && (
                      <span className="px-1.5 py-0.5 rounded bg-rose-500/20 border border-rose-500/35 text-[10px] font-bold text-rose-300 shrink-0">
                        Plateau ({prog.plateauSessions + 1}x)
                      </span>
                    )}
                  </div>
                  {prog.recommendedWeightLbs > 0 && (
                    <button
                      type="button"
                      onClick={() => applyProgressionTargetToExercise(ex.id)}
                      className="px-2 py-0.5 rounded-md bg-black/30 hover:bg-black/50 border border-white/15 text-[10px] font-bold text-white shrink-0 cursor-pointer"
                    >
                      Fill Sets
                    </button>
                  )}
                </div>
              )}

              {/* Set Rows Header */}
              <div className="px-3 sm:px-4 pt-2.5 pb-1 grid grid-cols-[38px_minmax(52px,0.9fr)_minmax(92px,1.4fr)_minmax(58px,0.85fr)_58px_42px] gap-1.5 text-[10px] font-bold uppercase tracking-wider text-zinc-500 items-center">
                <div className="text-center">Set</div>
                <div>Prev</div>
                <div className="text-center">lbs</div>
                <div className="text-center">Reps</div>
                <div className="text-center">RPE</div>
                <div className="text-center">Done</div>
              </div>

              {/* Set Rows */}
              <div className="px-3 sm:px-4 pb-3 space-y-1.5">
                {ex.sets.map((s) => {
                  const isRpeOpen =
                    openRpeTarget?.exId === ex.id && openRpeTarget?.setId === s.id;
                  const typeLabel =
                    s.setType === 'warmup'
                      ? 'W'
                      : s.setType === 'drop'
                      ? 'D'
                      : s.setType === 'failure'
                      ? 'F'
                      : String(s.setNumber);
                  const typeCls =
                    s.setType === 'warmup'
                      ? 'bg-amber-500/15 text-amber-300 border-amber-500/35'
                      : s.setType === 'drop'
                      ? 'bg-purple-500/20 text-purple-300 border-purple-500/40'
                      : s.setType === 'failure'
                      ? 'bg-rose-500/20 text-rose-300 border-rose-500/40'
                      : 'bg-zinc-900 text-zinc-200 border-zinc-700';

                  return (
                    <div key={s.id} className="space-y-1.5">
                      <div
                        className={`grid grid-cols-[38px_minmax(52px,0.9fr)_minmax(92px,1.4fr)_minmax(58px,0.85fr)_58px_42px] gap-1.5 items-center p-1.5 rounded-xl border transition ${
                          s.completed
                            ? 'bg-emerald-500/10 border-emerald-500/35'
                            : 'bg-[#0D0E14] border-zinc-800/80'
                        }`}
                      >
                        {/* Set Type Cycle Button */}
                        <button
                          type="button"
                          onClick={() => updateSet(ex.id, s.id, { setType: nextSetType(s.setType) })}
                          title="Tap to switch set type (Working / Warmup / Drop / Failure)"
                          className={`h-9 w-9 mx-auto rounded-lg border text-xs font-black flex items-center justify-center cursor-pointer ${typeCls}`}
                        >
                          {typeLabel}
                        </button>

                        {/* Previous Session Reference */}
                        <div className="text-[11px] text-zinc-400 leading-tight truncate">
                          {s.prevWeightLbs !== null && s.prevWeightLbs !== undefined ? (
                            <>
                              <div className="font-semibold text-zinc-300">
                                {s.prevWeightLbs > 0 ? `${s.prevWeightLbs}` : 'BW'}×{s.prevReps || 0}
                              </div>
                              {s.prevRpe ? (
                                <div className="text-[9px] text-zinc-500">@{s.prevRpe}</div>
                              ) : null}
                            </>
                          ) : (
                            <span className="text-zinc-600">—</span>
                          )}
                        </div>

                        {/* Weight Input with quick +/- Steppers */}
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              updateSet(ex.id, s.id, {
                                weightLbs: Math.max(0, (Number(s.weightLbs) || 0) - stepInc),
                              })
                            }
                            className="h-9 w-6 rounded-l-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                            title={`-${stepInc} lbs`}
                          >
                            <Minus className="h-3 w-3" />
                          </button>
                          <input
                            type="number"
                            inputMode="decimal"
                            step={stepInc}
                            min={0}
                            value={s.weightLbs === 0 ? '' : s.weightLbs}
                            placeholder="0"
                            onChange={(e) =>
                              updateSet(ex.id, s.id, {
                                weightLbs: parseFloat(e.target.value) || 0,
                              })
                            }
                            className="h-9 w-full min-w-0 bg-zinc-950 border-y border-zinc-800 text-center text-sm font-black text-white focus:outline-none focus:border-cyan-500"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateSet(ex.id, s.id, {
                                weightLbs: (Number(s.weightLbs) || 0) + stepInc,
                              })
                            }
                            className="h-9 w-6 rounded-r-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white flex items-center justify-center shrink-0 cursor-pointer"
                            title={`+${stepInc} lbs`}
                          >
                            <Plus className="h-3 w-3" />
                          </button>
                        </div>

                        {/* Reps Input */}
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          value={s.reps === 0 ? '' : s.reps}
                          placeholder="0"
                          onChange={(e) =>
                            updateSet(ex.id, s.id, {
                              reps: parseInt(e.target.value, 10) || 0,
                            })
                          }
                          className="h-9 w-full rounded-lg bg-zinc-950 border border-zinc-800 text-center text-sm font-black text-white focus:outline-none focus:border-cyan-500"
                        />

                        {/* RPE Tap Pill */}
                        <button
                          type="button"
                          onClick={() =>
                            setOpenRpeTarget(isRpeOpen ? null : { exId: ex.id, setId: s.id })
                          }
                          className={`h-9 w-full rounded-lg border text-xs font-extrabold flex items-center justify-center cursor-pointer transition ${rpeBadgeColor(
                            s.rpe
                          )}`}
                        >
                          {s.rpe !== null ? s.rpe : 'RPE'}
                        </button>

                        {/* 1-Tap Set Complete Checkmark */}
                        <button
                          type="button"
                          onClick={() => toggleSetCompleted(ex, s)}
                          className={`h-9 w-9 mx-auto rounded-xl flex items-center justify-center transition cursor-pointer ${
                            s.completed
                              ? 'bg-emerald-500 text-zinc-950 shadow-md shadow-emerald-500/30'
                              : 'bg-zinc-900 border border-zinc-700 text-zinc-400 hover:border-emerald-400 hover:text-emerald-300'
                          }`}
                          title={s.completed ? 'Mark incomplete' : 'Complete set & start rest timer'}
                        >
                          <Check className="h-4.5 w-4.5 stroke-[3]" />
                        </button>
                      </div>

                      {/* PR Celebration Micro-Tag */}
                      {s.completed && s.isPr && (
                        <div className="px-2.5 py-1 rounded-lg bg-amber-500/15 border border-amber-400/40 text-[11px] font-bold text-amber-200 flex items-center gap-1.5">
                          <Award className="h-3.5 w-3.5 text-amber-400" />
                          <span>
                            NEW PR! Est. 1RM: {calculateEpley1RM(s.weightLbs, s.reps)} lbs
                          </span>
                        </div>
                      )}

                      {/* Inline 1-Tap RPE Picker Strip */}
                      {isRpeOpen && (
                        <div className="p-2.5 rounded-xl bg-[#181A26] border border-cyan-500/35 space-y-2">
                          <div className="flex items-center justify-between text-[10px] text-zinc-400">
                            <span className="font-bold uppercase tracking-wider text-cyan-300">
                              Rate Effort (RPE) · Target {ex.targetRpe}
                            </span>
                            <div className="flex items-center gap-2">
                              {s.rpe !== null && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    updateSet(ex.id, s.id, { rpe: null });
                                    setOpenRpeTarget(null);
                                  }}
                                  className="text-zinc-400 hover:text-white underline cursor-pointer"
                                >
                                  Clear
                                </button>
                              )}
                              {ex.sets.length > 1 && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    removeSetFromExercise(ex.id, s.id);
                                    setOpenRpeTarget(null);
                                  }}
                                  className="text-rose-400 hover:text-rose-300 font-semibold cursor-pointer"
                                >
                                  Delete Set
                                </button>
                              )}
                            </div>
                          </div>
                          <div className="grid grid-cols-5 sm:grid-cols-9 gap-1.5">
                            {RPE_OPTIONS.map((opt) => (
                              <button
                                key={opt.val}
                                type="button"
                                onClick={() => {
                                  updateSet(ex.id, s.id, { rpe: opt.val });
                                  setOpenRpeTarget(null);
                                }}
                                className={`py-1.5 px-1 rounded-lg border text-center transition cursor-pointer ${
                                  s.rpe === opt.val
                                    ? 'ring-2 ring-white ' + opt.tone
                                    : opt.tone
                                }`}
                              >
                                <div className="text-xs font-black">{opt.val}</div>
                                <div className="text-[9px] opacity-80">{opt.hint}</div>
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}

                {/* Add Set + Notes Footer */}
                <div className="pt-2 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => addSetToExercise(ex.id)}
                    className="px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-xs font-bold text-cyan-300 flex items-center gap-1 shrink-0 cursor-pointer"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Add Set</span>
                  </button>
                  <input
                    value={ex.notes}
                    onChange={(e) => updateExerciseNotes(ex.id, e.target.value)}
                    placeholder="Form cue or machine pin note..."
                    className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-zinc-950/70 border border-zinc-800/80 text-xs text-zinc-300 placeholder:text-zinc-600 focus:outline-none focus:border-cyan-500/50"
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Add Exercise Button */}
      <button
        type="button"
        onClick={() => setExercisePickerMode({ type: 'add' })}
        className="w-full py-3.5 rounded-2xl border-2 border-dashed border-zinc-700 hover:border-cyan-500/70 bg-[#12131B] text-sm font-bold text-cyan-300 hover:text-cyan-200 flex items-center justify-center gap-2 transition cursor-pointer"
      >
        <Plus className="h-4 w-4" />
        <span>Add Exercise to Live Session</span>
      </button>

      {/* Sticky Bottom Rest Timer Dock */}
      {draft.restTimer?.active && restRemainingSecs > 0 && (
        <div className="fixed bottom-16 md:bottom-4 left-3 right-3 md:left-72 md:right-20 z-40 rounded-2xl bg-[#11131E]/98 border border-cyan-500/50 shadow-2xl shadow-cyan-950/70 backdrop-blur-xl overflow-hidden">
          {/* Progress Bar */}
          <div className="h-1.5 w-full bg-zinc-900">
            <div
              className="h-full bg-gradient-to-r from-cyan-400 to-emerald-400 transition-all duration-500"
              style={{
                width: `${Math.min(
                  100,
                  Math.max(0, (restRemainingSecs / Math.max(1, draft.restTimer.totalSecs)) * 100)
                )}%`,
              }}
            />
          </div>
          <div className="px-4 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0 flex items-center gap-3">
              <div className="font-mono text-2xl sm:text-3xl font-black text-cyan-300 tabular-nums shrink-0">
                {formatDurationClock(restRemainingSecs)}
              </div>
              <div className="min-w-0">
                <div className="text-xs font-extrabold text-white truncate">
                  Next: {draft.restTimer.exerciseName}
                </div>
                <div className="text-[11px] text-zinc-400 truncate">
                  {draft.restTimer.nextSetLabel}
                </div>
                {ntfyStatusText && (
                  <div className="text-[10px] text-cyan-400 flex items-center gap-1 mt-0.5">
                    <Bell className="h-2.5 w-2.5" />
                    <span>{ntfyStatusText}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => adjustRestTimer(-15)}
                className="px-2.5 py-2 rounded-xl bg-zinc-900 border border-zinc-700 hover:border-zinc-500 text-xs font-bold text-zinc-200 cursor-pointer"
              >
                -15s
              </button>
              <button
                type="button"
                onClick={() => adjustRestTimer(15)}
                className="px-2.5 py-2 rounded-xl bg-zinc-900 border border-zinc-700 hover:border-zinc-500 text-xs font-bold text-zinc-200 cursor-pointer"
              >
                +15s
              </button>
              <button
                type="button"
                onClick={skipRestTimer}
                className="px-3 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-xs font-black text-zinc-950 flex items-center gap-1 cursor-pointer"
              >
                <SkipForward className="h-3.5 w-3.5" />
                <span>Skip</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Barbell Plate Calculator Modal */}
      {plateCalcWeight !== null && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setPlateCalcWeight(null);
          }}
        >
          <div className="w-full max-w-sm rounded-2xl bg-[#13141D] border border-zinc-700 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <Disc className="h-4 w-4 text-purple-400" /> Barbell Plate Calculator (45 lb bar)
              </h3>
              <button
                type="button"
                onClick={() => setPlateCalcWeight(null)}
                className="p-1 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setPlateCalcWeight(Math.max(45, plateCalcWeight - 5))}
                className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-bold text-white cursor-pointer"
              >
                -5
              </button>
              <input
                type="number"
                step={2.5}
                value={plateCalcWeight}
                onChange={(e) => setPlateCalcWeight(parseFloat(e.target.value) || 45)}
                className="flex-1 px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-center text-lg font-black text-white"
              />
              <button
                type="button"
                onClick={() => setPlateCalcWeight(plateCalcWeight + 5)}
                className="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-bold text-white cursor-pointer"
              >
                +5
              </button>
            </div>

            {(() => {
              const breakdown = calculateBarbellPlates(plateCalcWeight, 45);
              return (
                <div className="p-3.5 rounded-xl bg-purple-500/10 border border-purple-500/25 space-y-2">
                  <div className="text-[11px] font-bold text-purple-300 uppercase">
                    Load Each Side (Total: {breakdown.achievableWeightLbs} lbs)
                  </div>
                  {breakdown.platesPerSide.length > 0 ? (
                    <div className="flex flex-wrap gap-2">
                      {breakdown.platesPerSide.map((p) => (
                        <span
                          key={p.weight}
                          className="px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-purple-400/35 text-xs font-black text-white"
                        >
                          {p.count} × {p.weight} lb
                        </span>
                      ))}
                    </div>
                  ) : (
                    <div className="text-xs text-zinc-400">Empty 45 lb barbell</div>
                  )}
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Add / Swap Exercise Picker Modal */}
      {exercisePickerMode && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget) setExercisePickerMode(null);
          }}
        >
          <div className="w-full sm:max-w-lg max-h-[80vh] rounded-t-3xl sm:rounded-2xl bg-[#13141D] border border-zinc-700 flex flex-col overflow-hidden">
            <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
              <h3 className="text-sm font-black text-white flex items-center gap-2">
                <Dumbbell className="h-4 w-4 text-cyan-400" />
                {exercisePickerMode.type === 'add' ? 'Add Exercise' : 'Swap Exercise'}
              </h3>
              <button
                type="button"
                onClick={() => setExercisePickerMode(null)}
                className="p-1.5 rounded-lg bg-zinc-900 text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="p-3 border-b border-zinc-800 flex items-center gap-2">
              <Search className="h-4 w-4 text-zinc-400" />
              <input
                autoFocus
                value={pickerSearch}
                onChange={(e) => setPickerSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && pickerSearch.trim()) {
                    handleSelectPickerExercise(pickerSearch);
                  }
                }}
                placeholder="Search movement, muscle, or type custom..."
                className="flex-1 bg-transparent text-sm text-white focus:outline-none"
              />
              {pickerSearch.trim() && (
                <button
                  type="button"
                  onClick={() => handleSelectPickerExercise(pickerSearch)}
                  className="px-2.5 py-1 rounded-lg bg-cyan-500 text-zinc-950 text-xs font-black cursor-pointer"
                >
                  Add
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-1.5">
              {combinedCatalog.map((item) => (
                <button
                  key={item.name}
                  type="button"
                  onClick={() => handleSelectPickerExercise(item.name)}
                  className="w-full text-left px-3.5 py-2.5 rounded-xl bg-zinc-900/80 hover:bg-zinc-800 border border-zinc-800/80 hover:border-cyan-500/40 flex items-center justify-between gap-2 transition cursor-pointer"
                >
                  <div>
                    <div className="text-xs font-bold text-white">{item.name}</div>
                    <div className="text-[10px] text-zinc-400">
                      {item.muscleGroup} · {item.equipment}
                    </div>
                  </div>
                  <Plus className="h-4 w-4 text-cyan-400 shrink-0" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Finish Workout Confirmation Modal */}
      {showFinishConfirm && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={(e) => {
            if (e.target === e.currentTarget && !finishing) setShowFinishConfirm(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl bg-[#13141D] border border-emerald-500/35 p-5 space-y-4">
            <div>
              <h3 className="text-base font-black text-white">Finish &amp; Save Workout?</h3>
              <p className="text-xs text-zinc-400 mt-1">
                {liveStats.completedSets} completed sets · {liveStats.totalVolumeLbs.toLocaleString()} lbs
                {liveStats.avgRpe ? ` · Avg RPE ${liveStats.avgRpe}` : ''} · {Math.max(1, Math.round(elapsedSecs / 60))} min
              </p>
            </div>

            {liveStats.completedSets === 0 && (
              <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-xs text-amber-200">
                No sets are checked off yet! Tap the green checkmarks next to your sets before finishing.
              </div>
            )}

            <div>
              <label className="text-[10px] font-bold uppercase text-zinc-400 block mb-1">
                Session Notes (fed to AI Coach)
              </label>
              <textarea
                rows={3}
                value={draft.notes}
                onChange={(e) => onDraftChange({ ...draft, notes: e.target.value })}
                placeholder="How did joints, energy, and bar speed feel today?"
                className="w-full px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800 text-xs text-white focus:outline-none focus:border-emerald-500"
              />
            </div>

            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowFinishConfirm(false)}
                disabled={finishing}
                className="px-4 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-semibold text-zinc-300 cursor-pointer"
              >
                Keep Lifting
              </button>
              <button
                type="button"
                onClick={handleFinishWorkout}
                disabled={finishing || liveStats.completedSets === 0}
                className="px-5 py-2 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 text-xs font-black text-zinc-950 flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                {finishing ? (
                  <>
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>Save &amp; Generate Debrief</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
