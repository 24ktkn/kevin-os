export type StudyTimerMode = 'stopwatch' | 'timer' | 'pomodoro' | 'manual';

export type PomodoroPhase = 'focus' | 'short_break' | 'long_break';

export interface PomodoroConfig {
  focusMins: number;
  shortBreakMins: number;
  longBreakMins: number;
  roundsBeforeLongBreak: number;
  autoStartBreaks: boolean;
  autoStartFocus: boolean;
  autoLogEachRound: boolean;
}

export interface ActivePomodoroState {
  phase: PomodoroPhase;
  currentRound: number; // 1-based focus round index within cycle
  completedRounds: number; // total completed focus rounds in this sitting (unlogged + logged)
  unloggedRounds: number; // completed focus rounds not yet sent to API
  bankedFocusSeconds: number; // active focus seconds from completed unlogged rounds
  config: PomodoroConfig;
}

export const DEFAULT_POMODORO_CONFIG: PomodoroConfig = {
  focusMins: 25,
  shortBreakMins: 5,
  longBreakMins: 15,
  roundsBeforeLongBreak: 4,
  autoStartBreaks: false,
  autoStartFocus: false,
  autoLogEachRound: false,
};

export const POMODORO_PRESETS: Array<{
  label: string;
  sublabel: string;
  focusMins: number;
  shortBreakMins: number;
  longBreakMins: number;
  roundsBeforeLongBreak: number;
}> = [
  { label: '25 / 5', sublabel: 'Classic', focusMins: 25, shortBreakMins: 5, longBreakMins: 15, roundsBeforeLongBreak: 4 },
  { label: '50 / 10', sublabel: 'Deep Study', focusMins: 50, shortBreakMins: 10, longBreakMins: 20, roundsBeforeLongBreak: 3 },
  { label: '90 / 20', sublabel: 'Ultradian', focusMins: 90, shortBreakMins: 20, longBreakMins: 30, roundsBeforeLongBreak: 2 },
];

export type StudyGoalPeriod = 'total' | 'weekly' | 'daily';

export type StudyCalendarName = 'School' | 'Kevin Nguyen' | 'Volunteering' | 'Family';

export interface StudyProject {
  id: string;
  name: string;
  emoji: string;
  color: string; // hex e.g. '#06b6d4'
  target_hours: number | null; // optional goal in hours
  goal_period: StudyGoalPeriod;
  calendar_name: StudyCalendarName;
  is_archived: boolean;
  sort_order: number;
  created_at: string;
  updated_at: string;
}

export interface StudyTimerSession {
  id: string;
  project_id: string;
  mode: StudyTimerMode;
  started_at: string; // ISO string (retroactive active-block start or manual start)
  ended_at: string; // ISO string (completion time)
  duration_seconds: number; // active studied seconds (excluding pauses)
  paused_seconds: number;
  target_seconds: number | null; // countdown preset if mode === 'timer'
  notes: string;
  calendar_name: StudyCalendarName;
  calendar_event_id: string | null;
  calendar_synced: boolean;
  calendar_error?: string | null;
  created_at: string;
}

export interface StudyProjectWithStats extends StudyProject {
  total_seconds: number;
  today_seconds: number;
  week_seconds: number;
  session_count: number;
  last_studied_at: string | null;
}

/**
 * Local persistent draft so a running stopwatch or countdown timer survives
 * route switches, tab closures, browser reloads, and laptop sleep without drifting.
 */
export interface ActiveStudyDraft {
  projectId: string;
  projectName: string;
  projectEmoji: string;
  projectColor: string;
  mode: 'stopwatch' | 'timer' | 'pomodoro';
  targetSeconds: number; // current phase/countdown target in seconds
  firstStartedAtIso: string; // wall-clock ISO when first started
  accumulatedSeconds: number; // active seconds banked in CURRENT phase before runningSinceMs
  runningSinceMs: number | null; // epoch ms when currently running, null when paused
  pausedAccumulatedSeconds: number;
  pausedSinceMs: number | null;
  notes: string;
  syncToCalendar: boolean;
  chimeEnabled: boolean;
  chimePlayed: boolean;
  updatedAtMs?: number;
  pomo?: ActivePomodoroState;
}

export const STUDY_COLOR_PALETTE: Array<{ name: string; hex: string }> = [
  { name: 'Rose', hex: '#f43f5e' },
  { name: 'Cyan', hex: '#06b6d4' },
  { name: 'Violet', hex: '#8b5cf6' },
  { name: 'Emerald', hex: '#10b981' },
  { name: 'Amber', hex: '#f59e0b' },
  { name: 'Indigo', hex: '#6366f1' },
  { name: 'Sky', hex: '#0ea5e9' },
  { name: 'Pink', hex: '#ec4899' },
  { name: 'Teal', hex: '#14b8a6' },
  { name: 'Orange', hex: '#f97316' },
];

export const STUDY_EMOJI_OPTIONS = [
  '🫀',
  '🫁',
  '🧠',
  '🩺',
  '📚',
  '🧬',
  '💊',
  '🦴',
  '🔬',
  '✍️',
  '💻',
  '🎯',
  '⚡',
  '📝',
  '🏥',
  '🧪',
];
