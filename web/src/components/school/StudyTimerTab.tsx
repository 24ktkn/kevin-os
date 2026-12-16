'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  BarChart3,
  Calendar,
  CalendarCheck2,
  CalendarPlus,
  Check,
  CheckCircle2,
  Clock,
  Coffee,
  Flame,
  Hourglass,
  Pause,
  Pencil,
  PictureInPicture2,
  Play,
  Plus,
  RotateCcw,
  SkipForward,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Square,
  Timer,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import {
  ACTIVE_STUDY_EVENT,
  STUDY_SESSION_LOGGED_EVENT,
  applyRemoteActiveStudyState,
  computeDraftElapsedSeconds,
  computeDraftPausedSeconds,
  computeDraftTotalFocusSeconds,
  formatShortDateEt,
  formatShortTimeEt,
  formatTimerClock,
  formatTotalDuration,
  loadActiveStudyDraftLocal,
  loadPomodoroConfigLocal,
  pullActiveStudyDraftRemote,
  saveActiveStudyDraftLocal,
  savePomodoroConfigLocal,
  saveStudyProjectsCacheLocal,
} from '@/lib/study-timer-client';
import { openFloatingDesktopTimer, setFloatingPipProjects } from '@/lib/floating-timer-pip';
import DeskClockMode from '@/components/school/DeskClockMode';
import { getTodayDateStr } from '@/lib/date-utils';
import { playRestCompleteChime, playSetCompleteTick, unlockWorkoutAudio } from '@/lib/workout-audio';
import {
  ActiveStudyDraft,
  DEFAULT_POMODORO_CONFIG,
  POMODORO_PRESETS,
  PomodoroConfig,
  PomodoroPhase,
  STUDY_COLOR_PALETTE,
  STUDY_EMOJI_OPTIONS,
  StudyCalendarName,
  StudyGoalPeriod,
  StudyProjectWithStats,
  StudyTimerSession,
} from '@/types/study';

interface SummaryStats {
  todayStr: string;
  mondayStr: string;
  todaySeconds: number;
  weekSeconds: number;
  allTimeSeconds: number;
  totalSessions: number;
  streakDays: number;
}

interface Daily14Entry {
  date: string;
  totalSeconds: number;
  byProject: Record<string, number>;
}

const TIMER_PRESETS_MINS = [15, 25, 45, 50, 60, 90];
const CALENDAR_OPTIONS: StudyCalendarName[] = ['School', 'Kevin Nguyen', 'Volunteering', 'Family'];

function getCurrentTimeHHMM(): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date());
    const h = parts.find((p) => p.type === 'hour')?.value || '12';
    const m = parts.find((p) => p.type === 'minute')?.value || '00';
    return `${h === '24' ? '00' : h}:${m}`;
  } catch {
    return '12:00';
  }
}

function buildEasternIso(dateStr: string, hhmm: string): Date {
  // Construct local wall-clock instant accurately for America/New_York across EST/EDT
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = hhmm.split(':').map(Number);
  const approxUtc = new Date(Date.UTC(y, (m || 1) - 1, d || 1, hh || 0, mm || 0, 0));
  const tzParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(approxUtc);
  const get = (t: string) => parseInt(tzParts.find((p) => p.type === t)?.value || '0', 10);
  const etAsUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), 0);
  const offsetMs = approxUtc.getTime() - etAsUtc;
  return new Date(approxUtc.getTime() + offsetMs);
}

export default function StudyTimerTab() {
  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<StudyProjectWithStats[]>([]);
  const [sessions, setSessions] = useState<StudyTimerSession[]>([]);
  const [calendarConfigured, setCalendarConfigured] = useState(true);
  const [summary, setSummary] = useState<SummaryStats>({
    todayStr: getTodayDateStr(),
    mondayStr: getTodayDateStr(),
    todaySeconds: 0,
    weekSeconds: 0,
    allTimeSeconds: 0,
    totalSessions: 0,
    streakDays: 0,
  });
  const [daily14, setDaily14] = useState<Daily14Entry[]>([]);

  // Active timer preferences (when idle) & persistent draft (when active/paused)
  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [idleMode, setIdleMode] = useState<'stopwatch' | 'timer' | 'pomodoro'>('stopwatch');
  const [timerPresetMins, setTimerPresetMins] = useState<number>(25);
  const [customMinsInput, setCustomMinsInput] = useState<string>('25');
  const [pomoConfig, setPomoConfig] = useState<PomodoroConfig>(() => ({ ...DEFAULT_POMODORO_CONFIG }));
  const [pomoSettingsOpen, setPomoSettingsOpen] = useState(false);
  const [notes, setNotes] = useState<string>('');
  const [syncToCalendar, setSyncToCalendar] = useState<boolean>(true);
  const [chimeEnabled, setChimeEnabled] = useState<boolean>(true);

  const [draft, setDraft] = useState<ActiveStudyDraft | null>(null);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [savingSession, setSavingSession] = useState(false);
  const autoAdvanceLockRef = useRef<string>('');

  // Toast feedback
  const [toast, setToast] = useState<{ tone: 'success' | 'warn' | 'error'; text: string } | null>(null);

  // Filters & view state
  const [showArchived, setShowArchived] = useState(false);
  const [breakdownScope, setBreakdownScope] = useState<'today' | 'week' | 'all'>('week');
  const [historyProjectFilter, setHistoryProjectFilter] = useState<string>('all');
  const [syncingSessionId, setSyncingSessionId] = useState<string | null>(null);
  const [deletingSessionId, setDeletingSessionId] = useState<string | null>(null);
  const [deskModeOpen, setDeskModeOpen] = useState(false);

  // Create / Edit Project Modal
  const [projectModalOpen, setProjectModalOpen] = useState(false);
  const [editingProject, setEditingProject] = useState<StudyProjectWithStats | null>(null);
  const [projName, setProjName] = useState('');
  const [projEmoji, setProjEmoji] = useState('📚');
  const [projColor, setProjColor] = useState(STUDY_COLOR_PALETTE[1].hex);
  const [projTargetHours, setProjTargetHours] = useState('');
  const [projGoalPeriod, setProjGoalPeriod] = useState<StudyGoalPeriod>('weekly');
  const [projCalendar, setProjCalendar] = useState<StudyCalendarName>('School');
  const [savingProject, setSavingProject] = useState(false);

  // Manual Retroactive Time Modal
  const [manualModalOpen, setManualModalOpen] = useState(false);
  const [manualProjectId, setManualProjectId] = useState('');
  const [manualDate, setManualDate] = useState(() => getTodayDateStr());
  const [manualAnchor, setManualAnchor] = useState<'end' | 'start'>('end');
  const [manualTime, setManualTime] = useState(() => getCurrentTimeHHMM());
  const [manualHours, setManualHours] = useState('0');
  const [manualMinutes, setManualMinutes] = useState('45');
  const [manualNotes, setManualNotes] = useState('');
  const [manualSyncCal, setManualSyncCal] = useState(true);
  const [savingManual, setSavingManual] = useState(false);

  const showToast = useCallback((tone: 'success' | 'warn' | 'error', text: string) => {
    setToast({ tone, text });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 6000);
    return () => window.clearTimeout(id);
  }, [toast]);

  const applyServerPayload = useCallback(
    (data: {
      projects?: StudyProjectWithStats[];
      sessions?: StudyTimerSession[];
      summary?: SummaryStats;
      daily14?: Daily14Entry[];
      calendarConfigured?: boolean;
      activeDraft?: ActiveStudyDraft | null;
      activeDraftUpdatedAtMs?: number;
    }) => {
      if (typeof data.calendarConfigured === 'boolean') {
        setCalendarConfigured(data.calendarConfigured);
      }
      if (typeof data.activeDraftUpdatedAtMs === 'number') {
        const applied = applyRemoteActiveStudyState(
          data.activeDraft ?? null,
          data.activeDraftUpdatedAtMs
        );
        if (applied.changed) {
          setDraft(applied.draft);
          if (applied.draft?.projectId) setSelectedProjectId(applied.draft.projectId);
        }
      }
      if (Array.isArray(data.projects)) {
        setProjects(data.projects);
        saveStudyProjectsCacheLocal(data.projects);
        setFloatingPipProjects(data.projects);
        setSelectedProjectId((prev) => {
          if (prev && data.projects!.some((p) => p.id === prev && !p.is_archived)) return prev;
          const firstActive = data.projects!.find((p) => !p.is_archived) || data.projects![0];
          return firstActive?.id || '';
        });
      }
      if (Array.isArray(data.sessions)) setSessions(data.sessions);
      if (data.summary) setSummary(data.summary);
      if (Array.isArray(data.daily14)) setDaily14(data.daily14);
    },
    []
  );

  const loadData = useCallback(async () => {
    try {
      const res = await fetch('/api/school/study-timer', { cache: 'no-store' });
      const data = await res.json();
      if (data.success) {
        applyServerPayload(data);
      } else {
        showToast('error', data.error || 'Could not load study timer data.');
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Network error loading study timer.');
    } finally {
      setLoading(false);
    }
  }, [applyServerPayload, showToast]);

  // Initial server load + restore localStorage running draft & saved Pomodoro config + ?desk=1 support
  useEffect(() => {
    void loadData();
    try {
      const qs = new URLSearchParams(window.location.search);
      if (qs.get('desk') === '1') setDeskModeOpen(true);
    } catch {
      // ignore
    }
    setPomoConfig(loadPomodoroConfigLocal());
    const existing = loadActiveStudyDraftLocal();
    if (existing) {
      setDraft(existing);
      setSelectedProjectId(existing.projectId);
      setIdleMode(existing.mode);
      if (existing.mode === 'timer' && existing.targetSeconds > 0) {
        const mins = Math.max(1, Math.round(existing.targetSeconds / 60));
        setTimerPresetMins(mins);
        setCustomMinsInput(String(mins));
      }
      if (existing.mode === 'pomodoro' && existing.pomo?.config) {
        setPomoConfig(existing.pomo.config);
      }
      setNotes(existing.notes || '');
      setSyncToCalendar(existing.syncToCalendar !== false);
      setChimeEnabled(existing.chimeEnabled !== false);
    }

    const onExternalSync = () => {
      setDraft(loadActiveStudyDraftLocal());
    };
    const onExternalSessionLogged = (ev: Event) => {
      const detail = (ev as CustomEvent)?.detail;
      if (detail && typeof detail === 'object') {
        applyServerPayload(detail);
      } else {
        void loadData();
      }
      setDraft(loadActiveStudyDraftLocal());
    };
    window.addEventListener(ACTIVE_STUDY_EVENT, onExternalSync);
    window.addEventListener('storage', onExternalSync);
    window.addEventListener(STUDY_SESSION_LOGGED_EVENT, onExternalSessionLogged);
    // Live PC <-> iPhone cross-device active timer poll every 5s while tab is visible
    const remotePollId = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      void pullActiveStudyDraftRemote().then((res) => {
        if (res.changed) {
          setDraft(res.draft);
          if (!res.draft) {
            void loadData();
          }
        }
      });
    }, 5000);
    return () => {
      window.removeEventListener(ACTIVE_STUDY_EVENT, onExternalSync);
      window.removeEventListener('storage', onExternalSync);
      window.removeEventListener(STUDY_SESSION_LOGGED_EVENT, onExternalSessionLogged);
      window.clearInterval(remotePollId);
    };
  }, [loadData, applyServerPayload]);

  const updatePomoConfig = useCallback((patch: Partial<PomodoroConfig>) => {
    setPomoConfig((prev) => {
      const next: PomodoroConfig = { ...prev, ...patch };
      savePomodoroConfigLocal(next);
      return next;
    });
  }, []);

  const projectById = useMemo(() => {
    const map = new Map<string, StudyProjectWithStats>();
    for (const p of projects) map.set(p.id, p);
    return map;
  }, [projects]);

  /**
   * Transitions a Pomodoro draft cleanly between focus -> short/long break -> next focus.
   * Excludes breaks from focus totals and supports optional auto-logging of each completed round.
   */
  const advancePomodoroPhase = useCallback(
    async (fromDraft: ActiveStudyDraft, autoStartNext: boolean, now = Date.now(), skipCurrent = false) => {
      if (fromDraft.mode !== 'pomodoro' || !fromDraft.pomo) return;
      const pState = fromDraft.pomo;
      const cfg = pState.config;

      if (pState.phase === 'focus') {
        const roundFocusSecs = skipCurrent ? 0 : computeDraftElapsedSeconds(fromDraft, now);
        const countedRound = roundFocusSecs >= 30 || !skipCurrent;
        const nextCompleted = countedRound && roundFocusSecs > 0 ? pState.completedRounds + 1 : pState.completedRounds;
        const isLongBreak =
          nextCompleted > 0 && nextCompleted % Math.max(1, cfg.roundsBeforeLongBreak) === 0;
        const nextPhase: PomodoroPhase = isLongBreak ? 'long_break' : 'short_break';
        const nextTargetSecs = (isLongBreak ? cfg.longBreakMins : cfg.shortBreakMins) * 60;

        let nextBanked = pState.bankedFocusSeconds + roundFocusSecs;
        let nextUnloggedRounds =
          roundFocusSecs > 0 ? pState.unloggedRounds + 1 : pState.unloggedRounds;

        // Optional: immediately log this completed focus round to Supabase & School Google Calendar
        if (cfg.autoLogEachRound && roundFocusSecs >= 30) {
          const targetProj = projectById.get(fromDraft.projectId);
          const targetCal = targetProj?.calendar_name || 'School';
          const roundTag = `Pomodoro round #${nextCompleted} (${cfg.focusMins}/${cfg.shortBreakMins})`;
          const combinedNote = fromDraft.notes?.trim()
            ? `${fromDraft.notes.trim()} · ${roundTag}`
            : roundTag;
          try {
            const res = await fetch('/api/school/study-timer', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'log_session',
                project_id: fromDraft.projectId,
                mode: 'pomodoro',
                duration_seconds: roundFocusSecs,
                paused_seconds: computeDraftPausedSeconds(fromDraft, now),
                target_seconds: cfg.focusMins * 60,
                started_at: new Date(now - Math.max(60, roundFocusSecs) * 1000).toISOString(),
                ended_at: new Date(now).toISOString(),
                notes: combinedNote,
                sync_to_calendar: fromDraft.syncToCalendar,
                calendar_name: targetCal,
                keep_active_draft: true,
              }),
            });
            const data = await res.json();
            if (data.success) {
              applyServerPayload(data);
              nextBanked = 0;
              nextUnloggedRounds = 0;
              showToast(
                'success',
                `Auto-logged ${formatTotalDuration(roundFocusSecs, true)} (${roundTag}) to ${fromDraft.projectEmoji} ${fromDraft.projectName}${
                  data.calendarSynced ? ` & Google Calendar (${targetCal})` : ''
                }!`
              );
            }
          } catch {
            // Keep banked locally so zero focus time is ever lost!
          }
        }

        const nextDraft: ActiveStudyDraft = {
          ...fromDraft,
          targetSeconds: nextTargetSecs,
          accumulatedSeconds: 0,
          runningSinceMs: autoStartNext ? now : null,
          pausedAccumulatedSeconds: cfg.autoLogEachRound ? 0 : fromDraft.pausedAccumulatedSeconds,
          pausedSinceMs: null,
          chimePlayed: false,
          pomo: {
            ...pState,
            phase: nextPhase,
            completedRounds: nextCompleted,
            unloggedRounds: nextUnloggedRounds,
            bankedFocusSeconds: nextBanked,
          },
        };
        setNowMs(now);
        setDraft(nextDraft);
        saveActiveStudyDraftLocal(nextDraft);
        return;
      }

      // Finishing or skipping a short/long break -> next focus round!
      const nextRound =
        pState.phase === 'long_break'
          ? 1
          : (pState.currentRound % Math.max(1, cfg.roundsBeforeLongBreak)) + 1;
      const nextDraft: ActiveStudyDraft = {
        ...fromDraft,
        targetSeconds: cfg.focusMins * 60,
        accumulatedSeconds: 0,
        runningSinceMs: autoStartNext ? now : null,
        pausedSinceMs: null,
        chimePlayed: false,
        pomo: {
          ...pState,
          phase: 'focus',
          currentRound: nextRound,
        },
      };
      setNowMs(now);
      setDraft(nextDraft);
      saveActiveStudyDraftLocal(nextDraft);
    },
    [applyServerPayload, projectById, showToast]
  );

  // 250ms smooth tick while a draft exists
  useEffect(() => {
    if (!draft) return;
    const id = window.setInterval(() => {
      const t = Date.now();
      setNowMs(t);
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
              showToast(
                'success',
                draft.pomo.phase === 'focus'
                  ? `🍅 Focus round complete! Starting your ${
                      (draft.pomo.completedRounds + 1) % draft.pomo.config.roundsBeforeLongBreak === 0
                        ? `${draft.pomo.config.longBreakMins}m long`
                        : `${draft.pomo.config.shortBreakMins}m short`
                    } break.`
                  : `☕ Break complete! Starting Focus Round #${
                      draft.pomo.phase === 'long_break'
                        ? 1
                        : (draft.pomo.currentRound % draft.pomo.config.roundsBeforeLongBreak) + 1
                    }.`
              );
              void advancePomodoroPhase(draft, true, t);
              return;
            }

            const next: ActiveStudyDraft = { ...draft, chimePlayed: true };
            setDraft(next);
            saveActiveStudyDraftLocal(next);
            showToast(
              'success',
              draft.pomo.phase === 'focus'
                ? `🍅 Focus Round ${draft.pomo.currentRound} complete! Start your break when ready, or keep going in overtime.`
                : `☕ Break finished! Ready to start your next focus round on ${draft.projectName}.`
            );
            return;
          }

          const next: ActiveStudyDraft = { ...draft, chimePlayed: true };
          setDraft(next);
          saveActiveStudyDraftLocal(next);
          showToast(
            'success',
            `${draft.projectEmoji} ${draft.projectName} timer complete! Tracking overtime until you click Finish & Log.`
          );
        }
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [draft, showToast, advancePomodoroPhase]);

  const activeProjects = useMemo(
    () => projects.filter((p) => !p.is_archived),
    [projects]
  );
  const archivedProjects = useMemo(
    () => projects.filter((p) => p.is_archived),
    [projects]
  );

  const currentProject = useMemo(() => {
    const id = draft?.projectId || selectedProjectId;
    return projectById.get(id) || activeProjects[0] || projects[0] || null;
  }, [draft?.projectId, selectedProjectId, projectById, activeProjects, projects]);

  const isActive = Boolean(draft);
  const isRunning = Boolean(draft?.runningSinceMs);
  const currentMode: 'stopwatch' | 'timer' | 'pomodoro' = draft?.mode || idleMode;
  const isPomodoro = currentMode === 'pomodoro';
  const activePomo = draft?.mode === 'pomodoro' ? draft.pomo || null : null;
  const pomoPhase: PomodoroPhase = activePomo?.phase || 'focus';
  const isPomoBreak = isPomodoro && isActive && pomoPhase !== 'focus';
  const isCountdown = currentMode === 'timer' || isPomodoro;

  const phaseElapsedSeconds = computeDraftElapsedSeconds(draft, nowMs);
  // Active FOCUS seconds only (excludes breaks; includes all completed unlogged Pomodoro rounds!)
  const elapsedSeconds = computeDraftTotalFocusSeconds(draft, nowMs);
  const pausedSeconds = computeDraftPausedSeconds(draft, nowMs);
  const targetSeconds = draft
    ? draft.targetSeconds
    : isPomodoro
    ? Math.max(1, pomoConfig.focusMins) * 60
    : Math.max(1, timerPresetMins) * 60;
  const isTimerOvertime = isCountdown && isActive && phaseElapsedSeconds >= targetSeconds;
  const displayClock = isCountdown
    ? isActive
      ? isTimerOvertime
        ? `+${formatTimerClock(phaseElapsedSeconds - targetSeconds)}`
        : formatTimerClock(Math.max(0, targetSeconds - phaseElapsedSeconds))
      : formatTimerClock(targetSeconds, targetSeconds >= 3600)
    : formatTimerClock(phaseElapsedSeconds, phaseElapsedSeconds >= 3600);

  // Reflect ticking session in browser tab title
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!draft) {
      document.title = 'Study Timer · Kevin-OS';
      return;
    }
    const prefix = isRunning ? displayClock : `⏸ ${displayClock}`;
    if (isPomoBreak) {
      const label = pomoPhase === 'long_break' ? 'Long Break' : 'Short Break';
      document.title = `☕ ${prefix} · ${label} — Kevin-OS`;
    } else if (draft.mode === 'pomodoro') {
      document.title = `🍅 ${prefix} · ${draft.projectName} — Kevin-OS`;
    } else {
      document.title = `${prefix} · ${draft.projectName} — Kevin-OS`;
    }
    return () => {
      document.title = 'Kevin-OS';
    };
  }, [draft, isRunning, displayClock, isPomoBreak, pomoPhase]);

  const accentColor = isPomoBreak
    ? pomoPhase === 'long_break'
      ? '#0ea5e9'
      : '#10b981'
    : currentProject?.color || '#06b6d4';

  // Ring geometry
  const RING_RADIUS = 114;
  const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
  const ringProgress = useMemo(() => {
    if (isCountdown) {
      if (!isActive || targetSeconds <= 0) return 0;
      return Math.min(1, phaseElapsedSeconds / targetSeconds);
    }
    if (!isActive) return 0;
    // Smooth 60-second sweeping lap in stopwatch mode
    const raw =
      (draft?.accumulatedSeconds || 0) +
      (draft?.runningSinceMs ? Math.max(0, (nowMs - draft.runningSinceMs) / 1000) : 0);
    return (raw % 60) / 60;
  }, [isCountdown, isActive, targetSeconds, phaseElapsedSeconds, draft, nowMs]);

  const ringStrokeOffset = RING_CIRCUMFERENCE * (1 - ringProgress);

  // Sync draft updates when Kevin switches project, edits note, or toggles options mid-session
  const patchDraft = useCallback((updater: (prev: ActiveStudyDraft) => ActiveStudyDraft) => {
    setDraft((prev) => {
      const latest = loadActiveStudyDraftLocal() || prev;
      if (!latest) return latest;
      const next = updater(latest);
      saveActiveStudyDraftLocal(next);
      return next;
    });
  }, []);

  const handleSelectProject = (proj: StudyProjectWithStats) => {
    setSelectedProjectId(proj.id);
    if (draft) {
      patchDraft((prev) => ({
        ...prev,
        projectId: proj.id,
        projectName: proj.name,
        projectEmoji: proj.emoji,
        projectColor: proj.color,
      }));
    }
  };

  const handleStart = useCallback(() => {
    if (!currentProject) {
      showToast('warn', 'Create a subject/project first to track your study session.');
      return;
    }
    unlockWorkoutAudio();
    playSetCompleteTick();
    autoAdvanceLockRef.current = '';
    const now = Date.now();
    const isPomoStart = idleMode === 'pomodoro';
    const next: ActiveStudyDraft = {
      projectId: currentProject.id,
      projectName: currentProject.name,
      projectEmoji: currentProject.emoji,
      projectColor: currentProject.color,
      mode: idleMode,
      targetSeconds: isPomoStart
        ? Math.max(1, pomoConfig.focusMins) * 60
        : Math.max(1, timerPresetMins) * 60,
      firstStartedAtIso: new Date(now).toISOString(),
      accumulatedSeconds: 0,
      runningSinceMs: now,
      pausedAccumulatedSeconds: 0,
      pausedSinceMs: null,
      notes,
      syncToCalendar,
      chimeEnabled,
      chimePlayed: false,
      ...(isPomoStart
        ? {
            pomo: {
              phase: 'focus' as PomodoroPhase,
              currentRound: 1,
              completedRounds: 0,
              unloggedRounds: 0,
              bankedFocusSeconds: 0,
              config: { ...pomoConfig },
            },
          }
        : {}),
    };
    setNowMs(now);
    setDraft(next);
    saveActiveStudyDraftLocal(next);
  }, [currentProject, idleMode, pomoConfig, timerPresetMins, notes, syncToCalendar, chimeEnabled, showToast]);

  const handlePause = useCallback(() => {
    const latest = loadActiveStudyDraftLocal() || draft;
    if (!latest || !latest.runningSinceMs) return;
    const now = Date.now();
    const added = Math.max(0, (now - latest.runningSinceMs) / 1000);
    const next: ActiveStudyDraft = {
      ...latest,
      accumulatedSeconds: latest.accumulatedSeconds + added,
      runningSinceMs: null,
      pausedSinceMs: now,
    };
    setNowMs(now);
    setDraft(next);
    saveActiveStudyDraftLocal(next);
  }, [draft]);

  const handleResume = useCallback(() => {
    const latest = loadActiveStudyDraftLocal() || draft;
    if (!latest || latest.runningSinceMs) return;
    unlockWorkoutAudio();
    playSetCompleteTick();
    const now = Date.now();
    const addedPause = latest.pausedSinceMs ? Math.max(0, (now - latest.pausedSinceMs) / 1000) : 0;
    const next: ActiveStudyDraft = {
      ...latest,
      runningSinceMs: now,
      pausedAccumulatedSeconds: latest.pausedAccumulatedSeconds + addedPause,
      pausedSinceMs: null,
    };
    setNowMs(now);
    setDraft(next);
    saveActiveStudyDraftLocal(next);
  }, [draft]);

  const handleDiscard = () => {
    if (!draft) return;
    if (elapsedSeconds >= 60) {
      const ok = window.confirm(
        `Discard this ${formatTotalDuration(elapsedSeconds, true)} study session without saving?`
      );
      if (!ok) return;
    }
    setDraft(null);
    saveActiveStudyDraftLocal(null);
    setNotes('');
  };

  const handleFinishAndLog = async () => {
    const activeDraft = loadActiveStudyDraftLocal() || draft;
    if (!activeDraft || savingSession) return;
    const now = Date.now();
    const finalElapsed = computeDraftTotalFocusSeconds(activeDraft, now);
    const finalPaused = computeDraftPausedSeconds(activeDraft, now);

    // If every Pomodoro focus round was already auto-logged and 0s left unlogged, just close the sitting cleanly
    if (activeDraft.mode === 'pomodoro' && activeDraft.pomo && finalElapsed < 1) {
      setDraft(null);
      saveActiveStudyDraftLocal(null);
      setNotes('');
      showToast('success', 'Pomodoro session ended (all completed rounds were already logged).');
      return;
    }

    const safeFinalElapsed = Math.max(1, finalElapsed);
    if (safeFinalElapsed < 15) {
      const ok = window.confirm(
        `Only ${safeFinalElapsed}s of focus elapsed. Log this short session to ${activeDraft.projectName} anyway?`
      );
      if (!ok) return;
    }

    setSavingSession(true);
    try {
      const endIso = new Date(now).toISOString();
      const startIso = new Date(now - Math.max(60, safeFinalElapsed) * 1000).toISOString();
      const targetProj = projectById.get(activeDraft.projectId);
      const targetCal = targetProj?.calendar_name || 'School';

      let finalNotes = notes.trim();
      if (activeDraft.mode === 'pomodoro' && activeDraft.pomo) {
        const currentFocusActive =
          activeDraft.pomo.phase === 'focus' && computeDraftElapsedSeconds(activeDraft, now) >= 30 ? 1 : 0;
        const roundsLogged = Math.max(1, activeDraft.pomo.unloggedRounds + currentFocusActive);
        const tag = `Pomodoro · ${roundsLogged} round${roundsLogged === 1 ? '' : 's'} (${activeDraft.pomo.config.focusMins}/${activeDraft.pomo.config.shortBreakMins})`;
        finalNotes = finalNotes ? `${finalNotes} · ${tag}` : tag;
      }

      const res = await fetch('/api/school/study-timer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'log_session',
          project_id: activeDraft.projectId,
          mode: activeDraft.mode,
          duration_seconds: safeFinalElapsed,
          paused_seconds: finalPaused,
          target_seconds:
            activeDraft.mode === 'timer'
              ? activeDraft.targetSeconds
              : activeDraft.mode === 'pomodoro' && activeDraft.pomo
              ? activeDraft.pomo.config.focusMins * 60
              : null,
          started_at: startIso,
          ended_at: endIso,
          notes: finalNotes,
          sync_to_calendar: syncToCalendar,
          calendar_name: targetCal,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        showToast('error', data.error || 'Failed to save study session.');
        return;
      }

      applyServerPayload(data);
      setDraft(null);
      saveActiveStudyDraftLocal(null);
      setNotes('');

      const loggedStr = formatTotalDuration(safeFinalElapsed, true);
      const totalStr = formatTotalDuration(data.runningTotalSeconds || safeFinalElapsed, true);
      const pausedSuffix = finalPaused >= 30 ? ` (${formatTotalDuration(finalPaused)} paused excluded)` : '';
      if (syncToCalendar && data.calendarSynced) {
        showToast(
          'success',
          `Logged ${loggedStr}${pausedSuffix} to ${activeDraft.projectEmoji} ${activeDraft.projectName} (total: ${totalStr}) & added timeblock to Google Calendar (${targetCal})!`
        );
      } else if (syncToCalendar && data.calendarError) {
        showToast(
          'warn',
          `Logged ${loggedStr}${pausedSuffix} to ${activeDraft.projectName} (total: ${totalStr}), but Calendar sync hit an error: ${data.calendarError}`
        );
      } else {
        showToast(
          'success',
          `Logged ${loggedStr}${pausedSuffix} to ${activeDraft.projectEmoji} ${activeDraft.projectName} (total: ${totalStr}).`
        );
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Error saving study session.');
    } finally {
      setSavingSession(false);
    }
  };

  // Spacebar shortcut to Start / Pause / Resume when not typing in an input
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (projectModalOpen || manualModalOpen || deskModeOpen) return;
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || tag === 'button') return;
      e.preventDefault();
      if (!draft) handleStart();
      else if (draft.runningSinceMs) handlePause();
      else handleResume();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draft, projectModalOpen, manualModalOpen, deskModeOpen, handleStart, handlePause, handleResume]);

  // Project Modal handlers
  const openNewProjectModal = () => {
    setEditingProject(null);
    setProjName('');
    setProjEmoji(STUDY_EMOJI_OPTIONS[projects.length % STUDY_EMOJI_OPTIONS.length]);
    setProjColor(STUDY_COLOR_PALETTE[projects.length % STUDY_COLOR_PALETTE.length].hex);
    setProjTargetHours('');
    setProjGoalPeriod('weekly');
    setProjCalendar('School');
    setProjectModalOpen(true);
  };

  const openEditProjectModal = (p: StudyProjectWithStats) => {
    setEditingProject(p);
    setProjName(p.name);
    setProjEmoji(p.emoji);
    setProjColor(p.color);
    setProjTargetHours(p.target_hours ? String(p.target_hours) : '');
    setProjGoalPeriod(p.goal_period || 'weekly');
    setProjCalendar(p.calendar_name || 'School');
    setProjectModalOpen(true);
  };

  const handleSaveProject = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!projName.trim() || savingProject) return;
    setSavingProject(true);
    try {
      const targetNum = projTargetHours.trim() ? Number(projTargetHours.trim()) : null;
      const res = editingProject
        ? await fetch('/api/school/study-timer', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              kind: 'project',
              id: editingProject.id,
              name: projName.trim(),
              emoji: projEmoji,
              color: projColor,
              target_hours: targetNum && Number.isFinite(targetNum) && targetNum > 0 ? targetNum : null,
              goal_period: projGoalPeriod,
              calendar_name: projCalendar,
            }),
          })
        : await fetch('/api/school/study-timer', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'create_project',
              name: projName.trim(),
              emoji: projEmoji,
              color: projColor,
              target_hours: targetNum && Number.isFinite(targetNum) && targetNum > 0 ? targetNum : null,
              goal_period: projGoalPeriod,
              calendar_name: projCalendar,
            }),
          });

      const data = await res.json();
      if (!data.success) {
        showToast('error', data.error || 'Could not save subject/project.');
        return;
      }
      applyServerPayload(data);
      if (data.project?.id) {
        if (!editingProject) setSelectedProjectId(data.project.id);
        if (draft && draft.projectId === data.project.id) {
          patchDraft((prev) => ({
            ...prev,
            projectName: data.project.name,
            projectEmoji: data.project.emoji,
            projectColor: data.project.color,
          }));
        }
      }
      setProjectModalOpen(false);
      showToast('success', editingProject ? `Updated "${projName.trim()}".` : `Created subject "${projName.trim()}".`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed to save subject.');
    } finally {
      setSavingProject(false);
    }
  };

  const handleToggleArchiveProject = async (p: StudyProjectWithStats) => {
    try {
      const res = await fetch('/api/school/study-timer', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'project', id: p.id, is_archived: !p.is_archived }),
      });
      const data = await res.json();
      if (data.success) {
        applyServerPayload(data);
        showToast('success', p.is_archived ? `Restored "${p.name}".` : `Archived "${p.name}" (hours preserved).`);
      }
    } catch {
      showToast('error', 'Could not update project.');
    }
  };

  const handleDeleteProject = async (p: StudyProjectWithStats) => {
    const ok = window.confirm(
      `Delete "${p.name}" and its ${p.session_count} logged session(s) (${formatTotalDuration(p.total_seconds)})? Use Archive instead if you want to keep your logged hours.`
    );
    if (!ok) return;
    try {
      const res = await fetch(`/api/school/study-timer?kind=project&id=${encodeURIComponent(p.id)}`, {
        method: 'DELETE',
      });
      const data = await res.json();
      if (data.success) {
        if (draft?.projectId === p.id) {
          setDraft(null);
          saveActiveStudyDraftLocal(null);
        }
        applyServerPayload(data);
        showToast('success', `Deleted "${p.name}".`);
      }
    } catch {
      showToast('error', 'Failed to delete project.');
    }
  };

  // Manual Retroactive Log handlers
  const openManualLogModal = (projectId?: string) => {
    setManualProjectId(projectId || currentProject?.id || activeProjects[0]?.id || '');
    setManualDate(getTodayDateStr());
    setManualAnchor('end');
    setManualTime(getCurrentTimeHHMM());
    setManualHours('0');
    setManualMinutes('45');
    setManualNotes('');
    setManualSyncCal(true);
    setManualModalOpen(true);
  };

  const handleSaveManualLog = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualProjectId || savingManual) return;
    const totalMins =
      Math.max(0, parseInt(manualHours || '0', 10) || 0) * 60 +
      Math.max(0, parseInt(manualMinutes || '0', 10) || 0);
    if (totalMins < 1) {
      showToast('warn', 'Enter at least 1 minute to log.');
      return;
    }

    setSavingManual(true);
    try {
      const anchorDate = buildEasternIso(manualDate, manualTime);
      const durMs = totalMins * 60 * 1000;
      const startDt = manualAnchor === 'end' ? new Date(anchorDate.getTime() - durMs) : anchorDate;
      const endDt = manualAnchor === 'end' ? anchorDate : new Date(anchorDate.getTime() + durMs);
      const targetProj = projectById.get(manualProjectId);
      const targetCal = targetProj?.calendar_name || 'School';

      const res = await fetch('/api/school/study-timer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'log_session',
          project_id: manualProjectId,
          mode: 'manual',
          duration_seconds: totalMins * 60,
          started_at: startDt.toISOString(),
          ended_at: endDt.toISOString(),
          notes: manualNotes.trim(),
          sync_to_calendar: manualSyncCal,
          calendar_name: targetCal,
        }),
      });
      const data = await res.json();
      if (!data.success) {
        showToast('error', data.error || 'Could not log manual session.');
        return;
      }
      applyServerPayload(data);
      setManualModalOpen(false);
      const addedLabel = formatTotalDuration(totalMins * 60);
      if (manualSyncCal && data.calendarSynced) {
        showToast(
          'success',
          `Added ${addedLabel} to ${targetProj?.name || 'project'} & posted retroactive block to Google Calendar (${targetCal})!`
        );
      } else if (manualSyncCal && data.calendarError) {
        showToast('warn', `Added ${addedLabel}, but Calendar sync error: ${data.calendarError}`);
      } else {
        showToast('success', `Added ${addedLabel} to ${targetProj?.name || 'project'}.`);
      }
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Manual log failed.');
    } finally {
      setSavingManual(false);
    }
  };

  // Retry 1-click Google Calendar sync on an existing session
  const handleSyncSessionCalendar = async (sess: StudyTimerSession) => {
    setSyncingSessionId(sess.id);
    try {
      const res = await fetch('/api/school/study-timer', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_session_calendar', session_id: sess.id }),
      });
      const data = await res.json();
      applyServerPayload(data);
      if (data.success) {
        showToast('success', `Synced study block to Google Calendar (${sess.calendar_name})!`);
      } else {
        showToast('error', data.error || 'Google Calendar sync failed.');
      }
    } catch {
      showToast('error', 'Could not reach Google Calendar sync endpoint.');
    } finally {
      setSyncingSessionId(null);
    }
  };

  const handleReassignSessionProject = async (sessId: string, newProjectId: string) => {
    try {
      const res = await fetch('/api/school/study-timer', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'session', id: sessId, project_id: newProjectId }),
      });
      const data = await res.json();
      if (data.success) {
        applyServerPayload(data);
        showToast('success', 'Moved session to updated subject (and synced calendar title if linked).');
      }
    } catch {
      showToast('error', 'Could not reassign session.');
    }
  };

  const handleEditSessionDuration = async (sess: StudyTimerSession) => {
    const currentMins = Math.max(1, Math.round(sess.duration_seconds / 60));
    const raw = window.prompt(
      `Edit active study duration in minutes (current: ${currentMins}m = ${formatTotalDuration(
        sess.duration_seconds
      )}${sess.paused_seconds >= 30 ? `; ${formatTotalDuration(sess.paused_seconds)} paused already excluded` : ''}):`,
      String(currentMins)
    );
    if (raw === null) return;
    const parsedMins = Math.round(Number(raw.trim()));
    if (!Number.isFinite(parsedMins) || parsedMins < 1 || parsedMins > 1440) {
      showToast('warn', 'Enter a valid number of minutes between 1 and 1440.');
      return;
    }
    try {
      const res = await fetch('/api/school/study-timer', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'session',
          id: sess.id,
          duration_seconds: parsedMins * 60,
        }),
      });
      const data = await res.json();
      if (data.success) {
        applyServerPayload(data);
        showToast(
          'success',
          `Updated session to ${formatTotalDuration(parsedMins * 60)}${
            sess.calendar_synced ? ' & updated Google Calendar block.' : '.'
          }`
        );
      } else {
        showToast('error', data.error || 'Could not update session duration.');
      }
    } catch {
      showToast('error', 'Could not update session duration.');
    }
  };

  const handleDeleteSession = async (sess: StudyTimerSession) => {
    const deleteCal = sess.calendar_synced && sess.calendar_event_id
      ? window.confirm(
          'Delete this logged session? Click OK to delete it from Kevin-OS AND remove its Google Calendar event (Cancel to keep).'
        )
      : window.confirm('Delete this logged study session?');
    if (!deleteCal) return;

    setDeletingSessionId(sess.id);
    try {
      const qs = new URLSearchParams({
        kind: 'session',
        id: sess.id,
        deleteCalendarEvent: sess.calendar_synced && sess.calendar_event_id ? 'true' : 'false',
      });
      const res = await fetch(`/api/school/study-timer?${qs.toString()}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        applyServerPayload(data);
        showToast('success', 'Removed study session.');
      }
    } catch {
      showToast('error', 'Could not delete session.');
    } finally {
      setDeletingSessionId(null);
    }
  };

  // Breakdown calculation
  const breakdownItems = useMemo(() => {
    const rows = projects
      .map((p) => {
        const liveAdd = draft && draft.projectId === p.id ? elapsedSeconds : 0;
        const secs =
          breakdownScope === 'today'
            ? p.today_seconds + liveAdd
            : breakdownScope === 'week'
            ? p.week_seconds + liveAdd
            : p.total_seconds + liveAdd;
        return { project: p, seconds: secs };
      })
      .filter((r) => r.seconds > 0)
      .sort((a, b) => b.seconds - a.seconds);

    const total = rows.reduce((acc, r) => acc + r.seconds, 0);
    return { rows, total };
  }, [projects, breakdownScope, draft, elapsedSeconds]);

  const maxDailySeconds = useMemo(
    () =>
      Math.max(
        1800,
        ...daily14.map((d) => d.totalSeconds + (d.date === summary.todayStr ? elapsedSeconds : 0))
      ),
    [daily14, summary.todayStr, elapsedSeconds]
  );

  const filteredSessions = useMemo(() => {
    if (historyProjectFilter === 'all') return sessions;
    return sessions.filter((s) => s.project_id === historyProjectFilter);
  }, [sessions, historyProjectFilter]);

  const liveTodayTotal = summary.todaySeconds + elapsedSeconds;
  const liveWeekTotal = summary.weekSeconds + elapsedSeconds;
  const liveAllTimeTotal = summary.allTimeSeconds + elapsedSeconds;

  // Retroactive Google Calendar block preview while active
  const calendarPreviewRange = useMemo(() => {
    if (!isActive || elapsedSeconds < 1) return '';
    const endDate = new Date(nowMs);
    const blockSecs = Math.max(60, elapsedSeconds);
    const startDate = new Date(nowMs - blockSecs * 1000);
    const mins = Math.max(1, Math.round(elapsedSeconds / 60));
    return `${formatShortTimeEt(startDate.toISOString())} – ${formatShortTimeEt(endDate.toISOString())} (${mins}m)`;
  }, [isActive, elapsedSeconds, nowMs]);

  return (
    <div className="space-y-6">
      {/* Live Feedback Banner */}
      {toast && (
        <div
          className={`flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border text-xs font-medium shadow-lg transition ${
            toast.tone === 'success'
              ? 'bg-emerald-500/12 border-emerald-500/35 text-emerald-200'
              : toast.tone === 'warn'
              ? 'bg-amber-500/12 border-amber-500/35 text-amber-200'
              : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
          }`}
        >
          <span className="flex items-center gap-2">
            {toast.tone === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            ) : (
              <Sparkles className="h-4 w-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setToast(null)}
            className="text-zinc-400 hover:text-white cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Top KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-[#111118] border border-zinc-800/80">
          <div className="flex items-center justify-between text-[11px] text-zinc-400 font-medium">
            <span>Studied Today</span>
            <Clock className="h-3.5 w-3.5 text-cyan-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums tracking-tight text-white">
            {formatTotalDuration(liveTodayTotal)}
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-500">
            {isActive ? (
              <span className="text-cyan-300">+{formatTimerClock(elapsedSeconds)} active now</span>
            ) : (
              'Active focus time'
            )}
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#111118] border border-zinc-800/80">
          <div className="flex items-center justify-between text-[11px] text-zinc-400 font-medium">
            <span>This Week</span>
            <Calendar className="h-3.5 w-3.5 text-indigo-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums tracking-tight text-white">
            {formatTotalDuration(liveWeekTotal)}
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-500">Since Mon {summary.mondayStr.slice(5)}</div>
        </div>

        <div className="p-4 rounded-2xl bg-[#111118] border border-zinc-800/80">
          <div className="flex items-center justify-between text-[11px] text-zinc-400 font-medium">
            <span>All-Time Total</span>
            <BarChart3 className="h-3.5 w-3.5 text-violet-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums tracking-tight text-white">
            {formatTotalDuration(liveAllTimeTotal)}
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-500">
            {summary.totalSessions} session{summary.totalSessions === 1 ? '' : 's'} · {activeProjects.length} subjects
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-[#111118] border border-zinc-800/80">
          <div className="flex items-center justify-between text-[11px] text-zinc-400 font-medium">
            <span>Study Streak</span>
            <Flame className="h-3.5 w-3.5 text-amber-400" />
          </div>
          <div className="mt-1.5 text-2xl font-bold font-mono tabular-nums tracking-tight text-white">
            {summary.streakDays} <span className="text-sm font-sans font-medium text-zinc-400">day{summary.streakDays === 1 ? '' : 's'}</span>
          </div>
          <div className="mt-0.5 text-[11px] text-zinc-500 flex items-center gap-1">
            {calendarConfigured ? (
              <span className="text-emerald-400/90">● School Cal linked</span>
            ) : (
              <span className="text-amber-300/90">○ Calendar env missing</span>
            )}
          </div>
        </div>
      </div>

      {/* Main Split: Latent Focus Dial (Left) + Subjects & Running Totals (Right) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* LEFT: Stopwatch / Countdown Focus Dial */}
        <div
          className="lg:col-span-7 relative overflow-hidden rounded-3xl bg-[#101017] border border-zinc-800/90 p-6 sm:p-8 flex flex-col items-center justify-between gap-6"
          style={{
            boxShadow: isRunning ? `0 0 80px -30px ${accentColor}55` : undefined,
          }}
        >
          {/* Ambient radial glow tinted by active subject */}
          <div
            className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 h-64 w-96 rounded-full blur-3xl transition-all duration-700"
            style={{
              background: accentColor,
              opacity: isRunning ? 0.16 : 0.06,
            }}
          />

          {/* Top Controls: Mode Switcher + Sound Toggle */}
          <div className="relative z-10 w-full flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex p-1 rounded-2xl bg-[#0A0A0F] border border-zinc-800/90">
              <button
                type="button"
                disabled={isActive}
                onClick={() => setIdleMode('stopwatch')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition ${
                  currentMode === 'stopwatch'
                    ? 'bg-zinc-800 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                } ${isActive ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
              >
                <Timer className="h-3.5 w-3.5" />
                <span>Stopwatch</span>
              </button>
              <button
                type="button"
                disabled={isActive}
                onClick={() => setIdleMode('timer')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition ${
                  currentMode === 'timer'
                    ? 'bg-zinc-800 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                } ${isActive ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
              >
                <Hourglass className="h-3.5 w-3.5" />
                <span>Timer</span>
              </button>
              <button
                type="button"
                disabled={isActive}
                onClick={() => setIdleMode('pomodoro')}
                className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold transition ${
                  currentMode === 'pomodoro'
                    ? 'bg-zinc-800 text-white shadow-sm'
                    : 'text-zinc-400 hover:text-zinc-200'
                } ${isActive ? 'cursor-not-allowed opacity-70' : 'cursor-pointer'}`}
              >
                <Coffee className="h-3.5 w-3.5 text-rose-400" />
                <span>Pomodoro</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  unlockWorkoutAudio();
                  setDeskModeOpen(true);
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/35 text-xs font-semibold text-emerald-200 transition cursor-pointer"
                title="Full-screen OLED StandBy Desk Clock — keeps your iPhone screen awake while studying"
              >
                <Smartphone className="h-3.5 w-3.5" />
                <span>Desk Mode</span>
              </button>
              <button
                type="button"
                onClick={async () => {
                  const res = await openFloatingDesktopTimer({
                    projects: activeProjects,
                    selectedProjectId: currentProject?.id,
                  });
                  if (res.ok) {
                    showToast(
                      'success',
                      res.mode === 'electron'
                        ? 'Pinned native Always-On-Top timer onto your Windows desktop!'
                        : res.mode === 'document-pip'
                        ? 'Popped out Always-On-Top Desktop timer! Drag it anywhere on your screen.'
                        : 'Popped out Picture-in-Picture timer!'
                    );
                  } else if (res.error) {
                    showToast('warn', res.error);
                  }
                }}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-400/35 text-xs font-semibold text-indigo-200 transition cursor-pointer"
                title="Pop out a floating Always-On-Top timer outside Kevin-OS onto your desktop"
              >
                <PictureInPicture2 className="h-3.5 w-3.5" />
                <span>Float on Desktop</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  const next = !chimeEnabled;
                  setChimeEnabled(next);
                  if (draft) patchDraft((prev) => ({ ...prev, chimeEnabled: next }));
                }}
                className={`p-2 rounded-xl border text-xs transition cursor-pointer ${
                  chimeEnabled
                    ? 'bg-zinc-900 border-zinc-700 text-cyan-300 hover:border-cyan-500/40'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-500 hover:text-zinc-300'
                }`}
                title={chimeEnabled ? 'Timer end chime ON' : 'Timer end chime OFF'}
              >
                {chimeEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={() => openManualLogModal(currentProject?.id)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 hover:border-zinc-700 text-xs font-medium text-zinc-200 transition cursor-pointer"
                title="Add study time retroactively without running the live timer"
              >
                <Plus className="h-3.5 w-3.5 text-cyan-400" />
                <span>Log Past Time</span>
              </button>
            </div>
          </div>

          {/* Active Subject Pill / Quick Switcher */}
          <div className="relative z-10 flex items-center gap-2">
            {currentProject ? (
              <div
                className="inline-flex items-center gap-2 pl-3 pr-2 py-1.5 rounded-full bg-[#0B0B11] border text-xs font-medium transition"
                style={{ borderColor: `${accentColor}55` }}
              >
                <span
                  className={`h-2 w-2 rounded-full ${isRunning ? 'animate-pulse' : ''}`}
                  style={{ backgroundColor: accentColor }}
                />
                <span className="text-sm leading-none">{currentProject.emoji}</span>
                <select
                  value={currentProject.id}
                  onChange={(e) => {
                    const found = projectById.get(e.target.value);
                    if (found) handleSelectProject(found);
                  }}
                  aria-label="Active study subject"
                  className="bg-transparent text-white font-semibold focus:outline-none cursor-pointer pr-1"
                >
                  {activeProjects.map((p) => (
                    <option key={p.id} value={p.id} className="bg-[#12121A] text-white">
                      {p.emoji} {p.name}
                    </option>
                  ))}
                </select>
                <span className="text-[11px] font-mono tabular-nums text-zinc-400 pl-1.5 border-l border-zinc-800">
                  {formatTotalDuration(currentProject.total_seconds + elapsedSeconds)} total
                </span>
              </div>
            ) : (
              <button
                type="button"
                onClick={openNewProjectModal}
                className="px-3.5 py-1.5 rounded-full bg-cyan-500/15 border border-cyan-500/35 text-xs font-semibold text-cyan-200 cursor-pointer"
              >
                + Create your first subject
              </button>
            )}
          </div>

          {/* Pomodoro Phase Badge & Cycle Progress Dots */}
          {isPomodoro && (
            <div className="relative z-10 flex flex-wrap items-center justify-center gap-3 -mt-3">
              <span
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  isPomoBreak
                    ? pomoPhase === 'long_break'
                      ? 'bg-sky-500/15 border-sky-500/40 text-sky-200'
                      : 'bg-emerald-500/15 border-emerald-500/40 text-emerald-200'
                    : 'bg-rose-500/12 border-rose-500/35 text-rose-200'
                }`}
              >
                {isPomoBreak ? (
                  pomoPhase === 'long_break' ? (
                    <>🌿 Long Break</>
                  ) : (
                    <>☕ Short Break</>
                  )
                ) : (
                  <>
                    🍅 Focus · Round {activePomo?.currentRound || 1}/
                    {(activePomo?.config || pomoConfig).roundsBeforeLongBreak}
                  </>
                )}
              </span>

              <div className="flex items-center gap-1.5" title="Pomodoro cycle progress before long break">
                {Array.from({
                  length: (activePomo?.config || pomoConfig).roundsBeforeLongBreak,
                }).map((_, idx) => {
                  const totalInCycle = (activePomo?.config || pomoConfig).roundsBeforeLongBreak;
                  const doneInCycle = activePomo
                    ? activePomo.phase === 'long_break'
                      ? totalInCycle
                      : activePomo.completedRounds % totalInCycle
                    : 0;
                  const isFilled = idx < doneInCycle;
                  const isCurrentDot =
                    activePomo && activePomo.phase === 'focus' && idx === activePomo.currentRound - 1;
                  return (
                    <span
                      key={idx}
                      className={`h-2.5 w-2.5 rounded-full border transition-all ${
                        isCurrentDot && isRunning ? 'scale-125 animate-pulse' : ''
                      }`}
                      style={{
                        backgroundColor: isFilled
                          ? currentProject?.color || '#f43f5e'
                          : isCurrentDot
                          ? `${currentProject?.color || '#f43f5e'}55`
                          : 'transparent',
                        borderColor:
                          isFilled || isCurrentDot
                            ? currentProject?.color || '#f43f5e'
                            : 'rgba(113,113,122,0.55)',
                      }}
                    />
                  );
                })}
              </div>

              {activePomo && elapsedSeconds > 0 && (
                <span className="text-[11px] font-mono text-zinc-400">
                  {formatTotalDuration(elapsedSeconds, true)} focus banked
                </span>
              )}
            </div>
          )}

          {/* Radial SVG Focus Ring + Clock */}
          <div className="relative z-10 flex flex-col items-center">
            <div className="relative h-64 w-64 sm:h-72 sm:w-72 flex items-center justify-center">
              <svg className="h-full w-full -rotate-90" viewBox="0 0 260 260">
                {/* Subtle track */}
                <circle
                  cx="130"
                  cy="130"
                  r={RING_RADIUS}
                  fill="none"
                  stroke="rgba(255,255,255,0.06)"
                  strokeWidth="7"
                />
                {/* Active progress arc */}
                <circle
                  cx="130"
                  cy="130"
                  r={RING_RADIUS}
                  fill="none"
                  stroke={isTimerOvertime ? '#f59e0b' : accentColor}
                  strokeWidth="7"
                  strokeLinecap="round"
                  strokeDasharray={RING_CIRCUMFERENCE}
                  strokeDashoffset={ringStrokeOffset}
                  style={{
                    transition: 'stroke-dashoffset 220ms linear, stroke 300ms ease',
                    filter: isRunning ? `drop-shadow(0 0 10px ${isTimerOvertime ? '#f59e0b' : accentColor}88)` : undefined,
                  }}
                />
              </svg>

              <div className="absolute inset-0 flex flex-col items-center justify-center text-center px-4">
                <div
                  className={`font-mono tabular-nums font-bold tracking-tight select-none transition-colors ${
                    displayClock.length >= 7 ? 'text-4xl sm:text-5xl' : 'text-5xl sm:text-6xl'
                  } ${isTimerOvertime ? 'text-amber-300' : 'text-white'}`}
                >
                  {displayClock}
                </div>
                <div className="mt-2.5 text-[11px] font-medium uppercase tracking-widest text-zinc-400">
                  {!isActive ? (
                    isPomodoro
                      ? `${pomoConfig.focusMins}m Focus · ${pomoConfig.shortBreakMins}m Break`
                      : currentMode === 'timer'
                      ? 'Countdown Ready'
                      : 'Stopwatch Ready'
                  ) : isTimerOvertime ? (
                    <span className="text-amber-300">
                      {isPomoBreak
                        ? 'Break Complete'
                        : isPomodoro
                        ? `Round Done · ${formatTotalDuration(phaseElapsedSeconds, true)}`
                        : `Complete · ${formatTotalDuration(elapsedSeconds, true)} total`}
                    </span>
                  ) : isRunning ? (
                    <span style={{ color: accentColor }}>
                      {isPomoBreak
                        ? pomoPhase === 'long_break'
                          ? '● Long Break'
                          : '● Short Break'
                        : '● Focusing'}
                    </span>
                  ) : (
                    <span className="text-zinc-300">
                      {isPomoBreak ? 'Break Ready / Paused' : 'Paused'}
                    </span>
                  )}
                </div>
                {isActive && isPomoBreak && (
                  <div className="mt-1 text-[10px] text-emerald-300/80">
                    Break time excluded from study total
                  </div>
                )}
                {isActive && pausedSeconds >= 10 && (
                  <div className="mt-1 text-[10px] text-zinc-500 font-mono">
                    {formatTotalDuration(pausedSeconds, true)} paused (excluded)
                  </div>
                )}
              </div>
            </div>

            {/* Countdown Presets (when idle in Timer mode) */}
            {currentMode === 'timer' && !isActive && (
              <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                {TIMER_PRESETS_MINS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => {
                      setTimerPresetMins(m);
                      setCustomMinsInput(String(m));
                    }}
                    className={`px-3 py-1 rounded-full text-xs font-mono font-semibold border transition cursor-pointer ${
                      timerPresetMins === m
                        ? 'text-white border-transparent'
                        : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700'
                    }`}
                    style={
                      timerPresetMins === m
                        ? { backgroundColor: `${accentColor}30`, borderColor: `${accentColor}88` }
                        : undefined
                    }
                  >
                    {m}m
                  </button>
                ))}
                <div className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-zinc-900 border border-zinc-800">
                  <input
                    type="number"
                    min={1}
                    max={480}
                    value={customMinsInput}
                    onChange={(e) => {
                      setCustomMinsInput(e.target.value);
                      const v = parseInt(e.target.value, 10);
                      if (Number.isFinite(v) && v >= 1 && v <= 480) setTimerPresetMins(v);
                    }}
                    aria-label="Custom timer minutes"
                    className="w-11 bg-transparent text-xs font-mono text-white text-center focus:outline-none"
                  />
                  <span className="text-[10px] text-zinc-500">min</span>
                </div>
              </div>
            )}

            {/* Pomodoro Presets & Customizable Cycle Settings (when idle in Pomodoro mode) */}
            {isPomodoro && !isActive && (
              <div className="mt-3 w-full max-w-md space-y-2.5">
                <div className="flex flex-wrap items-center justify-center gap-1.5">
                  {POMODORO_PRESETS.map((preset) => {
                    const active =
                      pomoConfig.focusMins === preset.focusMins &&
                      pomoConfig.shortBreakMins === preset.shortBreakMins &&
                      pomoConfig.longBreakMins === preset.longBreakMins &&
                      pomoConfig.roundsBeforeLongBreak === preset.roundsBeforeLongBreak;
                    return (
                      <button
                        key={preset.label}
                        type="button"
                        onClick={() =>
                          updatePomoConfig({
                            focusMins: preset.focusMins,
                            shortBreakMins: preset.shortBreakMins,
                            longBreakMins: preset.longBreakMins,
                            roundsBeforeLongBreak: preset.roundsBeforeLongBreak,
                          })
                        }
                        className={`px-3 py-1 rounded-full text-xs font-semibold border transition cursor-pointer ${
                          active
                            ? 'text-white border-transparent'
                            : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:text-white hover:border-zinc-700'
                        }`}
                        style={
                          active
                            ? { backgroundColor: `${accentColor}30`, borderColor: `${accentColor}88` }
                            : undefined
                        }
                      >
                        <span className="font-mono">{preset.label}</span>{' '}
                        <span className="text-[10px] opacity-75">{preset.sublabel}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    onClick={() => setPomoSettingsOpen((v) => !v)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-xs font-medium border transition cursor-pointer ${
                      pomoSettingsOpen
                        ? 'bg-zinc-800 border-cyan-500/45 text-cyan-200'
                        : 'bg-zinc-900/90 border-zinc-800 text-zinc-400 hover:text-white'
                    }`}
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    <span>Custom</span>
                  </button>
                </div>

                {pomoSettingsOpen && (
                  <div className="p-3.5 rounded-2xl bg-[#0A0A0F] border border-zinc-800/90 space-y-3 text-left">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <label className="space-y-1">
                        <span className="text-[10px] text-zinc-400 block">Focus (m)</span>
                        <input
                          type="number"
                          min={1}
                          max={180}
                          value={pomoConfig.focusMins}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            if (Number.isFinite(v) && v >= 1 && v <= 180) updatePomoConfig({ focusMins: v });
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-white text-center"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[10px] text-zinc-400 block">Short Break</span>
                        <input
                          type="number"
                          min={1}
                          max={60}
                          value={pomoConfig.shortBreakMins}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            if (Number.isFinite(v) && v >= 1 && v <= 60) updatePomoConfig({ shortBreakMins: v });
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-white text-center"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[10px] text-zinc-400 block">Long Break</span>
                        <input
                          type="number"
                          min={1}
                          max={90}
                          value={pomoConfig.longBreakMins}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            if (Number.isFinite(v) && v >= 1 && v <= 90) updatePomoConfig({ longBreakMins: v });
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-white text-center"
                        />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[10px] text-zinc-400 block">Rounds</span>
                        <input
                          type="number"
                          min={1}
                          max={8}
                          value={pomoConfig.roundsBeforeLongBreak}
                          onChange={(e) => {
                            const v = parseInt(e.target.value, 10);
                            if (Number.isFinite(v) && v >= 1 && v <= 8) {
                              updatePomoConfig({ roundsBeforeLongBreak: v });
                            }
                          }}
                          className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-xs font-mono text-white text-center"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-[11px] text-zinc-300 pt-1 border-t border-zinc-800/70">
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pomoConfig.autoStartBreaks}
                          onChange={(e) => updatePomoConfig({ autoStartBreaks: e.target.checked })}
                          className="accent-cyan-500 h-3 w-3"
                        />
                        <span>Auto-start breaks</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pomoConfig.autoStartFocus}
                          onChange={(e) => updatePomoConfig({ autoStartFocus: e.target.checked })}
                          className="accent-cyan-500 h-3 w-3"
                        />
                        <span>Auto-start next focus</span>
                      </label>
                      <label className="inline-flex items-center gap-1.5 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={pomoConfig.autoLogEachRound}
                          onChange={(e) => updatePomoConfig({ autoLogEachRound: e.target.checked })}
                          className="accent-emerald-500 h-3 w-3"
                        />
                        <span>Auto-log each round separately</span>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Action Buttons */}
          <div className="relative z-10 flex flex-wrap items-center justify-center gap-3">
            {!isActive ? (
              <button
                type="button"
                onClick={handleStart}
                disabled={!currentProject}
                className="flex items-center gap-2.5 px-8 py-3.5 rounded-2xl text-sm font-bold text-white shadow-xl transition hover:brightness-110 active:scale-[0.98] disabled:opacity-40 cursor-pointer"
                style={{
                  background: `linear-gradient(135deg, ${accentColor}, #4f46e5)`,
                  boxShadow: `0 12px 30px -10px ${accentColor}88`,
                }}
              >
                <Play className="h-4 w-4 fill-current" />
                <span>
                  Start{' '}
                  {isPomodoro
                    ? `Pomodoro (${pomoConfig.focusMins}/${pomoConfig.shortBreakMins})`
                    : currentMode === 'timer'
                    ? `${timerPresetMins}m Timer`
                    : 'Stopwatch'}
                </span>
              </button>
            ) : (
              <>
                {isRunning ? (
                  <button
                    type="button"
                    onClick={handlePause}
                    className="flex items-center gap-2 px-5 py-3 rounded-2xl text-sm font-semibold bg-zinc-800 hover:bg-zinc-700 text-white border border-zinc-700 transition cursor-pointer"
                  >
                    <Pause className="h-4 w-4" />
                    <span>Pause</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={handleResume}
                    className="flex items-center gap-2 px-5 py-3 rounded-2xl text-sm font-semibold text-white transition hover:brightness-110 cursor-pointer"
                    style={{ backgroundColor: accentColor }}
                  >
                    <Play className="h-4 w-4 fill-current" />
                    <span>{phaseElapsedSeconds === 0 && isPomodoro ? (isPomoBreak ? 'Start Break' : 'Start Focus') : 'Resume'}</span>
                  </button>
                )}

                {isPomodoro && draft && activePomo && (
                  <button
                    type="button"
                    onClick={() => {
                      unlockWorkoutAudio();
                      playSetCompleteTick();
                      void advancePomodoroPhase(draft, true, Date.now(), false);
                    }}
                    className={`flex items-center gap-1.5 px-4 py-3 rounded-2xl text-xs font-bold border transition cursor-pointer ${
                      isTimerOvertime
                        ? 'bg-amber-500/20 hover:bg-amber-500/30 border-amber-400/60 text-amber-200 animate-pulse'
                        : isPomoBreak
                        ? 'bg-zinc-900 hover:bg-zinc-800 border-zinc-700 text-cyan-200'
                        : 'bg-emerald-500/12 hover:bg-emerald-500/22 border-emerald-500/35 text-emerald-200'
                    }`}
                  >
                    {isPomoBreak ? (
                      <>
                        <SkipForward className="h-3.5 w-3.5" />
                        <span>{isTimerOvertime ? 'Start Next Focus' : 'Skip Break'}</span>
                      </>
                    ) : (
                      <>
                        <Coffee className="h-3.5 w-3.5" />
                        <span>
                          {(activePomo.completedRounds + 1) % activePomo.config.roundsBeforeLongBreak === 0
                            ? `${activePomo.config.longBreakMins}m Long Break`
                            : `${activePomo.config.shortBreakMins}m Break`}
                        </span>
                      </>
                    )}
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleFinishAndLog}
                  disabled={savingSession}
                  className="flex items-center gap-2 px-5 py-3 rounded-2xl text-sm font-bold bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-white shadow-lg shadow-emerald-950/50 transition disabled:opacity-50 cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  <span>
                    {savingSession
                      ? 'Logging & Syncing...'
                      : isPomodoro && elapsedSeconds < 1
                      ? 'End Session'
                      : 'Finish & Log'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={handleDiscard}
                  disabled={savingSession}
                  className="p-3 rounded-2xl bg-zinc-900 hover:bg-rose-500/15 text-zinc-400 hover:text-rose-300 border border-zinc-800 hover:border-rose-500/35 transition cursor-pointer"
                  title="Discard / Reset session"
                >
                  <RotateCcw className="h-4 w-4" />
                </button>
              </>
            )}
          </div>

          {/* Session Note + Retroactive Google Calendar Toggle */}
          <div className="relative z-10 w-full max-w-lg space-y-2.5 pt-2 border-t border-zinc-800/70">
            <input
              type="text"
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                if (draft) patchDraft((prev) => ({ ...prev, notes: e.target.value }));
              }}
              placeholder="Session note (e.g., Cardiac Electrical Physiology slides + Anki)..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-xs text-white placeholder:text-zinc-500 focus:outline-none transition"
            />

            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <label className="inline-flex items-center gap-2 text-zinc-300 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={syncToCalendar}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setSyncToCalendar(next);
                    if (draft) patchDraft((prev) => ({ ...prev, syncToCalendar: next }));
                  }}
                  className="rounded border-zinc-700 bg-zinc-900 accent-cyan-500 h-3.5 w-3.5"
                />
                <CalendarCheck2 className={`h-3.5 w-3.5 ${syncToCalendar ? 'text-emerald-400' : 'text-zinc-500'}`} />
                <span>
                  Retroactively log to Google Calendar (
                  <strong className="text-white">{currentProject?.calendar_name || 'School'}</strong>)
                </span>
              </label>
              <span className="text-[10px] text-zinc-500 hidden sm:inline">
                Press <kbd className="px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 font-mono">Space</kbd> to {isRunning ? 'pause' : 'start'}
              </span>
            </div>

            {isActive && syncToCalendar && calendarPreviewRange && currentProject && (
              <div className="text-[11px] text-emerald-300/90 bg-emerald-500/8 border border-emerald-500/20 rounded-xl px-3 py-1.5 flex items-center gap-2">
                <Calendar className="h-3 w-3 shrink-0" />
                <span className="truncate">
                  Will add <strong>📚 Study: {currentProject.name}</strong> · {calendarPreviewRange}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* RIGHT: Subjects / Projects with Latent-Style Running Totals */}
        <div className="lg:col-span-5 rounded-3xl bg-[#101017] border border-zinc-800/90 overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-zinc-800/80 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold text-white">Subjects &amp; Projects</h2>
              <p className="text-[11px] text-zinc-400">Select a project to add running study time</p>
            </div>
            <button
              type="button"
              onClick={openNewProjectModal}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-gradient-to-r from-cyan-500/20 to-indigo-500/20 hover:from-cyan-500/30 hover:to-indigo-500/30 text-cyan-200 border border-cyan-500/35 transition cursor-pointer"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </button>
          </div>

          <div className="p-3 space-y-2 max-h-[540px] overflow-y-auto">
            {loading ? (
              <div className="py-12 text-center text-xs text-zinc-500">Loading subjects...</div>
            ) : activeProjects.length === 0 ? (
              <div className="py-10 px-4 text-center space-y-2">
                <p className="text-xs text-zinc-400">No active subjects yet.</p>
                <button
                  type="button"
                  onClick={openNewProjectModal}
                  className="px-3.5 py-1.5 rounded-xl bg-cyan-500/20 border border-cyan-500/40 text-xs font-semibold text-cyan-200 cursor-pointer"
                >
                  + Add Subject / Project
                </button>
              </div>
            ) : (
              activeProjects.map((p) => {
                const isSelected = currentProject?.id === p.id;
                const liveBonus = draft && draft.projectId === p.id ? elapsedSeconds : 0;
                const displayTotal = p.total_seconds + liveBonus;
                const displayToday = p.today_seconds + liveBonus;
                const displayWeek = p.week_seconds + liveBonus;

                const goalSecs = p.target_hours ? p.target_hours * 3600 : 0;
                const goalProgressSecs =
                  p.goal_period === 'daily'
                    ? displayToday
                    : p.goal_period === 'weekly'
                    ? displayWeek
                    : displayTotal;
                const goalPct = goalSecs > 0 ? Math.min(100, Math.round((goalProgressSecs / goalSecs) * 100)) : 0;
                const goalPeriodTag =
                  p.goal_period === 'daily' ? '/day' : p.goal_period === 'weekly' ? '/wk' : ' total';

                return (
                  <div
                    key={p.id}
                    onClick={() => handleSelectProject(p)}
                    className={`group relative rounded-2xl p-3.5 border transition cursor-pointer ${
                      isSelected
                        ? 'bg-[#171724] shadow-md'
                        : 'bg-[#0C0C12] border-zinc-800/80 hover:border-zinc-700 hover:bg-[#12121B]'
                    }`}
                    style={
                      isSelected
                        ? { borderColor: `${p.color}88`, boxShadow: `0 6px 24px -14px ${p.color}80` }
                        : undefined
                    }
                  >
                    {/* Left accent bar */}
                    <div
                      className="absolute left-0 top-3 bottom-3 w-1 rounded-r-full transition-opacity"
                      style={{
                        backgroundColor: p.color,
                        opacity: isSelected ? 1 : 0.45,
                      }}
                    />

                    <div className="pl-2 flex items-start justify-between gap-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="text-base leading-none">{p.emoji}</span>
                          <span className="text-sm font-semibold text-white truncate">{p.name}</span>
                          {isSelected && isRunning && (
                            <span
                              className="text-[9px] uppercase font-bold px-1.5 py-0.5 rounded-full animate-pulse"
                              style={{ backgroundColor: `${p.color}28`, color: p.color }}
                            >
                              Live
                            </span>
                          )}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-zinc-400">
                          <span>Today: <strong className="text-zinc-200 font-mono">{formatTotalDuration(displayToday)}</strong></span>
                          <span>·</span>
                          <span>Wk: <strong className="text-zinc-200 font-mono">{formatTotalDuration(displayWeek)}</strong></span>
                          <span>·</span>
                          <span>{p.session_count}×</span>
                          {p.calendar_name !== 'School' && (
                            <span className="text-[10px] px-1.5 py-0 rounded bg-zinc-800 text-zinc-300">
                              {p.calendar_name}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <div
                          className="text-base font-bold font-mono tabular-nums tracking-tight"
                          style={{ color: isSelected ? '#ffffff' : '#e4e4e7' }}
                        >
                          {formatTotalDuration(displayTotal)}
                        </div>
                        <div className="mt-1 flex items-center justify-end gap-1 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 transition">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openManualLogModal(p.id);
                            }}
                            className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-cyan-300 cursor-pointer"
                            title={`Add time manually to ${p.name}`}
                          >
                            <Plus className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditProjectModal(p);
                            }}
                            className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white cursor-pointer"
                            title={`Edit ${p.name}`}
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleToggleArchiveProject(p);
                            }}
                            className="p-1 rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-amber-300 cursor-pointer"
                            title={`Archive ${p.name}`}
                          >
                            <Archive className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteProject(p);
                            }}
                            className="p-1 rounded-lg hover:bg-rose-500/15 text-zinc-400 hover:text-rose-400 cursor-pointer"
                            title={`Delete ${p.name}`}
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Optional Goal Progress Bar */}
                    {goalSecs > 0 && (
                      <div className="pl-2 mt-2.5 space-y-1">
                        <div className="h-1.5 w-full rounded-full bg-zinc-800/90 overflow-hidden">
                          <div
                            className="h-full rounded-full transition-all duration-500"
                            style={{
                              width: `${goalPct}%`,
                              backgroundColor: p.color,
                            }}
                          />
                        </div>
                        <div className="flex items-center justify-between text-[10px] text-zinc-500 font-mono">
                          <span>
                            {formatTotalDuration(goalProgressSecs)} / {p.target_hours}h{goalPeriodTag}
                          </span>
                          <span className={goalPct >= 100 ? 'text-emerald-400 font-semibold' : ''}>
                            {goalPct}%
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}

            {/* Archived toggle */}
            {archivedProjects.length > 0 && (
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => setShowArchived((v) => !v)}
                  className="w-full text-[11px] text-zinc-500 hover:text-zinc-300 py-1.5 cursor-pointer"
                >
                  {showArchived ? 'Hide' : 'Show'} {archivedProjects.length} archived subject{archivedProjects.length === 1 ? '' : 's'}
                </button>
                {showArchived && (
                  <div className="space-y-1.5 mt-1">
                    {archivedProjects.map((p) => (
                      <div
                        key={p.id}
                        className="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-950 border border-zinc-800/60 text-xs text-zinc-400"
                      >
                        <span className="flex items-center gap-2 truncate">
                          <span>{p.emoji}</span>
                          <span className="truncate">{p.name}</span>
                          <span className="font-mono text-zinc-500">({formatTotalDuration(p.total_seconds)})</span>
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleToggleArchiveProject(p)}
                            className="p-1 hover:text-emerald-300 cursor-pointer"
                            title="Restore"
                          >
                            <ArchiveRestore className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteProject(p)}
                            className="p-1 hover:text-rose-400 cursor-pointer"
                            title="Delete permanently"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Analytics Row: Subject Breakdown + 14-Day Stacked Bar Chart */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-6 p-5 rounded-3xl bg-[#101017] border border-zinc-800/90 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-white">Time Distribution</h3>
              <p className="text-[10px] text-zinc-500">Active focus time only · pauses excluded</p>
            </div>
            <div className="inline-flex p-0.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-[11px]">
              {(['today', 'week', 'all'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  onClick={() => setBreakdownScope(scope)}
                  className={`px-2.5 py-1 rounded-lg font-medium transition cursor-pointer ${
                    breakdownScope === scope ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {scope === 'today' ? 'Today' : scope === 'week' ? 'Week' : 'All Time'}
                </button>
              ))}
            </div>
          </div>

          {breakdownItems.total === 0 ? (
            <div className="py-6 text-center text-xs text-zinc-500">
              No study time logged for this period yet — hit Start to track your first session!
            </div>
          ) : (
            <>
              <div className="h-3.5 w-full rounded-full bg-zinc-900 overflow-hidden flex gap-0.5">
                {breakdownItems.rows.map(({ project, seconds }) => {
                  const pct = (seconds / breakdownItems.total) * 100;
                  return (
                    <div
                      key={project.id}
                      style={{ width: `${Math.max(1.5, pct)}%`, backgroundColor: project.color }}
                      className="h-full first:rounded-l-full last:rounded-r-full transition-all duration-500"
                      title={`${project.name}: ${formatTotalDuration(seconds)} (${Math.round(pct)}%)`}
                    />
                  );
                })}
              </div>

              <div className="space-y-2">
                {breakdownItems.rows.map(({ project, seconds }) => {
                  const pct = Math.round((seconds / breakdownItems.total) * 100);
                  return (
                    <div key={project.id} className="flex items-center justify-between text-xs">
                      <span className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: project.color }}
                        />
                        <span className="truncate text-zinc-200 font-medium">
                          {project.emoji} {project.name}
                        </span>
                      </span>
                      <span className="font-mono tabular-nums text-zinc-300 shrink-0">
                        {formatTotalDuration(seconds)}{' '}
                        <span className="text-zinc-500 text-[11px]">({pct}%)</span>
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>

        <div className="lg:col-span-6 p-5 rounded-3xl bg-[#101017] border border-zinc-800/90 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-sm font-semibold text-white">Last 14 Days</h3>
              <p className="text-[10px] text-zinc-500">Active focus time only · pauses excluded</p>
            </div>
            <span className="text-[11px] text-zinc-500 font-mono">
              Peak:{' '}
              {formatTotalDuration(
                Math.max(
                  0,
                  ...daily14.map((d) => d.totalSeconds + (d.date === summary.todayStr ? elapsedSeconds : 0))
                )
              )}
            </span>
          </div>

          <div className="h-36 flex items-end gap-1.5 pt-2">
            {daily14.map((d) => {
              const isToday = d.date === summary.todayStr;
              const liveTotal = d.totalSeconds + (isToday ? elapsedSeconds : 0);
              const barPct = liveTotal > 0 ? Math.max(6, (liveTotal / maxDailySeconds) * 100) : 0;
              const segments = Object.entries(d.byProject).filter(([, v]) => v > 0);
              if (isToday && draft && elapsedSeconds > 0) {
                const existingIdx = segments.findIndex(([pid]) => pid === draft.projectId);
                if (existingIdx >= 0) segments[existingIdx][1] += elapsedSeconds;
                else segments.push([draft.projectId, elapsedSeconds]);
              }
              const dayNum = d.date.slice(8);

              return (
                <div
                  key={d.date}
                  className="flex-1 h-full flex flex-col items-center justify-end gap-1.5 group"
                  title={`${d.date}: ${formatTotalDuration(liveTotal)}`}
                >
                  <div className="w-full flex-1 flex items-end justify-center">
                    {liveTotal > 0 ? (
                      <div
                        className="w-full max-w-[22px] rounded-t-lg overflow-hidden flex flex-col-reverse transition-all duration-300 group-hover:brightness-125"
                        style={{ height: `${barPct}%` }}
                      >
                        {segments.map(([pid, secs]) => {
                          const pColor = projectById.get(pid)?.color || '#06b6d4';
                          return (
                            <div
                              key={pid}
                              style={{
                                height: `${(secs / liveTotal) * 100}%`,
                                backgroundColor: pColor,
                              }}
                            />
                          );
                        })}
                      </div>
                    ) : (
                      <div className="w-full max-w-[22px] h-1 rounded-full bg-zinc-800/70" />
                    )}
                  </div>
                  <span
                    className={`text-[9px] font-mono ${
                      isToday ? 'text-cyan-300 font-bold' : 'text-zinc-500'
                    }`}
                  >
                    {dayNum}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Completed Study Sessions Feed */}
      <div className="rounded-3xl bg-[#101017] border border-zinc-800/90 overflow-hidden">
        <div className="px-5 py-4 border-b border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-white">Completed Study Sessions</h3>
            <p className="text-[11px] text-zinc-400">
              Retroactive Google Calendar timeblocks post directly under your School calendar
            </p>
          </div>
          <select
            value={historyProjectFilter}
            onChange={(e) => setHistoryProjectFilter(e.target.value)}
            aria-label="Filter sessions by subject"
            className="px-3 py-1.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-cyan-500/40 cursor-pointer"
          >
            <option value="all">All Subjects ({sessions.length})</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.emoji} {p.name} ({p.session_count})
              </option>
            ))}
          </select>
        </div>

        {filteredSessions.length === 0 ? (
          <div className="py-12 px-4 text-center text-xs text-zinc-500">
            No completed sessions yet. Start the stopwatch or timer above, and hit{' '}
            <strong className="text-zinc-300">Finish &amp; Log</strong> when you wrap up!
          </div>
        ) : (
          <div className="divide-y divide-zinc-800/60 max-h-[420px] overflow-y-auto">
            {filteredSessions.slice(0, 100).map((s) => {
              const proj = projectById.get(s.project_id);
              const color = proj?.color || '#06b6d4';
              return (
                <div
                  key={s.id}
                  className="px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-zinc-900/35 transition"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <span
                      className="mt-1.5 h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: color }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={s.project_id}
                          onChange={(e) => void handleReassignSessionProject(s.id, e.target.value)}
                          aria-label="Reassign session subject"
                          className="bg-transparent text-xs font-semibold text-white focus:outline-none cursor-pointer hover:text-cyan-200"
                        >
                          {projects.map((p) => (
                            <option key={p.id} value={p.id} className="bg-[#12121A] text-white">
                              {p.emoji} {p.name}
                            </option>
                          ))}
                        </select>
                        <span
                          className={`text-[10px] uppercase font-mono px-1.5 py-0.5 rounded border ${
                            s.mode === 'pomodoro'
                              ? 'bg-rose-500/12 border-rose-500/30 text-rose-300'
                              : 'bg-zinc-900 border-zinc-800 text-zinc-400'
                          }`}
                        >
                          {s.mode === 'pomodoro' ? '🍅 pomodoro' : s.mode}
                        </span>
                        <span className="text-[11px] text-zinc-400">
                          {formatShortDateEt(s.ended_at)} · {formatShortTimeEt(s.started_at)} – {formatShortTimeEt(s.ended_at)}
                        </span>
                        {s.paused_seconds >= 30 && (
                          <span
                            className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-zinc-900 border border-zinc-800 text-zinc-400"
                            title="Already excluded from active study duration, Time Distribution, Last 14 Days, and Google Calendar"
                          >
                            ⏸ {formatTotalDuration(s.paused_seconds)} paused excluded
                          </span>
                        )}
                      </div>
                      {s.notes && (
                        <p className="mt-0.5 text-xs text-zinc-400 truncate max-w-2xl">{s.notes}</p>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <span
                      className="px-2.5 py-1 rounded-lg text-xs font-mono font-bold tabular-nums border"
                      style={{
                        backgroundColor: `${color}15`,
                        borderColor: `${color}40`,
                        color: '#ffffff',
                      }}
                    >
                      {formatTotalDuration(s.duration_seconds, true)}
                    </span>

                    <button
                      type="button"
                      onClick={() => void handleEditSessionDuration(s)}
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-cyan-300 hover:bg-cyan-500/10 transition cursor-pointer"
                      title="Edit active study duration (also updates Google Calendar block)"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>

                    {s.calendar_synced ? (
                      <span
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-emerald-500/12 text-emerald-300 border border-emerald-500/30"
                        title={`Posted retroactively to Google Calendar (${s.calendar_name})`}
                      >
                        <Check className="h-3 w-3" />
                        <span>{s.calendar_name} Cal</span>
                      </span>
                    ) : (
                      <button
                        type="button"
                        disabled={syncingSessionId === s.id}
                        onClick={() => void handleSyncSessionCalendar(s)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-cyan-500/12 hover:bg-cyan-500/22 text-cyan-200 border border-cyan-500/30 transition disabled:opacity-50 cursor-pointer"
                        title={s.calendar_error || `Post retroactive timeblock to ${s.calendar_name} calendar`}
                      >
                        <CalendarPlus className="h-3 w-3" />
                        <span>{syncingSessionId === s.id ? 'Syncing...' : 'Sync to Cal'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={deletingSessionId === s.id}
                      onClick={() => void handleDeleteSession(s)}
                      className="p-1.5 rounded-lg text-zinc-500 hover:text-rose-400 hover:bg-rose-500/10 transition cursor-pointer"
                      title="Delete session"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create / Edit Subject Modal */}
      {projectModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setProjectModalOpen(false)}
        >
          <form
            onSubmit={handleSaveProject}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-[#12121A] border border-zinc-800 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">
                {editingProject ? 'Edit Subject / Project' : 'New Subject / Project'}
              </h3>
              <button
                type="button"
                onClick={() => setProjectModalOpen(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Name</label>
              <input
                type="text"
                required
                autoFocus
                value={projName}
                onChange={(e) => setProjName(e.target.value)}
                placeholder="e.g., Cardiology, Anatomy Lab, Ophthalmology Research..."
                className="w-full px-3.5 py-2.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 focus:border-cyan-500/50 text-sm text-white focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Icon</label>
              <div className="flex flex-wrap gap-1.5">
                {STUDY_EMOJI_OPTIONS.map((em) => (
                  <button
                    key={em}
                    type="button"
                    onClick={() => setProjEmoji(em)}
                    className={`h-8 w-8 rounded-lg flex items-center justify-center text-base border transition cursor-pointer ${
                      projEmoji === em
                        ? 'bg-zinc-800 border-cyan-400 scale-105'
                        : 'bg-[#0A0A0F] border-zinc-800 hover:border-zinc-700'
                    }`}
                  >
                    {em}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Accent Color</label>
              <div className="flex flex-wrap gap-2">
                {STUDY_COLOR_PALETTE.map((c) => (
                  <button
                    key={c.hex}
                    type="button"
                    onClick={() => setProjColor(c.hex)}
                    title={c.name}
                    className={`h-7 w-7 rounded-full transition cursor-pointer flex items-center justify-center ${
                      projColor === c.hex ? 'ring-2 ring-white ring-offset-2 ring-offset-[#12121A]' : 'opacity-80 hover:opacity-100'
                    }`}
                    style={{ backgroundColor: c.hex }}
                  >
                    {projColor === c.hex && <Check className="h-3.5 w-3.5 text-white" />}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">Goal Hours (optional)</label>
                <input
                  type="number"
                  min={0.5}
                  max={1000}
                  step="0.5"
                  value={projTargetHours}
                  onChange={(e) => setProjTargetHours(e.target.value)}
                  placeholder="e.g., 15"
                  className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white focus:outline-none focus:border-cyan-500/50"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">Goal Period</label>
                <select
                  value={projGoalPeriod}
                  onChange={(e) => setProjGoalPeriod(e.target.value as StudyGoalPeriod)}
                  className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white focus:outline-none cursor-pointer"
                >
                  <option value="daily">Daily</option>
                  <option value="weekly">Weekly</option>
                  <option value="total">All-Time Target</option>
                </select>
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Google Calendar for Retroactive Blocks</label>
              <select
                value={projCalendar}
                onChange={(e) => setProjCalendar(e.target.value as StudyCalendarName)}
                className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white focus:outline-none cursor-pointer"
              >
                {CALENDAR_OPTIONS.map((cal) => (
                  <option key={cal} value={cal}>
                    {cal} {cal === 'School' ? '(Default)' : ''}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setProjectModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingProject || !projName.trim()}
                className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-gradient-to-r from-cyan-500 to-indigo-500 hover:from-cyan-400 hover:to-indigo-400 disabled:opacity-50 cursor-pointer"
              >
                {savingProject ? 'Saving...' : editingProject ? 'Save Changes' : 'Create Subject'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Retroactive Time Log Modal */}
      {manualModalOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
          onClick={() => setManualModalOpen(false)}
        >
          <form
            onSubmit={handleSaveManualLog}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-3xl bg-[#12121A] border border-zinc-800 p-6 space-y-4 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-white">Log Past Study Time</h3>
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Subject / Project</label>
              <select
                required
                value={manualProjectId}
                onChange={(e) => setManualProjectId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white focus:outline-none cursor-pointer"
              >
                {activeProjects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.emoji} {p.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">Hours</label>
                <input
                  type="number"
                  min={0}
                  max={16}
                  value={manualHours}
                  onChange={(e) => setManualHours(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs font-mono text-white"
                />
              </div>
              <div className="space-y-1.5">
                <label className="text-xs font-medium text-zinc-300">Minutes</label>
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={manualMinutes}
                  onChange={(e) => setManualMinutes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs font-mono text-white"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {[15, 30, 45, 60, 90, 120].map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setManualHours(String(Math.floor(m / 60)));
                    setManualMinutes(String(m % 60));
                  }}
                  className="px-2.5 py-1 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-mono text-zinc-300 cursor-pointer"
                >
                  {m >= 60 ? `${m / 60}h` : `${m}m`}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-400">Date</label>
                <input
                  type="date"
                  value={manualDate}
                  onChange={(e) => setManualDate(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white"
                />
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-400">Time is</label>
                <select
                  value={manualAnchor}
                  onChange={(e) => setManualAnchor(e.target.value as 'end' | 'start')}
                  className="w-full px-2.5 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white cursor-pointer"
                >
                  <option value="end">End time</option>
                  <option value="start">Start time</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[11px] font-medium text-zinc-400">Time (ET)</label>
                <input
                  type="time"
                  value={manualTime}
                  onChange={(e) => setManualTime(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="text-xs font-medium text-zinc-300">Note (optional)</label>
              <input
                type="text"
                value={manualNotes}
                onChange={(e) => setManualNotes(e.target.value)}
                placeholder="What did you cover?"
                className="w-full px-3 py-2 rounded-xl bg-[#0A0A0F] border border-zinc-800 text-xs text-white focus:outline-none focus:border-cyan-500/50"
              />
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-zinc-300 cursor-pointer select-none">
              <input
                type="checkbox"
                checked={manualSyncCal}
                onChange={(e) => setManualSyncCal(e.target.checked)}
                className="rounded border-zinc-700 bg-zinc-900 accent-cyan-500 h-3.5 w-3.5"
              />
              <span>
                Add retroactive block to Google Calendar (
                <strong className="text-white">
                  {projectById.get(manualProjectId)?.calendar_name || 'School'}
                </strong>
                )
              </span>
            </label>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setManualModalOpen(false)}
                className="px-4 py-2 rounded-xl text-xs font-medium text-zinc-400 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingManual}
                className="px-5 py-2 rounded-xl text-xs font-bold text-white bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 disabled:opacity-50 cursor-pointer"
              >
                {savingManual ? 'Logging...' : 'Add Study Time'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Full-Screen StandBy OLED Always-On Desk Clock Mode (keeps iPhone screen awake!) */}
      <DeskClockMode
        open={deskModeOpen}
        onClose={() => {
          setDeskModeOpen(false);
          void loadData();
        }}
        projects={activeProjects}
        selectedProjectId={currentProject?.id || ''}
        onSelectProjectId={(id) => {
          const found = projectById.get(id);
          if (found) handleSelectProject(found);
        }}
        todayLoggedSeconds={summary.todaySeconds}
      />
    </div>
  );
}
