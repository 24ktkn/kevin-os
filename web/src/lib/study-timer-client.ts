'use client';

import {
  ActiveStudyDraft,
  DEFAULT_POMODORO_CONFIG,
  PomodoroConfig,
  PomodoroPhase,
  StudyCalendarName,
} from '@/types/study';

export const ACTIVE_STUDY_STORAGE_KEY = 'kevin_os_active_study_timer_v1';
export const ACTIVE_STUDY_UPDATED_AT_KEY = 'kevin_os_active_study_updated_at_v1';
export const ACTIVE_STUDY_EVENT = 'kevin-os-active-study-timer-changed';
export const STUDY_SESSION_LOGGED_EVENT = 'kevin-os-study-session-logged';
export const POMODORO_CONFIG_STORAGE_KEY = 'kevin_os_pomodoro_config_v1';
export const STUDY_PROJECTS_CACHE_KEY = 'kevin_os_study_projects_cache_v1';

export interface StudyProjectLite {
  id: string;
  name: string;
  emoji: string;
  color: string;
  calendar_name: StudyCalendarName;
  is_archived?: boolean;
  total_seconds?: number;
}

export interface StudyDraftDisplayState {
  isRunning: boolean;
  isPomo: boolean;
  isPomoBreak: boolean;
  pomoPhase: PomodoroPhase;
  isCountdown: boolean;
  isTimerDone: boolean;
  phaseElapsed: number;
  totalFocusSeconds: number;
  targetSeconds: number;
  progress: number; // 0..1
  displayClock: string;
  label: string;
  sublabel: string;
  emoji: string;
  accentColor: string;
  pomoRound: number;
  pomoTotalRounds: number;
  pomoCompletedInCycle: number;
}

export function loadStudyProjectsCacheLocal(): StudyProjectLite[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(STUDY_PROJECTS_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p) => p && typeof p.id === 'string' && !p.is_archived);
  } catch {
    return [];
  }
}

export function saveStudyProjectsCacheLocal(projects: StudyProjectLite[]): void {
  if (typeof window === 'undefined') return;
  try {
    const compact = projects
      .filter((p) => p && !p.is_archived)
      .map((p) => ({
        id: p.id,
        name: p.name,
        emoji: p.emoji,
        color: p.color,
        calendar_name: p.calendar_name || 'School',
        is_archived: false,
        total_seconds: p.total_seconds || 0,
      }));
    window.localStorage.setItem(STUDY_PROJECTS_CACHE_KEY, JSON.stringify(compact));
  } catch {
    // ignore storage errors
  }
}

export async function fetchStudyProjectsLite(): Promise<StudyProjectLite[]> {
  try {
    const res = await fetch('/api/school/study-timer', { cache: 'no-store' });
    const data = await res.json();
    if (data?.success && Array.isArray(data.projects)) {
      const active = (data.projects as StudyProjectLite[]).filter((p) => !p.is_archived);
      saveStudyProjectsCacheLocal(active);
      return active;
    }
  } catch {
    // fall back to cache
  }
  return loadStudyProjectsCacheLocal();
}

export function loadPomodoroConfigLocal(): PomodoroConfig {
  if (typeof window === 'undefined') return { ...DEFAULT_POMODORO_CONFIG };
  try {
    const raw = window.localStorage.getItem(POMODORO_CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_POMODORO_CONFIG };
    const p = JSON.parse(raw) as Partial<PomodoroConfig>;
    return {
      focusMins: Math.min(180, Math.max(1, Number(p.focusMins) || DEFAULT_POMODORO_CONFIG.focusMins)),
      shortBreakMins: Math.min(60, Math.max(1, Number(p.shortBreakMins) || DEFAULT_POMODORO_CONFIG.shortBreakMins)),
      longBreakMins: Math.min(90, Math.max(1, Number(p.longBreakMins) || DEFAULT_POMODORO_CONFIG.longBreakMins)),
      roundsBeforeLongBreak: Math.min(8, Math.max(1, Math.round(Number(p.roundsBeforeLongBreak) || DEFAULT_POMODORO_CONFIG.roundsBeforeLongBreak))),
      autoStartBreaks: Boolean(p.autoStartBreaks),
      autoStartFocus: Boolean(p.autoStartFocus),
      autoLogEachRound: Boolean(p.autoLogEachRound),
    };
  } catch {
    return { ...DEFAULT_POMODORO_CONFIG };
  }
}

export function savePomodoroConfigLocal(cfg: PomodoroConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(POMODORO_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

export function loadActiveStudyDraftLocal(): ActiveStudyDraft | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ACTIVE_STUDY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as ActiveStudyDraft;
    if (!parsed || typeof parsed !== 'object' || !parsed.projectId) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function getActiveStudyUpdatedAtLocal(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const raw = window.localStorage.getItem(ACTIVE_STUDY_UPDATED_AT_KEY);
    const n = Number(raw);
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function pushActiveStudyDraftRemote(
  draft: ActiveStudyDraft | null,
  updatedAtMs: number
): void {
  if (typeof window === 'undefined') return;
  try {
    void fetch('/api/school/study-timer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      keepalive: true,
      body: JSON.stringify({
        action: 'sync_active_draft',
        draft,
        updatedAtMs,
      }),
    }).catch(() => {});
  } catch {
    // non-fatal when offline
  }
}

export function applyRemoteActiveStudyState(
  remoteDraft: ActiveStudyDraft | null | undefined,
  remoteUpdatedAtMs: number
): { changed: boolean; draft: ActiveStudyDraft | null } {
  const localTs = getActiveStudyUpdatedAtLocal();
  const localDraft = loadActiveStudyDraftLocal();

  if (remoteUpdatedAtMs > localTs) {
    saveActiveStudyDraftLocal(remoteDraft ?? null, {
      skipRemote: true,
      updatedAtMs: remoteUpdatedAtMs,
    });
    return { changed: true, draft: remoteDraft ?? null };
  }

  // If remote has never been initialized (or is older) and local has an active draft, push local up so other devices see it
  if (localDraft && localTs > remoteUpdatedAtMs) {
    pushActiveStudyDraftRemote(localDraft, localTs || Date.now());
  }

  return { changed: false, draft: localDraft };
}

export async function pullActiveStudyDraftRemote(): Promise<{
  ok: boolean;
  changed: boolean;
  draft: ActiveStudyDraft | null;
  syncedAtMs: number;
}> {
  if (typeof window === 'undefined') {
    return { ok: false, changed: false, draft: null, syncedAtMs: 0 };
  }
  try {
    const res = await fetch('/api/school/study-timer?draftOnly=1', { cache: 'no-store' });
    const data = await res.json();
    if (!data?.success) {
      return { ok: false, changed: false, draft: loadActiveStudyDraftLocal(), syncedAtMs: 0 };
    }
    const remoteDraft =
      data.activeDraft && typeof data.activeDraft === 'object' && data.activeDraft.projectId
        ? (data.activeDraft as ActiveStudyDraft)
        : null;
    const remoteTs = Number(data.activeDraftUpdatedAtMs) || 0;
    const applied = applyRemoteActiveStudyState(remoteDraft, remoteTs);
    return {
      ok: true,
      changed: applied.changed,
      draft: applied.draft,
      syncedAtMs: Date.now(),
    };
  } catch {
    return { ok: false, changed: false, draft: loadActiveStudyDraftLocal(), syncedAtMs: 0 };
  }
}

export function saveActiveStudyDraftLocal(
  draft: ActiveStudyDraft | null,
  opts?: { skipRemote?: boolean; updatedAtMs?: number }
): void {
  if (typeof window === 'undefined') return;
  const ts =
    opts?.updatedAtMs && Number.isFinite(opts.updatedAtMs)
      ? Math.floor(opts.updatedAtMs)
      : Date.now();
  const stampedDraft = draft ? { ...draft, updatedAtMs: ts } : null;
  try {
    if (!stampedDraft) {
      window.localStorage.removeItem(ACTIVE_STUDY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ACTIVE_STUDY_STORAGE_KEY, JSON.stringify(stampedDraft));
    }
    window.localStorage.setItem(ACTIVE_STUDY_UPDATED_AT_KEY, String(ts));
    window.dispatchEvent(new CustomEvent(ACTIVE_STUDY_EVENT));
  } catch {
    // ignore storage quota failures
  }
  if (!opts?.skipRemote) {
    pushActiveStudyDraftRemote(stampedDraft, ts);
  }
}

/**
 * Exact wall-clock elapsed active study seconds (excluding paused intervals).
 */
export function computeDraftElapsedSeconds(draft: ActiveStudyDraft | null, nowMs = Date.now()): number {
  if (!draft) return 0;
  const base = Math.max(0, Number(draft.accumulatedSeconds) || 0);
  if (draft.runningSinceMs && Number.isFinite(draft.runningSinceMs)) {
    const delta = Math.max(0, (nowMs - draft.runningSinceMs) / 1000);
    return Math.floor(base + delta);
  }
  return Math.floor(base);
}

/**
 * Total active FOCUS study seconds that have NOT yet been saved to the server.
 * For Pomodoro mode, excludes short/long break phases and sums all banked unlogged focus rounds
 * plus the currently running focus phase!
 */
export function computeDraftTotalFocusSeconds(draft: ActiveStudyDraft | null, nowMs = Date.now()): number {
  if (!draft) return 0;
  const phaseElapsed = computeDraftElapsedSeconds(draft, nowMs);
  if (draft.mode === 'pomodoro' && draft.pomo) {
    const banked = Math.max(0, Math.floor(draft.pomo.bankedFocusSeconds || 0));
    return draft.pomo.phase === 'focus' ? banked + phaseElapsed : banked;
  }
  return phaseElapsed;
}

/**
 * Exact wall-clock paused seconds accumulated during the session.
 */
export function computeDraftPausedSeconds(draft: ActiveStudyDraft | null, nowMs = Date.now()): number {
  if (!draft) return 0;
  const base = Math.max(0, Number(draft.pausedAccumulatedSeconds) || 0);
  if (draft.pausedSinceMs && Number.isFinite(draft.pausedSinceMs) && !draft.runningSinceMs) {
    const delta = Math.max(0, (nowMs - draft.pausedSinceMs) / 1000);
    return Math.floor(base + delta);
  }
  return Math.floor(base);
}

/**
 * Formats seconds into crisp monospace `HH:MM:SS` (or `MM:SS` when under 1h unless forceHours=true).
 */
export function formatTimerClock(totalSeconds: number, forceHours = false): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0 || forceHours) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

/**
 * Formats running totals in Latent-style compact human strings (`14h 35m`, `48m`, `0m`).
 */
export function formatTotalDuration(totalSeconds: number, showSecondsIfSmall = false): string {
  const s = Math.max(0, Math.round(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h 0m`;
  if (mins > 0) return `${mins}m`;
  if (showSecondsIfSmall && secs > 0) return `${secs}s`;
  return '0m';
}

export function formatShortTimeEt(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
    }).format(d);
  } catch {
    return '';
  }
}

export function formatShortDateEt(isoStr: string): string {
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      month: 'short',
      day: 'numeric',
    }).format(d);
  } catch {
    return '';
  }
}

export function getStudyDraftDisplayState(
  draft: ActiveStudyDraft,
  nowMs = Date.now()
): StudyDraftDisplayState {
  const isRunning = Boolean(draft.runningSinceMs);
  const phaseElapsed = computeDraftElapsedSeconds(draft, nowMs);
  const totalFocusSeconds = computeDraftTotalFocusSeconds(draft, nowMs);
  const isPomo = draft.mode === 'pomodoro' && Boolean(draft.pomo);
  const pomoPhase: PomodoroPhase = draft.pomo?.phase || 'focus';
  const isPomoBreak = isPomo && pomoPhase !== 'focus';
  const isCountdown = draft.mode === 'timer' || isPomo;
  const targetSeconds = Math.max(0, draft.targetSeconds || 0);
  const isTimerDone = isCountdown && targetSeconds > 0 && phaseElapsed >= targetSeconds;

  const displayClock = isCountdown
    ? isTimerDone
      ? `+${formatTimerClock(phaseElapsed - targetSeconds)}`
      : formatTimerClock(Math.max(0, targetSeconds - phaseElapsed))
    : formatTimerClock(phaseElapsed, phaseElapsed >= 3600);

  const progress = isCountdown
    ? targetSeconds > 0
      ? Math.min(1, phaseElapsed / targetSeconds)
      : 0
    : ((draft.accumulatedSeconds +
        (draft.runningSinceMs ? Math.max(0, (nowMs - draft.runningSinceMs) / 1000) : 0)) %
        60) /
      60;

  const accentColor = isTimerDone
    ? '#f59e0b'
    : isPomoBreak
    ? pomoPhase === 'long_break'
      ? '#0ea5e9'
      : '#10b981'
    : draft.projectColor || '#06b6d4';

  const emoji = isPomoBreak
    ? pomoPhase === 'long_break'
      ? '🌿'
      : '☕'
    : draft.projectEmoji || '📚';

  const label = isPomoBreak
    ? pomoPhase === 'long_break'
      ? 'Long Break'
      : 'Short Break'
    : draft.projectName;

  const pomoTotalRounds = Math.max(1, draft.pomo?.config.roundsBeforeLongBreak || 4);
  const pomoRound = draft.pomo?.currentRound || 1;
  const pomoCompletedInCycle = draft.pomo
    ? pomoPhase === 'long_break'
      ? pomoTotalRounds
      : draft.pomo.completedRounds % pomoTotalRounds
    : 0;

  let sublabel = 'Studying';
  if (isTimerDone) {
    sublabel = isPomoBreak
      ? 'Break done · Start focus'
      : isPomo
      ? 'Round done · Take break'
      : 'Timer done · Finish & log';
  } else if (!isRunning) {
    sublabel = isPomo
      ? `Paused · Round ${pomoRound}/${pomoTotalRounds}`
      : `Paused · ${formatTimerClock(phaseElapsed)}`;
  } else if (isPomoBreak) {
    sublabel = `Next: ${draft.projectName}`;
  } else if (isPomo) {
    sublabel = `Pomodoro ${pomoRound}/${pomoTotalRounds} · Focus`;
  } else if (draft.mode === 'timer') {
    sublabel = 'Countdown · Focusing';
  } else {
    sublabel = 'Stopwatch · Focusing';
  }

  return {
    isRunning,
    isPomo,
    isPomoBreak,
    pomoPhase,
    isCountdown,
    isTimerDone,
    phaseElapsed,
    totalFocusSeconds,
    targetSeconds,
    progress,
    displayClock,
    label,
    sublabel,
    emoji,
    accentColor,
    pomoRound,
    pomoTotalRounds,
    pomoCompletedInCycle,
  };
}

export function createStudyDraft(opts: {
  project: Pick<StudyProjectLite, 'id' | 'name' | 'emoji' | 'color'>;
  mode: 'stopwatch' | 'timer' | 'pomodoro';
  targetMins?: number;
  pomoConfig?: PomodoroConfig;
  notes?: string;
  syncToCalendar?: boolean;
  chimeEnabled?: boolean;
  nowMs?: number;
}): ActiveStudyDraft {
  const now = opts.nowMs ?? Date.now();
  const cfg = opts.pomoConfig ? { ...opts.pomoConfig } : loadPomodoroConfigLocal();
  const isPomo = opts.mode === 'pomodoro';
  const targetSeconds = isPomo
    ? Math.max(1, cfg.focusMins) * 60
    : Math.max(1, opts.targetMins || 25) * 60;

  const draft: ActiveStudyDraft = {
    projectId: opts.project.id,
    projectName: opts.project.name,
    projectEmoji: opts.project.emoji || '📚',
    projectColor: opts.project.color || '#06b6d4',
    mode: opts.mode,
    targetSeconds,
    firstStartedAtIso: new Date(now).toISOString(),
    accumulatedSeconds: 0,
    runningSinceMs: now,
    pausedAccumulatedSeconds: 0,
    pausedSinceMs: null,
    notes: opts.notes || '',
    syncToCalendar: opts.syncToCalendar !== false,
    chimeEnabled: opts.chimeEnabled !== false,
    chimePlayed: false,
    ...(isPomo
      ? {
          pomo: {
            phase: 'focus' as PomodoroPhase,
            currentRound: 1,
            completedRounds: 0,
            unloggedRounds: 0,
            bankedFocusSeconds: 0,
            config: cfg,
          },
        }
      : {}),
  };
  saveActiveStudyDraftLocal(draft);
  return draft;
}

export function pauseStudyDraft(draft: ActiveStudyDraft, nowMs = Date.now()): ActiveStudyDraft {
  if (!draft.runningSinceMs) return draft;
  const added = Math.max(0, (nowMs - draft.runningSinceMs) / 1000);
  const next: ActiveStudyDraft = {
    ...draft,
    accumulatedSeconds: draft.accumulatedSeconds + added,
    runningSinceMs: null,
    pausedSinceMs: nowMs,
  };
  saveActiveStudyDraftLocal(next);
  return next;
}

export function resumeStudyDraft(draft: ActiveStudyDraft, nowMs = Date.now()): ActiveStudyDraft {
  if (draft.runningSinceMs) return draft;
  const addedPause = draft.pausedSinceMs ? Math.max(0, (nowMs - draft.pausedSinceMs) / 1000) : 0;
  const next: ActiveStudyDraft = {
    ...draft,
    runningSinceMs: nowMs,
    pausedAccumulatedSeconds: draft.pausedAccumulatedSeconds + addedPause,
    pausedSinceMs: null,
  };
  saveActiveStudyDraftLocal(next);
  return next;
}

export async function advanceStudyDraftPomodoro(
  fromDraft: ActiveStudyDraft,
  opts: {
    autoStartNext?: boolean;
    skipCurrent?: boolean;
    calendarName?: StudyCalendarName;
    nowMs?: number;
  } = {}
): Promise<{ nextDraft: ActiveStudyDraft; toastMessage?: string }> {
  if (fromDraft.mode !== 'pomodoro' || !fromDraft.pomo) {
    return { nextDraft: fromDraft };
  }
  const now = opts.nowMs ?? Date.now();
  const autoStartNext = opts.autoStartNext !== false;
  const skipCurrent = Boolean(opts.skipCurrent);
  const pState = fromDraft.pomo;
  const cfg = pState.config;

  if (pState.phase === 'focus') {
    const roundFocusSecs = skipCurrent ? 0 : computeDraftElapsedSeconds(fromDraft, now);
    const countedRound = roundFocusSecs >= 30 || !skipCurrent;
    const nextCompleted =
      countedRound && roundFocusSecs > 0 ? pState.completedRounds + 1 : pState.completedRounds;
    const isLongBreak =
      nextCompleted > 0 && nextCompleted % Math.max(1, cfg.roundsBeforeLongBreak) === 0;
    const nextPhase: PomodoroPhase = isLongBreak ? 'long_break' : 'short_break';
    const nextTargetSecs = (isLongBreak ? cfg.longBreakMins : cfg.shortBreakMins) * 60;

    let nextBanked = pState.bankedFocusSeconds + roundFocusSecs;
    let nextUnloggedRounds =
      roundFocusSecs > 0 ? pState.unloggedRounds + 1 : pState.unloggedRounds;
    let toastMessage: string | undefined;

    if (cfg.autoLogEachRound && roundFocusSecs >= 30) {
      const targetCal = opts.calendarName || 'School';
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
        if (data?.success) {
          nextBanked = 0;
          nextUnloggedRounds = 0;
          toastMessage = `Auto-logged ${formatTotalDuration(roundFocusSecs, true)} to ${fromDraft.projectName}${
            data.calendarSynced ? ` & Google Calendar` : ''
          }`;
          if (typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent(STUDY_SESSION_LOGGED_EVENT, { detail: data }));
          }
        }
      } catch {
        // preserve bankedFocusSeconds locally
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
    saveActiveStudyDraftLocal(nextDraft);
    return {
      nextDraft,
      toastMessage:
        toastMessage ||
        (isLongBreak
          ? `🌿 ${cfg.longBreakMins}m Long Break ${autoStartNext ? 'started' : 'ready'}`
          : `☕ ${cfg.shortBreakMins}m Short Break ${autoStartNext ? 'started' : 'ready'}`),
    };
  }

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
  saveActiveStudyDraftLocal(nextDraft);
  return {
    nextDraft,
    toastMessage: `🍅 Focus Round #${nextRound} ${autoStartNext ? 'started' : 'ready'}`,
  };
}

export async function finishAndLogStudyDraft(
  draft: ActiveStudyDraft,
  opts: {
    calendarName?: StudyCalendarName;
    notesOverride?: string;
    nowMs?: number;
  } = {}
): Promise<{ ok: boolean; message: string; calendarSynced?: boolean; error?: string }> {
  const now = opts.nowMs ?? Date.now();
  const finalElapsed = computeDraftTotalFocusSeconds(draft, now);
  const finalPaused = computeDraftPausedSeconds(draft, now);

  if (draft.mode === 'pomodoro' && draft.pomo && finalElapsed < 1) {
    saveActiveStudyDraftLocal(null);
    return {
      ok: true,
      message: 'Pomodoro ended (completed rounds were already logged).',
    };
  }

  const safeFinalElapsed = Math.max(1, finalElapsed);
  const endIso = new Date(now).toISOString();
  const startIso = new Date(now - Math.max(60, safeFinalElapsed) * 1000).toISOString();
  const targetCal: StudyCalendarName = opts.calendarName || 'School';

  let finalNotes = (opts.notesOverride ?? draft.notes ?? '').trim();
  if (draft.mode === 'pomodoro' && draft.pomo) {
    const currentFocusActive =
      draft.pomo.phase === 'focus' && computeDraftElapsedSeconds(draft, now) >= 30 ? 1 : 0;
    const roundsLogged = Math.max(1, draft.pomo.unloggedRounds + currentFocusActive);
    const tag = `Pomodoro · ${roundsLogged} round${roundsLogged === 1 ? '' : 's'} (${draft.pomo.config.focusMins}/${draft.pomo.config.shortBreakMins})`;
    finalNotes = finalNotes ? `${finalNotes} · ${tag}` : tag;
  }

  try {
    const res = await fetch('/api/school/study-timer', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'log_session',
        project_id: draft.projectId,
        mode: draft.mode,
        duration_seconds: safeFinalElapsed,
        paused_seconds: finalPaused,
        target_seconds:
          draft.mode === 'timer'
            ? draft.targetSeconds
            : draft.mode === 'pomodoro' && draft.pomo
            ? draft.pomo.config.focusMins * 60
            : null,
        started_at: startIso,
        ended_at: endIso,
        notes: finalNotes,
        sync_to_calendar: draft.syncToCalendar !== false,
        calendar_name: targetCal,
      }),
    });
    const data = await res.json();
    if (!data?.success) {
      return { ok: false, message: data?.error || 'Failed to save study session.', error: data?.error };
    }
    saveActiveStudyDraftLocal(null);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(STUDY_SESSION_LOGGED_EVENT, { detail: data }));
    }
    const loggedStr = formatTotalDuration(safeFinalElapsed, true);
    const calSuffix = draft.syncToCalendar !== false && data.calendarSynced ? ` + Calendar (${targetCal})` : '';
    return {
      ok: true,
      calendarSynced: Boolean(data.calendarSynced),
      message: `Logged ${loggedStr} to ${draft.projectEmoji} ${draft.projectName}${calSuffix}!`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Network error saving study session.';
    return { ok: false, message: msg, error: msg };
  }
}
