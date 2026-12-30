'use client';

import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Award,
  Bot,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Dumbbell,
  Edit3,
  FileSpreadsheet,
  Flame,
  HeartPulse,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Timer,
  Trash2,
  TrendingUp,
  UploadCloud,
  Watch,
} from 'lucide-react';
import LiveWorkoutRunner from '@/components/workouts/LiveWorkoutRunner';
import TemplateEditorModal from '@/components/workouts/TemplateEditorModal';
import AiCoachPanel from '@/components/workouts/AiCoachPanel';
import OpenGymSyncPanel from '@/components/workouts/OpenGymSyncPanel';
import {
  formatDurationClock,
  loadActiveWorkoutDraftLocal,
  saveActiveWorkoutDraftLocal,
  unlockWorkoutAudio,
} from '@/lib/workout-audio';
import { ExerciseCatalogItem } from '@/lib/workout-seeder';
import {
  ActiveWorkoutDraft,
  ExerciseProgressionTarget,
  LiveExerciseBlock,
  RecommendedSplitPlan,
  WorkoutCoachProposal,
  WorkoutSessionRecord,
  WorkoutsResponseData,
  WorkoutTemplate,
} from '@/types/workout';

const ACCENT_MAP: Record<string, { border: string; badge: string; btn: string }> = {
  cyan: {
    border: 'border-cyan-500/35 hover:border-cyan-400/60',
    badge: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30',
    btn: 'from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500',
  },
  emerald: {
    border: 'border-emerald-500/35 hover:border-emerald-400/60',
    badge: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    btn: 'from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500',
  },
  purple: {
    border: 'border-purple-500/35 hover:border-purple-400/60',
    badge: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
    btn: 'from-purple-500 to-indigo-600 hover:from-purple-400 hover:to-indigo-500',
  },
  amber: {
    border: 'border-amber-500/35 hover:border-amber-400/60',
    badge: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
    btn: 'from-amber-500 to-orange-600 hover:from-amber-400 hover:to-orange-500',
  },
  rose: {
    border: 'border-rose-500/35 hover:border-rose-400/60',
    badge: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    btn: 'from-rose-500 to-pink-600 hover:from-rose-400 hover:to-pink-500',
  },
};

export default function WorkoutsPage() {
  const [data, setData] = useState<WorkoutsResponseData | null>(null);
  const [templates, setTemplates] = useState<WorkoutTemplate[]>([]);
  const [recommendedSplit, setRecommendedSplit] = useState<RecommendedSplitPlan | null>(null);
  const [progressionByExercise, setProgressionByExercise] = useState<
    Record<string, ExerciseProgressionTarget>
  >({});
  const [exerciseLibrary, setExerciseLibrary] = useState<ExerciseCatalogItem[]>([]);
  const [proposals, setProposals] = useState<WorkoutCoachProposal[]>([]);
  const [migrationRequired, setMigrationRequired] = useState(false);

  const [loading, setLoading] = useState(true);
  const [startingTemplateId, setStartingTemplateId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'train' | 'coach' | 'recovery' | 'ledger' | '1rm'>(
    'train'
  );

  // Active live workout state
  const [activeDraft, setActiveDraft] = useState<ActiveWorkoutDraft | null>(null);
  const [minimizedLiveView, setMinimizedLiveView] = useState(false);

  // Template editor modal state
  const [editingTemplate, setEditingTemplate] = useState<WorkoutTemplate | null | undefined>(
    undefined
  ); // undefined = closed, null = create new

  // Legacy Hevy CSV Importer Drawer state
  const [showHevyDrawer, setShowHevyDrawer] = useState(false);
  const [csvFile, setCsvFile] = useState<File | null>(null);
  const [csvText, setCsvText] = useState<string>('');
  const [uploading, setUploading] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [uploadMessage, setUploadMessage] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // 1RM Calculator Interactive State
  const [calcWeight, setCalcWeight] = useState<number>(185);
  const [calcReps, setCalcReps] = useState<number>(8);

  const fileInputId = useId();

  // Load all workout telemetry + templates + active session + AI proposals
  const fetchAll = useCallback(async (showSpinner = true) => {
    if (showSpinner) setLoading(true);
    try {
      const [workoutsRes, templatesRes, sessionsRes, coachRes] = await Promise.all([
        fetch('/api/workouts'),
        fetch('/api/workouts/templates'),
        fetch('/api/workouts/sessions'),
        fetch('/api/workouts/coach'),
      ]);

      const [workoutsJson, templatesJson, sessionsJson, coachJson] = await Promise.all([
        workoutsRes.json().catch(() => ({})),
        templatesRes.json().catch(() => ({})),
        sessionsRes.json().catch(() => ({})),
        coachRes.json().catch(() => ({})),
      ]);

      if (workoutsJson.success) {
        setData(workoutsJson);
      }

      if (templatesJson.success) {
        setMigrationRequired(Boolean(templatesJson.migrationRequired));
        setTemplates(templatesJson.templates || []);
        setRecommendedSplit(templatesJson.recommendedSplit || null);
        setProgressionByExercise(templatesJson.progressionByExercise || {});
        setExerciseLibrary(templatesJson.exerciseLibrary || []);
      }

      if (coachJson.success) {
        setProposals(coachJson.proposals || []);
      }

      // Hydrate active live workout: prefer localStorage if matching, else resume Supabase in_progress session
      const localDraft = loadActiveWorkoutDraftLocal();
      const dbActive: WorkoutSessionRecord | null = sessionsJson?.activeSession || null;
      if (localDraft) {
        setActiveDraft(localDraft);
      } else if (dbActive && dbActive.draftState?.exercises) {
        const restored: ActiveWorkoutDraft = {
          sessionId: dbActive.id,
          templateId: dbActive.templateId,
          title: dbActive.title || dbActive.splitDay,
          splitDay: dbActive.splitDay,
          date: dbActive.date,
          startedAt: dbActive.startedAt,
          readinessScoreAtStart: dbActive.readinessScoreAtStart,
          biometricsSnapshot: dbActive.biometricsSnapshot || {},
          notes: dbActive.notes || '',
          exercises: dbActive.draftState.exercises,
          ntfyRestAlertsEnabled: dbActive.draftState.ntfyRestAlertsEnabled ?? true,
          wakeLockEnabled: dbActive.draftState.wakeLockEnabled ?? true,
          restTimer: dbActive.draftState.restTimer || null,
        };
        setActiveDraft(restored);
        saveActiveWorkoutDraftLocal(restored);
      }
    } catch (err) {
      console.error('Failed to load workouts command center:', err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const id = window.setTimeout(() => {
      void fetchAll(false);
    }, 0);
    return () => window.clearTimeout(id);
  }, [fetchAll]);

  // Build pre-populated LiveExerciseBlocks from a WorkoutTemplate preserving exact per-set history
  const buildLiveExercisesFromTemplate = useCallback(
    (tpl: WorkoutTemplate): LiveExerciseBlock[] => {
      return tpl.exercises.map((ex, exIdx) => {
        const prog = progressionByExercise[ex.exerciseName.trim()] || null;
        const prevSets = prog?.lastSessionSets || [];
        const fallbackWeight = prog?.lastWeightLbs ?? prog?.recommendedWeightLbs ?? 0;
        const fallbackReps = prog?.lastReps ?? prog?.recommendedReps ?? ex.repRangeMin;
        const targetRpe = prog?.targetRpe ?? ex.targetRpe;

        return {
          id: `ex_${Date.now()}_${exIdx}_${Math.random().toString(36).slice(2, 5)}`,
          templateExerciseId: ex.id,
          exerciseName: ex.exerciseName,
          muscleGroup: ex.muscleGroup,
          restSecs: ex.defaultRestSecs,
          repRangeMin: ex.repRangeMin,
          repRangeMax: ex.repRangeMax,
          targetRpe,
          weightIncrementLbs: ex.weightIncrementLbs,
          progressionStyle: ex.progressionStyle,
          notes: ex.notes || '',
          progression: prog,
          sets: Array.from({ length: ex.targetSets }, (_, i) => {
            const lastSet = prevSets[i] || prevSets[prevSets.length - 1] || null;
            return {
              id: `set_${Date.now()}_${exIdx}_${i}_${Math.random().toString(36).slice(2, 5)}`,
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
      });
    },
    [progressionByExercise]
  );

  // Start a Live Workout Session (from a template or empty)
  const startLiveSession = async (template: WorkoutTemplate | null) => {
    unlockWorkoutAudio();
    const key = template ? template.id : 'empty';
    setStartingTemplateId(key);

    try {
      const title = template ? template.name : 'Freestyle Workout';
      const splitDay = template ? template.splitDay : 'General Training';
      const exercises = template ? buildLiveExercisesFromTemplate(template) : [];

      const res = await fetch('/api/workouts/sessions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          templateId: template?.id || null,
          title,
          splitDay,
          draftState: { exercises, ntfyRestAlertsEnabled: true, wakeLockEnabled: true },
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Could not start workout session');
      }

      const session: WorkoutSessionRecord = json.session;
      const newDraft: ActiveWorkoutDraft = {
        sessionId: session.id,
        templateId: session.templateId,
        title,
        splitDay,
        date: session.date,
        startedAt: session.startedAt,
        readinessScoreAtStart: session.readinessScoreAtStart,
        biometricsSnapshot: session.biometricsSnapshot || {},
        notes: '',
        exercises,
        ntfyRestAlertsEnabled: true,
        wakeLockEnabled: true,
        restTimer: null,
      };
      setActiveDraft(newDraft);
      setMinimizedLiveView(false);
      saveActiveWorkoutDraftLocal(newDraft);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Failed to start session');
    } finally {
      setStartingTemplateId(null);
    }
  };

  const handleDeleteTemplate = async (tpl: WorkoutTemplate) => {
    if (!window.confirm(`Archive routine "${tpl.name}"? Your past workout logs stay untouched.`)) {
      return;
    }
    try {
      const res = await fetch(`/api/workouts/templates?id=${encodeURIComponent(tpl.id)}`, {
        method: 'DELETE',
      });
      if (res.ok) await fetchAll();
    } catch {
      // ignore
    }
  };

  // Legacy Hevy CSV handlers
  const loadCsvFile = (file: File) => {
    setCsvFile(file);
    setUploadMessage(null);
    const reader = new FileReader();
    reader.onload = (event) => setCsvText(String(event.target?.result || ''));
    reader.readAsText(file);
  };

  const handleUploadCSV = async () => {
    if (!csvText) {
      setUploadMessage({ type: 'error', text: 'Please select a valid CSV file first.' });
      return;
    }
    setUploading(true);
    setUploadMessage(null);
    try {
      const res = await fetch('/api/workouts/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ csvContent: csvText }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setUploadMessage({ type: 'success', text: json.message });
        setCsvFile(null);
        setCsvText('');
        await fetchAll();
      } else {
        setUploadMessage({ type: 'error', text: json.error || 'Failed to import CSV' });
      }
    } catch (err) {
      setUploadMessage({
        type: 'error',
        text: err instanceof Error ? err.message : 'Unknown upload error',
      });
    } finally {
      setUploading(false);
    }
  };

  const pendingProposalCount = useMemo(
    () => proposals.filter((p) => p.status === 'pending').length,
    [proposals]
  );

  const recommendedTemplate = useMemo(
    () => templates.find((t) => t.id === recommendedSplit?.recommendedTemplateId) || null,
    [templates, recommendedSplit]
  );

  const calculated1RM = Math.round(calcWeight * (1 + calcReps / 30.0) * 10) / 10;

  // FULL-FOCUS LIVE WORKOUT RUNNER MODE
  if (activeDraft && !minimizedLiveView) {
    return (
      <div className="flex-1 overflow-y-auto bg-[#0A0A0D] text-white p-4 sm:p-6 max-w-4xl mx-auto w-full space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
            <Dumbbell className="h-3.5 w-3.5" />
            Live Training Mode
          </div>
          <button
            type="button"
            onClick={() => setMinimizedLiveView(true)}
            className="text-[11px] font-semibold text-zinc-400 hover:text-white px-2.5 py-1 rounded-lg bg-zinc-900 border border-zinc-800 cursor-pointer"
          >
            Peek Analytics / Coach
          </button>
        </div>

        <LiveWorkoutRunner
          draft={activeDraft}
          onDraftChange={(next) => {
            setActiveDraft(next);
            saveActiveWorkoutDraftLocal(next);
          }}
          personalRecords={data?.personalRecords || []}
          progressionByExercise={progressionByExercise}
          exerciseLibrary={exerciseLibrary}
          onWorkoutCompleted={fetchAll}
        />
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto bg-[#0A0A0D] text-white p-4 sm:p-6 lg:p-8 space-y-6 max-w-7xl mx-auto w-full">
      {/* Minimized Live Session Resume Banner */}
      {activeDraft && minimizedLiveView && (
        <div className="p-3.5 rounded-2xl bg-gradient-to-r from-emerald-600/25 to-cyan-600/20 border border-emerald-500/45 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-400 animate-ping" />
            <div>
              <div className="text-xs font-black text-white">
                Workout in Progress: {activeDraft.title}
              </div>
              <div className="text-[11px] text-emerald-200">
                Your sets &amp; rest timer are still running live.
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMinimizedLiveView(false)}
            className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-black text-zinc-950 shrink-0 cursor-pointer"
          >
            Return to Live Session
          </button>
        </div>
      )}

      {/* Migration Notice Banner (only before SQL migration is applied in Supabase) */}
      {migrationRequired && (
        <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/35 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <div className="font-black text-amber-200">
              One-Time Supabase Migration Needed to Unlock Live Tracker &amp; Templates
            </div>
            <p className="text-amber-100/80 leading-relaxed">
              Run{' '}
              <code className="px-1.5 py-0.5 rounded bg-black/40 text-amber-200 font-mono">
                web/supabase_migrations/add_live_workout_tracker_tables.sql
              </code>{' '}
              in your Supabase SQL Editor, then click <strong>Refresh</strong>. Kevin-OS will
              automatically seed your Push, Pull, and Legs &amp; Abs routines from your 301 existing
              logged sets.
            </p>
          </div>
        </div>
      )}

      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-zinc-800/80 pb-5">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <span className="text-xl">🏋️</span>
            <span className="text-xs font-semibold uppercase tracking-wider text-cyan-400">
              Live Strength &amp; Biometrics Command Center
            </span>
          </div>
          <h1 className="text-2xl sm:text-3xl font-black tracking-tight text-white">
            Workout Tracker &amp; AI Coach
          </h1>
          <p className="text-xs sm:text-sm text-zinc-400 mt-1">
            Live set tracking, RPE double progression, iPhone/Balance 2 rest pushes, and Fitbit Air readiness fusion.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          {!migrationRequired && (
            <button
              type="button"
              onClick={() => setEditingTemplate(null)}
              className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-700 hover:border-cyan-500/50 text-xs font-bold text-cyan-300 hover:text-cyan-200 transition cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New Routine</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => void fetchAll(true)}
            disabled={loading}
            className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-300 hover:text-white transition cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Top KPI Ribbon */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-4 rounded-xl bg-[#14141B] border border-zinc-800/80 flex flex-col justify-between">
          <div className="text-[10px] font-bold uppercase text-zinc-400 tracking-wider flex items-center gap-1.5">
            <Activity className="h-3.5 w-3.5 text-cyan-400" />
            Total Sessions
          </div>
          <div className="text-2xl font-black text-cyan-400 mt-2">
            {data ? data.totalWorkouts : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">Logged gym workouts</div>
        </div>

        <div className="p-4 rounded-xl bg-[#14141B] border border-zinc-800/80 flex flex-col justify-between">
          <div className="text-[10px] font-bold uppercase text-zinc-400 tracking-wider flex items-center gap-1.5">
            <TrendingUp className="h-3.5 w-3.5 text-emerald-400" />
            Total Volume
          </div>
          <div className="text-2xl font-black text-emerald-400 mt-2">
            {data ? `${(data.totalVolumeLbs / 1000).toFixed(1)}k lbs` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1">Cumulative weight lifted</div>
        </div>

        <div className="p-4 rounded-xl bg-[#14141B] border border-zinc-800/80 flex flex-col justify-between">
          <div className="text-[10px] font-bold uppercase text-zinc-400 tracking-wider flex items-center gap-1.5">
            <HeartPulse className="h-3.5 w-3.5 text-rose-400" />
            Today Readiness
          </div>
          <div className="text-2xl font-black text-rose-300 mt-2">
            {recommendedSplit?.readinessScore ? `${recommendedSplit.readinessScore}/100` : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1 truncate">
            {recommendedSplit?.readinessTier
              ? `${recommendedSplit.readinessTier} · Fitbit Air`
              : 'Sync Health page'}
          </div>
        </div>

        <div className="p-4 rounded-xl bg-[#14141B] border border-zinc-800/80 flex flex-col justify-between">
          <div className="text-[10px] font-bold uppercase text-zinc-400 tracking-wider flex items-center gap-1.5">
            <Award className="h-3.5 w-3.5 text-purple-400" />
            Top Estimated 1RM
          </div>
          <div className="text-2xl font-black text-purple-400 mt-2 truncate">
            {data && data.personalRecords.length > 0
              ? `${data.personalRecords[0].bestEstimated1RM} lbs`
              : '--'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-1 truncate">
            {data && data.personalRecords.length > 0
              ? data.personalRecords[0].exercise
              : 'Compound peak'}
          </div>
        </div>
      </div>

      {/* Navigation Sub-Tabs */}
      <div className="flex items-center gap-2 border-b border-zinc-800/80 pb-2 overflow-x-auto">
        <button
          type="button"
          onClick={() => setActiveTab('train')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 shrink-0 cursor-pointer ${
            activeTab === 'train'
              ? 'bg-gradient-to-r from-cyan-500 to-blue-600 text-white shadow-lg shadow-cyan-500/20'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
          }`}
        >
          <Play className="h-3.5 w-3.5" />
          <span>Train &amp; Routines</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('coach')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 shrink-0 cursor-pointer ${
            activeTab === 'coach'
              ? 'bg-gradient-to-r from-purple-500 to-indigo-600 text-white shadow-lg shadow-purple-500/20'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
          }`}
        >
          <Bot className="h-3.5 w-3.5" />
          <span>AI Coach &amp; Wearables</span>
          {pendingProposalCount > 0 && (
            <span className="px-1.5 py-0.2 rounded-full bg-amber-400 text-zinc-950 text-[10px] font-black">
              {pendingProposalCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('recovery')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 shrink-0 cursor-pointer ${
            activeTab === 'recovery'
              ? 'bg-gradient-to-r from-emerald-500 to-teal-600 text-white shadow-lg shadow-emerald-500/20'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
          }`}
        >
          <Activity className="h-3.5 w-3.5" />
          <span>Muscle Recovery</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('ledger')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 shrink-0 cursor-pointer ${
            activeTab === 'ledger'
              ? 'bg-gradient-to-r from-indigo-500 to-purple-600 text-white shadow-lg shadow-indigo-500/20'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
          }`}
        >
          <TrendingUp className="h-3.5 w-3.5" />
          <span>Session History</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('1rm')}
          className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center gap-2 shrink-0 cursor-pointer ${
            activeTab === '1rm'
              ? 'bg-gradient-to-r from-pink-500 to-rose-600 text-white shadow-lg shadow-pink-500/20'
              : 'text-zinc-400 hover:text-white hover:bg-zinc-900'
          }`}
        >
          <Calculator className="h-3.5 w-3.5" />
          <span>1RM &amp; PRs</span>
        </button>
      </div>

      {/* TAB 1: TRAIN & ROUTINES LAUNCHER */}
      {activeTab === 'train' && (
        <div className="space-y-6">
          {/* Smart Daily Split Recommendation Banner */}
          {recommendedSplit && !migrationRequired && (
            <div className="p-5 rounded-2xl bg-gradient-to-r from-cyan-950/50 via-[#131522] to-emerald-950/40 border border-cyan-500/35 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="inline-flex items-center gap-1 text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">
                    <Sparkles className="h-3 w-3" /> Recommended Today
                  </span>
                  {recommendedSplit.readinessScore && (
                    <span className="text-[11px] font-bold text-cyan-300">
                      Fitbit Air Readiness {recommendedSplit.readinessScore}/100
                      {recommendedSplit.biometricsToday.hrv
                        ? ` · HRV ${Math.round(recommendedSplit.biometricsToday.hrv)}ms`
                        : ''}
                      {recommendedSplit.biometricsToday.sleepHours
                        ? ` · Sleep ${recommendedSplit.biometricsToday.sleepHours.toFixed(1)}h`
                        : ''}
                    </span>
                  )}
                </div>
                <h2 className="text-xl font-black text-white">
                  {recommendedSplit.recommendedSplitName} Day
                </h2>
                <p className="text-xs text-zinc-300 leading-relaxed max-w-2xl">
                  {recommendedSplit.rationale}
                </p>
                {recommendedSplit.recentSportsWarning && (
                  <div className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-amber-300 bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 rounded-lg">
                    <Watch className="h-3.5 w-3.5 shrink-0" />
                    <span>{recommendedSplit.recentSportsWarning}</span>
                  </div>
                )}
              </div>

              {recommendedTemplate && (
                <button
                  type="button"
                  disabled={startingTemplateId !== null}
                  onClick={() => startLiveSession(recommendedTemplate)}
                  className="px-5 py-3 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-xs sm:text-sm font-black text-zinc-950 flex items-center justify-center gap-2 shadow-xl shadow-emerald-500/25 shrink-0 cursor-pointer disabled:opacity-50"
                >
                  <Play className="h-4 w-4 fill-current" />
                  <span>
                    {startingTemplateId === recommendedTemplate.id
                      ? 'Starting...'
                      : `Start ${recommendedTemplate.name} Now`}
                  </span>
                </button>
              )}
            </div>
          )}

          {/* Split Routine Cards Grid */}
          {!migrationRequired && (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {templates.map((tpl) => {
                const accent = ACCENT_MAP[tpl.color] || ACCENT_MAP.cyan;
                const isRecommended = tpl.id === recommendedSplit?.recommendedTemplateId;

                return (
                  <div
                    key={tpl.id}
                    className={`p-5 rounded-2xl bg-[#13141D] border transition flex flex-col justify-between gap-4 ${accent.border}`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="text-lg font-black text-white">{tpl.name}</h3>
                            {isRecommended && (
                              <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/35">
                                Up Next
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-zinc-400 mt-0.5">{tpl.splitDay}</div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => setEditingTemplate(tpl)}
                            title="Edit routine"
                            className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-400 hover:text-white cursor-pointer"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteTemplate(tpl)}
                            title="Archive routine"
                            className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-zinc-500 hover:text-rose-400 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* Target Muscle Chips */}
                      <div className="flex flex-wrap gap-1">
                        {tpl.targetMuscles.map((m) => (
                          <span
                            key={m}
                            className={`text-[10px] font-bold px-2 py-0.5 rounded-md border ${accent.badge}`}
                          >
                            {m}
                          </span>
                        ))}
                      </div>

                      {/* Exercise Preview with Exact Last Sets + Progressive Overload Badge */}
                      <div className="space-y-1.5 pt-1">
                        {tpl.exercises.map((ex) => {
                          const prog = progressionByExercise[ex.exerciseName.trim()];
                          const lastSets = prog?.lastSessionSets || [];
                          const compactLastScheme = (() => {
                            if (lastSets.length === 0) return null;
                            const allSameReps = lastSets.every((s) => s.reps === lastSets[0].reps);
                            const allBw = lastSets.every((s) => s.weightLbs === 0);
                            if (allBw) {
                              return `BW × ${lastSets.map((s) => s.reps).join('/')}`;
                            }
                            if (allSameReps) {
                              const allSameWeight = lastSets.every(
                                (s) => s.weightLbs === lastSets[0].weightLbs
                              );
                              return allSameWeight
                                ? `${lastSets.length}×${lastSets[0].reps} @ ${lastSets[0].weightLbs} lbs`
                                : `${lastSets.map((s) => s.weightLbs).join('/')} × ${lastSets[0].reps}`;
                            }
                            return lastSets
                              .map((s) => `${s.weightLbs > 0 ? s.weightLbs : 'BW'}×${s.reps}`)
                              .join(', ');
                          })();

                          return (
                            <div
                              key={ex.id}
                              className="px-2.5 py-2 rounded-xl bg-zinc-900/70 border border-zinc-800/80 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-semibold text-zinc-100 truncate">
                                  {ex.exerciseName}
                                </div>
                                <div className="text-[10px] text-zinc-500 flex items-center gap-1.5 flex-wrap">
                                  <span>
                                    {ex.targetSets}×{ex.repRangeMin}–{ex.repRangeMax}
                                  </span>
                                  <span>·</span>
                                  <span className="inline-flex items-center gap-0.5">
                                    <Timer className="h-2.5 w-2.5" />
                                    {formatDurationClock(ex.defaultRestSecs)}
                                  </span>
                                  {compactLastScheme && (
                                    <>
                                      <span>·</span>
                                      <span className="text-zinc-300 font-medium">
                                        Last: {compactLastScheme}
                                      </span>
                                    </>
                                  )}
                                </div>
                              </div>

                              {prog && prog.action !== 'first_time' && (
                                <span
                                  title={prog.reason}
                                  className={`text-[10px] font-black px-2 py-0.5 rounded-lg shrink-0 ${
                                    prog.action === 'increase_weight'
                                      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                                      : prog.action === 'hold_deload'
                                      ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
                                      : 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                                  }`}
                                >
                                  {prog.action === 'increase_weight' ? '↑ ' : ''}
                                  {prog.recommendedWeightLbs > 0
                                    ? `${prog.recommendedWeightLbs}×${prog.recommendedReps}`
                                    : `BW×${prog.recommendedReps}`}
                                </span>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={startingTemplateId !== null}
                      onClick={() => startLiveSession(tpl)}
                      className={`w-full py-2.5 rounded-xl bg-gradient-to-r ${accent.btn} text-xs font-black text-white flex items-center justify-center gap-2 shadow-lg transition cursor-pointer disabled:opacity-50`}
                    >
                      <Play className="h-3.5 w-3.5 fill-current" />
                      <span>
                        {startingTemplateId === tpl.id
                          ? 'Starting Session...'
                          : `Start ${tpl.name} Workout`}
                      </span>
                    </button>
                  </div>
                );
              })}

              {/* Quick Empty Workout Card */}
              <div className="p-5 rounded-2xl bg-[#11121A] border border-dashed border-zinc-700/90 flex flex-col justify-between gap-4">
                <div className="space-y-2">
                  <div className="h-10 w-10 rounded-xl bg-zinc-900 border border-zinc-800 flex items-center justify-center text-cyan-400">
                    <Dumbbell className="h-5 w-5" />
                  </div>
                  <h3 className="text-base font-black text-white">Empty / Freestyle Workout</h3>
                  <p className="text-xs text-zinc-400 leading-relaxed">
                    Start a blank live tracker and pick exercises on the fly — still tracks RPE,
                    rest notifications, PRs, and auto-links your Amazfit Balance 2 HR.
                  </p>
                </div>
                <button
                  type="button"
                  disabled={startingTemplateId !== null}
                  onClick={() => startLiveSession(null)}
                  className="w-full py-2.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-bold text-white flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>
                    {startingTemplateId === 'empty' ? 'Starting...' : 'Start Empty Workout'}
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* Real-Time openGym Webhook Sync + History Migration Hub */}
          <OpenGymSyncPanel onSynced={() => fetchAll(false)} />

          {/* Collapsible Legacy Hevy CSV Importer Drawer */}
          <div className="rounded-2xl bg-[#121219] border border-zinc-800/80 overflow-hidden">
            <button
              type="button"
              onClick={() => setShowHevyDrawer((v) => !v)}
              className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-zinc-900/50 transition cursor-pointer"
            >
              <div className="flex items-center gap-2.5">
                <UploadCloud className="h-4 w-4 text-zinc-400" />
                <div>
                  <div className="text-xs font-bold text-zinc-200">
                    Legacy Hevy CSV Importer (Optional Backfill)
                  </div>
                  <div className="text-[11px] text-zinc-500">
                    Need to import old Hevy history? Expand to drop a CSV file.
                  </div>
                </div>
              </div>
              {showHevyDrawer ? (
                <ChevronUp className="h-4 w-4 text-zinc-400" />
              ) : (
                <ChevronDown className="h-4 w-4 text-zinc-400" />
              )}
            </button>

            {showHevyDrawer && (
              <div className="p-5 border-t border-zinc-800/80 space-y-4">
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    const file = e.dataTransfer.files?.[0];
                    if (file) loadCsvFile(file);
                  }}
                  className={`p-6 rounded-2xl border-2 border-dashed transition-all flex flex-col items-center justify-center text-center space-y-3 ${
                    isDragging
                      ? 'border-cyan-400 bg-cyan-950/20'
                      : 'border-zinc-700/80 hover:border-cyan-500/80 bg-[#14141B]'
                  }`}
                >
                  <FileSpreadsheet className="h-7 w-7 text-cyan-400" />
                  <p className="text-xs font-bold text-white">
                    {csvFile ? csvFile.name : 'Select or Drop Hevy CSV Export'}
                  </p>
                  <div className="flex items-center gap-3">
                    <input
                      id={fileInputId}
                      type="file"
                      accept=".csv"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) loadCsvFile(file);
                      }}
                      className="hidden"
                    />
                    <label
                      htmlFor={fileInputId}
                      className="px-3.5 py-2 rounded-xl bg-zinc-900 border border-zinc-700 text-xs font-semibold text-zinc-200 cursor-pointer"
                    >
                      Browse CSV
                    </label>
                    {csvFile && (
                      <button
                        type="button"
                        onClick={handleUploadCSV}
                        disabled={uploading}
                        className="px-4 py-2 rounded-xl bg-cyan-500 text-xs font-black text-zinc-950 cursor-pointer disabled:opacity-50"
                      >
                        {uploading ? 'Ingesting...' : 'Ingest & Sync'}
                      </button>
                    )}
                  </div>
                </div>

                {uploadMessage && (
                  <div
                    className={`p-3 rounded-xl border text-xs flex items-center gap-2 ${
                      uploadMessage.type === 'success'
                        ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'
                        : 'bg-rose-500/10 border-rose-500/20 text-rose-400'
                    }`}
                  >
                    {uploadMessage.type === 'success' ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                    ) : (
                      <AlertCircle className="h-4 w-4 shrink-0" />
                    )}
                    <span>{uploadMessage.text}</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: AI STRENGTH COACH & WEARABLES */}
      {activeTab === 'coach' && (
        <AiCoachPanel
          recommendedSplit={recommendedSplit}
          proposals={proposals}
          progressionByExercise={progressionByExercise}
          onRefreshAll={fetchAll}
        />
      )}

      {/* TAB 3: MUSCLE RECOVERY GRID */}
      {activeTab === 'recovery' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-[#121218] p-4 rounded-xl border border-zinc-800/80">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <span>🔋</span> Muscle Group Recovery Readiness
              </h3>
              <p className="text-xs text-zinc-400 mt-0.5">
                Hours elapsed since each muscle group received working sets across live &amp; historical sessions.
              </p>
            </div>
            <div className="flex items-center gap-3 text-[11px] font-semibold">
              <span className="flex items-center gap-1.5 text-emerald-400">
                <span className="h-2 w-2 rounded-full bg-emerald-400" /> Fresh (&gt;72h)
              </span>
              <span className="flex items-center gap-1.5 text-amber-400">
                <span className="h-2 w-2 rounded-full bg-amber-400" /> Recovering (24–72h)
              </span>
              <span className="flex items-center gap-1.5 text-rose-400">
                <span className="h-2 w-2 rounded-full bg-rose-400" /> Fatigued (&lt;24h)
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {data && data.muscleRecovery.length > 0 ? (
              data.muscleRecovery.map((mr) => {
                const isFresh = mr.status === 'fresh';
                const isRecovering = mr.status === 'recovering';

                return (
                  <div
                    key={mr.muscleGroup}
                    className={`p-4 rounded-xl bg-[#14141B] border transition-all ${
                      isFresh
                        ? 'border-emerald-500/30 hover:border-emerald-500/50'
                        : isRecovering
                        ? 'border-amber-500/30 hover:border-amber-500/50'
                        : 'border-rose-500/30 hover:border-rose-500/50'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-bold text-white">{mr.muscleGroup}</span>
                      <span
                        className={`text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full ${
                          isFresh
                            ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                            : isRecovering
                            ? 'bg-amber-500/10 text-amber-400 border border-amber-500/20'
                            : 'bg-rose-500/10 text-rose-400 border border-rose-500/20'
                        }`}
                      >
                        {isFresh ? 'Ready To Train' : isRecovering ? 'Recovering' : 'Fatigued'}
                      </span>
                    </div>

                    <div className="mt-3 flex items-baseline gap-2">
                      <span className="text-2xl font-black text-white">
                        {mr.hoursElapsed !== null ? `${mr.hoursElapsed}h` : 'No history'}
                      </span>
                      {mr.hoursElapsed !== null && (
                        <span className="text-xs text-zinc-400">
                          {mr.hoursElapsed >= 24
                            ? `(${Math.floor(mr.hoursElapsed / 24)}d ago)`
                            : 'recently'}
                        </span>
                      )}
                    </div>

                    {mr.lastExercises.length > 0 ? (
                      <div className="mt-3 pt-3 border-t border-zinc-800/60">
                        <div className="text-[10px] font-bold uppercase text-zinc-500 tracking-wider mb-1">
                          Last Stimulated With:
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {mr.lastExercises.map((e, idx) => (
                            <span
                              key={idx}
                              className="text-[11px] px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300 truncate max-w-full"
                            >
                              {e}
                            </span>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="mt-3 pt-3 border-t border-zinc-800/60 text-xs text-zinc-500 italic">
                        Clear to train without fatigue.
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <div className="col-span-full p-8 text-center text-zinc-500">
                Loading muscle recovery telemetry...
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: ENRICHED SESSION HISTORY */}
      {activeTab === 'ledger' && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <TrendingUp className="h-4 w-4 text-cyan-400" />
              Recent Workout Sessions
            </h3>
            <span className="text-xs text-zinc-400">
              {data ? `${data.recentSessions.length} recent sessions` : ''}
            </span>
          </div>

          <div className="space-y-3">
            {data && data.recentSessions.length > 0 ? (
              data.recentSessions.map((session, idx) => (
                <div
                  key={session.sessionId || `${session.date}_${idx}`}
                  className="p-4 rounded-xl bg-[#14141B] border border-zinc-800/80 hover:border-zinc-700/80 transition space-y-3"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-xs font-extrabold uppercase px-2 py-0.5 rounded-md bg-cyan-500/10 text-cyan-400 border border-cyan-500/20">
                          {session.title || session.splitDay}
                        </span>
                        <span className="text-xs font-semibold text-zinc-300">{session.date}</span>
                        {session.prCount && session.prCount > 0 ? (
                          <span className="text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                            🏆 {session.prCount} PR
                          </span>
                        ) : null}
                        {session.readinessScoreAtStart ? (
                          <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300">
                            Readiness {session.readinessScoreAtStart}
                          </span>
                        ) : null}
                      </div>

                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {session.exercises.slice(0, 6).map((e, eIdx) => (
                          <span
                            key={eIdx}
                            className="text-[11px] px-2 py-0.5 rounded-md bg-zinc-900 border border-zinc-800 text-zinc-300"
                          >
                            {e}
                          </span>
                        ))}
                        {session.exercises.length > 6 && (
                          <span className="text-[11px] px-2 py-0.5 rounded-md bg-zinc-900 text-zinc-400">
                            +{session.exercises.length - 6} more
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-5 sm:text-right shrink-0 flex-wrap">
                      <div>
                        <div className="text-[10px] font-bold uppercase text-zinc-500">Volume</div>
                        <div className="text-sm font-black text-emerald-400">
                          {session.totalVolumeLbs.toLocaleString()} lbs
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] font-bold uppercase text-zinc-500">Sets</div>
                        <div className="text-sm font-black text-white">{session.setCount}</div>
                      </div>
                      {session.avgRpe ? (
                        <div>
                          <div className="text-[10px] font-bold uppercase text-zinc-500">RPE</div>
                          <div className="text-sm font-black text-cyan-300">{session.avgRpe}</div>
                        </div>
                      ) : null}
                      <div>
                        <div className="text-[10px] font-bold uppercase text-zinc-500">Time</div>
                        <div className="text-sm font-black text-amber-400">
                          {session.gymDurationMins}m
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Linked Amazfit Balance 2 / Fitbit Air Telemetry Row */}
                  {session.wearable && (
                    <div className="px-3 py-2 rounded-lg bg-rose-500/5 border border-rose-500/20 flex items-center gap-3 flex-wrap text-[11px] text-zinc-300">
                      <span className="font-bold text-rose-300 flex items-center gap-1">
                        <HeartPulse className="h-3.5 w-3.5" />
                        {session.wearable.primarySource === 'amazfit_balance_2'
                          ? 'Amazfit Balance 2'
                          : 'Fitbit Air'}
                      </span>
                      {session.wearable.avgHr && <span>Avg {session.wearable.avgHr} bpm</span>}
                      {session.wearable.maxHr && <span>Max {session.wearable.maxHr} bpm</span>}
                      {session.wearable.activeKcal && (
                        <span className="text-emerald-300">{session.wearable.activeKcal} kcal</span>
                      )}
                      {session.wearable.volumePerHrEfficiency && (
                        <span className="text-cyan-300">
                          Efficiency: {session.wearable.volumePerHrEfficiency} lbs/bpm
                        </span>
                      )}
                    </div>
                  )}

                  {/* AI Post-Workout Debrief Snippet */}
                  {session.aiDebrief && (
                    <div className="px-3.5 py-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/25 space-y-1 text-xs">
                      <div className="font-bold text-cyan-300 flex items-center gap-1.5">
                        <Sparkles className="h-3.5 w-3.5" />
                        {session.aiDebrief.headline}
                      </div>
                      <p className="text-zinc-300 text-[11px] leading-relaxed">
                        {session.aiDebrief.summary}
                      </p>
                      <div className="text-[11px] text-cyan-200">
                        <Flame className="h-3 w-3 inline mr-1 text-amber-400" />
                        <strong>Next:</strong> {session.aiDebrief.nextSessionFocus}
                      </div>
                    </div>
                  )}
                </div>
              ))
            ) : (
              <div className="p-8 text-center text-zinc-500">No workout sessions logged yet.</div>
            )}
          </div>
        </div>
      )}

      {/* TAB 5: 1RM CALCULATOR & PRs */}
      {activeTab === '1rm' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="p-5 rounded-2xl bg-[#14141B] border border-zinc-800/80 space-y-5">
            <div className="flex items-center gap-2">
              <Calculator className="h-5 w-5 text-purple-400" />
              <h3 className="text-base font-bold text-white">1RM Formula Calculator</h3>
            </div>

            <div className="space-y-4">
              <div>
                <label className="text-[11px] font-bold uppercase text-zinc-400 tracking-wider block mb-1.5">
                  Weight (lbs)
                </label>
                <input
                  type="number"
                  value={calcWeight}
                  onChange={(e) => setCalcWeight(parseFloat(e.target.value) || 0)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-white font-bold text-sm focus:outline-none focus:border-purple-500"
                />
              </div>

              <div>
                <label className="text-[11px] font-bold uppercase text-zinc-400 tracking-wider block mb-1.5">
                  Reps Performed
                </label>
                <input
                  type="number"
                  value={calcReps}
                  onChange={(e) => setCalcReps(parseInt(e.target.value, 10) || 1)}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-zinc-900 border border-zinc-800 text-white font-bold text-sm focus:outline-none focus:border-purple-500"
                />
              </div>

              <div className="p-4 rounded-xl bg-purple-500/10 border border-purple-500/20 text-center">
                <div className="text-[10px] font-extrabold uppercase text-purple-400 tracking-wider">
                  Estimated One-Rep Max
                </div>
                <div className="text-3xl font-black text-white mt-1">
                  {calculated1RM}{' '}
                  <span className="text-base font-semibold text-purple-300">lbs</span>
                </div>
                <div className="text-[10px] text-zinc-400 mt-1">
                  Epley Formula: W &times; (1 + R / 30)
                </div>
              </div>

              <div className="space-y-1.5 pt-2">
                <div className="text-[10px] font-bold uppercase text-zinc-400 tracking-wider mb-1">
                  Training Percentages:
                </div>
                {[
                  { pct: '90% (RPE 9 · ~3 reps)', weight: Math.round(calculated1RM * 0.9) },
                  { pct: '82% (RPE 8 · ~6 reps)', weight: Math.round(calculated1RM * 0.82) },
                  { pct: '75% (RPE 8 · ~8-10 reps)', weight: Math.round(calculated1RM * 0.75) },
                ].map((item, idx) => (
                  <div
                    key={idx}
                    className="flex items-center justify-between text-xs px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800"
                  >
                    <span className="text-zinc-400">{item.pct}</span>
                    <span className="font-bold text-white">{item.weight} lbs</span>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="lg:col-span-2 p-5 rounded-2xl bg-[#14141B] border border-zinc-800/80 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Award className="h-5 w-5 text-amber-400" />
                <h3 className="text-base font-bold text-white">Estimated 1RM Leaderboard</h3>
              </div>
              <span className="text-xs text-zinc-400">Peak performance per exercise</span>
            </div>

            <div className="space-y-2.5">
              {data && data.personalRecords.length > 0 ? (
                data.personalRecords.map((pr, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-xl bg-zinc-900/60 border border-zinc-800/80 flex items-center justify-between gap-4"
                  >
                    <div className="flex items-center gap-3">
                      <div className="h-7 w-7 rounded-lg bg-amber-500/10 border border-amber-500/20 text-amber-400 flex items-center justify-center font-black text-xs">
                        #{idx + 1}
                      </div>
                      <div>
                        <div className="text-sm font-bold text-white">{pr.exercise}</div>
                        <div className="text-[11px] text-zinc-400">
                          {pr.muscleGroup} • {pr.maxWeightLbs} lbs &times; {pr.maxRepsAtMaxWeight}{' '}
                          reps on {pr.dateAchieved}
                        </div>
                      </div>
                    </div>

                    <div className="text-right">
                      <div className="text-base font-black text-amber-300">
                        {pr.bestEstimated1RM} lbs
                      </div>
                      <div className="text-[10px] text-zinc-500">Est. 1RM</div>
                    </div>
                  </div>
                ))
              ) : (
                <div className="p-8 text-center text-zinc-500">
                  Log a live workout or import Hevy history to populate your 1RM leaderboard.
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Template Editor Modal */}
      {editingTemplate !== undefined && (
        <TemplateEditorModal
          template={editingTemplate}
          exerciseLibrary={exerciseLibrary}
          onClose={() => setEditingTemplate(undefined)}
          onSaved={fetchAll}
        />
      )}
    </div>
  );
}
