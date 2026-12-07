'use client';

import { ActiveStudyDraft, DEFAULT_POMODORO_CONFIG, PomodoroConfig } from '@/types/study';

export const ACTIVE_STUDY_STORAGE_KEY = 'kevin_os_active_study_timer_v1';
export const ACTIVE_STUDY_EVENT = 'kevin-os-active-study-timer-changed';
export const POMODORO_CONFIG_STORAGE_KEY = 'kevin_os_pomodoro_config_v1';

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

export function saveActiveStudyDraftLocal(draft: ActiveStudyDraft | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!draft) {
      window.localStorage.removeItem(ACTIVE_STUDY_STORAGE_KEY);
    } else {
      window.localStorage.setItem(ACTIVE_STUDY_STORAGE_KEY, JSON.stringify(draft));
    }
    window.dispatchEvent(new CustomEvent(ACTIVE_STUDY_EVENT));
  } catch {
    // ignore storage quota failures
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
