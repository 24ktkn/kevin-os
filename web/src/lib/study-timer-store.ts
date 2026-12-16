import crypto from 'node:crypto';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  StudyCalendarName,
  StudyGoalPeriod,
  StudyProject,
  StudyTimerMode,
  StudyTimerSession,
} from '@/types/study';

export const SYSTEM_STUDY_TIMER_UID = '__system_study_timer_store__';
export const SYSTEM_STUDY_ACTIVE_DRAFT_UID = '__system_study_active_draft__';

export interface StudyTimerStorePayload {
  seeded: boolean;
  projects: StudyProject[];
  sessions: StudyTimerSession[];
}

export interface RemoteActiveStudyState {
  draft: Record<string, unknown> | null;
  updatedAtMs: number;
}

function isMissingTableError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '').toLowerCase();
  return (
    code === '42P01' ||
    code === 'PGRST205' ||
    msg.includes('does not exist') ||
    msg.includes('could not find the table') ||
    msg.includes('schema cache')
  );
}

function buildStarterProjects(): StudyProject[] {
  const now = new Date().toISOString();
  const seeds: Array<{
    name: string;
    emoji: string;
    color: string;
    target_hours: number | null;
    goal_period: StudyGoalPeriod;
    calendar_name: StudyCalendarName;
  }> = [
    { name: 'Cardiology', emoji: '🫀', color: '#f43f5e', target_hours: 15, goal_period: 'weekly', calendar_name: 'School' },
    { name: 'Respirology & ENT', emoji: '🫁', color: '#06b6d4', target_hours: null, goal_period: 'weekly', calendar_name: 'School' },
    { name: 'Gastroenterology', emoji: '🩺', color: '#f59e0b', target_hours: null, goal_period: 'weekly', calendar_name: 'School' },
    { name: 'Genitourinary', emoji: '🧬', color: '#10b981', target_hours: null, goal_period: 'weekly', calendar_name: 'School' },
    { name: 'Anki Reviews', emoji: '🧠', color: '#8b5cf6', target_hours: 1.5, goal_period: 'daily', calendar_name: 'School' },
    { name: 'Research / CaRMS', emoji: '🔬', color: '#6366f1', target_hours: 5, goal_period: 'weekly', calendar_name: 'School' },
  ];

  return seeds.map((s, idx) => ({
    id: crypto.randomUUID(),
    name: s.name,
    emoji: s.emoji,
    color: s.color,
    target_hours: s.target_hours,
    goal_period: s.goal_period,
    calendar_name: s.calendar_name,
    is_archived: false,
    sort_order: idx,
    created_at: now,
    updated_at: now,
  }));
}

function getSb() {
  return supabaseAdmin || supabase;
}

function normalizeProject(raw: Record<string, unknown>, idx = 0): StudyProject {
  const now = new Date().toISOString();
  const cal = String(raw.calendar_name || 'School');
  const validCal: StudyCalendarName =
    cal === 'Kevin Nguyen' || cal === 'Volunteering' || cal === 'Family' ? cal : 'School';
  const gp = String(raw.goal_period || 'total');
  const validGp: StudyGoalPeriod = gp === 'weekly' || gp === 'daily' ? gp : 'total';
  const parsedTarget =
    raw.target_hours === null || raw.target_hours === undefined || raw.target_hours === ''
      ? null
      : Number(raw.target_hours);

  return {
    id: String(raw.id || crypto.randomUUID()),
    name: String(raw.name || 'Untitled Project').trim(),
    emoji: String(raw.emoji || '📚').trim() || '📚',
    color: String(raw.color || '#06b6d4').trim() || '#06b6d4',
    target_hours: parsedTarget !== null && Number.isFinite(parsedTarget) && parsedTarget > 0 ? parsedTarget : null,
    goal_period: validGp,
    calendar_name: validCal,
    is_archived: Boolean(raw.is_archived),
    sort_order: Number.isFinite(Number(raw.sort_order)) ? Number(raw.sort_order) : idx,
    created_at: String(raw.created_at || now),
    updated_at: String(raw.updated_at || now),
  };
}

function normalizeSession(raw: Record<string, unknown>): StudyTimerSession {
  const now = new Date().toISOString();
  const modeStr = String(raw.mode || 'stopwatch');
  const mode: StudyTimerMode =
    modeStr === 'timer' || modeStr === 'pomodoro' || modeStr === 'manual' ? modeStr : 'stopwatch';
  const cal = String(raw.calendar_name || 'School');
  const validCal: StudyCalendarName =
    cal === 'Kevin Nguyen' || cal === 'Volunteering' || cal === 'Family' ? cal : 'School';
  const target =
    raw.target_seconds === null || raw.target_seconds === undefined
      ? null
      : Math.max(0, Math.round(Number(raw.target_seconds) || 0));

  return {
    id: String(raw.id || crypto.randomUUID()),
    project_id: String(raw.project_id || ''),
    mode,
    started_at: String(raw.started_at || now),
    ended_at: String(raw.ended_at || now),
    duration_seconds: Math.max(1, Math.round(Number(raw.duration_seconds) || 0)),
    paused_seconds: Math.max(0, Math.round(Number(raw.paused_seconds) || 0)),
    target_seconds: target && target > 0 ? target : null,
    notes: String(raw.notes || ''),
    calendar_name: validCal,
    calendar_event_id: raw.calendar_event_id ? String(raw.calendar_event_id) : null,
    calendar_synced: Boolean(raw.calendar_synced),
    calendar_error: raw.calendar_error ? String(raw.calendar_error) : null,
    created_at: String(raw.created_at || now),
  };
}

async function readFallbackStore(): Promise<StudyTimerStorePayload> {
  const sb = getSb();
  if (!sb) {
    return { seeded: true, projects: buildStarterProjects(), sessions: [] };
  }

  const { data } = await sb
    .from('school_items')
    .select('target_calendar')
    .eq('uid', SYSTEM_STUDY_TIMER_UID)
    .maybeSingle();

  if (data?.target_calendar) {
    try {
      const parsed = JSON.parse(data.target_calendar) as Partial<StudyTimerStorePayload>;
      if (parsed && Array.isArray(parsed.projects)) {
        return {
          seeded: Boolean(parsed.seeded ?? true),
          projects: parsed.projects.map((p, i) => normalizeProject(p as unknown as Record<string, unknown>, i)),
          sessions: Array.isArray(parsed.sessions)
            ? parsed.sessions
                .map((s) => normalizeSession(s as unknown as Record<string, unknown>))
                .sort((a, b) => b.ended_at.localeCompare(a.ended_at))
            : [],
        };
      }
    } catch {
      // fall through to seed
    }
  }

  const seeded: StudyTimerStorePayload = {
    seeded: true,
    projects: buildStarterProjects(),
    sessions: [],
  };
  await writeFallbackStore(seeded);
  return seeded;
}

async function writeFallbackStore(payload: StudyTimerStorePayload): Promise<void> {
  const sb = getSb();
  if (!sb) throw new Error('Supabase is not configured');

  const { error } = await sb.from('school_items').upsert({
    uid: SYSTEM_STUDY_TIMER_UID,
    title: 'System Study Timer Store',
    category: 'system',
    is_completed: false,
    is_scheduled: false,
    target_calendar: JSON.stringify(payload),
    updated_at: new Date().toISOString(),
  });
  if (error) {
    throw new Error(error.message);
  }
}

export async function loadStudyTimerData(): Promise<{
  storageMode: 'tables' | 'fallback';
  projects: StudyProject[];
  sessions: StudyTimerSession[];
}> {
  const sb = getSb();
  if (!sb) {
    return { storageMode: 'fallback', projects: buildStarterProjects(), sessions: [] };
  }

  const [projRes, sessRes] = await Promise.all([
    sb.from('study_projects').select('*').order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
    sb.from('study_timer_sessions').select('*').order('ended_at', { ascending: false }).limit(1000),
  ]);

  if (isMissingTableError(projRes.error) || isMissingTableError(sessRes.error)) {
    const store = await readFallbackStore();
    return {
      storageMode: 'fallback',
      projects: store.projects.sort((a, b) => a.sort_order - b.sort_order),
      sessions: store.sessions.sort((a, b) => b.ended_at.localeCompare(a.ended_at)),
    };
  }

  if (projRes.error) throw new Error(projRes.error.message);
  if (sessRes.error) throw new Error(sessRes.error.message);

  let projects = (projRes.data || []).map((r, i) => normalizeProject(r as Record<string, unknown>, i));
  const sessions = (sessRes.data || []).map((r) => normalizeSession(r as Record<string, unknown>));

  // If dedicated table was just created and is empty, migrate any fallback data or seed starters once!
  if (projects.length === 0 && sessions.length === 0) {
    const { data: legacy } = await sb
      .from('school_items')
      .select('target_calendar')
      .eq('uid', SYSTEM_STUDY_TIMER_UID)
      .maybeSingle();

    let toSeedProjects = buildStarterProjects();
    let toSeedSessions: StudyTimerSession[] = [];
    if (legacy?.target_calendar) {
      try {
        const parsed = JSON.parse(legacy.target_calendar) as Partial<StudyTimerStorePayload>;
        if (Array.isArray(parsed.projects) && parsed.projects.length > 0) {
          toSeedProjects = parsed.projects.map((p, i) => normalizeProject(p as unknown as Record<string, unknown>, i));
        }
        if (Array.isArray(parsed.sessions)) {
          toSeedSessions = parsed.sessions.map((s) => normalizeSession(s as unknown as Record<string, unknown>));
        }
      } catch {
        // use default starters
      }
    }

    const { data: insertedProjs } = await sb.from('study_projects').insert(toSeedProjects).select('*');
    if (Array.isArray(insertedProjs) && insertedProjs.length > 0) {
      projects = insertedProjs.map((r, i) => normalizeProject(r as Record<string, unknown>, i));
    }
    if (toSeedSessions.length > 0) {
      await sb.from('study_timer_sessions').insert(toSeedSessions);
      return {
        storageMode: 'tables',
        projects,
        sessions: toSeedSessions.sort((a, b) => b.ended_at.localeCompare(a.ended_at)),
      };
    }
  }

  return { storageMode: 'tables', projects, sessions };
}

export async function createStudyProject(input: {
  name: string;
  emoji?: string;
  color?: string;
  target_hours?: number | null;
  goal_period?: StudyGoalPeriod;
  calendar_name?: StudyCalendarName;
}): Promise<StudyProject> {
  const current = await loadStudyTimerData();
  const now = new Date().toISOString();
  const nextOrder =
    current.projects.length > 0
      ? Math.max(...current.projects.map((p) => p.sort_order)) + 1
      : 0;

  const project = normalizeProject(
    {
      id: crypto.randomUUID(),
      name: input.name.trim(),
      emoji: input.emoji || '📚',
      color: input.color || '#06b6d4',
      target_hours: input.target_hours ?? null,
      goal_period: input.goal_period || 'weekly',
      calendar_name: input.calendar_name || 'School',
      is_archived: false,
      sort_order: nextOrder,
      created_at: now,
      updated_at: now,
    },
    nextOrder
  );

  if (current.storageMode === 'tables') {
    const sb = getSb()!;
    const { data, error } = await sb.from('study_projects').insert(project).select('*').single();
    if (error) throw new Error(error.message);
    return normalizeProject(data as Record<string, unknown>, nextOrder);
  }

  const store = await readFallbackStore();
  store.projects.push(project);
  await writeFallbackStore(store);
  return project;
}

export async function updateStudyProject(
  id: string,
  patch: Partial<{
    name: string;
    emoji: string;
    color: string;
    target_hours: number | null;
    goal_period: StudyGoalPeriod;
    calendar_name: StudyCalendarName;
    is_archived: boolean;
    sort_order: number;
  }>
): Promise<StudyProject | null> {
  const current = await loadStudyTimerData();
  const now = new Date().toISOString();

  if (current.storageMode === 'tables') {
    const sb = getSb()!;
    const { data, error } = await sb
      .from('study_projects')
      .update({ ...patch, updated_at: now })
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? normalizeProject(data as Record<string, unknown>) : null;
  }

  const store = await readFallbackStore();
  const idx = store.projects.findIndex((p) => p.id === id);
  if (idx === -1) return null;
  store.projects[idx] = normalizeProject({
    ...store.projects[idx],
    ...patch,
    updated_at: now,
  });
  await writeFallbackStore(store);
  return store.projects[idx];
}

export async function deleteStudyProject(id: string): Promise<{ deletedSessions: StudyTimerSession[] }> {
  const current = await loadStudyTimerData();
  const deletedSessions = current.sessions.filter((s) => s.project_id === id);

  if (current.storageMode === 'tables') {
    const sb = getSb()!;
    const { error } = await sb.from('study_projects').delete().eq('id', id);
    if (error) throw new Error(error.message);
    return { deletedSessions };
  }

  const store = await readFallbackStore();
  store.projects = store.projects.filter((p) => p.id !== id);
  store.sessions = store.sessions.filter((s) => s.project_id !== id);
  await writeFallbackStore(store);
  return { deletedSessions };
}

export async function insertStudySession(session: StudyTimerSession): Promise<StudyTimerSession> {
  const current = await loadStudyTimerData();
  const clean = normalizeSession(session as unknown as Record<string, unknown>);

  if (current.storageMode === 'tables') {
    const sb = getSb()!;
    const { data, error } = await sb.from('study_timer_sessions').insert(clean).select('*').single();
    if (error) throw new Error(error.message);
    return normalizeSession(data as Record<string, unknown>);
  }

  const store = await readFallbackStore();
  store.sessions.unshift(clean);
  store.sessions.sort((a, b) => b.ended_at.localeCompare(a.ended_at));
  await writeFallbackStore(store);
  return clean;
}

export async function updateStudySession(
  id: string,
  patch: Partial<{
    project_id: string;
    notes: string;
    duration_seconds: number;
    started_at: string;
    ended_at: string;
    calendar_name: StudyCalendarName;
    calendar_event_id: string | null;
    calendar_synced: boolean;
    calendar_error: string | null;
  }>
): Promise<StudyTimerSession | null> {
  const current = await loadStudyTimerData();

  if (current.storageMode === 'tables') {
    const sb = getSb()!;
    const { data, error } = await sb
      .from('study_timer_sessions')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? normalizeSession(data as Record<string, unknown>) : null;
  }

  const store = await readFallbackStore();
  const idx = store.sessions.findIndex((s) => s.id === id);
  if (idx === -1) return null;
  store.sessions[idx] = normalizeSession({ ...store.sessions[idx], ...patch });
  store.sessions.sort((a, b) => b.ended_at.localeCompare(a.ended_at));
  await writeFallbackStore(store);
  return store.sessions[idx];
}

export async function deleteStudySession(id: string): Promise<StudyTimerSession | null> {
  const current = await loadStudyTimerData();

  if (current.storageMode === 'tables') {
    const sb = getSb()!;
    const { data, error } = await sb
      .from('study_timer_sessions')
      .delete()
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message);
    return data ? normalizeSession(data as Record<string, unknown>) : null;
  }

  const store = await readFallbackStore();
  const target = store.sessions.find((s) => s.id === id) || null;
  if (!target) return null;
  store.sessions = store.sessions.filter((s) => s.id !== id);
  await writeFallbackStore(store);
  return target;
}

export async function loadActiveStudyDraftRemote(): Promise<RemoteActiveStudyState> {
  const sb = getSb();
  if (!sb) return { draft: null, updatedAtMs: 0 };

  const { data } = await sb
    .from('school_items')
    .select('target_calendar')
    .eq('uid', SYSTEM_STUDY_ACTIVE_DRAFT_UID)
    .maybeSingle();

  if (!data?.target_calendar) {
    return { draft: null, updatedAtMs: 0 };
  }

  try {
    const parsed = JSON.parse(data.target_calendar) as Partial<RemoteActiveStudyState>;
    const updatedAtMs = Number(parsed?.updatedAtMs) || 0;
    const draft =
      parsed?.draft && typeof parsed.draft === 'object' && 'projectId' in parsed.draft
        ? (parsed.draft as Record<string, unknown>)
        : null;
    return { draft, updatedAtMs };
  } catch {
    return { draft: null, updatedAtMs: 0 };
  }
}

export async function saveActiveStudyDraftRemote(
  draft: Record<string, unknown> | null,
  updatedAtMs: number
): Promise<RemoteActiveStudyState> {
  const sb = getSb();
  const safeTs = Number.isFinite(updatedAtMs) && updatedAtMs > 0 ? Math.floor(updatedAtMs) : Date.now();
  if (!sb) return { draft, updatedAtMs: safeTs };

  const existing = await loadActiveStudyDraftRemote();
  if (existing.updatedAtMs > safeTs) {
    return existing;
  }

  const next: RemoteActiveStudyState = { draft, updatedAtMs: safeTs };
  await sb.from('school_items').upsert({
    uid: SYSTEM_STUDY_ACTIVE_DRAFT_UID,
    title: 'System Active Study Timer Draft',
    category: 'system',
    is_completed: false,
    is_scheduled: false,
    target_calendar: JSON.stringify(next),
    updated_at: new Date(safeTs).toISOString(),
  });
  return next;
}
