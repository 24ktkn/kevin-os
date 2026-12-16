'use client';

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import {
  CalendarCheck2,
  Check,
  ChevronDown,
  ChevronUp,
  Coffee,
  ExternalLink,
  GripVertical,
  Hourglass,
  Loader2,
  Maximize2,
  Minimize2,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  SkipForward,
  Smartphone,
  Timer,
  X,
} from 'lucide-react';
import {
  ACTIVE_STUDY_EVENT,
  advanceStudyDraftPomodoro,
  computeDraftElapsedSeconds,
  createStudyDraft,
  fetchStudyProjectsLite,
  finishAndLogStudyDraft,
  getStudyDraftDisplayState,
  loadActiveStudyDraftLocal,
  loadPomodoroConfigLocal,
  loadStudyProjectsCacheLocal,
  pauseStudyDraft,
  pullActiveStudyDraftRemote,
  resumeStudyDraft,
  saveActiveStudyDraftLocal,
  savePomodoroConfigLocal,
  StudyProjectLite,
} from '@/lib/study-timer-client';
import {
  buildFloatingTimerSyncPayload,
  openFloatingDesktopTimer,
  setFloatingPipProjects,
} from '@/lib/floating-timer-pip';
import { playRestCompleteChime, playSetCompleteTick, unlockWorkoutAudio } from '@/lib/workout-audio';
import { FloatingTimerAction } from '@/types/school';
import { ActiveStudyDraft, POMODORO_PRESETS, PomodoroConfig } from '@/types/study';

const WIDGET_POS_STORAGE_KEY = 'kevin_os_floating_study_pos_v1';
const WIDGET_MINIMIZED_STORAGE_KEY = 'kevin_os_floating_study_min_v1';
const TIMER_QUICK_PRESETS = [15, 25, 45, 60];

interface DragPos {
  x: number;
  y: number;
}

function clampPos(pos: DragPos): DragPos {
  if (typeof window === 'undefined') return pos;
  const maxX = Math.max(12, window.innerWidth - 260);
  const maxY = Math.max(12, window.innerHeight - 64);
  return {
    x: Math.min(Math.max(12, pos.x), maxX),
    y: Math.min(Math.max(12, pos.y), maxY),
  };
}

function ActiveStudyPillInner() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [draft, setDraft] = useState<ActiveStudyDraft | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Idle Quick-Start Popover state
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [projects, setProjects] = useState<StudyProjectLite[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [quickMode, setQuickMode] = useState<'pomodoro' | 'stopwatch' | 'timer'>('pomodoro');
  const [pomoConfig, setPomoConfig] = useState<PomodoroConfig>(() => loadPomodoroConfigLocal());
  const [timerMins, setTimerMins] = useState(25);
  const [syncCal, setSyncCal] = useState(true);

  // Active widget UI state
  const [minimized, setMinimized] = useState(false);
  const [logging, setLogging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [customPos, setCustomPos] = useState<DragPos | null>(null);

  const autoAdvanceLockRef = useRef<string>('');
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
    moved: boolean;
  } | null>(null);
  const widgetRef = useRef<HTMLDivElement | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Restore saved drag position & minimized state
  useEffect(() => {
    try {
      const savedMin = window.localStorage.getItem(WIDGET_MINIMIZED_STORAGE_KEY);
      if (savedMin === 'true') setMinimized(true);
      const rawPos = window.localStorage.getItem(WIDGET_POS_STORAGE_KEY);
      if (rawPos) {
        const parsed = JSON.parse(rawPos) as DragPos;
        if (Number.isFinite(parsed?.x) && Number.isFinite(parsed?.y)) {
          setCustomPos(clampPos(parsed));
        }
      }
    } catch {
      // ignore
    }

    const onResize = () => {
      setCustomPos((prev) => (prev ? clampPos(prev) : null));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Load cached + fresh study subjects for quick start & PiP
  const refreshProjects = useCallback(async () => {
    const cached = loadStudyProjectsCacheLocal();
    if (cached.length > 0) {
      setProjects(cached);
      setSelectedProjectId((prev) => prev || cached[0].id);
      setFloatingPipProjects(cached);
    }
    const fresh = await fetchStudyProjectsLite();
    if (fresh.length > 0) {
      setProjects(fresh);
      setSelectedProjectId((prev) => (prev && fresh.some((p) => p.id === prev) ? prev : fresh[0].id));
      setFloatingPipProjects(fresh);
    }
  }, []);

  useEffect(() => {
    void refreshProjects();
  }, [refreshProjects]);

  useEffect(() => {
    if (popoverOpen) {
      setPomoConfig(loadPomodoroConfigLocal());
      void refreshProjects();
    }
  }, [popoverOpen, refreshProjects]);

  // Sync active timer draft across tabs, components, AND PC <-> iPhone live cross-device sync
  useEffect(() => {
    const sync = () => setDraft(loadActiveStudyDraftLocal());
    sync();
    void pullActiveStudyDraftRemote().then((res) => {
      if (res.changed) setDraft(res.draft);
    });
    window.addEventListener(ACTIVE_STUDY_EVENT, sync);
    window.addEventListener('storage', sync);
    const remotePollId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void pullActiveStudyDraftRemote().then((res) => {
        if (res.changed) setDraft(res.draft);
      });
    }, 8000);
    return () => {
      window.removeEventListener(ACTIVE_STUDY_EVENT, sync);
      window.removeEventListener('storage', sync);
      window.clearInterval(remotePollId);
    };
  }, []);

  const isOnStudyPage =
    pathname.startsWith('/study') ||
    (pathname.startsWith('/school') && (searchParams.get('tab') || '').toLowerCase() === 'study');

  const getCalendarNameForProject = useCallback(
    (projectId: string) => {
      const found = projects.find((p) => p.id === projectId);
      return found?.calendar_name || 'School';
    },
    [projects]
  );

  // Tick every second: chimes + Pomodoro auto-advance (when NOT on /study) + Electron Always-On-Top sync
  useEffect(() => {
    const pushDesktopSync = (currentDraft: ActiveStudyDraft | null, t: number) => {
      if (typeof window !== 'undefined' && window.kevinDesktop?.syncFloatingTimer) {
        const payload = buildFloatingTimerSyncPayload(
          currentDraft,
          projects,
          selectedProjectId,
          toast,
          t
        );
        window.kevinDesktop.syncFloatingTimer(payload);
      }
    };

    pushDesktopSync(draft, Date.now());
    if (!draft) return;

    const id = window.setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      pushDesktopSync(draft, t);

      // StudyTimerTab handles chimes/auto-advance when Kevin is directly on /study
      if (isOnStudyPage) return;

      if (
        (draft.mode === 'timer' || draft.mode === 'pomodoro') &&
        draft.runningSinceMs &&
        draft.targetSeconds > 0
      ) {
        const elapsed = computeDraftElapsedSeconds(draft, t);
        if (elapsed >= draft.targetSeconds && !draft.chimePlayed) {
          if (draft.chimeEnabled) playRestCompleteChime();

          if (draft.mode === 'pomodoro' && draft.pomo) {
            const phaseKey = `${draft.firstStartedAtIso}|${draft.pomo.phase}|${draft.pomo.completedRounds}|${draft.pomo.currentRound}`;
            const shouldAutoAdvance =
              (draft.pomo.phase === 'focus' && draft.pomo.config.autoStartBreaks) ||
              (draft.pomo.phase !== 'focus' && draft.pomo.config.autoStartFocus);

            if (shouldAutoAdvance && autoAdvanceLockRef.current !== phaseKey) {
              autoAdvanceLockRef.current = phaseKey;
              void advanceStudyDraftPomodoro(draft, {
                autoStartNext: true,
                calendarName: getCalendarNameForProject(draft.projectId),
                nowMs: t,
              }).then((res) => {
                setDraft(res.nextDraft);
                if (res.toastMessage) showToast(res.toastMessage);
              });
              return;
            }
          }

          const updated: ActiveStudyDraft = { ...draft, chimePlayed: true };
          saveActiveStudyDraftLocal(updated);
          setDraft(updated);
        }
      }
    }, 1000);

    return () => window.clearInterval(id);
  }, [draft, isOnStudyPage, projects, selectedProjectId, toast, getCalendarNameForProject, showToast]);

  // Listen to reverse actions coming from Electron Always-On-Top Floating Timer window
  useEffect(() => {
    if (typeof window === 'undefined' || !window.kevinDesktop?.onFloatingTimerAction) return;
    const unsubscribe = window.kevinDesktop.onFloatingTimerAction(async (action: FloatingTimerAction) => {
      const latest = loadActiveStudyDraftLocal();
      if (action.type === 'toggle_pause' && latest) {
        if (latest.runningSinceMs) {
          setDraft(pauseStudyDraft(latest));
        } else {
          unlockWorkoutAudio();
          playSetCompleteTick();
          setDraft(resumeStudyDraft(latest));
        }
        return;
      }

      if (action.type === 'advance_pomo' && latest && latest.mode === 'pomodoro') {
        const st = getStudyDraftDisplayState(latest);
        const res = await advanceStudyDraftPomodoro(latest, {
          autoStartNext: true,
          skipCurrent: !st.isTimerDone && st.phaseElapsed < 30,
          calendarName: getCalendarNameForProject(latest.projectId),
        });
        setDraft(res.nextDraft);
        if (res.toastMessage) showToast(res.toastMessage);
        return;
      }

      if (action.type === 'finish_log' && latest) {
        setLogging(true);
        const res = await finishAndLogStudyDraft(latest, {
          calendarName: getCalendarNameForProject(latest.projectId),
        });
        setLogging(false);
        if (res.ok) setDraft(null);
        showToast(res.message);
        return;
      }

      if (action.type === 'quick_start' && !latest) {
        const list = projects.length > 0 ? projects : await fetchStudyProjectsLite();
        const proj = list.find((p) => p.id === selectedProjectId) || list[0];
        if (!proj) return;
        unlockWorkoutAudio();
        playSetCompleteTick();
        const baseCfg = loadPomodoroConfigLocal();
        const nextCfg =
          action.focusMins && action.shortBreakMins
            ? {
                ...baseCfg,
                focusMins: action.focusMins,
                shortBreakMins: action.shortBreakMins,
              }
            : baseCfg;
        const created = createStudyDraft({
          project: proj,
          mode: action.mode,
          pomoConfig: nextCfg,
        });
        setDraft(created);
      }
    });
    return () => {
      unsubscribe?.();
    };
  }, [projects, selectedProjectId, getCalendarNameForProject, showToast]);

  // Actions inside the in-app floating widget
  const handleQuickStart = () => {
    const proj = projects.find((p) => p.id === selectedProjectId) || projects[0];
    if (!proj) {
      showToast('Create a subject on the Study Timer tab first.');
      return;
    }
    unlockWorkoutAudio();
    playSetCompleteTick();
    autoAdvanceLockRef.current = '';
    const created = createStudyDraft({
      project: proj,
      mode: quickMode,
      targetMins: timerMins,
      pomoConfig,
      syncToCalendar: syncCal,
      chimeEnabled: true,
    });
    setDraft(created);
    setPopoverOpen(false);
    setMinimized(false);
  };

  const handleTogglePause = () => {
    if (!draft) return;
    if (draft.runningSinceMs) {
      setDraft(pauseStudyDraft(draft));
    } else {
      unlockWorkoutAudio();
      playSetCompleteTick();
      setDraft(resumeStudyDraft(draft));
    }
  };

  const handleAdvancePomodoro = async () => {
    if (!draft || draft.mode !== 'pomodoro') return;
    const st = getStudyDraftDisplayState(draft, nowMs);
    const res = await advanceStudyDraftPomodoro(draft, {
      autoStartNext: true,
      skipCurrent: !st.isTimerDone && st.phaseElapsed < 30,
      calendarName: getCalendarNameForProject(draft.projectId),
    });
    setDraft(res.nextDraft);
    if (res.toastMessage) showToast(res.toastMessage);
  };

  const handleFinishAndLog = async () => {
    if (!draft || logging) return;
    setLogging(true);
    const res = await finishAndLogStudyDraft(draft, {
      calendarName: getCalendarNameForProject(draft.projectId),
    });
    setLogging(false);
    if (res.ok) {
      setDraft(null);
    }
    showToast(res.message);
  };

  const handleFloatOnDesktop = async () => {
    const res = await openFloatingDesktopTimer({
      projects,
      selectedProjectId: draft?.projectId || selectedProjectId,
      statusToast: toast,
    });
    if (res.ok) {
      setPopoverOpen(false);
      showToast(
        res.mode === 'electron'
          ? 'Pinned native Always-On-Top timer to your desktop!'
          : res.mode === 'document-pip'
          ? 'Popped out Always-On-Top Desktop timer!'
          : 'Popped out Picture-in-Picture timer!'
      );
    } else if (res.error) {
      showToast(res.error);
    }
  };

  const toggleMinimized = () => {
    setMinimized((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(WIDGET_MINIMIZED_STORAGE_KEY, String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  // Drag handlers (lets Kevin move widget anywhere on ultrawide monitor!)
  const handleDragPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!widgetRef.current) return;
    e.preventDefault();
    const rect = widgetRef.current.getBoundingClientRect();
    dragStateRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: rect.left,
      origY: rect.top,
      moved: false,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const handleDragPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const ds = dragStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId) return;
    const dx = e.clientX - ds.startX;
    const dy = e.clientY - ds.startY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) ds.moved = true;
    if (!ds.moved) return;
    setCustomPos(clampPos({ x: ds.origX + dx, y: ds.origY + dy }));
  };

  const handleDragPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const ds = dragStateRef.current;
    if (!ds || ds.pointerId !== e.pointerId) return;
    dragStateRef.current = null;
    if (ds.moved && widgetRef.current) {
      const rect = widgetRef.current.getBoundingClientRect();
      const clamped = clampPos({ x: rect.left, y: rect.top });
      setCustomPos(clamped);
      try {
        window.localStorage.setItem(WIDGET_POS_STORAGE_KEY, JSON.stringify(clamped));
      } catch {
        // ignore
      }
    }
  };

  const resetPosition = () => {
    setCustomPos(null);
    try {
      window.localStorage.removeItem(WIDGET_POS_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  // Hide the floating in-app pill on /study or /school?tab=study (the full Study Timer is already open)
  if (isOnStudyPage) return null;

  const positionStyle: React.CSSProperties | undefined = customPos
    ? { left: `${customPos.x}px`, top: `${customPos.y}px`, right: 'auto', bottom: 'auto' }
    : undefined;
  const anchorClass = customPos
    ? 'fixed z-[92]'
    : 'fixed bottom-20 md:bottom-6 right-16 md:right-20 z-[92]';

  // ---------------- IDLE STATE (All-Tabs Quick-Start Launcher) ----------------
  if (!draft) {
    const openPopoverBelow = Boolean(customPos && customPos.y < 320);
    return (
      <div
        ref={widgetRef}
        className={`${anchorClass} flex ${openPopoverBelow ? 'flex-col-reverse items-start' : 'flex-col items-end'}`}
        style={positionStyle}
      >
        {toast && (
          <div className="my-1.5 max-w-[290px] px-3 py-1.5 rounded-xl bg-emerald-950/95 border border-emerald-500/40 text-emerald-200 text-[11px] font-medium shadow-xl backdrop-blur-md flex items-center justify-between gap-2">
            <span className="truncate">{toast}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-emerald-300/70 hover:text-white cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {popoverOpen && (
          <div className={`${openPopoverBelow ? 'mt-2.5' : 'mb-2.5'} w-[296px] rounded-2xl bg-[#11121B]/98 border border-zinc-700/80 shadow-2xl shadow-black/70 backdrop-blur-xl p-3.5 text-white`}>
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <div className="flex items-center gap-1.5 text-xs font-bold text-white">
                <Timer className="h-3.5 w-3.5 text-cyan-400" />
                <span>Quick Study Timer</span>
              </div>
              <div className="flex items-center gap-1">
                <Link
                  href="/study?desk=1"
                  onClick={() => setPopoverOpen(false)}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-[10px] font-semibold text-emerald-200 transition"
                  title="Open full-screen OLED Always-On Desk Mode (keeps iPhone screen awake)"
                >
                  <Smartphone className="h-3 w-3" />
                  <span>Desk</span>
                </Link>
                <button
                  type="button"
                  onClick={handleFloatOnDesktop}
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/35 text-[10px] font-semibold text-indigo-200 transition cursor-pointer"
                  title="Pop out an Always-On-Top timer onto your Windows desktop"
                >
                  <PictureInPicture2 className="h-3 w-3" />
                  <span>Desktop</span>
                </button>
                <Link
                  href="/school?tab=study"
                  onClick={() => setPopoverOpen(false)}
                  className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
                  title="Open full Study Timer dashboard"
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </Link>
                <button
                  type="button"
                  onClick={() => setPopoverOpen(false)}
                  className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition cursor-pointer"
                  title="Close"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>

            {/* Subject selector */}
            <div className="mb-2.5">
              {projects.length > 0 ? (
                <select
                  value={selectedProjectId}
                  onChange={(e) => setSelectedProjectId(e.target.value)}
                  aria-label="Study subject"
                  className="w-full px-2.5 py-1.5 rounded-xl bg-[#0A0B10] border border-zinc-800 text-xs font-semibold text-zinc-100 focus:outline-none focus:border-cyan-500/60 cursor-pointer"
                >
                  {projects.map((p) => (
                    <option key={p.id} value={p.id} className="bg-[#11121B]">
                      {p.emoji} {p.name}
                    </option>
                  ))}
                </select>
              ) : (
                <Link
                  href="/school?tab=study"
                  onClick={() => setPopoverOpen(false)}
                  className="block w-full text-center px-2.5 py-1.5 rounded-xl bg-cyan-500/15 border border-cyan-500/35 text-xs font-semibold text-cyan-200 hover:bg-cyan-500/25 transition"
                >
                  + Create a Subject in Study Timer
                </Link>
              )}
            </div>

            {/* Mode tabs */}
            <div className="grid grid-cols-3 gap-1 p-0.5 rounded-xl bg-[#090A0F] border border-zinc-800/90 mb-2.5">
              <button
                type="button"
                onClick={() => setQuickMode('pomodoro')}
                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                  quickMode === 'pomodoro'
                    ? 'bg-rose-500/20 text-rose-200 border border-rose-500/35'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Coffee className="h-3 w-3" />
                <span>Pomo</span>
              </button>
              <button
                type="button"
                onClick={() => setQuickMode('stopwatch')}
                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                  quickMode === 'stopwatch'
                    ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-500/35'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Timer className="h-3 w-3" />
                <span>Stopwatch</span>
              </button>
              <button
                type="button"
                onClick={() => setQuickMode('timer')}
                className={`flex items-center justify-center gap-1 py-1.5 rounded-lg text-[11px] font-semibold transition cursor-pointer ${
                  quickMode === 'timer'
                    ? 'bg-indigo-500/20 text-indigo-200 border border-indigo-500/35'
                    : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Hourglass className="h-3 w-3" />
                <span>Timer</span>
              </button>
            </div>

            {/* Presets */}
            {quickMode === 'pomodoro' && (
              <div className="grid grid-cols-3 gap-1.5 mb-2.5">
                {POMODORO_PRESETS.map((preset) => {
                  const active =
                    pomoConfig.focusMins === preset.focusMins &&
                    pomoConfig.shortBreakMins === preset.shortBreakMins;
                  return (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() => {
                        const nextCfg: PomodoroConfig = {
                          ...pomoConfig,
                          focusMins: preset.focusMins,
                          shortBreakMins: preset.shortBreakMins,
                          longBreakMins: preset.longBreakMins,
                          roundsBeforeLongBreak: preset.roundsBeforeLongBreak,
                        };
                        setPomoConfig(nextCfg);
                        savePomodoroConfigLocal(nextCfg);
                      }}
                      className={`py-1.5 px-1 rounded-xl border text-center transition cursor-pointer ${
                        active
                          ? 'bg-rose-500/20 border-rose-400/60 text-white'
                          : 'bg-[#0A0B10] border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700'
                      }`}
                    >
                      <div className="text-[11px] font-bold font-mono">{preset.label}</div>
                      <div className="text-[9px] text-zinc-400">{preset.sublabel}</div>
                    </button>
                  );
                })}
              </div>
            )}

            {quickMode === 'timer' && (
              <div className="grid grid-cols-4 gap-1.5 mb-2.5">
                {TIMER_QUICK_PRESETS.map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setTimerMins(mins)}
                    className={`py-1.5 rounded-xl border text-[11px] font-bold font-mono transition cursor-pointer ${
                      timerMins === mins
                        ? 'bg-indigo-500/20 border-indigo-400/60 text-white'
                        : 'bg-[#0A0B10] border-zinc-800 text-zinc-400 hover:text-white'
                    }`}
                  >
                    {mins}m
                  </button>
                ))}
              </div>
            )}

            {/* Calendar toggle + Start */}
            <div className="flex items-center justify-between gap-2 mb-2.5">
              <button
                type="button"
                onClick={() => setSyncCal((v) => !v)}
                className={`inline-flex items-center gap-1.5 text-[11px] font-medium cursor-pointer transition ${
                  syncCal ? 'text-emerald-300' : 'text-zinc-500 hover:text-zinc-300'
                }`}
              >
                <CalendarCheck2 className="h-3.5 w-3.5" />
                <span>{syncCal ? 'Log to Google Calendar' : 'Local log only'}</span>
              </button>
              {customPos && (
                <button
                  type="button"
                  onClick={resetPosition}
                  className="inline-flex items-center gap-1 text-[10px] text-zinc-400 hover:text-white cursor-pointer"
                  title="Snap widget back to bottom-right"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset pos</span>
                </button>
              )}
            </div>

            <button
              type="button"
              disabled={projects.length === 0}
              onClick={handleQuickStart}
              className="w-full py-2 rounded-xl bg-gradient-to-r from-cyan-500 to-indigo-500 hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-45 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-lg shadow-cyan-950/50 transition cursor-pointer"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              <span>
                Start{' '}
                {quickMode === 'pomodoro'
                  ? `Pomodoro (${pomoConfig.focusMins}/${pomoConfig.shortBreakMins})`
                  : quickMode === 'timer'
                  ? `${timerMins}m Timer`
                  : 'Stopwatch'}
              </span>
            </button>
          </div>
        )}

        {/* Compact Idle Launcher Pill */}
        <div className="flex items-center gap-1 p-1 rounded-2xl bg-[#12131C]/95 border border-zinc-700/80 shadow-xl shadow-black/60 backdrop-blur-md">
          <button
            type="button"
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onDoubleClick={resetPosition}
            className="p-1.5 text-zinc-500 hover:text-zinc-300 cursor-grab active:cursor-grabbing"
            title="Drag anywhere on screen (double-click to snap back)"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setPopoverOpen((v) => !v)}
            className="flex items-center gap-1.5 pr-2 py-1 text-xs font-semibold text-zinc-200 hover:text-white transition cursor-pointer"
            title="Start a Study Timer or Pomodoro from any tab"
          >
            <Timer className="h-3.5 w-3.5 text-cyan-400" />
            <span>Study Timer</span>
            {popoverOpen ? (
              <ChevronDown className="h-3 w-3 text-zinc-400" />
            ) : (
              <ChevronUp className="h-3 w-3 text-zinc-400" />
            )}
          </button>
          <button
            type="button"
            onClick={handleFloatOnDesktop}
            className="p-1.5 rounded-xl text-zinc-400 hover:text-indigo-200 hover:bg-indigo-500/20 transition cursor-pointer"
            title="Float Study Timer outside Kevin-OS on your desktop (Always-On-Top)"
          >
            <PictureInPicture2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  // ---------------- ACTIVE SESSION STATE (Running / Paused / Overtime) ----------------
  const st = getStudyDraftDisplayState(draft, nowMs);

  return (
    <div ref={widgetRef} className={anchorClass} style={positionStyle}>
      {toast && (
        <div className="mb-2 max-w-[330px] px-3 py-1.5 rounded-xl bg-emerald-950/95 border border-emerald-500/40 text-emerald-200 text-[11px] font-medium shadow-xl backdrop-blur-md flex items-center justify-between gap-2">
          <span className="truncate">{toast}</span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-emerald-300/70 hover:text-white cursor-pointer"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      )}

      {minimized ? (
        <div
          className="relative overflow-hidden flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl bg-[#12121A]/95 text-white border shadow-2xl backdrop-blur-xl"
          style={{
            borderColor: `${st.accentColor}99`,
            boxShadow: `0 12px 32px -10px ${st.accentColor}66`,
          }}
        >
          <div
            className="absolute top-0 left-0 h-[2px] transition-all duration-300"
            style={{
              width: `${Math.round(st.progress * 100)}%`,
              backgroundColor: st.accentColor,
            }}
          />
          <button
            type="button"
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onDoubleClick={resetPosition}
            className="text-zinc-500 hover:text-zinc-300 cursor-grab active:cursor-grabbing"
            title="Drag anywhere (double-click to reset)"
          >
            <GripVertical className="h-3 w-3" />
          </button>
          <span
            className={`h-2 w-2 rounded-full shrink-0 ${st.isRunning ? 'animate-pulse' : 'opacity-45'}`}
            style={{ backgroundColor: st.accentColor }}
          />
          <span className="text-xs leading-none">{st.emoji}</span>
          <span
            className={`font-mono text-xs font-bold tabular-nums ${
              st.isTimerDone ? 'text-amber-300' : st.isPomoBreak ? 'text-emerald-200' : 'text-white'
            }`}
          >
            {st.displayClock}
          </span>
          <button
            type="button"
            onClick={handleTogglePause}
            className="p-1 rounded-lg bg-zinc-800/90 hover:bg-zinc-700 text-white transition cursor-pointer"
            title={st.isRunning ? 'Pause' : 'Resume'}
          >
            {st.isRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3 fill-current" />}
          </button>
          <button
            type="button"
            onClick={handleFloatOnDesktop}
            className="p-1 rounded-lg text-zinc-400 hover:text-indigo-200 hover:bg-indigo-500/20 transition cursor-pointer"
            title="Float on Desktop (Always-On-Top)"
          >
            <PictureInPicture2 className="h-3 w-3" />
          </button>
          <button
            type="button"
            onClick={toggleMinimized}
            className="p-1 rounded-lg text-zinc-400 hover:text-white hover:bg-zinc-800 transition cursor-pointer"
            title="Expand study timer controls"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
        </div>
      ) : (
        <div
          className="relative overflow-hidden rounded-2xl bg-[#11121B]/95 text-white border shadow-2xl backdrop-blur-xl px-2.5 py-2 flex items-center gap-2"
          style={{
            borderColor: `${st.accentColor}99`,
            boxShadow: `0 14px 36px -10px ${st.accentColor}66`,
          }}
        >
          {/* Top progress accent strip */}
          <div className="absolute top-0 left-0 right-0 h-[2.5px] bg-white/5">
            <div
              className="h-full transition-all duration-300"
              style={{
                width: `${Math.round(st.progress * 100)}%`,
                backgroundColor: st.accentColor,
              }}
            />
          </div>

          {/* Drag grip */}
          <button
            type="button"
            onPointerDown={handleDragPointerDown}
            onPointerMove={handleDragPointerMove}
            onPointerUp={handleDragPointerUp}
            onDoubleClick={resetPosition}
            className="p-0.5 text-zinc-500 hover:text-zinc-300 cursor-grab active:cursor-grabbing shrink-0"
            title="Drag anywhere on screen (double-click to snap back)"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </button>

          {/* Status dot + emoji */}
          <span
            className={`h-2.5 w-2.5 rounded-full shrink-0 ${st.isRunning ? 'animate-pulse' : 'opacity-45'}`}
            style={{ backgroundColor: st.accentColor }}
          />
          <span className="text-sm leading-none shrink-0">{st.emoji}</span>

          {/* Clock + Subject + Sublabel */}
          <div className="text-left leading-tight min-w-0 mr-1">
            <div className="text-xs font-bold tracking-tight flex items-center gap-1.5">
              <span className="max-w-[115px] truncate">{st.label}</span>
              <span
                className={`font-mono text-[13px] font-extrabold tabular-nums ${
                  st.isTimerDone
                    ? 'text-amber-300'
                    : st.isPomoBreak
                    ? 'text-emerald-200'
                    : 'text-cyan-200'
                }`}
              >
                {st.displayClock}
              </span>
            </div>
            <div className="text-[10px] text-zinc-400 flex items-center gap-1.5">
              <span className={st.isTimerDone ? 'text-amber-300 font-semibold' : ''}>
                {st.sublabel}
              </span>
            </div>
          </div>

          {/* Inline Controls */}
          <div className="flex items-center gap-1 pl-1.5 border-l border-zinc-800/90 shrink-0">
            <button
              type="button"
              onClick={handleTogglePause}
              className="h-7 w-7 rounded-xl flex items-center justify-center font-bold transition cursor-pointer"
              style={{
                backgroundColor: st.isRunning ? 'rgba(255,255,255,0.1)' : st.accentColor,
                color: st.isRunning ? '#ffffff' : '#05070b',
              }}
              title={st.isRunning ? 'Pause timer' : 'Resume timer'}
            >
              {st.isRunning ? (
                <Pause className="h-3.5 w-3.5" />
              ) : (
                <Play className="h-3.5 w-3.5 fill-current" />
              )}
            </button>

            {st.isPomo && (
              <button
                type="button"
                onClick={handleAdvancePomodoro}
                className={`h-7 px-2 rounded-xl border text-[10px] font-bold flex items-center gap-1 transition cursor-pointer ${
                  st.isTimerDone
                    ? 'bg-amber-500/20 border-amber-400/60 text-amber-200 hover:bg-amber-500/30'
                    : 'bg-zinc-900 border-zinc-700/80 text-zinc-200 hover:bg-zinc-800'
                }`}
                title={st.isPomoBreak ? 'Start next Pomodoro focus round' : 'Start break now'}
              >
                <SkipForward className="h-3 w-3" />
                <span className="hidden sm:inline">{st.isPomoBreak ? 'Focus' : 'Break'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={logging}
              onClick={handleFinishAndLog}
              className="h-7 px-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-[10px] font-bold flex items-center gap-1 transition cursor-pointer disabled:opacity-50"
              title="Finish & save session to Kevin-OS + Google Calendar"
            >
              {logging ? (
                <Loader2 className="h-3 w-3 animate-spin" />
              ) : (
                <Check className="h-3 w-3" />
              )}
              <span className="hidden sm:inline">Log</span>
            </button>

            <button
              type="button"
              onClick={handleFloatOnDesktop}
              className="h-7 w-7 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/35 text-indigo-200 flex items-center justify-center transition cursor-pointer"
              title="Float outside Kevin-OS on your desktop (Always-On-Top)"
            >
              <PictureInPicture2 className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={toggleMinimized}
              className="h-7 w-7 rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800/80 flex items-center justify-center transition cursor-pointer"
              title="Collapse to compact mini-chip"
            >
              <Minimize2 className="h-3.5 w-3.5" />
            </button>

            <Link
              href="/school?tab=study"
              className="h-7 w-7 rounded-xl text-zinc-400 hover:text-white hover:bg-zinc-800/80 flex items-center justify-center transition"
              title="Open full Study Timer dashboard"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ActiveStudyPill() {
  return (
    <Suspense fallback={null}>
      <ActiveStudyPillInner />
    </Suspense>
  );
}
