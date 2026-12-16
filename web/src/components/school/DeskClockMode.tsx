'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Coffee,
  Hourglass,
  Loader2,
  Moon,
  Pause,
  Play,
  SkipForward,
  Sun,
  Timer,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  ACTIVE_STUDY_EVENT,
  advanceStudyDraftPomodoro,
  computeDraftPausedSeconds,
  createStudyDraft,
  finishAndLogStudyDraft,
  formatTotalDuration,
  getStudyDraftDisplayState,
  loadActiveStudyDraftLocal,
  loadPomodoroConfigLocal,
  pauseStudyDraft,
  pullActiveStudyDraftRemote,
  resumeStudyDraft,
  saveActiveStudyDraftLocal,
  StudyProjectLite,
} from '@/lib/study-timer-client';
import { ScreenWakeLockController, WakeLockMode } from '@/lib/screen-wake-lock';
import { playRestCompleteChime, playSetCompleteTick, unlockWorkoutAudio } from '@/lib/workout-audio';
import { ActiveStudyDraft } from '@/types/study';

interface DeskClockModeProps {
  open: boolean;
  onClose: () => void;
  projects: StudyProjectLite[];
  selectedProjectId: string;
  onSelectProjectId?: (id: string) => void;
  todayLoggedSeconds?: number;
}

/**
 * StandBy-style OLED Always-On Desk Study Timer (built for horizontal iPhone on a desk stand!).
 * - Pure #000000 OLED black with subtle 60s pixel shift for burn-in protection
 * - iOS 16.4+ Screen Wake Lock API + silent video keep-awake fallback so screen never turns off
 * - Live PC <-> iPhone cross-device sync via Supabase every 3.5s
 * - Dim / Night Mode (tap anywhere to briefly wake controls)
 */
export default function DeskClockMode({
  open,
  onClose,
  projects,
  selectedProjectId,
  onSelectProjectId,
  todayLoggedSeconds = 0,
}: DeskClockModeProps) {
  const [draft, setDraft] = useState<ActiveStudyDraft | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [wakeMode, setWakeMode] = useState<WakeLockMode>('inactive');
  const [dimMode, setDimMode] = useState(false);
  const [controlsAwake, setControlsAwake] = useState(true);
  const [pixelShift, setPixelShift] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [logging, setLogging] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number>(0);

  const wakeCtrlRef = useRef<ScreenWakeLockController | null>(null);
  const dimControlsTimeoutRef = useRef<number | null>(null);
  const autoAdvanceLockRef = useRef<string>('');

  const showToast = useCallback((msg: string) => {
    setToast(msg);
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 4000);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Keep local state in sync with localStorage + cross-device Supabase poll every 3.5s
  useEffect(() => {
    if (!open) return;

    const syncLocal = () => setDraft(loadActiveStudyDraftLocal());
    syncLocal();

    const doRemotePull = async () => {
      const res = await pullActiveStudyDraftRemote();
      if (res.ok) {
        setLastSyncedAt(res.syncedAtMs);
        setDraft(res.draft);
      }
    };
    void doRemotePull();

    window.addEventListener(ACTIVE_STUDY_EVENT, syncLocal);
    window.addEventListener('storage', syncLocal);
    const pollId = window.setInterval(() => {
      void doRemotePull();
    }, 3500);

    return () => {
      window.removeEventListener(ACTIVE_STUDY_EVENT, syncLocal);
      window.removeEventListener('storage', syncLocal);
      window.clearInterval(pollId);
    };
  }, [open]);

  // Acquire hardware Screen Wake Lock (plus iOS fallback) while Desk Mode is open
  useEffect(() => {
    if (!open) return;

    const ctrl = new ScreenWakeLockController((m) => setWakeMode(m));
    wakeCtrlRef.current = ctrl;
    void ctrl.acquire();

    // Prevent background body scroll while Desk Mode is fullscreen
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    // Subtle OLED burn-in pixel shift every 60s (±2px)
    const shifts = [
      { x: 0, y: 0 },
      { x: 2, y: 0 },
      { x: 2, y: 2 },
      { x: 0, y: 2 },
      { x: -2, y: 1 },
      { x: -2, y: -1 },
      { x: 1, y: -2 },
    ];
    let shiftIdx = 0;
    const shiftId = window.setInterval(() => {
      shiftIdx = (shiftIdx + 1) % shifts.length;
      setPixelShift(shifts[shiftIdx]);
    }, 60_000);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.clearInterval(shiftId);
      void ctrl.release();
      wakeCtrlRef.current = null;
    };
  }, [open]);

  // 250ms smooth tick + Pomodoro auto-advance & chimes inside Desk Mode
  useEffect(() => {
    if (!open) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNowMs(t);
      const latest = loadActiveStudyDraftLocal();
      if (!latest) return;
      if (
        (latest.mode === 'timer' || latest.mode === 'pomodoro') &&
        latest.runningSinceMs &&
        latest.targetSeconds > 0
      ) {
        const st = getStudyDraftDisplayState(latest, t);
        if (st.phaseElapsed >= latest.targetSeconds && !latest.chimePlayed) {
          if (latest.chimeEnabled) playRestCompleteChime();

          if (latest.mode === 'pomodoro' && latest.pomo) {
            const phaseKey = `${latest.firstStartedAtIso}|${latest.pomo.phase}|${latest.pomo.completedRounds}|${latest.pomo.currentRound}`;
            const shouldAuto =
              (latest.pomo.phase === 'focus' && latest.pomo.config.autoStartBreaks) ||
              (latest.pomo.phase !== 'focus' && latest.pomo.config.autoStartFocus);

            if (shouldAuto && autoAdvanceLockRef.current !== phaseKey) {
              autoAdvanceLockRef.current = phaseKey;
              const proj = projects.find((p) => p.id === latest.projectId);
              void advanceStudyDraftPomodoro(latest, {
                autoStartNext: true,
                calendarName: proj?.calendar_name || 'School',
                nowMs: t,
              }).then((r) => {
                setDraft(r.nextDraft);
                if (r.toastMessage) showToast(r.toastMessage);
              });
              return;
            }
          }

          const updated: ActiveStudyDraft = { ...latest, chimePlayed: true };
          saveActiveStudyDraftLocal(updated);
          setDraft(updated);
        }
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [open, projects, showToast]);

  // Auto-fade chrome in Dim Mode after 4s of inactivity (tap anywhere to wake)
  const bumpControlsAwake = useCallback(() => {
    setControlsAwake(true);
    if (dimControlsTimeoutRef.current !== null) {
      window.clearTimeout(dimControlsTimeoutRef.current);
    }
    if (dimMode) {
      dimControlsTimeoutRef.current = window.setTimeout(() => {
        setControlsAwake(false);
      }, 4000);
    }
  }, [dimMode]);

  useEffect(() => {
    if (!open) return;
    if (dimMode) {
      bumpControlsAwake();
    } else {
      setControlsAwake(true);
      if (dimControlsTimeoutRef.current !== null) {
        window.clearTimeout(dimControlsTimeoutRef.current);
      }
    }
    return () => {
      if (dimControlsTimeoutRef.current !== null) {
        window.clearTimeout(dimControlsTimeoutRef.current);
      }
    };
  }, [open, dimMode, bumpControlsAwake]);

  // Escape key closes Desk Mode on desktop
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  const activeProject =
    projects.find((p) => p.id === (draft?.projectId || selectedProjectId)) || projects[0] || null;
  const st = draft ? getStudyDraftDisplayState(draft, nowMs) : null;
  const pausedSecs = draft ? computeDraftPausedSeconds(draft, nowMs) : 0;
  const liveTodaySecs = todayLoggedSeconds + (st?.totalFocusSeconds || 0);
  const accent = st?.accentColor || activeProject?.color || '#06b6d4';

  const handleTogglePause = () => {
    const latest = loadActiveStudyDraftLocal() || draft;
    if (!latest) return;
    unlockWorkoutAudio();
    if (latest.runningSinceMs) {
      setDraft(pauseStudyDraft(latest));
    } else {
      playSetCompleteTick();
      setDraft(resumeStudyDraft(latest));
    }
    // Re-ensure Wake Lock on user gesture (helps iOS Safari!)
    void wakeCtrlRef.current?.acquire();
  };

  const handleAdvancePomo = async () => {
    const latest = loadActiveStudyDraftLocal() || draft;
    if (!latest || latest.mode !== 'pomodoro') return;
    unlockWorkoutAudio();
    playSetCompleteTick();
    const cur = getStudyDraftDisplayState(latest, Date.now());
    const proj = projects.find((p) => p.id === latest.projectId);
    const res = await advanceStudyDraftPomodoro(latest, {
      autoStartNext: true,
      skipCurrent: !cur.isTimerDone && cur.phaseElapsed < 30,
      calendarName: proj?.calendar_name || 'School',
    });
    setDraft(res.nextDraft);
    if (res.toastMessage) showToast(res.toastMessage);
    void wakeCtrlRef.current?.acquire();
  };

  const handleFinishAndLog = async () => {
    const latest = loadActiveStudyDraftLocal() || draft;
    if (!latest || logging) return;
    setLogging(true);
    const proj = projects.find((p) => p.id === latest.projectId);
    const res = await finishAndLogStudyDraft(latest, {
      calendarName: proj?.calendar_name || 'School',
    });
    setLogging(false);
    if (res.ok) setDraft(null);
    showToast(res.message);
  };

  const handleQuickStart = (
    mode: 'pomodoro' | 'stopwatch' | 'timer',
    opts?: { focusMins?: number; shortBreakMins?: number; targetMins?: number }
  ) => {
    if (!activeProject) {
      showToast('Create a study subject first.');
      return;
    }
    unlockWorkoutAudio();
    playSetCompleteTick();
    autoAdvanceLockRef.current = '';
    const baseCfg = loadPomodoroConfigLocal();
    const created = createStudyDraft({
      project: activeProject,
      mode,
      targetMins: opts?.targetMins || 45,
      pomoConfig:
        opts?.focusMins && opts?.shortBreakMins
          ? {
              ...baseCfg,
              focusMins: opts.focusMins,
              shortBreakMins: opts.shortBreakMins,
            }
          : baseCfg,
      syncToCalendar: true,
      chimeEnabled: true,
    });
    setDraft(created);
    void wakeCtrlRef.current?.acquire();
  };

  const handleToggleChime = () => {
    const latest = loadActiveStudyDraftLocal() || draft;
    if (!latest) return;
    const next: ActiveStudyDraft = { ...latest, chimeEnabled: !latest.chimeEnabled };
    saveActiveStudyDraftLocal(next);
    setDraft(next);
  };

  const chromeOpacityClass = dimMode && !controlsAwake ? 'opacity-15 pointer-events-none' : 'opacity-100';

  return (
    <div
      onClick={bumpControlsAwake}
      className="fixed inset-0 z-[110] bg-black text-white select-none flex flex-col justify-between overflow-hidden pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.85rem,env(safe-area-inset-bottom))]"
    >
      {/* Top Progress Hairline */}
      <div className="fixed top-0 left-0 right-0 h-[3px] bg-white/8 z-10">
        <div
          className="h-full transition-all duration-300"
          style={{
            width: `${Math.round((st?.progress || 0) * 100)}%`,
            backgroundColor: accent,
            opacity: dimMode ? 0.5 : 1,
          }}
        />
      </div>

      {/* Top Bar: Subject + Sync Status + Awake Pill + Dim + Exit */}
      <div
        className={`flex items-center justify-between gap-2 transition-opacity duration-500 ${chromeOpacityClass}`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`h-2.5 w-2.5 rounded-full shrink-0 ${st?.isRunning ? 'animate-pulse' : 'opacity-50'}`}
            style={{ backgroundColor: accent }}
          />
          {draft ? (
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-base sm:text-lg leading-none">{st?.emoji}</span>
              <span className="text-sm sm:text-base font-bold tracking-tight text-white truncate max-w-[180px] sm:max-w-[300px]">
                {st?.label}
              </span>
              {st?.isPomo && (
                <div className="hidden xs:flex items-center gap-1 ml-1">
                  {Array.from({ length: st.pomoTotalRounds }).map((_, i) => (
                    <span
                      key={i}
                      className="h-2 w-2 rounded-full border transition"
                      style={{
                        backgroundColor:
                          i < st.pomoCompletedInCycle
                            ? accent
                            : !st.isPomoBreak && i === st.pomoRound - 1
                            ? `${accent}55`
                            : 'transparent',
                        borderColor:
                          i < st.pomoCompletedInCycle || (!st.isPomoBreak && i === st.pomoRound - 1)
                            ? accent
                            : 'rgba(255,255,255,0.25)',
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : (
            <select
              value={activeProject?.id || ''}
              onChange={(e) => onSelectProjectId?.(e.target.value)}
              onClick={(e) => e.stopPropagation()}
              aria-label="Study subject"
              className="bg-zinc-950 border border-zinc-800 rounded-xl px-2.5 py-1 text-xs sm:text-sm font-semibold text-white focus:outline-none focus:border-cyan-500/50 cursor-pointer"
            >
              {projects.map((p) => (
                <option key={p.id} value={p.id} className="bg-zinc-950">
                  {p.emoji} {p.name}
                </option>
              ))}
            </select>
          )}
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          {/* Cross-device live sync pill */}
          <span
            className="hidden sm:inline-flex items-center gap-1 px-2 py-1 rounded-full bg-zinc-950 border border-zinc-800/90 text-[10px] font-medium text-zinc-400"
            title={
              lastSyncedAt
                ? `PC ↔ iPhone live sync active (${new Date(lastSyncedAt).toLocaleTimeString()})`
                : 'Connecting live cross-device sync...'
            }
          >
            <Cloud className={`h-3 w-3 ${lastSyncedAt ? 'text-cyan-400' : 'text-zinc-600'}`} />
            <span>Live Sync</span>
          </span>

          {/* Wake Lock status pill (tap to re-acquire if ever released) */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              void wakeCtrlRef.current?.acquire();
            }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[10px] font-semibold transition cursor-pointer ${
              wakeMode === 'native'
                ? 'bg-emerald-500/10 border-emerald-500/35 text-emerald-300'
                : wakeMode === 'video-fallback'
                ? 'bg-cyan-500/10 border-cyan-500/35 text-cyan-300'
                : 'bg-amber-500/10 border-amber-500/35 text-amber-300'
            }`}
            title={
              wakeMode === 'native'
                ? 'iOS Screen Wake Lock active — screen stays awake'
                : wakeMode === 'video-fallback'
                ? 'Keep-awake fallback active — screen stays awake'
                : 'Tap to keep screen awake'
            }
          >
            <Sun className="h-3 w-3" />
            <span>{wakeMode === 'inactive' ? 'Tap Awake' : 'Awake'}</span>
          </button>

          {draft && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleToggleChime();
              }}
              className="p-1.5 rounded-xl bg-zinc-950 border border-zinc-800 text-zinc-400 hover:text-white transition cursor-pointer"
              title={draft.chimeEnabled ? 'Chime ON' : 'Chime OFF'}
            >
              {draft.chimeEnabled ? <Volume2 className="h-3.5 w-3.5 text-cyan-300" /> : <VolumeX className="h-3.5 w-3.5" />}
            </button>
          )}

          {/* Dim / Night Mode Toggle */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setDimMode((v) => !v);
            }}
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-xl border text-[11px] font-semibold transition cursor-pointer ${
              dimMode
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:text-white'
            }`}
            title="Toggle OLED Night / Dim Mode"
          >
            <Moon className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{dimMode ? 'Dimmed' : 'Dim'}</span>
          </button>

          {/* Exit Desk Mode */}
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onClose();
            }}
            className="p-1.5 sm:px-2.5 sm:py-1 rounded-xl bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-zinc-300 hover:text-white flex items-center gap-1 text-xs font-semibold transition cursor-pointer"
            title="Exit Desk Mode"
          >
            <X className="h-4 w-4" />
            <span className="hidden sm:inline">Exit</span>
          </button>
        </div>
      </div>

      {/* Center Giant StandBy OLED Clock (with subtle 60s anti-burn-in pixel shift) */}
      <div
        className="flex-1 flex flex-col items-center justify-center text-center my-1 transition-transform duration-1000"
        style={{
          transform: `translate(${pixelShift.x}px, ${pixelShift.y}px)`,
          opacity: dimMode ? 0.52 : 1,
        }}
      >
        {toast && (
          <div className="mb-2 px-3 py-1 rounded-full bg-emerald-950/90 border border-emerald-500/40 text-emerald-200 text-xs font-medium">
            {toast}
          </div>
        )}

        <div
          className="font-mono tabular-nums font-black leading-none tracking-tight"
          style={{
            fontSize: 'clamp(4.25rem, 21vw, 13.5rem)',
            color: !draft
              ? '#e4e4e7'
              : st?.isTimerDone
              ? '#fbbf24'
              : st?.isPomoBreak
              ? '#34d399'
              : dimMode
              ? '#f4f4f5'
              : '#ffffff',
            textShadow:
              st?.isRunning && !dimMode ? `0 0 42px ${accent}44` : undefined,
          }}
        >
          {st
            ? st.displayClock
            : `${String(loadPomodoroConfigLocal().focusMins).padStart(2, '0')}:00`}
        </div>

        <div className="mt-2 sm:mt-3 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs sm:text-sm font-semibold tracking-wide">
          {draft && st ? (
            <>
              <span style={{ color: st.isTimerDone ? '#fbbf24' : accent }}>
                {st.sublabel}
              </span>
              <span className="text-zinc-600">·</span>
              <span className="text-zinc-400 font-mono">
                Today {formatTotalDuration(liveTodaySecs)}
              </span>
              {pausedSecs >= 10 && (
                <>
                  <span className="text-zinc-600">·</span>
                  <span className="text-zinc-500 font-mono text-xs">
                    ⏸ {formatTotalDuration(pausedSecs, true)} paused excluded
                  </span>
                </>
              )}
            </>
          ) : (
            <span className="text-zinc-400">
              Ready · Today {formatTotalDuration(liveTodaySecs)} · Start here or on your PC
            </span>
          )}
        </div>
      </div>

      {/* Bottom Touch-Friendly Control Dock */}
      <div
        onClick={(e) => e.stopPropagation()}
        className={`flex flex-wrap items-center justify-center gap-2.5 sm:gap-3 transition-opacity duration-500 ${chromeOpacityClass}`}
      >
        {!draft ? (
          <>
            <button
              type="button"
              onClick={() => handleQuickStart('pomodoro', { focusMins: 25, shortBreakMins: 5 })}
              className="flex items-center gap-2 px-5 py-2.5 rounded-2xl text-xs sm:text-sm font-bold text-black transition active:scale-95 cursor-pointer"
              style={{ backgroundColor: accent }}
            >
              <Coffee className="h-4 w-4" />
              <span>25/5 Pomo</span>
            </button>
            <button
              type="button"
              onClick={() => handleQuickStart('pomodoro', { focusMins: 50, shortBreakMins: 10 })}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-xs sm:text-sm font-bold text-white transition active:scale-95 cursor-pointer"
            >
              <Coffee className="h-4 w-4 text-rose-400" />
              <span>50/10 Deep</span>
            </button>
            <button
              type="button"
              onClick={() => handleQuickStart('stopwatch')}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-xs sm:text-sm font-bold text-white transition active:scale-95 cursor-pointer"
            >
              <Timer className="h-4 w-4 text-cyan-400" />
              <span>Stopwatch</span>
            </button>
            <button
              type="button"
              onClick={() => handleQuickStart('timer', { targetMins: 45 })}
              className="flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-zinc-950 hover:bg-zinc-900 border border-zinc-800 text-xs sm:text-sm font-bold text-white transition active:scale-95 cursor-pointer"
            >
              <Hourglass className="h-4 w-4 text-indigo-400" />
              <span>45m Timer</span>
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={handleTogglePause}
              className="flex items-center gap-2 px-6 py-2.5 rounded-2xl text-xs sm:text-sm font-bold transition active:scale-95 cursor-pointer"
              style={{
                backgroundColor: st?.isRunning ? '#18181b' : accent,
                color: st?.isRunning ? '#ffffff' : '#05070b',
                border: st?.isRunning ? '1px solid #3f3f46' : '1px solid transparent',
              }}
            >
              {st?.isRunning ? (
                <>
                  <Pause className="h-4 w-4" />
                  <span>Pause</span>
                </>
              ) : (
                <>
                  <Play className="h-4 w-4 fill-current" />
                  <span>Resume</span>
                </>
              )}
            </button>

            {st?.isPomo && (
              <button
                type="button"
                onClick={handleAdvancePomo}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-2xl border text-xs sm:text-sm font-bold transition active:scale-95 cursor-pointer ${
                  st.isTimerDone
                    ? 'bg-amber-500/20 border-amber-400/60 text-amber-200 animate-pulse'
                    : 'bg-zinc-950 hover:bg-zinc-900 border-zinc-800 text-zinc-200'
                }`}
              >
                <SkipForward className="h-4 w-4" />
                <span>{st.isPomoBreak ? 'Next Focus' : 'Take Break'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={logging}
              onClick={handleFinishAndLog}
              className="flex items-center gap-2 px-5 py-2.5 rounded-2xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-500/45 text-emerald-200 text-xs sm:text-sm font-bold transition active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              {logging ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              <span>{logging ? 'Logging...' : 'Finish & Log'}</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}
