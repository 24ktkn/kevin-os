'use client';

import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  Rocket,
  Square,
  X,
  Zap,
} from 'lucide-react';
import type { SchoolSession } from '@/types/school';
import type { VivaldiGrabberState } from '@/hooks/useVivaldiGrabberBridge';

function formatElapsed(sec = 0): string {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const rem = String(s % 60).padStart(2, '0');
  return `${m}:${rem}`;
}

function formatClock(ts?: number): string {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleTimeString('en-US', {
      hour12: false,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '';
  }
}

const CAT_ICONS: Record<string, string> = {
  module: '💻',
  lecture: '🎓',
  anatomy: '🦴',
  dssg: '👥',
  isgl: '🔬',
  clinical_skills: '🩺',
  practice: '📝',
  reading: '📖',
  assignment: '📋',
};

interface VivaldiGrabberLivePanelProps {
  visible: boolean;
  grabState: VivaldiGrabberState | null;
  extensionVersion?: string;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
  onDismiss: () => void;
  onOpenFolder?: (folderPath: string) => void;
}

/**
 * Floating live progress tracker docked cleanly at bottom-right inside Kevin-OS.
 * Mirrors the Vivaldi extension's full real-time progress bar, ticking timer,
 * 4 telemetry pills, live per-session queue, per-file sync badges, and activity log!
 */
export function VivaldiGrabberLivePanel({
  visible,
  grabState,
  extensionVersion,
  onPause,
  onResume,
  onStop,
  onDismiss,
  onOpenFolder,
}: VivaldiGrabberLivePanelProps) {
  const [minimized, setMinimized] = useState(false);
  const [activeTab, setActiveTab] = useState<'queue' | 'files' | 'log'>('queue');

  const status = grabState?.status || 'idle';
  const gp = grabState?.grabProgress || null;
  const bq = useMemo(() => grabState?.batchQueue || [], [grabState?.batchQueue]);
  const files = useMemo(() => grabState?.filedDownloads || [], [grabState?.filedDownloads]);
  const hist = useMemo(() => grabState?.history || [], [grabState?.history]);

  // Default tab: show Queue if multi-session batch, otherwise Files
  useEffect(() => {
    if (bq.length > 1) setActiveTab('queue');
    else if (files.length > 0 && bq.length <= 1) setActiveTab('files');
  }, [bq.length, files.length]);

  if (!visible || !grabState) return null;

  const isRunning = status === 'running';
  const isPaused = status === 'paused';
  const isNeedHuman = status === 'need_human';
  const isError = status === 'error';
  const isDone = status === 'done';

  const statusPill = isRunning
    ? { label: 'LIVE GRAB', cls: 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50 animate-pulse' }
    : isNeedHuman
    ? { label: 'SIGN IN (SSO)', cls: 'bg-rose-500/20 text-rose-200 border-rose-400/50' }
    : isPaused
    ? { label: 'PAUSED', cls: 'bg-amber-500/20 text-amber-200 border-amber-400/50' }
    : isError
    ? { label: 'ERROR', cls: 'bg-rose-500/20 text-rose-200 border-rose-400/50' }
    : isDone
    ? { label: 'COMPLETE', cls: 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50' }
    : { label: 'IDLE', cls: 'bg-zinc-800 text-zinc-300 border-zinc-700' };

  const pct = isDone ? 100 : Math.max(2, Math.min(100, gp?.percent ?? 4));
  const m = gp?.metrics || {};
  const isBatch = Boolean(m.isBatch) || bq.length > 1;
  const doneQueueCount = bq.filter((x) => ['done', 'empty', 'skipped'].includes(x.status)).length;

  return (
    <div className="fixed bottom-4 right-4 z-50 w-[410px] max-w-[calc(100vw-2rem)] rounded-2xl border border-emerald-500/40 bg-[#0D1018]/98 shadow-2xl shadow-black/70 backdrop-blur-md text-zinc-100 overflow-hidden">
      {/* Header */}
      <div className="px-3.5 py-2.5 bg-gradient-to-r from-emerald-500/15 via-cyan-500/12 to-indigo-500/15 border-b border-zinc-800/80 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Zap className="h-4 w-4 text-emerald-400 shrink-0" />
          <span className="text-xs font-bold text-white truncate">
            Vivaldi Grabber
          </span>
          <span className={`text-[9.5px] font-bold px-1.5 py-0.5 rounded-full border ${statusPill.cls}`}>
            {statusPill.label}
          </span>
          <span className="text-[9.5px] font-semibold px-1.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 hidden sm:inline">
            0 Quota
          </span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-mono text-[11px] font-bold text-cyan-200 bg-cyan-500/12 border border-cyan-500/30 rounded-full px-2 py-0.5">
            ⏱ {formatElapsed(grabState.elapsedSec)}
          </span>
          <button
            type="button"
            onClick={() => setMinimized((v) => !v)}
            className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white cursor-pointer"
            title={minimized ? 'Expand live tracker' : 'Minimize live tracker'}
          >
            {minimized ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          <button
            type="button"
            onClick={onDismiss}
            className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white cursor-pointer"
            title="Hide tracker (grab continues in background if running)"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Minimized Strip */}
      {minimized ? (
        <div className="px-3.5 py-2 space-y-1.5">
          <div className="w-full h-1.5 rounded-full bg-zinc-800 overflow-hidden">
            <div
              className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-indigo-400 transition-all duration-300"
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-[11px]">
            <span className="truncate text-zinc-200 font-medium">
              {grabState.lastIntent || 'Working...'}
            </span>
            <span className="font-mono text-cyan-300 shrink-0">{pct}%</span>
          </div>
        </div>
      ) : (
        <div className="p-3.5 space-y-2.5 max-h-[75vh] overflow-y-auto">
          {/* Phase + Progress Bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[10.5px] font-bold uppercase tracking-wide text-cyan-300">
              <span className="truncate">
                {gp
                  ? isBatch
                    ? `${gp.phaseLabel} · ${pct}%`
                    : `Phase ${gp.phase}/${gp.totalPhases} · ${gp.phaseLabel} · ${pct}%`
                  : `${status.toUpperCase()}`}
              </span>
              {extensionVersion && (
                <span className="text-[9.5px] font-mono text-zinc-500 normal-case">v{extensionVersion}</span>
              )}
            </div>
            <div className="w-full h-2 rounded-full bg-zinc-800/90 overflow-hidden">
              <div
                className="h-full rounded-full bg-gradient-to-r from-emerald-400 via-cyan-400 to-indigo-500 transition-all duration-300"
                style={{ width: `${pct}%` }}
              />
            </div>
            <div className="text-xs font-bold text-white leading-snug">
              {grabState.lastIntent || (isDone ? 'Grab complete!' : 'Preparing...')}
            </div>
            {grabState.lastThought && (
              <div className="text-[11px] text-zinc-400 leading-snug">
                {grabState.lastThought}
              </div>
            )}
          </div>

          {/* 4 Live Telemetry Pills */}
          {gp && (
            <div className="grid grid-cols-4 gap-1.5 text-center">
              <div className="rounded-lg bg-zinc-900/90 border border-zinc-800 px-1.5 py-1">
                <div className="text-[9px] text-zinc-500 uppercase">{isBatch ? 'Sessions' : 'Lessons'}</div>
                <div className="text-[11px] font-bold font-mono text-emerald-300">
                  {m.lessonsDone ?? 0}/{m.lessonsTotal ?? 1}
                </div>
              </div>
              <div className="rounded-lg bg-zinc-900/90 border border-zinc-800 px-1.5 py-1">
                <div className="text-[9px] text-zinc-500 uppercase">Files</div>
                <div className="text-[11px] font-bold font-mono text-cyan-300">
                  {isBatch ? m.filesSaved ?? 0 : `${m.filesSaved ?? 0}/${m.filesFound ?? 0}`}
                </div>
              </div>
              <div className="rounded-lg bg-zinc-900/90 border border-zinc-800 px-1.5 py-1">
                <div className="text-[9px] text-zinc-500 uppercase">Text</div>
                <div className="text-[11px] font-bold font-mono text-indigo-300">
                  {isBatch
                    ? m.textChars ?? 0
                    : m.textSaved
                    ? `${((m.textChars || 0) / 1000).toFixed(1)}k ✓`
                    : '—'}
                </div>
              </div>
              <div className="rounded-lg bg-zinc-900/90 border border-zinc-800 px-1.5 py-1">
                <div className="text-[9px] text-zinc-500 uppercase">Panopto</div>
                <div className="text-[11px] font-bold font-mono text-violet-300">
                  {isBatch ? m.panoptoSaved ?? 0 : `${m.panoptoSaved ?? 0}/${m.panoptoFound ?? 0}`}
                </div>
              </div>
            </div>
          )}

          {/* SSO Login Prompt Banner */}
          {isNeedHuman && (
            <div className="rounded-xl bg-rose-500/15 border border-rose-400/50 p-2.5 space-y-2">
              <div className="text-xs font-bold text-rose-200">🔐 Sign in required in Vivaldi</div>
              <div className="text-[11px] text-rose-100/90 leading-relaxed">
                {grabState.needHumanReason ||
                  'Complete your Western SSO login in the opened Vivaldi tab, then click Resume.'}
              </div>
              <button
                type="button"
                onClick={onResume}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/25 hover:bg-emerald-500/35 border border-emerald-400/60 text-emerald-100 text-xs font-bold cursor-pointer"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Done — Resume Grab</span>
              </button>
            </div>
          )}

          {/* Error Banner */}
          {isError && grabState.errorMessage && (
            <div className="rounded-xl bg-rose-500/12 border border-rose-500/45 p-2.5 text-[11px] text-rose-200">
              ⚠️ {grabState.errorMessage}
            </div>
          )}

          {/* Final Summary */}
          {isDone && grabState.summary && (
            <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/35 p-2.5 text-[11px] text-emerald-100 whitespace-pre-wrap leading-relaxed">
              {grabState.summary}
            </div>
          )}

          {/* Live Controls Row */}
          {(isRunning || isPaused || isError) && (
            <div className="flex items-center gap-2">
              {isRunning ? (
                <button
                  type="button"
                  onClick={onPause}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 text-xs font-bold cursor-pointer"
                >
                  <Pause className="h-3.5 w-3.5" />
                  <span>Pause</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={onResume}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/50 text-emerald-200 text-xs font-bold cursor-pointer"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>Resume</span>
                </button>
              )}
              <button
                type="button"
                onClick={onStop}
                className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-rose-500/18 hover:bg-rose-500/28 border border-rose-500/45 text-rose-200 text-xs font-bold cursor-pointer"
              >
                <Square className="h-3 w-3" />
                <span>Stop</span>
              </button>
            </div>
          )}

          {/* Detail Sub-Tabs: Queue / Files / Activity Log */}
          <div className="border-t border-zinc-800/80 pt-2 space-y-2">
            <div className="flex items-center gap-1 bg-zinc-950/90 p-0.5 rounded-lg border border-zinc-800 text-[10.5px]">
              {bq.length > 0 && (
                <button
                  type="button"
                  onClick={() => setActiveTab('queue')}
                  className={`flex-1 py-1 rounded-md font-semibold cursor-pointer ${
                    activeTab === 'queue' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  📅 Queue ({doneQueueCount}/{bq.length})
                </button>
              )}
              <button
                type="button"
                onClick={() => setActiveTab('files')}
                className={`flex-1 py-1 rounded-md font-semibold cursor-pointer ${
                  activeTab === 'files' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                📁 Files ({files.length})
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('log')}
                className={`flex-1 py-1 rounded-md font-semibold cursor-pointer ${
                  activeTab === 'log' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                🧭 Log ({hist.length})
              </button>
            </div>

            {activeTab === 'queue' && bq.length > 0 && (
              <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                {bq.map((item) => {
                  const icon =
                    item.status === 'running'
                      ? '🔄'
                      : item.status === 'done'
                      ? '✅'
                      : item.status === 'empty'
                      ? '⚪'
                      : item.status === 'auth'
                      ? '🔐'
                      : item.status === 'error'
                      ? '⚠️'
                      : item.status === 'skipped'
                      ? '⏭️'
                      : '⏳';
                  return (
                    <div
                      key={item.id}
                      className={`flex items-center gap-2 px-2 py-1.5 rounded-lg border text-[11px] ${
                        item.status === 'running'
                          ? 'bg-cyan-500/12 border-cyan-400/55'
                          : item.status === 'done'
                          ? 'bg-emerald-500/8 border-emerald-500/30'
                          : item.status === 'auth' || item.status === 'error'
                          ? 'bg-amber-500/10 border-amber-500/40'
                          : 'bg-zinc-900/70 border-zinc-800/80'
                      }`}
                    >
                      <span className="shrink-0">{icon}</span>
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-zinc-100 truncate">{item.title}</div>
                        <div className="text-[10px] text-zinc-400 truncate">{item.detail || ''}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {activeTab === 'files' && (
              <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                {files.length === 0 ? (
                  <div className="text-[11px] text-zinc-500 py-2 text-center">
                    Downloaded files &amp; Panopto transcripts will appear here live...
                  </div>
                ) : (
                  files.slice(0, 40).map((f, idx) => (
                    <div
                      key={`${f.jobId || f.fileName}-${idx}`}
                      className="flex items-start justify-between gap-2 px-2 py-1.5 rounded-lg bg-zinc-900/80 border border-zinc-800/90 text-[11px]"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="font-semibold text-white truncate">
                          {f.fileName}
                          {f.sizeLabel ? ` (${f.sizeLabel})` : ''}
                        </div>
                        <div className="text-[10px] text-zinc-400 truncate">
                          → {f.folderLabel || f.destPath || 'Kevin-OS'}
                          {f.error ? ` · ${f.error}` : ''}
                        </div>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          {f.status === 'filed' && (
                            <span className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full bg-emerald-500/20 text-emerald-300">
                              ✓ Saved
                            </span>
                          )}
                          {f.ingested ? (
                            <span className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full bg-cyan-500/20 text-cyan-200">
                              ☁️ Drive + Vault{f.slideCount ? ` (${f.slideCount} slides)` : ''}
                            </span>
                          ) : f.syncStage ? (
                            <span className="text-[9.5px] font-bold px-1.5 py-0.2 rounded-full bg-amber-500/20 text-amber-200">
                              ⏳ {f.syncStage}
                            </span>
                          ) : null}
                        </div>
                      </div>
                      {onOpenFolder && f.destPath && /^[a-zA-Z]:\\|^\//.test(f.destPath) && (
                        <button
                          type="button"
                          onClick={() => onOpenFolder(f.destPath!.replace(/[\\/][^\\/]+$/, ''))}
                          className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-cyan-300 shrink-0 cursor-pointer"
                          title="Open folder on computer"
                        >
                          <FolderOpen className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>
            )}

            {activeTab === 'log' && (
              <div className="max-h-44 overflow-y-auto space-y-1 pr-0.5">
                {hist.length === 0 ? (
                  <div className="text-[11px] text-zinc-500 py-2 text-center">No events logged yet.</div>
                ) : (
                  [...hist]
                    .reverse()
                    .slice(0, 30)
                    .map((h, idx) => (
                      <div
                        key={`${h.step}-${idx}`}
                        className="px-2 py-1 rounded-lg bg-zinc-900/75 border-l-2 border-cyan-400 text-[10.5px]"
                      >
                        <div className="font-semibold text-zinc-100">
                          {h.ts ? `${formatClock(h.ts)} · ` : ''}
                          {h.intent}
                        </div>
                        {h.actionSummary && <div className="text-[10px] text-zinc-400">{h.actionSummary}</div>}
                      </div>
                    ))
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// QUICK WHOLE-WEEK GRAB PICKER MODAL (Triggered directly inside Kevin-OS!)
// ============================================================================
interface GrabWeekModalProps {
  open: boolean;
  onClose: () => void;
  sessions: SchoolSession[];
  initialWeekNumber?: number | null;
  extensionConnected: boolean;
  extensionVersion?: string;
  isRunning: boolean;
  onStartGrabWeek: (selected: SchoolSession[], weekLabel: string, semesterTerm: string) => void;
  onRefreshSessions?: () => void;
}

export function GrabWeekModal({
  open,
  onClose,
  sessions,
  initialWeekNumber,
  extensionConnected,
  extensionVersion,
  isRunning,
  onStartGrabWeek,
  onRefreshSessions,
}: GrabWeekModalProps) {
  const weeks = useMemo(() => {
    const map = new Map<
      number,
      { weekNumber: number; block: string; range: string; semesterKey: string; items: SchoolSession[] }
    >();
    for (const s of sessions) {
      const wk = Number(s.week_number || 0);
      if (wk <= 0 || !s.elentra_url) continue;
      let e = map.get(wk);
      if (!e) {
        e = {
          weekNumber: wk,
          block: s.block_short_code || s.block_name || 'Week',
          range: s.week_range_label || '',
          semesterKey: s.semester_key || 'winter-2027',
          items: [],
        };
        map.set(wk, e);
      }
      e.items.push(s);
    }
    return Array.from(map.values()).sort((a, b) => a.weekNumber - b.weekNumber);
  }, [sessions]);

  const [selectedWeekNum, setSelectedWeekNum] = useState<number>(initialWeekNumber || 1);
  const [scope, setScope] = useState<'incomplete_files' | 'empty_only' | 'modules_only' | 'all'>('incomplete_files');
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open) return;
    if (initialWeekNumber && weeks.some((w) => w.weekNumber === initialWeekNumber)) {
      setSelectedWeekNum(initialWeekNumber);
    } else if (weeks.length > 0 && !weeks.some((w) => w.weekNumber === selectedWeekNum)) {
      setSelectedWeekNum(weeks[0].weekNumber);
    }
  }, [open, initialWeekNumber, weeks, selectedWeekNum]);

  const activeWeek = useMemo(
    () => weeks.find((w) => w.weekNumber === selectedWeekNum) || weeks[0] || null,
    [weeks, selectedWeekNum]
  );

  useEffect(() => {
    if (!open || !activeWeek) return;
    const next = new Set<string>();
    for (const s of activeWeek.items) {
      const cnt = Number(s.material_count || 0);
      if (scope === 'empty_only' && cnt === 0) next.add(s.id);
      else if (scope === 'incomplete_files' && cnt < 2) next.add(s.id);
      else if (
        scope === 'modules_only' &&
        (s.category === 'module' ||
          s.category === 'anatomy' ||
          /\(\s*\d{1,3}\s*(?:minutes?|mins?)\s*\)/i.test(s.title || ''))
      ) {
        next.add(s.id);
      } else if (scope === 'all') {
        next.add(s.id);
      }
    }
    setCheckedIds(next);
  }, [open, activeWeek, scope]);

  if (!open) return null;

  const selectedList = (activeWeek?.items || []).filter((s) => checkedIds.has(s.id));

  return (
    <div
      className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-emerald-500/40 bg-[#10121B] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-4 py-3 bg-gradient-to-r from-emerald-500/15 via-cyan-500/12 to-indigo-500/15 border-b border-zinc-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Rocket className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-bold text-white">Proactive Whole-Week Grab (Silent Vivaldi)</h3>
            <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
              0 AI Quota
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-4 space-y-3">
          {!extensionConnected ? (
            <div className="rounded-xl bg-amber-500/12 border border-amber-500/40 p-3 space-y-1.5 text-xs text-amber-100">
              <div className="font-bold">Vivaldi Extension v1.4.0 not detected on this page yet</div>
              <p className="text-[11px] text-amber-200/90 leading-relaxed">
                1. Open <code className="px-1 py-0.2 rounded bg-black/40">vivaldi://extensions</code> and click{' '}
                <strong>↻ Reload</strong> on <strong>Kevin-OS Live Co-Pilot</strong> (version <strong>1.4.0</strong>).
                <br />
                2. Refresh this Kevin-OS tab once — then grabbing runs silently straight from this page on both Windows &amp; MacBook!
              </p>
            </div>
          ) : (
            <div className="flex items-center justify-between text-[11px] px-2.5 py-1.5 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-200">
              <span>✓ Silent Vivaldi Bridge connected (v{extensionVersion || '1.4.0'})</span>
              <span className="text-zinc-400">Uses your real Vivaldi Elentra &amp; Panopto SSO</span>
            </div>
          )}

          {/* Week & Scope selectors */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <div className="flex items-center gap-1.5">
              <select
                value={activeWeek?.weekNumber || ''}
                onChange={(e) => setSelectedWeekNum(parseInt(e.target.value, 10))}
                className="flex-1 bg-[#0A0B11] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-400"
              >
                {weeks.map((w) => {
                  const needCnt = w.items.filter((s) => (s.material_count || 0) < 2).length;
                  return (
                    <option key={w.weekNumber} value={w.weekNumber}>
                      Wk {w.weekNumber} · {w.block} {w.range ? `(${w.range})` : ''} · {needCnt}/{w.items.length} need files
                    </option>
                  );
                })}
              </select>
              {onRefreshSessions && (
                <button
                  type="button"
                  onClick={onRefreshSessions}
                  className="p-1.5 rounded-lg bg-zinc-900 border border-zinc-700 hover:bg-zinc-800 text-zinc-300 cursor-pointer"
                  title="Refresh file counts"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <select
                value={scope}
                onChange={(e) => setScope(e.target.value as typeof scope)}
                className="flex-1 bg-[#0A0B11] border border-zinc-700 rounded-lg px-2.5 py-1.5 text-xs text-white focus:outline-none focus:border-cyan-400"
              >
                <option value="incomplete_files">Missing files/transcripts (&lt; 2 files)</option>
                <option value="empty_only">Only empty sessions (0 files)</option>
                <option value="modules_only">Online Modules &amp; Anatomy only</option>
                <option value="all">All sessions in week (re-grab all)</option>
              </select>
              <button
                type="button"
                onClick={() => {
                  const allIds = (activeWeek?.items || []).map((s) => s.id);
                  if (checkedIds.size >= allIds.length) setCheckedIds(new Set());
                  else setCheckedIds(new Set(allIds));
                }}
                className="text-[11px] font-semibold text-cyan-300 hover:text-cyan-200 whitespace-nowrap px-1 cursor-pointer"
              >
                Toggle all
              </button>
            </div>
          </div>

          {/* Session checklist */}
          <div className="max-h-60 overflow-y-auto rounded-xl bg-[#0A0B11] border border-zinc-800 p-2 space-y-1">
            {(activeWeek?.items || []).map((s) => {
              const cnt = Number(s.material_count || 0);
              return (
                <label
                  key={s.id}
                  className="flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-zinc-900/80 text-xs text-zinc-200 cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={checkedIds.has(s.id)}
                    onChange={(e) => {
                      const next = new Set(checkedIds);
                      if (e.target.checked) next.add(s.id);
                      else next.delete(s.id);
                      setCheckedIds(next);
                    }}
                    className="accent-emerald-400 rounded"
                  />
                  <span>{CAT_ICONS[s.category] || '📄'}</span>
                  <span className="flex-1 truncate" title={s.title}>
                    {s.title}
                  </span>
                  <span
                    className={`font-mono text-[10px] font-bold px-1.5 py-0.2 rounded-full ${
                      cnt === 0
                        ? 'bg-rose-500/20 text-rose-300'
                        : cnt === 1
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-emerald-500/20 text-emerald-300'
                    }`}
                  >
                    {cnt}f
                  </span>
                </label>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-zinc-400">
              Runs in 1 silent background tab · slides, mini-text notes, module text &amp; Panopto .srt
            </span>
            <button
              type="button"
              disabled={!extensionConnected || selectedList.length === 0 || isRunning}
              onClick={() => {
                if (!activeWeek || selectedList.length === 0) return;
                onStartGrabWeek(
                  selectedList,
                  `Wk ${activeWeek.weekNumber} · ${activeWeek.block}`,
                  activeWeek.semesterKey
                );
                onClose();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-cyan-600 hover:from-emerald-500 hover:to-cyan-500 text-white text-xs font-bold disabled:opacity-45 cursor-pointer shrink-0"
            >
              <Rocket className="h-3.5 w-3.5" />
              <span>Grab {selectedList.length} Session{selectedList.length === 1 ? '' : 's'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
