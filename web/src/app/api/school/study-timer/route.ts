import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { CALENDAR_MAP, GCAL_COLOR_IDS, getGoogleCalendarClient } from '@/lib/google-calendar';
import { DEFAULT_TIMEZONE, getCalendarDateString, getTodayDateStr } from '@/lib/date-utils';
import {
  createStudyProject,
  deleteStudyProject,
  deleteStudySession,
  insertStudySession,
  loadActiveStudyDraftRemote,
  loadStudyTimerData,
  saveActiveStudyDraftRemote,
  updateStudyProject,
  updateStudySession,
} from '@/lib/study-timer-store';
import {
  StudyCalendarName,
  StudyGoalPeriod,
  StudyProject,
  StudyProjectWithStats,
  StudyTimerMode,
  StudyTimerSession,
} from '@/types/study';

export const dynamic = 'force-dynamic';

function addDaysIso(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + days));
  return dt.toISOString().slice(0, 10);
}

function getMondayOfDateStr(dateStr: string): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const dow = dt.getUTCDay(); // 0=Sun, 1=Mon, ...
  const diff = dow === 0 ? -6 : 1 - dow;
  dt.setUTCDate(dt.getUTCDate() + diff);
  return dt.toISOString().slice(0, 10);
}

function formatHumanDuration(totalSecs: number): string {
  const s = Math.max(0, Math.round(totalSecs));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0 && mins > 0) return `${hrs}h ${mins}m`;
  if (hrs > 0) return `${hrs}h`;
  if (mins > 0) return `${mins}m`;
  return `${secs}s`;
}

function enrichProjectsAndStats(projects: StudyProject[], sessions: StudyTimerSession[]) {
  const todayStr = getTodayDateStr(DEFAULT_TIMEZONE);
  const mondayStr = getMondayOfDateStr(todayStr);

  const statsMap = new Map<
    string,
    { total: number; today: number; week: number; count: number; last: string | null }
  >();
  for (const p of projects) {
    statsMap.set(p.id, { total: 0, today: 0, week: 0, count: 0, last: null });
  }

  let todaySeconds = 0;
  let weekSeconds = 0;
  let allTimeSeconds = 0;
  const activeDates = new Set<string>();

  // Prepare last 14 days breakdown (oldest -> newest)
  const daily14Map = new Map<
    string,
    { date: string; totalSeconds: number; byProject: Record<string, number> }
  >();
  for (let i = 13; i >= 0; i -= 1) {
    const d = addDaysIso(todayStr, -i);
    daily14Map.set(d, { date: d, totalSeconds: 0, byProject: {} });
  }

  for (const s of sessions) {
    const dur = Math.max(0, Number(s.duration_seconds) || 0);
    const dStr = getCalendarDateString(s.ended_at || s.started_at, DEFAULT_TIMEZONE);
    allTimeSeconds += dur;
    if (dur >= 60) activeDates.add(dStr);
    if (dStr === todayStr) todaySeconds += dur;
    if (dStr >= mondayStr && dStr <= todayStr) weekSeconds += dur;

    const bucket = statsMap.get(s.project_id);
    if (bucket) {
      bucket.total += dur;
      bucket.count += 1;
      if (dStr === todayStr) bucket.today += dur;
      if (dStr >= mondayStr && dStr <= todayStr) bucket.week += dur;
      if (!bucket.last || s.ended_at > bucket.last) bucket.last = s.ended_at;
    }

    const dayRow = daily14Map.get(dStr);
    if (dayRow) {
      dayRow.totalSeconds += dur;
      dayRow.byProject[s.project_id] = (dayRow.byProject[s.project_id] || 0) + dur;
    }
  }

  // Consecutive study day streak (counts today if studied, else starts from yesterday)
  let streakDays = 0;
  let cursor = activeDates.has(todayStr) ? todayStr : addDaysIso(todayStr, -1);
  while (activeDates.has(cursor) && streakDays < 365) {
    streakDays += 1;
    cursor = addDaysIso(cursor, -1);
  }

  const enriched: StudyProjectWithStats[] = projects.map((p) => {
    const st = statsMap.get(p.id) || { total: 0, today: 0, week: 0, count: 0, last: null };
    return {
      ...p,
      total_seconds: st.total,
      today_seconds: st.today,
      week_seconds: st.week,
      session_count: st.count,
      last_studied_at: st.last,
    };
  });

  return {
    projects: enriched,
    summary: {
      todayStr,
      mondayStr,
      todaySeconds,
      weekSeconds,
      allTimeSeconds,
      totalSessions: sessions.length,
      streakDays,
    },
    daily14: Array.from(daily14Map.values()),
  };
}

function buildCalendarEventBody(params: {
  project: StudyProject;
  session: StudyTimerSession;
  runningTotalSeconds: number;
}) {
  const { project, session, runningTotalSeconds } = params;
  const endDate = new Date(session.ended_at);
  const validEnd = Number.isNaN(endDate.getTime()) ? new Date() : endDate;
  // Ensure at least 1 minute visible event block on Google Calendar
  const blockSeconds = Math.max(60, Math.round(session.duration_seconds));
  const rawStart = new Date(session.started_at);
  const useExactRange =
    !Number.isNaN(rawStart.getTime()) &&
    validEnd.getTime() - rawStart.getTime() >= 55_000 &&
    session.mode === 'manual';

  const startDate = useExactRange
    ? rawStart
    : new Date(validEnd.getTime() - blockSeconds * 1000);

  const modeLabel =
    session.mode === 'pomodoro'
      ? 'Pomodoro'
      : session.mode === 'timer'
      ? 'Countdown Timer'
      : session.mode === 'manual'
      ? 'Manual Retroactive Log'
      : 'Stopwatch';

  const descLines = [
    `Subject / Project: ${project.emoji} ${project.name}`,
    `Active Study Time: ${formatHumanDuration(session.duration_seconds)}`,
    ...(session.paused_seconds >= 30 ? [`Paused Time Excluded: ${formatHumanDuration(session.paused_seconds)}`] : []),
    `Mode: ${modeLabel}`,
    `Running Project Total: ${formatHumanDuration(runningTotalSeconds)}`,
    ...(session.notes?.trim() ? ['', `Notes: ${session.notes.trim()}`] : []),
    '',
    'Logged retroactively via Kevin-OS Study Timer',
  ];

  return {
    summary: `📚 Study: ${project.name}`,
    description: descLines.join('\n'),
    colorId: GCAL_COLOR_IDS.BASIL,
    start: { dateTime: startDate.toISOString(), timeZone: DEFAULT_TIMEZONE },
    end: { dateTime: validEnd.toISOString(), timeZone: DEFAULT_TIMEZONE },
  };
}

async function insertRetroactiveCalendarEvent(params: {
  project: StudyProject;
  session: StudyTimerSession;
  runningTotalSeconds: number;
}): Promise<{ eventId: string | null; synced: boolean; error: string | null }> {
  const calendarApi = getGoogleCalendarClient();
  if (!calendarApi) {
    return {
      eventId: null,
      synced: false,
      error: 'Google Calendar service account credentials not configured on server.',
    };
  }

  const targetCalId =
    CALENDAR_MAP[params.session.calendar_name] ||
    CALENDAR_MAP[params.project.calendar_name] ||
    CALENDAR_MAP['School'];

  try {
    const requestBody = buildCalendarEventBody(params);
    const res = await calendarApi.events.insert({
      calendarId: targetCalId,
      requestBody,
    });
    return {
      eventId: res.data.id || null,
      synced: Boolean(res.data.id),
      error: null,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Google Calendar insert failed';
    console.error('[StudyTimer] Google Calendar error:', msg);
    return { eventId: null, synced: false, error: msg };
  }
}

export async function GET(req: NextRequest) {
  try {
    const draftOnly = req.nextUrl.searchParams.get('draftOnly') === '1';
    if (draftOnly) {
      const remote = await loadActiveStudyDraftRemote();
      return NextResponse.json({
        success: true,
        activeDraft: remote.draft,
        activeDraftUpdatedAtMs: remote.updatedAtMs,
      });
    }

    const [{ storageMode, projects, sessions }, remote] = await Promise.all([
      loadStudyTimerData(),
      loadActiveStudyDraftRemote(),
    ]);
    const computed = enrichProjectsAndStats(projects, sessions);
    return NextResponse.json({
      success: true,
      storageMode,
      calendarConfigured: Boolean(getGoogleCalendarClient()),
      projects: computed.projects,
      sessions,
      summary: computed.summary,
      daily14: computed.daily14,
      activeDraft: remote.draft,
      activeDraftUpdatedAtMs: remote.updatedAtMs,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Failed to load study timer' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action || '');

    if (action === 'sync_active_draft') {
      const rawDraft =
        body.draft && typeof body.draft === 'object' && 'projectId' in (body.draft as Record<string, unknown>)
          ? (body.draft as Record<string, unknown>)
          : null;
      const updatedAtMs = Number(body.updatedAtMs) || Date.now();
      const savedRemote = await saveActiveStudyDraftRemote(rawDraft, updatedAtMs);
      return NextResponse.json({
        success: true,
        activeDraft: savedRemote.draft,
        activeDraftUpdatedAtMs: savedRemote.updatedAtMs,
      });
    }

    if (action === 'create_project') {
      const name = String(body.name || '').trim();
      if (!name) {
        return NextResponse.json({ success: false, error: 'Project/subject name is required.' }, { status: 400 });
      }
      const calRaw = String(body.calendar_name || 'School');
      const calendar_name: StudyCalendarName =
        calRaw === 'Kevin Nguyen' || calRaw === 'Volunteering' || calRaw === 'Family'
          ? calRaw
          : 'School';
      const gpRaw = String(body.goal_period || 'weekly');
      const goal_period: StudyGoalPeriod =
        gpRaw === 'total' || gpRaw === 'daily' ? gpRaw : 'weekly';
      const target_hours =
        body.target_hours === null || body.target_hours === undefined || body.target_hours === ''
          ? null
          : Number(body.target_hours);

      const created = await createStudyProject({
        name,
        emoji: String(body.emoji || '📚').trim() || '📚',
        color: String(body.color || '#06b6d4').trim() || '#06b6d4',
        target_hours: target_hours && Number.isFinite(target_hours) && target_hours > 0 ? target_hours : null,
        goal_period,
        calendar_name,
      });

      const fresh = await loadStudyTimerData();
      const computed = enrichProjectsAndStats(fresh.projects, fresh.sessions);
      return NextResponse.json({
        success: true,
        project: created,
        ...computed,
        sessions: fresh.sessions,
      });
    }

    if (action === 'log_session') {
      const projectId = String(body.project_id || '').trim();
      const durationSeconds = Math.max(1, Math.round(Number(body.duration_seconds) || 0));
      if (!projectId) {
        return NextResponse.json({ success: false, error: 'project_id is required.' }, { status: 400 });
      }
      if (durationSeconds < 1) {
        return NextResponse.json({ success: false, error: 'Duration must be at least 1 second.' }, { status: 400 });
      }

      const current = await loadStudyTimerData();
      const project = current.projects.find((p) => p.id === projectId);
      if (!project) {
        return NextResponse.json({ success: false, error: 'Selected subject/project not found.' }, { status: 404 });
      }

      const modeRaw = String(body.mode || 'stopwatch');
      const mode: StudyTimerMode =
        modeRaw === 'timer' || modeRaw === 'pomodoro' || modeRaw === 'manual' ? modeRaw : 'stopwatch';
      const endedAtDate = body.ended_at ? new Date(String(body.ended_at)) : new Date();
      const safeEnd = Number.isNaN(endedAtDate.getTime()) ? new Date() : endedAtDate;
      const startedAtDate = body.started_at
        ? new Date(String(body.started_at))
        : new Date(safeEnd.getTime() - durationSeconds * 1000);
      const safeStart =
        Number.isNaN(startedAtDate.getTime()) || startedAtDate.getTime() >= safeEnd.getTime()
          ? new Date(safeEnd.getTime() - Math.max(60, durationSeconds) * 1000)
          : startedAtDate;

      const calRaw = String(body.calendar_name || project.calendar_name || 'School');
      const calendar_name: StudyCalendarName =
        calRaw === 'Kevin Nguyen' || calRaw === 'Volunteering' || calRaw === 'Family'
          ? calRaw
          : 'School';

      const syncToCalendar = body.sync_to_calendar !== false;
      const pausedSeconds = Math.max(0, Math.round(Number(body.paused_seconds) || 0));
      const targetSeconds =
        body.target_seconds !== null && body.target_seconds !== undefined
          ? Math.max(0, Math.round(Number(body.target_seconds) || 0)) || null
          : null;
      const notes = String(body.notes || '').trim().slice(0, 600);

      const priorProjectSeconds = current.sessions
        .filter((s) => s.project_id === project.id)
        .reduce((acc, s) => acc + (Number(s.duration_seconds) || 0), 0);
      const newRunningTotalSeconds = priorProjectSeconds + durationSeconds;

      const draftSession: StudyTimerSession = {
        id: crypto.randomUUID(),
        project_id: project.id,
        mode,
        started_at:
          mode === 'manual'
            ? safeStart.toISOString()
            : new Date(safeEnd.getTime() - Math.max(60, durationSeconds) * 1000).toISOString(),
        ended_at: safeEnd.toISOString(),
        duration_seconds: durationSeconds,
        paused_seconds: pausedSeconds,
        target_seconds: targetSeconds,
        notes,
        calendar_name,
        calendar_event_id: null,
        calendar_synced: false,
        calendar_error: null,
        created_at: new Date().toISOString(),
      };

      if (syncToCalendar) {
        const calRes = await insertRetroactiveCalendarEvent({
          project,
          session: draftSession,
          runningTotalSeconds: newRunningTotalSeconds,
        });
        draftSession.calendar_event_id = calRes.eventId;
        draftSession.calendar_synced = calRes.synced;
        draftSession.calendar_error = calRes.error;
      }

      const saved = await insertStudySession(draftSession);
      // Clear shared cross-device active draft unless this was a manual log or an intermediate auto-logged Pomodoro round
      if (mode !== 'manual' && body.keep_active_draft !== true) {
        await saveActiveStudyDraftRemote(null, Date.now()).catch(() => {});
      }
      const fresh = await loadStudyTimerData();
      const computed = enrichProjectsAndStats(fresh.projects, fresh.sessions);

      return NextResponse.json({
        success: true,
        session: saved,
        calendarSynced: saved.calendar_synced,
        calendarError: saved.calendar_error || null,
        runningTotalSeconds: newRunningTotalSeconds,
        ...computed,
        sessions: fresh.sessions,
      });
    }

    if (action === 'sync_session_calendar') {
      const sessionId = String(body.session_id || '').trim();
      if (!sessionId) {
        return NextResponse.json({ success: false, error: 'session_id is required.' }, { status: 400 });
      }
      const current = await loadStudyTimerData();
      const sess = current.sessions.find((s) => s.id === sessionId);
      if (!sess) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }
      const project = current.projects.find((p) => p.id === sess.project_id);
      if (!project) {
        return NextResponse.json({ success: false, error: 'Project not found.' }, { status: 404 });
      }
      if (sess.calendar_synced && sess.calendar_event_id) {
        return NextResponse.json({ success: true, alreadySynced: true, session: sess });
      }

      const runningTotalSeconds = current.sessions
        .filter((s) => s.project_id === project.id)
        .reduce((acc, s) => acc + (Number(s.duration_seconds) || 0), 0);

      const calRes = await insertRetroactiveCalendarEvent({
        project,
        session: sess,
        runningTotalSeconds,
      });

      const updated = await updateStudySession(sess.id, {
        calendar_event_id: calRes.eventId,
        calendar_synced: calRes.synced,
        calendar_error: calRes.error,
      });

      const fresh = await loadStudyTimerData();
      const computed = enrichProjectsAndStats(fresh.projects, fresh.sessions);
      return NextResponse.json({
        success: calRes.synced,
        error: calRes.error || undefined,
        session: updated,
        ...computed,
        sessions: fresh.sessions,
      });
    }

    return NextResponse.json({ success: false, error: 'Unknown action.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Study timer action failed' },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  try {
    const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
    const kind = String(body.kind || 'project');
    const id = String(body.id || '').trim();
    if (!id) {
      return NextResponse.json({ success: false, error: 'id is required.' }, { status: 400 });
    }

    if (kind === 'project') {
      const patch: Record<string, unknown> = {};
      if (typeof body.name === 'string' && body.name.trim()) patch.name = body.name.trim();
      if (typeof body.emoji === 'string' && body.emoji.trim()) patch.emoji = body.emoji.trim();
      if (typeof body.color === 'string' && body.color.trim()) patch.color = body.color.trim();
      if (body.target_hours !== undefined) {
        const n = body.target_hours === null || body.target_hours === '' ? null : Number(body.target_hours);
        patch.target_hours = n !== null && Number.isFinite(n) && n > 0 ? n : null;
      }
      if (body.goal_period === 'total' || body.goal_period === 'weekly' || body.goal_period === 'daily') {
        patch.goal_period = body.goal_period;
      }
      if (
        body.calendar_name === 'School' ||
        body.calendar_name === 'Kevin Nguyen' ||
        body.calendar_name === 'Volunteering' ||
        body.calendar_name === 'Family'
      ) {
        patch.calendar_name = body.calendar_name;
      }
      if (typeof body.is_archived === 'boolean') patch.is_archived = body.is_archived;

      const updated = await updateStudyProject(id, patch);
      if (!updated) {
        return NextResponse.json({ success: false, error: 'Project not found.' }, { status: 404 });
      }
      const fresh = await loadStudyTimerData();
      const computed = enrichProjectsAndStats(fresh.projects, fresh.sessions);
      return NextResponse.json({ success: true, project: updated, ...computed, sessions: fresh.sessions });
    }

    if (kind === 'session') {
      const patch: Partial<{
        project_id: string;
        notes: string;
        duration_seconds: number;
        started_at: string;
      }> = {};
      if (typeof body.project_id === 'string' && body.project_id.trim()) {
        patch.project_id = body.project_id.trim();
      }
      if (typeof body.notes === 'string') {
        patch.notes = body.notes.trim().slice(0, 600);
      }
      let durationUpdated = false;
      if (body.duration_seconds !== undefined) {
        const nextDur = Math.round(Number(body.duration_seconds));
        if (Number.isFinite(nextDur) && nextDur >= 60) {
          patch.duration_seconds = nextDur;
          durationUpdated = true;
          // Keep retroactive started_at aligned with ended_at - duration_seconds for live sessions
          const existingData = await loadStudyTimerData();
          const existingSess = existingData.sessions.find((s) => s.id === id);
          if (existingSess && existingSess.mode !== 'manual') {
            const endMs = Date.parse(existingSess.ended_at);
            if (Number.isFinite(endMs)) {
              patch.started_at = new Date(endMs - nextDur * 1000).toISOString();
            }
          }
        }
      }

      const updated = await updateStudySession(id, patch);
      if (!updated) {
        return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
      }

      const fresh = await loadStudyTimerData();
      // Keep Google Calendar event title/notes/duration in sync if this session already posted to calendar
      if (updated.calendar_synced && updated.calendar_event_id) {
        const calendarApi = getGoogleCalendarClient();
        const proj = fresh.projects.find((p) => p.id === updated.project_id);
        if (calendarApi && proj) {
          const totalSecs = fresh.sessions
            .filter((s) => s.project_id === proj.id)
            .reduce((acc, s) => acc + s.duration_seconds, 0);
          const calId = CALENDAR_MAP[updated.calendar_name] || CALENDAR_MAP['School'];
          const bodyPatch = buildCalendarEventBody({
            project: proj,
            session: updated,
            runningTotalSeconds: totalSecs,
          });
          await calendarApi.events
            .patch({
              calendarId: calId,
              eventId: updated.calendar_event_id,
              requestBody: {
                summary: bodyPatch.summary,
                description: bodyPatch.description,
                colorId: bodyPatch.colorId,
                ...(durationUpdated ? { start: bodyPatch.start, end: bodyPatch.end } : {}),
              },
            })
            .catch(() => {});
        }
      }

      const computed = enrichProjectsAndStats(fresh.projects, fresh.sessions);
      return NextResponse.json({ success: true, session: updated, ...computed, sessions: fresh.sessions });
    }

    return NextResponse.json({ success: false, error: 'Invalid kind.' }, { status: 400 });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Update failed' },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const sp = req.nextUrl.searchParams;
    const kind = sp.get('kind') || 'session';
    const id = (sp.get('id') || '').trim();
    const removeCal = sp.get('deleteCalendarEvent') === 'true';

    if (!id) {
      return NextResponse.json({ success: false, error: 'id is required.' }, { status: 400 });
    }

    const calendarApi = removeCal ? getGoogleCalendarClient() : null;

    if (kind === 'project') {
      const { deletedSessions } = await deleteStudyProject(id);
      if (calendarApi) {
        for (const s of deletedSessions) {
          if (s.calendar_event_id) {
            const calId = CALENDAR_MAP[s.calendar_name] || CALENDAR_MAP['School'];
            await calendarApi.events
              .delete({ calendarId: calId, eventId: s.calendar_event_id })
              .catch(() => {});
          }
        }
      }
      const fresh = await loadStudyTimerData();
      const computed = enrichProjectsAndStats(fresh.projects, fresh.sessions);
      return NextResponse.json({ success: true, ...computed, sessions: fresh.sessions });
    }

    const deleted = await deleteStudySession(id);
    if (!deleted) {
      return NextResponse.json({ success: false, error: 'Session not found.' }, { status: 404 });
    }
    if (calendarApi && deleted.calendar_event_id) {
      const calId = CALENDAR_MAP[deleted.calendar_name] || CALENDAR_MAP['School'];
      await calendarApi.events
        .delete({ calendarId: calId, eventId: deleted.calendar_event_id })
        .catch(() => {});
    }

    const fresh = await loadStudyTimerData();
    const computed = enrichProjectsAndStats(fresh.projects, fresh.sessions);
    return NextResponse.json({ success: true, deletedId: id, ...computed, sessions: fresh.sessions });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Delete failed' },
      { status: 500 }
    );
  }
}
