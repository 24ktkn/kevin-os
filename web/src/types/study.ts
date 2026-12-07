export type StudyTimerMode = 'stopwatch' | 'timer' | 'manual';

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
  mode: 'stopwatch' | 'timer';
  targetSeconds: number; // used when mode === 'timer' (default 25 * 60)
  firstStartedAtIso: string; // wall-clock ISO when first started
  accumulatedSeconds: number; // active seconds banked before current running segment
  runningSinceMs: number | null; // epoch ms when currently running, null when paused
  pausedAccumulatedSeconds: number;
  pausedSinceMs: number | null;
  notes: string;
  syncToCalendar: boolean;
  chimeEnabled: boolean;
  chimePlayed: boolean;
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
