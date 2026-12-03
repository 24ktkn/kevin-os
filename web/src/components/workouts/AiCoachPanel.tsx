'use client';

import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  CheckCircle2,
  Flame,
  HeartPulse,
  RefreshCw,
  Sparkles,
  Watch,
  XCircle,
} from 'lucide-react';
import {
  ExerciseProgressionTarget,
  PreSessionCoachBrief,
  RecommendedSplitPlan,
  WorkoutCoachProposal,
} from '@/types/workout';

interface AiCoachPanelProps {
  recommendedSplit: RecommendedSplitPlan | null;
  proposals: WorkoutCoachProposal[];
  progressionByExercise: Record<string, ExerciseProgressionTarget>;
  onRefreshAll: () => Promise<void> | void;
}

export default function AiCoachPanel({
  recommendedSplit,
  proposals,
  progressionByExercise,
  onRefreshAll,
}: AiCoachPanelProps) {
  const [brief, setBrief] = useState<PreSessionCoachBrief | null>(null);
  const [briefLoading, setBriefLoading] = useState(false);
  const [auditLoading, setAuditLoading] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const stalledLifts = Object.values(progressionByExercise).filter((p) => p.isStalled);
  const readyToLevelUp = Object.values(progressionByExercise).filter(
    (p) => p.action === 'increase_weight'
  );
  const pendingProposals = proposals.filter((p) => p.status === 'pending');
  const resolvedProposals = proposals.filter((p) => p.status !== 'pending').slice(0, 6);

  const runPreSessionBrief = async () => {
    setBriefLoading(true);
    setToast(null);
    try {
      const res = await fetch('/api/workouts/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'pre_session' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to generate brief');
      setBrief(json.brief);
    } catch (err) {
      setToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not run Pre-Session Coach',
      });
    } finally {
      setBriefLoading(false);
    }
  };

  const runRoutineAudit = async () => {
    setAuditLoading(true);
    setToast(null);
    try {
      const res = await fetch('/api/workouts/coach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: 'audit_routines' }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Audit failed');
      setToast({
        type: 'success',
        text: `Generated ${json.proposals?.length || 0} actionable routine recommendation(s) using ${json.modelUsed || 'Gemini'}.`,
      });
      await onRefreshAll();
    } catch (err) {
      setToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'Routine audit failed',
      });
    } finally {
      setAuditLoading(false);
    }
  };

  const handleProposalDecision = async (proposalId: string, decision: 'apply' | 'dismiss') => {
    setResolvingId(proposalId);
    setToast(null);
    try {
      const res = await fetch('/api/workouts/coach', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ proposalId, decision }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) throw new Error(json.error || 'Failed to update proposal');
      setToast({
        type: 'success',
        text: decision === 'apply' ? json.message || 'Routine updated!' : 'Proposal dismissed.',
      });
      await onRefreshAll();
    } catch (err) {
      setToast({
        type: 'error',
        text: err instanceof Error ? err.message : 'Action failed',
      });
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="space-y-6">
      {toast && (
        <div
          className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
            toast.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
              : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
          }`}
        >
          {toast.type === 'success' ? (
            <CheckCircle2 className="h-4 w-4 shrink-0" />
          ) : (
            <AlertTriangle className="h-4 w-4 shrink-0" />
          )}
          <span>{toast.text}</span>
        </div>
      )}

      {/* Top Grid: Pre-Session AI Coach + Biometrics Fusion */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="p-5 rounded-2xl bg-gradient-to-br from-indigo-950/40 via-[#13141E] to-cyan-950/30 border border-indigo-500/35 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="text-[11px] font-extrabold uppercase tracking-wider text-cyan-300 flex items-center gap-1.5">
                <Bot className="h-4 w-4" />
                Gemini Pre-Session Coach
              </div>
              <h3 className="text-base font-black text-white mt-0.5">
                Today&apos;s Readiness-Calibrated Plan
              </h3>
            </div>
            <button
              type="button"
              onClick={runPreSessionBrief}
              disabled={briefLoading}
              className="px-3.5 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-xs font-black text-zinc-950 flex items-center gap-1.5 disabled:opacity-50 shrink-0 cursor-pointer"
            >
              <Sparkles className={`h-3.5 w-3.5 ${briefLoading ? 'animate-spin' : ''}`} />
              <span>{briefLoading ? 'Thinking...' : brief ? 'Refresh Brief' : 'Get Today Brief'}</span>
            </button>
          </div>

          {brief ? (
            <div className="space-y-3">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-xs font-bold text-emerald-300">
                Recommended: {brief.recommendedSplit}
              </div>
              <p className="text-xs text-zinc-200 leading-relaxed">{brief.readinessTakeaway}</p>
              {brief.adjustments.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-bold uppercase text-zinc-400">
                    Today&apos;s Auto-Regulated Tweaks
                  </div>
                  <ul className="space-y-1 text-xs text-zinc-300 list-disc pl-4">
                    {brief.adjustments.map((a, i) => (
                      <li key={i}>{a}</li>
                    ))}
                  </ul>
                </div>
              )}
              {brief.focusCues.length > 0 && (
                <div className="space-y-1">
                  <div className="text-[10px] font-bold uppercase text-zinc-400">Execution Cues</div>
                  <div className="flex flex-wrap gap-1.5">
                    {brief.focusCues.map((c, i) => (
                      <span
                        key={i}
                        className="text-[11px] px-2.5 py-1 rounded-lg bg-zinc-900/90 border border-zinc-700 text-cyan-200"
                      >
                        {c}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <p className="text-xs text-zinc-400 leading-relaxed">
              Cross-references your Fitbit Air Sleep/HRV/RHR, recent Amazfit Balance 2 &amp; watch-off
              Hockey/Soccer sessions, and muscle recovery to tell you exactly how hard to push today.
            </p>
          )}
        </div>

        {/* Biometric & Progression Signal Radar */}
        <div className="p-5 rounded-2xl bg-[#13141D] border border-zinc-800/90 space-y-4">
          <div className="flex items-center justify-between">
            <div className="text-xs font-extrabold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
              <HeartPulse className="h-4 w-4" />
              Fitbit Air + Balance 2 Signal Radar
            </div>
            {recommendedSplit?.readinessScore && (
              <span className="text-xs font-black px-2.5 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-cyan-300">
                Readiness {recommendedSplit.readinessScore}/100 ({recommendedSplit.readinessTier})
              </span>
            )}
          </div>

          <div className="grid grid-cols-3 gap-2">
            <div className="p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800">
              <div className="text-[10px] text-zinc-500 uppercase font-bold">Sleep</div>
              <div className="text-sm font-black text-white mt-0.5">
                {recommendedSplit?.biometricsToday.sleepHours
                  ? `${recommendedSplit.biometricsToday.sleepHours.toFixed(1)}h`
                  : '—'}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800">
              <div className="text-[10px] text-zinc-500 uppercase font-bold">HRV</div>
              <div className="text-sm font-black text-emerald-400 mt-0.5">
                {recommendedSplit?.biometricsToday.hrv
                  ? `${Math.round(recommendedSplit.biometricsToday.hrv)} ms`
                  : '—'}
              </div>
            </div>
            <div className="p-2.5 rounded-xl bg-zinc-900/80 border border-zinc-800">
              <div className="text-[10px] text-zinc-500 uppercase font-bold">RHR</div>
              <div className="text-sm font-black text-rose-400 mt-0.5">
                {recommendedSplit?.biometricsToday.rhr
                  ? `${Math.round(recommendedSplit.biometricsToday.rhr)} bpm`
                  : '—'}
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="p-3 rounded-xl bg-emerald-500/10 border border-emerald-500/25">
              <div className="text-[10px] font-bold uppercase text-emerald-300">Ready to Level Up</div>
              <div className="text-lg font-black text-white mt-0.5">{readyToLevelUp.length} lifts</div>
              <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                {readyToLevelUp.slice(0, 2).map((l) => l.exerciseName).join(', ') || 'Build reps first'}
              </div>
            </div>
            <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/25">
              <div className="text-[10px] font-bold uppercase text-amber-300">Plateau Watch</div>
              <div className="text-lg font-black text-white mt-0.5">{stalledLifts.length} lifts</div>
              <div className="text-[10px] text-zinc-400 truncate mt-0.5">
                {stalledLifts.slice(0, 2).map((l) => l.exerciseName).join(', ') || 'All progressing!'}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 1-Click AI Routine Optimizer */}
      <div className="p-5 rounded-2xl bg-[#13141D] border border-zinc-800/90 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-black text-white flex items-center gap-2">
              <Flame className="h-4.5 w-4.5 text-amber-400" />
              1-Click AI Routine Optimizer
            </h3>
            <p className="text-xs text-zinc-400 mt-0.5">
              Audits stalled lifts, RPE trends, weekly volume, and Hockey/Soccer load to propose direct template upgrades.
            </p>
          </div>
          <button
            type="button"
            onClick={runRoutineAudit}
            disabled={auditLoading}
            className="px-4 py-2.5 rounded-xl bg-gradient-to-r from-purple-500 to-indigo-600 hover:from-purple-400 hover:to-indigo-500 text-xs font-black text-white flex items-center gap-2 shadow-lg shadow-purple-500/20 disabled:opacity-50 shrink-0 cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${auditLoading ? 'animate-spin' : ''}`} />
            <span>{auditLoading ? 'Auditing Program...' : 'Run Full Program Audit'}</span>
          </button>
        </div>

        {pendingProposals.length > 0 ? (
          <div className="space-y-3">
            {pendingProposals.map((p) => (
              <div
                key={p.id}
                className="p-4 rounded-xl bg-[#181924] border border-purple-500/35 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div>
                    <span className="text-[10px] font-extrabold uppercase px-2 py-0.5 rounded-full bg-purple-500/15 text-purple-300 border border-purple-500/30">
                      {p.scope.replace('_', ' ')}
                    </span>
                    <h4 className="text-sm font-black text-white mt-1">{p.title}</h4>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      disabled={resolvingId === p.id}
                      onClick={() => handleProposalDecision(p.id, 'apply')}
                      className="px-3.5 py-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-xs font-black text-zinc-950 flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Approve &amp; Apply</span>
                    </button>
                    <button
                      type="button"
                      disabled={resolvingId === p.id}
                      onClick={() => handleProposalDecision(p.id, 'dismiss')}
                      className="px-3 py-1.5 rounded-xl bg-zinc-900 border border-zinc-700 text-xs font-semibold text-zinc-300 hover:text-white flex items-center gap-1 disabled:opacity-50 cursor-pointer"
                    >
                      <XCircle className="h-3.5 w-3.5" />
                      <span>Dismiss</span>
                    </button>
                  </div>
                </div>

                <p className="text-xs text-zinc-300 leading-relaxed">{p.rationale}</p>
                {p.evidenceSummary && (
                  <div className="text-[11px] text-cyan-300 font-mono bg-cyan-500/10 border border-cyan-500/20 px-2.5 py-1 rounded-lg inline-block">
                    {p.evidenceSummary}
                  </div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="p-6 rounded-xl bg-zinc-900/50 border border-zinc-800/80 text-center text-xs text-zinc-400">
            No pending proposals right now. Click <strong>Run Full Program Audit</strong> to have Gemini review your splits, plateaus, and biometric load.
          </div>
        )}

        {resolvedProposals.length > 0 && (
          <div className="pt-2 border-t border-zinc-800/80 space-y-1.5">
            <div className="text-[10px] font-bold uppercase text-zinc-500">Recent Coach Actions</div>
            {resolvedProposals.map((p) => (
              <div
                key={p.id}
                className="flex items-center justify-between gap-2 text-xs px-3 py-2 rounded-lg bg-zinc-900/50 text-zinc-400"
              >
                <span className="truncate">{p.title}</span>
                <span
                  className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full shrink-0 ${
                    p.status === 'applied'
                      ? 'bg-emerald-500/15 text-emerald-400'
                      : 'bg-zinc-800 text-zinc-500'
                  }`}
                >
                  {p.status}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Recent Wearable Sessions Feed (Balance 2 + Fitbit Air) */}
      {recommendedSplit && recommendedSplit.recentWearableWorkouts.length > 0 && (
        <div className="p-5 rounded-2xl bg-[#13141D] border border-zinc-800/90 space-y-3">
          <h3 className="text-sm font-black text-white flex items-center gap-2">
            <Watch className="h-4 w-4 text-cyan-400" />
            Recent Wearable Activity (Balance 2 &amp; Fitbit Air)
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {recommendedSplit.recentWearableWorkouts.map((w) => (
              <div
                key={w.canonicalKey}
                className="p-3 rounded-xl bg-zinc-900/70 border border-zinc-800 flex flex-col justify-between gap-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-white truncate">
                    {w.displayName || w.activityType}
                  </span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 shrink-0">
                    {w.primarySource === 'amazfit_balance_2' ? 'Balance 2' : 'Fitbit Air'}
                  </span>
                </div>
                <div className="text-[11px] text-zinc-400 flex items-center gap-2.5 flex-wrap">
                  <span>{w.localDate}</span>
                  <span className="text-amber-300 font-semibold">{w.durationMins}m</span>
                  {w.avgHr && (
                    <span className="text-rose-300 flex items-center gap-0.5">
                      <Activity className="h-3 w-3" /> {w.avgHr} bpm
                    </span>
                  )}
                  {w.activeKcal && <span className="text-emerald-300">{w.activeKcal} kcal</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
