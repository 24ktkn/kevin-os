import { NextRequest } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  DEFAULT_TIMEZONE,
  addDaysToDateStr,
  cleanDisplayTitle,
  cleanTaskTitle,
  computeRecommendedModuleDuration,
  extractModuleBracketMins,
  format24hTo12h,
  getProductivityDateStr,
  getTimezoneOffsetStr,
  getTodayDateStr,
  isCompletedCalendarTitle,
  isTaskEventTitle,
  parseTimeToHoursMinutes,
  titlesMatch,
} from '@/lib/date-utils';
import { groupTodayAgendaItems } from '@/lib/agenda-utils';
import { CALENDAR_MAP, getGoogleCalendarClient } from '@/lib/google-calendar';
import { getElentraBusyBlocksForDate } from '@/lib/elentra-calendar';
import {
  BusyInterval,
  RolloverTaskCandidate,
  findFirstEmptySlot,
  getCurrentEasternMinsRoundedUp,
  hasIntervalConflict,
  planRolloverTimeSlotsWithAI,
} from '@/lib/ai-rollover-scheduler';
import { TaskItem, CalendarName } from '@/types/task';
import { SchoolEvent } from '@/types/school';

import { GET as syncTasksGet } from '@/app/api/tasks/sync/route';
import { POST as completeTaskPost } from '@/app/api/tasks/complete/route';
import { POST as rescheduleTaskPost } from '@/app/api/tasks/reschedule/route';
import { POST as deleteTaskPost } from '@/app/api/tasks/delete/route';
import { POST as schedulePost } from '@/app/api/schedule/route';
import { GET as schoolFetchGet } from '@/app/api/school/fetch/route';
import { GET as healthGet } from '@/app/api/health/route';
import { GET as healthAnalyticsGet } from '@/app/api/health/analytics/route';
import { GET as googleHealthSyncGet } from '@/app/api/health/google-sync/route';
import { GET as habitsGet, POST as habitsPost } from '@/app/api/habits/route';
import { GET as workoutsGet } from '@/app/api/workouts/route';
import { GET as workoutTemplatesGet } from '@/app/api/workouts/templates/route';
import { GET as workoutCoachGet, POST as workoutCoachPost } from '@/app/api/workouts/coach/route';
import { GET as journalGet, POST as journalPost } from '@/app/api/journal/route';
import { GET as mealsGet, POST as mealsPost } from '@/app/api/meals/route';
import { GET as ankiStatsGet } from '@/app/api/anki/stats/route';
import { GET as ankiCardsGet, POST as ankiCardsPost } from '@/app/api/anki/cards/route';
import { POST as ankiMatchPost } from '@/app/api/anki/match/route';
import { POST as ankiScheduleTodayPost } from '@/app/api/anki/schedule-today/route';
import { GET as ankiLeechesGet } from '@/app/api/anki/leeches/route';
import { GET as morningBriefGet } from '@/app/api/brief/morning/route';
import { GET as weeklyReviewGet } from '@/app/api/review/weekly/route';
import { GET as portfolioGet, POST as portfolioPost } from '@/app/api/portfolio/route';
import { GET as vaultSearchGet } from '@/app/api/school/vault/search/route';
import { GET as schoolSessionsGet } from '@/app/api/school/sessions/route';
import { POST as schoolNotebooksPost } from '@/app/api/school/notebooks/route';
import { POST as schoolAssignmentsPost } from '@/app/api/school/assignments/route';
import { GET as schoolQuestionsGet } from '@/app/api/school/questions/route';
import { POST as schoolGdocPost } from '@/app/api/school/gdoc/route';
import { getDetectedElentraExams } from '@/lib/elentra-exams';
import {
  fetchAllAnkiCards,
  findPotentialDuplicateCard,
  isMissingAnkiTableError,
  stripClozeMarkup,
} from '@/lib/anki-utils';
import {
  AnkiCard,
  StagedCardEditDiff,
  StagedCardMatchRef,
  StagedNewCardDraft,
  StagedOutdatedCardRef,
} from '@/types/anki';
import { AssignmentCitation, NotebookStructuredJson, SchoolAssignment } from '@/types/school';
import {
  getUnifiedInbox,
  proposeOrExecuteEmailAction,
  readUnifiedEmail,
} from '@/lib/email-hub';
import { EmailFolderType } from '@/types/email';

const INTERNAL_ORIGIN = 'http://localhost:3000';

const KNOWN_SAFE_TABLES = [
  'tasks',
  'school_items',
  'biometrics',
  'health_metrics',
  'raw_health_samples',
  'raw_daily_baselines',
  'raw_workouts',
  'canonical_step_buckets',
  'canonical_workouts',
  'habits',
  'workout_logs',
  'workout_templates',
  'workout_template_exercises',
  'workout_sessions',
  'workout_coach_proposals',
  'journal_entries',
  'costco_meal_items',
  'location_log',
  'anki_daily_stats',
  'anki_cards',
  'anki_action_queue',
  'anki_staged_proposals',
  'anki_sync_state',
  'portfolio_entries',
  'os_digests',
  'os_settings',
  'email_messages',
  'email_actions',
  'school_study_profile',
  'school_blocks',
  'school_sessions',
  'school_materials',
  'school_notebooks',
  'school_assignments',
  'school_questions',
  'school_question_attempts',
  'school_knowledge_chunks',
  'school_weekly_prep_runs',
] as const;

const BLOCKED_TABLE_PATTERNS = /auth|token|secret|password|credential|session|oauth|email_accounts|pg_|sql_|storage|vault/i;

function makeInternalReq(pathWithQuery: string, method: 'GET' | 'POST' = 'GET', body?: unknown): NextRequest {
  const url = `${INTERNAL_ORIGIN}${pathWithQuery}`;
  if (method === 'GET') {
    return new NextRequest(url, { method: 'GET' });
  }
  return new NextRequest(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body ?? {}),
  });
}

function enumerateDates(startDate: string, endDate: string, maxDays = 14): string[] {
  const dates: string[] = [];
  let cursor = startDate;
  while (cursor <= endDate && dates.length < maxDays) {
    dates.push(cursor);
    cursor = addDaysToDateStr(cursor, 1);
  }
  return dates;
}

function extractSchoolEventDate(ev: SchoolEvent): string {
  if (ev.isAllDay) {
    return String(ev.dateObj || '').slice(0, 10);
  }
  try {
    return new Date(ev.dateObj).toLocaleDateString('en-CA', { timeZone: DEFAULT_TIMEZONE });
  } catch {
    return String(ev.dateObj || '').slice(0, 10);
  }
}

async function fetchBusyBlocksForDates(dates: string[]): Promise<Map<string, BusyInterval[]>> {
  const byDate = new Map<string, BusyInterval[]>();
  for (const d of dates) byDate.set(d, []);
  if (dates.length === 0) return byDate;

  const calendarApi = getGoogleCalendarClient();
  const firstDate = dates[0];
  const lastDate = dates[dates.length - 1];
  const timeMin = `${firstDate}T00:00:00${getTimezoneOffsetStr(firstDate)}`;
  const timeMax = `${lastDate}T23:59:59${getTimezoneOffsetStr(lastDate)}`;

  await Promise.all([
    // 1. All 4 Google Calendars
    (async () => {
      if (!calendarApi) return;
      await Promise.all(
        Object.entries(CALENDAR_MAP).map(async ([calName, calId]) => {
          try {
            const res = await calendarApi.events.list({
              calendarId: calId,
              timeMin,
              timeMax,
              singleEvents: true,
              orderBy: 'startTime',
              maxResults: 250,
            });
            for (const ev of res.data.items || []) {
              if (!ev.summary || !ev.start?.dateTime) continue;
              if (isCompletedCalendarTitle(ev.summary)) continue;

              const start = new Date(ev.start.dateTime);
              const dStr = start.toLocaleDateString('en-CA', { timeZone: DEFAULT_TIMEZONE });
              const list = byDate.get(dStr);
              if (!list) continue;

              const timeStr = start.toLocaleTimeString('en-US', {
                hour: 'numeric',
                minute: '2-digit',
                hour12: true,
                timeZone: DEFAULT_TIMEZONE,
              });
              let dur = 60;
              if (ev.end?.dateTime) {
                const end = new Date(ev.end.dateTime);
                dur = Math.max(5, Math.round((end.getTime() - start.getTime()) / 60000));
              }
              const parsed = parseTimeToHoursMinutes(timeStr);
              const startMins = parsed.hours * 60 + parsed.minutes;
              const endMins = startMins + dur;
              list.push({
                id: ev.id || undefined,
                title: ev.summary,
                calendar: calName,
                startMins,
                endMins,
                startTime12h: timeStr,
                endTime12h: format24hTo12h(Math.floor((endMins % 1440) / 60), endMins % 60),
              });
            }
          } catch {
            // ignore individual calendar errors
          }
        })
      );
    })(),

    // 2. Schulich Elentra live timed classes
    Promise.all(
      dates.map(async (dStr) => {
        const classes = await getElentraBusyBlocksForDate(dStr);
        const list = byDate.get(dStr);
        if (list) list.push(...classes);
      })
    ),
  ]);

  for (const list of byDate.values()) {
    list.sort((a, b) => a.startMins - b.startMins);
  }
  return byDate;
}

/**
 * 1. Complete daily overview: tasks, classes, biometrics, habits, and meals.
 */
export async function getKevinOsOverview(params: { syncFirst?: boolean } = {}) {
  const todayStr = getTodayDateStr();
  let syncSummary: unknown = null;

  if (params.syncFirst !== false) {
    try {
      const syncRes = await syncTasksGet();
      const syncJson = await syncRes.json();
      syncSummary = {
        calendarEventsSynced: syncJson?.results?.calendarEventsSynced ?? 0,
        tasksSynced: syncJson?.results?.tasksSynced ?? 0,
        aiRolloverRescheduled: syncJson?.results?.aiRolloverRescheduled ?? 0,
      };
    } catch (err) {
      syncSummary = { warning: err instanceof Error ? err.message : 'Sync skipped' };
    }
  }

  const [agenda, healthRes, habitsRes, mealsRes, ankiRes, taperStatus] = await Promise.all([
    getScheduleAndTasks({ startDate: todayStr, endDate: todayStr, includeCompleted: true, syncFirst: false }),
    healthGet(makeInternalReq('/api/health')).then((r) => r.json()).catch(() => null),
    habitsGet().then((r) => r.json()).catch(() => null),
    mealsGet(makeInternalReq('/api/meals')).then((r) => r.json()).catch(() => null),
    ankiStatsGet().then((r) => r.json()).catch(() => null),
    getDetectedElentraExams(7).catch(() => null),
  ]);

  const habits = Array.isArray(habitsRes?.habits)
    ? habitsRes.habits.map((h: Record<string, unknown>) => ({
        name: h.name,
        completedToday: h.completedToday,
        streak: h.streak,
        consistencyRate: h.consistencyRate,
      }))
    : [];

  const groceryItems = Array.isArray(mealsRes?.groceryItems) ? mealsRes.groceryItems : [];
  const uncheckedGroceries = groceryItems.filter((g: { isChecked?: boolean }) => !g.isChecked).length;

  const ankiToday = ankiRes?.today || null;
  const dueRemaining = ankiToday ? Number(ankiToday.total_due_remaining || 0) : 0;

  return {
    date: todayStr,
    timezone: DEFAULT_TIMEZONE,
    syncSummary,
    todayAgenda: agenda,
    latestHealth: healthRes?.data || null,
    dailyReadiness: healthRes?.readiness || healthRes?.data?.readiness || null,
    examTaperStatus: taperStatus,
    habitsToday: habits,
    ankiToday: ankiRes?.success && !ankiRes?.needsMigration && ankiToday
      ? {
          reviewsToday: ankiToday.reviews_today,
          reviewDueRemaining: ankiToday.review_due_remaining,
          learningRemaining: ankiToday.learning_remaining,
          newRemaining: ankiToday.new_remaining,
          totalDueRemaining: dueRemaining,
          estimatedMinsRemaining: ankiRes.studyPlan?.rawEstimatedMins ?? 0,
          retentionPct: ankiToday.retention_pct,
          streakDays: ankiToday.streak_days,
          habitAutoChecked: Boolean(ankiRes.habitCompletedToday),
          pendingProposalsCount: ankiRes.pendingProposalsCount ?? 0,
          bridgeOnline: Boolean(ankiRes.bridgeOnline),
          dueCardsAlert: dueRemaining > 0,
          alertMessage:
            dueRemaining > 0
              ? `Heads up: You still have ${dueRemaining} Anki review/learning cards due today (~${ankiRes.studyPlan?.rawEstimatedMins ?? 15} mins).`
              : ankiToday.reviews_today > 0
              ? 'All scheduled Anki reviews for today are complete!'
              : 'No Anki due cards synced yet today.',
        }
      : null,
    mealPrep: mealsRes?.success
      ? {
          activeTrip: mealsRes.activeTrip,
          activeWeek: mealsRes.activeWeek,
          weekTheme: mealsRes.weeklyPlan?.theme,
          uncheckedGroceryCount: uncheckedGroceries,
          totalGroceryCount: groceryItems.length,
        }
      : null,
  };
}

/**
 * 2. Read tasks, Google Calendar timeblocks, and Elentra classes for a date or range.
 */
export async function getScheduleAndTasks(params: {
  startDate?: string;
  endDate?: string;
  includeCompleted?: boolean;
  calendar?: CalendarName;
  syncFirst?: boolean;
} = {}) {
  const todayStr = getTodayDateStr();
  const startDate = params.startDate || todayStr;
  const endDate = params.endDate || startDate;
  const includeCompleted = params.includeCompleted !== false;

  if (params.syncFirst) {
    await syncTasksGet().catch(() => {});
  }

  const dates = enumerateDates(startDate, endDate, 14);
  const sb = supabaseAdmin || supabase;

  const [tasksQueryRes, elentraLists] = await Promise.all([
    (async () => {
      if (!sb) return [] as TaskItem[];
      let query = sb
        .from('tasks')
        .select('*')
        .gte('due_date', startDate)
        .lte('due_date', endDate)
        .order('due_date', { ascending: true })
        .order('due_time', { ascending: true });

      if (params.calendar) {
        query = query.eq('calendar_name', params.calendar);
      }

      const { data } = await query;
      const rows = (data || []) as TaskItem[];

      // Also include overdue incomplete tasks when inspecting today
      if (startDate <= todayStr && endDate >= todayStr) {
        let overdueQ = sb
          .from('tasks')
          .select('*')
          .eq('is_completed', false)
          .lt('due_date', startDate);
        if (params.calendar) {
          overdueQ = overdueQ.eq('calendar_name', params.calendar);
        }
        const { data: overdueData } = await overdueQ;
        if (overdueData) {
          const seen = new Set(rows.map((r) => r.id));
          for (const od of overdueData as TaskItem[]) {
            if (!seen.has(od.id) && (od.type === 'Task' || isTaskEventTitle(od.title))) {
              rows.push({ ...od, due_date: todayStr });
            }
          }
        }
      }

      return rows;
    })(),
    Promise.all(
      dates.map(async (dStr) => ({
        date: dStr,
        classes: await getElentraBusyBlocksForDate(dStr),
      }))
    ),
  ]);

  const byDate: Record<
    string,
    {
      date: string;
      elentraClasses: Array<{
        title: string;
        startTime: string;
        endTime: string;
        location?: string;
      }>;
      outstandingTasks: Array<Record<string, unknown>>;
      completedItems: Array<Record<string, unknown>>;
    }
  > = {};

  for (const entry of elentraLists) {
    const dayRawRows = tasksQueryRes.filter((r) => r.due_date === entry.date);
    const unified = groupTodayAgendaItems(dayRawRows);

    const outstanding: Array<Record<string, unknown>> = [];
    const completed: Array<Record<string, unknown>> = [];

    for (const item of unified) {
      const summaryObj = {
        id: item.task?.id || item.timeblock?.id || item.id,
        title: item.cleanTitle,
        calendar: item.calendar_name,
        dueDate: item.due_date,
        time: item.timeblock?.timeStr || item.due_time || 'Untimed',
        durationMins: item.timeblock?.durationMins || item.duration_mins || 0,
        hasTimeblock: Boolean(item.timeblock),
        hasGoogleTask: Boolean(item.task),
        isCompleted: item.allCompleted,
        calendarEventId: item.timeblock?.calendarEventId,
        googleTaskId: item.task?.googleTaskId,
        location: item.location || undefined,
      };

      if (item.allCompleted) {
        if (includeCompleted) completed.push(summaryObj);
      } else {
        outstanding.push(summaryObj);
      }
    }

    byDate[entry.date] = {
      date: entry.date,
      elentraClasses: entry.classes.map((c) => ({
        title: c.title,
        startTime: c.startTime12h,
        endTime: c.endTime12h,
        location: c.location,
      })),
      outstandingTasks: outstanding,
      completedItems: completed,
    };
  }

  const totalOutstanding = Object.values(byDate).reduce(
    (sum, d) => sum + d.outstandingTasks.length,
    0
  );

  return {
    startDate,
    endDate,
    today: todayStr,
    totalOutstanding,
    days: Object.values(byDate),
  };
}

/**
 * 3. List Schulich Elentra school modules, classes, or assignments merged with Supabase state.
 */
export async function getSchoolModules(params: {
  startDate?: string;
  endDate?: string;
  category?: 'module' | 'class' | 'assignment' | 'all';
  onlyUnscheduled?: boolean;
  onlyIncomplete?: boolean;
} = {}) {
  const todayStr = getTodayDateStr();
  const startDate = params.startDate || addDaysToDateStr(todayStr, -7);
  const endDate = params.endDate || addDaysToDateStr(todayStr, 14);
  const category = params.category || 'module';
  const onlyUnscheduled = Boolean(params.onlyUnscheduled);
  const onlyIncomplete = params.onlyIncomplete !== false;

  const sb = supabaseAdmin || supabase;

  const [icsRes, dbSchoolRows, dbTasks] = await Promise.all([
    schoolFetchGet(makeInternalReq('/api/school/fetch')).then((r) => r.json()),
    sb
      ? sb
          .from('school_items')
          .select('uid, title, category, is_completed, is_scheduled, scheduled_date, scheduled_time, duration_mins, target_calendar')
          .then((r) => (r.data || []).filter((s) => !String(s.uid).startsWith('__system_')))
      : Promise.resolve([]),
    sb
      ? sb
          .from('tasks')
          .select('id, title, due_date, due_time, duration_mins, calendar_name, is_completed, is_scheduled, calendar_event_id, google_task_id')
          .then((r) => r.data || [])
      : Promise.resolve([]),
  ]);

  const icsEvents: SchoolEvent[] = Array.isArray(icsRes?.events) ? icsRes.events : [];
  const schoolByUid = new Map<string, Record<string, unknown>>();
  for (const row of dbSchoolRows as Array<Record<string, unknown>>) {
    if (row.uid) schoolByUid.set(String(row.uid), row);
  }

  const results: Array<{
    uid: string;
    title: string;
    rawSummary: string;
    category: string;
    releaseDate: string;
    durationMins: number;
    isCompleted: boolean;
    isScheduled: boolean;
    scheduledDate: string | null;
    scheduledTime: string | null;
    targetCalendar: string | null;
  }> = [];

  for (const ev of icsEvents) {
    const releaseDate = extractSchoolEventDate(ev);
    if (releaseDate < startDate || releaseDate > endDate) continue;

    const dbRow = schoolByUid.get(ev.uid);
    const effectiveCategory = String(dbRow?.category || ev.category || 'class');
    if (category !== 'all' && effectiveCategory !== category) continue;

    const matchedTask = (dbTasks as Array<Record<string, unknown>>).find(
      (t) => t.title && titlesMatch(String(t.title), ev.summary)
    );

    const isCompleted = Boolean(dbRow?.is_completed) || Boolean(matchedTask?.is_completed);
    const isScheduled =
      Boolean(dbRow?.is_scheduled) ||
      Boolean(matchedTask?.is_scheduled) ||
      Boolean(matchedTask?.calendar_event_id);

    if (onlyIncomplete && isCompleted) continue;
    if (onlyUnscheduled && isScheduled) continue;

    results.push({
      uid: ev.uid,
      title: cleanDisplayTitle(ev.summary),
      rawSummary: ev.summary,
      category: effectiveCategory,
      releaseDate,
      durationMins:
        Number(dbRow?.duration_mins) ||
        Number(matchedTask?.duration_mins) ||
        ev.duration ||
        60,
      isCompleted,
      isScheduled,
      scheduledDate:
        (dbRow?.scheduled_date as string | null) ||
        (matchedTask?.due_date as string | null) ||
        null,
      scheduledTime:
        (dbRow?.scheduled_time as string | null) ||
        (matchedTask?.due_time as string | null) ||
        null,
      targetCalendar:
        (dbRow?.target_calendar as string | null) ||
        (matchedTask?.calendar_name as string | null) ||
        null,
    });
  }

  results.sort((a, b) => a.releaseDate.localeCompare(b.releaseDate));

  return {
    startDate,
    endDate,
    category,
    count: results.length,
    items: results,
  };
}

/**
 * 4. Schedule a single task, module, or standalone event onto Google Calendar + Google Tasks + Supabase.
 */
export async function scheduleItem(params: {
  title: string;
  date?: string;
  time?: string;
  durationMins?: number;
  calendar?: CalendarName;
  autoFindEmptySlot?: boolean;
  isStandaloneEvent?: boolean;
  skipCalendar?: boolean;
  skipTask?: boolean;
  description?: string;
  location?: string;
  repeat?: string;
}) {
  const targetDate = params.date || getTodayDateStr();
  const bracketMins = extractModuleBracketMins(params.title);
  const durationMins = params.durationMins
    ? Math.max(5, params.durationMins)
    : bracketMins
      ? computeRecommendedModuleDuration(bracketMins)
      : 60;
  const calendar: CalendarName = params.calendar || 'School';
  let assignedTime = params.time?.trim() || '';
  let slotReasoning: string | undefined;

  if (!params.skipCalendar && (params.autoFindEmptySlot || !assignedTime)) {
    const busyMap = await fetchBusyBlocksForDates([targetDate]);
    const busyBlocks = busyMap.get(targetDate) || [];
    const slotMap = await planRolloverTimeSlotsWithAI(targetDate, busyBlocks, [
      {
        id: 'schedule-single',
        title: params.title,
        calendar,
        durationMins,
        preferredTimeStr: assignedTime || undefined,
      },
    ]);
    const picked = slotMap.get('schedule-single');
    if (picked) {
      assignedTime = picked.startTime12h;
      slotReasoning = picked.reasoning;
    } else {
      const fallbackMins = findFirstEmptySlot(durationMins, busyBlocks, 8 * 60);
      assignedTime = format24hTo12h(Math.floor(fallbackMins / 60), fallbackMins % 60);
    }
  }

  const res = await schedulePost(
    makeInternalReq('/api/schedule', 'POST', {
      title: params.title,
      description: params.description || '',
      location: params.location || '',
      date: targetDate,
      time: assignedTime || '10:00 AM',
      duration: durationMins,
      calendar,
      skipCalendar: Boolean(params.skipCalendar),
      skipTask: Boolean(params.skipTask),
      isStandaloneEvent: Boolean(params.isStandaloneEvent),
      repeat: params.repeat,
    })
  );
  const json = await res.json();

  return {
    ...json,
    scheduledDate: targetDate,
    scheduledTime: assignedTime || '10:00 AM',
    durationMins,
    calendar,
    slotReasoning,
  };
}

/**
 * 5. Automatically schedule all unscheduled online modules for a week around classes & existing events.
 */
export async function scheduleWeekModules(params: {
  startDate?: string;
  endDate?: string;
  moduleTitles?: string[];
  includeOverdueModules?: boolean;
  maxModulesPerDay?: number;
  preferredStartHour?: number;
  dryRun?: boolean;
} = {}) {
  const todayStr = getTodayDateStr();
  const startDate = params.startDate || todayStr;
  const endDate = params.endDate || addDaysToDateStr(startDate, 6);
  const maxModulesPerDay = Math.max(1, Math.min(8, params.maxModulesPerDay || 4));
  const earliestStartMins = Math.max(6, Math.min(20, params.preferredStartHour || 8)) * 60;
  const dryRun = Boolean(params.dryRun);

  const days = enumerateDates(startDate, endDate, 14);
  if (days.length === 0) {
    return { success: false, error: 'endDate must be on or after startDate.' };
  }

  const moduleFetchStart = params.includeOverdueModules
    ? addDaysToDateStr(startDate, -14)
    : startDate;

  const [schoolRes, busyByDate] = await Promise.all([
    getSchoolModules({
      startDate: moduleFetchStart,
      endDate,
      category: 'module',
      onlyUnscheduled: true,
      onlyIncomplete: true,
    }),
    fetchBusyBlocksForDates(days),
  ]);

  let targetModules = schoolRes.items;
  if (params.moduleTitles && params.moduleTitles.length > 0) {
    const requested = params.moduleTitles;
    targetModules = targetModules.filter((m) =>
      requested.some((reqTitle) => titlesMatch(m.rawSummary, reqTitle) || titlesMatch(m.title, reqTitle))
    );
  }

  if (targetModules.length === 0) {
    return {
      success: true,
      dryRun,
      startDate,
      endDate,
      scheduledCount: 0,
      message: 'No unscheduled incomplete online modules found in this date range.',
      plannedSlots: [],
    };
  }

  // Online module duration rule: +20 minutes buffer, then rounded UP to the nearest 30 minutes
  // (e.g. 45m -> 65m -> 90m; 20m -> 40m -> 60m; 57m -> 77m -> 90m)
  const computeBlockDuration = (rawSummary: string, fallbackDurationMins: number) => {
    const rawMins = extractModuleBracketMins(rawSummary) ?? fallbackDurationMins ?? 45;
    return {
      rawDurationMins: rawMins,
      blockDurationMins: computeRecommendedModuleDuration(rawMins),
    };
  };

  // Track occupied intervals & assigned module count per day
  const occupiedByDay = new Map<string, Array<{ startMins: number; endMins: number }>>();
  const assignedCountByDay = new Map<string, number>();
  const dayCandidatesMap = new Map<
    string,
    Array<{
      mod: (typeof targetModules)[number];
      rawDurationMins: number;
      blockDurationMins: number;
    }>
  >();

  for (const d of days) {
    const busy = busyByDate.get(d) || [];
    occupiedByDay.set(
      d,
      busy.map((b) => ({ startMins: b.startMins, endMins: b.endMins }))
    );
    assignedCountByDay.set(d, 0);
    dayCandidatesMap.set(d, []);
  }

  const nowEasternMins = getCurrentEasternMinsRoundedUp();
  const effectiveEarliestForDay = (d: string) =>
    d === todayStr ? Math.max(earliestStartMins, nowEasternMins) : earliestStartMins;

  // Compute remaining daytime open minutes on a day (effectiveStart - 10 PM)
  const estimateFreeMins = (d: string) => {
    const dayStart = effectiveEarliestForDay(d);
    if (dayStart >= 22 * 60) return 0;
    const occ = occupiedByDay.get(d) || [];
    let busyTotal = 0;
    for (const b of occ) {
      const s = Math.max(dayStart, b.startMins);
      const e = Math.min(22 * 60, b.endMins);
      if (e > s) busyTotal += e - s;
    }
    return Math.max(0, 22 * 60 - dayStart - busyTotal);
  };

  // Assign each module to the best day (>= releaseDate when within window) with free capacity
  const skipped: Array<{ uid: string; title: string; reason: string }> = [];

  for (const mod of targetModules) {
    const { rawDurationMins, blockDurationMins: blockDur } = computeBlockDuration(
      mod.rawSummary,
      mod.durationMins
    );
    const eligibleDays = days.filter((d) => d >= mod.releaseDate && d >= todayStr);
    const candidateDays = eligibleDays.length > 0 ? eligibleDays : days.filter((d) => d >= todayStr);
    const searchDays = candidateDays.length > 0 ? candidateDays : days;

    // Prefer days under maxModulesPerDay sorted by most free time (tie-breaking earlier dates)
    const rankedDays = [...searchDays]
      .filter((d) => (assignedCountByDay.get(d) || 0) < maxModulesPerDay)
      .sort((a, b) => {
        const countDiff = (assignedCountByDay.get(a) || 0) - (assignedCountByDay.get(b) || 0);
        if (countDiff !== 0) return countDiff;
        return estimateFreeMins(b) - estimateFreeMins(a);
      });

    let placedDay: string | null = null;
    let placedStartMins = earliestStartMins;
    for (const d of rankedDays) {
      const dayEarliest = effectiveEarliestForDay(d);
      if (dayEarliest + blockDur > 22 * 60 + 30) continue;
      const occ = occupiedByDay.get(d) || [];
      const testSlot = findFirstEmptySlot(blockDur, occ, dayEarliest);
      if (
        testSlot >= dayEarliest &&
        !hasIntervalConflict(testSlot, testSlot + blockDur, occ, 0) &&
        testSlot + blockDur <= 22 * 60 + 30
      ) {
        placedDay = d;
        placedStartMins = testSlot;
        break;
      }
    }

    if (!placedDay) {
      skipped.push({
        uid: mod.uid,
        title: mod.title,
        reason: 'No open daytime slot remaining within the requested date range.',
      });
      continue;
    }

    occupiedByDay.get(placedDay)!.push({
      startMins: placedStartMins,
      endMins: placedStartMins + blockDur,
    });
    dayCandidatesMap.get(placedDay)!.push({
      mod,
      rawDurationMins,
      blockDurationMins: blockDur,
    });
    assignedCountByDay.set(placedDay, (assignedCountByDay.get(placedDay) || 0) + 1);
  }

  // Run AI slot planner per day with assigned modules
  const plannedSlots: Array<{
    uid: string;
    title: string;
    rawSummary: string;
    date: string;
    startTime: string;
    endTime: string;
    rawDurationMins: number;
    durationMins: number;
    reasoning: string;
    committed?: boolean;
    calendarEventId?: string | null;
    googleTaskId?: string | null;
  }> = [];

  for (const d of days) {
    const entries = dayCandidatesMap.get(d) || [];
    if (entries.length === 0) continue;

    // Sort longest first so 90m/120m blocks get clean wide gaps
    entries.sort((a, b) => b.blockDurationMins - a.blockDurationMins);
    const busyBlocks = busyByDate.get(d) || [];
    const aiCandidates: RolloverTaskCandidate[] = entries.map((e) => ({
      id: e.mod.uid,
      title: e.mod.title,
      calendar: 'School',
      durationMins: e.blockDurationMins,
    }));

    const slotMap = await planRolloverTimeSlotsWithAI(d, busyBlocks, aiCandidates, {
      earliestStartMins: effectiveEarliestForDay(d),
    });

    for (const e of entries) {
      const assigned = slotMap.get(e.mod.uid);
      if (!assigned) continue;
      plannedSlots.push({
        uid: e.mod.uid,
        title: e.mod.title,
        rawSummary: e.mod.rawSummary,
        date: d,
        startTime: assigned.startTime12h,
        endTime: assigned.endTime12h,
        rawDurationMins: e.rawDurationMins,
        durationMins: assigned.durationMins,
        reasoning: assigned.reasoning,
      });
    }
  }

  plannedSlots.sort((a, b) =>
    a.date !== b.date
      ? a.date.localeCompare(b.date)
      : (() => {
          const pa = parseTimeToHoursMinutes(a.startTime);
          const pb = parseTimeToHoursMinutes(b.startTime);
          return pa.hours * 60 + pa.minutes - (pb.hours * 60 + pb.minutes);
        })()
  );

  let taskError: string | null = null;
  if (!dryRun) {
    const sb = supabaseAdmin || supabase;
    for (const slot of plannedSlots) {
      const schedRes = await schedulePost(
        makeInternalReq('/api/schedule', 'POST', {
          title: slot.rawSummary || slot.title,
          description: `Scheduled via Kevin-OS AI Scheduler (${slot.rawDurationMins}m module -> ${slot.durationMins}m block). ${slot.reasoning}`,
          date: slot.date,
          time: slot.startTime,
          duration: slot.durationMins,
          calendar: 'School',
          skipCalendar: false,
          skipTask: false,
          isStandaloneEvent: false,
          category: 'module',
          isOnlineModule: true,
        })
      );
      const schedJson = await schedRes.json();
      slot.committed = Boolean(schedJson?.success);
      slot.calendarEventId = schedJson?.calendarEventId || null;
      slot.googleTaskId = schedJson?.taskId || null;
      if (schedJson?.taskError && !taskError) {
        taskError = String(schedJson.taskError);
      }

      if (sb && slot.committed) {
        await sb.from('school_items').upsert({
          uid: slot.uid,
          title: slot.rawSummary,
          category: 'module',
          is_completed: false,
          is_scheduled: true,
          scheduled_date: slot.date,
          scheduled_time: slot.startTime,
          duration_mins: slot.durationMins,
          target_calendar: 'School',
          updated_at: new Date().toISOString(),
        });
      }
    }
  }

  return {
    success: true,
    dryRun,
    startDate,
    endDate,
    scheduledCount: plannedSlots.length,
    skippedCount: skipped.length,
    plannedSlots,
    skipped,
    taskError,
  };
}

/**
 * 5b. Recommend (and optionally commit) an AI-selected non-overlapping timeblock for a single online module.
 * Always applies Kevin's duration rule: (raw/bracketed mins + 20) rounded UP to the nearest 30 minutes.
 */
export async function recommendSingleSchoolModule(params: {
  uid?: string;
  title: string;
  rawSummary?: string;
  description?: string;
  rawDurationMins?: number;
  preferredDate?: string;
  searchDays?: number;
  calendar?: CalendarName;
  autoCommit?: boolean;
}) {
  const todayStr = getTodayDateStr();
  const searchDays = Math.min(14, Math.max(1, params.searchDays || 7));
  const rawStart =
    params.preferredDate && params.preferredDate >= todayStr ? params.preferredDate : todayStr;
  const days = enumerateDates(rawStart, addDaysToDateStr(rawStart, searchDays - 1), searchDays);

  const rawDurationMins =
    extractModuleBracketMins(params.rawSummary || params.title) ??
    (params.rawDurationMins && params.rawDurationMins > 0 ? params.rawDurationMins : 45);
  const recommendedDurationMins = computeRecommendedModuleDuration(rawDurationMins);
  const calendar: CalendarName = params.calendar || 'School';

  const busyByDate = await fetchBusyBlocksForDates(days);
  const nowEasternMins = getCurrentEasternMinsRoundedUp();

  const fallbackDay =
    days[0] === todayStr &&
    nowEasternMins + recommendedDurationMins > 22 * 60 + 30 &&
    days.length > 1
      ? days[1]
      : days[0];
  let chosenDay = fallbackDay;
  let chosenBusyBlocks = busyByDate.get(chosenDay) || [];

  for (const d of days) {
    const earliest = d === todayStr ? Math.max(8 * 60, nowEasternMins) : 8 * 60;
    if (earliest + recommendedDurationMins > 22 * 60 + 30) continue;
    const busy = busyByDate.get(d) || [];
    const slot = findFirstEmptySlot(recommendedDurationMins, busy, earliest);
    if (
      slot >= earliest &&
      !hasIntervalConflict(slot, slot + recommendedDurationMins, busy, 0) &&
      slot + recommendedDurationMins <= 22 * 60 + 30
    ) {
      chosenDay = d;
      chosenBusyBlocks = busy;
      break;
    }
  }

  const chosenEarliest = chosenDay === todayStr ? Math.max(8 * 60, nowEasternMins) : 8 * 60;
  const slotMap = await planRolloverTimeSlotsWithAI(
    chosenDay,
    chosenBusyBlocks,
    [
      {
        id: params.uid || 'single-module',
        title: cleanDisplayTitle(params.title),
        calendar,
        durationMins: recommendedDurationMins,
      },
    ],
    { earliestStartMins: chosenEarliest }
  );

  const assigned = slotMap.get(params.uid || 'single-module');
  const startTime = assigned?.startTime12h || '9:00 AM';
  const endTime = assigned?.endTime12h || '';
  const reasoning =
    assigned?.reasoning ||
    `Placed in an open ${recommendedDurationMins}m slot on ${chosenDay} (${rawDurationMins}m + 20m buffer, rounded up to nearest 30m).`;

  let committed = false;
  let calendarEventId: string | null = null;
  let googleTaskId: string | null = null;
  let taskError: string | null = null;

  if (params.autoCommit) {
    const schedRes = await schedulePost(
      makeInternalReq('/api/schedule', 'POST', {
        title: params.rawSummary || params.title,
        description:
          params.description ||
          `AI recommended study timeblock (${rawDurationMins}m module -> ${recommendedDurationMins}m block). ${reasoning}`,
        date: chosenDay,
        time: startTime,
        duration: recommendedDurationMins,
        calendar,
        skipCalendar: false,
        skipTask: false,
        isStandaloneEvent: false,
        category: 'module',
        isOnlineModule: true,
      })
    );
    const schedJson = await schedRes.json();
    committed = Boolean(schedJson?.success);
    calendarEventId = schedJson?.calendarEventId || null;
    googleTaskId = schedJson?.taskId || null;
    taskError = schedJson?.taskError ? String(schedJson.taskError) : null;

    const sb = supabaseAdmin || supabase;
    if (sb && committed && params.uid) {
      await sb.from('school_items').upsert({
        uid: params.uid,
        title: params.rawSummary || params.title,
        category: 'module',
        is_completed: false,
        is_scheduled: true,
        scheduled_date: chosenDay,
        scheduled_time: startTime,
        duration_mins: recommendedDurationMins,
        target_calendar: calendar,
        updated_at: new Date().toISOString(),
      });
    }
  }

  return {
    success: true,
    uid: params.uid,
    title: cleanDisplayTitle(params.title),
    rawSummary: params.rawSummary || params.title,
    date: chosenDay,
    startTime,
    endTime,
    rawDurationMins,
    durationMins: recommendedDurationMins,
    calendar,
    reasoning,
    committed,
    calendarEventId,
    googleTaskId,
    taskError,
  };
}

/**
 * 6. Complete or uncomplete a task / timeblock / school module across all systems.
 */
export async function completeTask(params: {
  title?: string;
  taskId?: string;
  googleTaskId?: string;
  calendarEventId?: string;
  calendarName?: CalendarName;
  completed: boolean;
  timeblockOnly?: boolean;
}) {
  const res = await completeTaskPost(
    makeInternalReq('/api/tasks/complete', 'POST', {
      taskId: params.taskId,
      googleTaskId: params.googleTaskId,
      calendarEventId: params.calendarEventId,
      title: params.title,
      calendar_name: params.calendarName,
      completed: params.completed,
      timeblockOnly: params.timeblockOnly,
    })
  );
  return await res.json();
}

/**
 * 7. Reschedule an existing task / module to a new date/time or an AI-selected open slot.
 */
export async function rescheduleTask(params: {
  title?: string;
  taskId?: string;
  calendarEventId?: string;
  googleTaskId?: string;
  newDate: string;
  newTime?: string;
  durationMins?: number;
  autoFindEmptySlot?: boolean;
  calendarName?: CalendarName;
  createTimeblock?: boolean;
}) {
  const autoSlot =
    typeof params.autoFindEmptySlot === 'boolean' ? params.autoFindEmptySlot : !params.newTime;

  const res = await rescheduleTaskPost(
    makeInternalReq('/api/tasks/reschedule', 'POST', {
      taskId: params.taskId,
      calendarEventId: params.calendarEventId,
      googleTaskId: params.googleTaskId,
      title: params.title,
      newDate: params.newDate,
      newTime: params.newTime,
      durationMins: params.durationMins,
      autoFindEmptySlot: autoSlot,
      calendarName: params.calendarName,
      createTimeblock: params.createTimeblock,
    })
  );
  return await res.json();
}

/**
 * 8. Delete a task/timeblock across Google Calendar, Google Tasks, and Supabase.
 */
export async function deleteTask(params: {
  title?: string;
  taskId?: string;
  calendarEventId?: string;
  googleTaskId?: string;
  calendarName?: CalendarName;
}) {
  const res = await deleteTaskPost(
    makeInternalReq('/api/tasks/delete', 'POST', {
      taskId: params.taskId,
      calendarEventId: params.calendarEventId,
      googleTaskId: params.googleTaskId,
      calendarName: params.calendarName,
      title: params.title,
    })
  );
  return await res.json();
}

/**
 * 9. Health, sleep, HRV/RHR, steps, habits, and workouts trend summary.
 */
export async function getHealthSummary(params: {
  timeframe?: 'week' | 'month' | 'quarter' | 'year' | 'all';
  includeDailyPoints?: boolean;
  syncGoogleHealth?: boolean;
} = {}) {
  const timeframe = params.timeframe || 'week';
  let googleSyncResult: unknown = null;

  if (params.syncGoogleHealth) {
    try {
      const gs = await googleHealthSyncGet(makeInternalReq('/api/health/google-sync?days=7'));
      googleSyncResult = await gs.json();
    } catch (err) {
      googleSyncResult = { warning: err instanceof Error ? err.message : 'Google Health sync failed' };
    }
  }

  const [analyticsJson, latestJson, habitsJson, workoutsJson] = await Promise.all([
    healthAnalyticsGet(makeInternalReq(`/api/health/analytics?timeframe=${timeframe}`)).then((r) =>
      r.json()
    ),
    healthGet(makeInternalReq('/api/health')).then((r) => r.json()).catch(() => null),
    habitsGet().then((r) => r.json()).catch(() => null),
    workoutsGet().then((r) => r.json()).catch(() => null),
  ]);

  return {
    timeframe,
    googleSyncResult,
    latestDay: latestJson?.data || null,
    summary: analyticsJson?.summary || null,
    bicepAudit: analyticsJson?.bicepAudit || null,
    recentCanonicalWorkouts: (analyticsJson?.recentWorkouts || []).slice(0, 15),
    dailyMetrics:
      params.includeDailyPoints !== false
        ? (analyticsJson?.days || analyticsJson?.dailyPoints || []).slice(-31)
        : undefined,
    monthlyRollups: timeframe === 'quarter' || timeframe === 'year' || timeframe === 'all'
      ? analyticsJson?.months || analyticsJson?.monthlyRollups || []
      : undefined,
    habits: Array.isArray(habitsJson?.habits)
      ? habitsJson.habits.map((h: Record<string, unknown>) => ({
          name: h.name,
          streak: h.streak,
          consistencyRate: h.consistencyRate,
          completedToday: h.completedToday,
          totalCompleted: h.totalCompleted,
        }))
      : [],
    workoutsOverview: workoutsJson?.success
      ? {
          totalWorkouts: workoutsJson.totalWorkouts,
          totalVolumeLbs: workoutsJson.totalVolumeLbs,
          averageDurationMins: workoutsJson.averageDurationMins,
          recentSessions: (workoutsJson.recentSessions || []).slice(0, 7),
          muscleRecovery: workoutsJson.muscleRecovery || [],
        }
      : null,
  };
}

/**
 * 10. Habits read & write.
 */
export async function getHabitsData() {
  const res = await habitsGet();
  return await res.json();
}

export async function logHabit(params: {
  habit: 'Wake Up On Time' | 'Gym Workout' | 'Journaling' | 'Anki';
  completed: boolean;
  date?: string;
}) {
  const res = await habitsPost(makeInternalReq('/api/habits', 'POST', params));
  return await res.json();
}

/**
 * 11. Workouts read (sessions, PRs, muscle recovery, exercise logs).
 */
export async function getWorkoutsData(params: { includeExerciseLogs?: boolean } = {}) {
  const res = await workoutsGet();
  const data = await res.json();
  if (!params.includeExerciseLogs && data?.recentLogs) {
    return { ...data, recentLogs: data.recentLogs.slice(0, 15) };
  }
  return data;
}

/**
 * 11b. Workout routine templates, daily readiness-calibrated split recommendation & progression targets.
 */
export async function getWorkoutTemplatesAndProgression() {
  const [tplRes, coachRes] = await Promise.all([workoutTemplatesGet(), workoutCoachGet()]);
  const [tplData, coachData] = await Promise.all([tplRes.json(), coachRes.json()]);
  return {
    ...tplData,
    pendingCoachProposals: (coachData?.proposals || []).filter(
      (p: { status?: string }) => p.status === 'pending'
    ),
  };
}

/**
 * 11c. Run Gemini AI Strength & Biometrics Coach (pre-session brief, post-workout debrief, or routine audit).
 */
export async function runWorkoutCoach(params: {
  mode: 'pre_session' | 'post_workout' | 'audit_routines';
  sessionId?: string;
}) {
  const res = await workoutCoachPost(
    makeInternalReq('/api/workouts/coach', 'POST', {
      mode: params.mode,
      sessionId: params.sessionId,
    })
  );
  return await res.json();
}

/**
 * 12. Journal read & write (supports appending or replacing).
 */
export async function getJournalData(params: { date?: string; recentDays?: number } = {}) {
  const targetDate = params.date || getProductivityDateStr();

  if (params.recentDays && params.recentDays > 1) {
    const sb = supabaseAdmin || supabase;
    const clampedDays = Math.min(30, Math.max(1, params.recentDays));
    const startDate = addDaysToDateStr(targetDate, -(clampedDays - 1));
    if (sb) {
      const { data } = await sb
        .from('journal_entries')
        .select('date, entry, updated_at')
        .gte('date', startDate)
        .lte('date', targetDate)
        .order('date', { ascending: false });
      return {
        success: true,
        startDate,
        endDate: targetDate,
        entries: data || [],
      };
    }
  }

  const res = await journalGet(makeInternalReq(`/api/journal?date=${encodeURIComponent(targetDate)}`));
  return await res.json();
}

export async function saveJournalEntry(params: {
  date?: string;
  entry: string;
  mode?: 'append' | 'replace';
}) {
  const targetDate = params.date || getProductivityDateStr();
  const mode = params.mode || 'append';
  let finalEntry = params.entry;
  let existingPhotos: string[] = [];

  if (mode === 'append') {
    const existing = await getJournalData({ date: targetDate });
    if (existing?.entry && String(existing.entry).trim()) {
      finalEntry = `${String(existing.entry).trim()}\n\n${params.entry.trim()}`;
    }
    if (Array.isArray(existing?.photos)) {
      existingPhotos = existing.photos;
    }
  }

  const res = await journalPost(
    makeInternalReq('/api/journal', 'POST', {
      date: targetDate,
      entry: finalEntry,
      photos: existingPhotos,
    })
  );
  return await res.json();
}

/**
 * 13. Meals, recipes, and Costco grocery checklist read & toggle.
 */
export async function getMealsAndGroceries(params: { trip?: string; week?: number } = {}) {
  const qs = new URLSearchParams();
  if (params.trip) qs.set('trip', params.trip);
  if (params.week) qs.set('week', String(params.week));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  const res = await mealsGet(makeInternalReq(`/api/meals${suffix}`));
  return await res.json();
}

export async function toggleGroceryItem(params: {
  id?: string;
  itemName?: string;
  isChecked?: boolean;
  clearAll?: boolean;
}) {
  if (params.clearAll) {
    const res = await mealsPost(makeInternalReq('/api/meals', 'POST', { clearAll: true }));
    return await res.json();
  }

  let targetId = params.id;
  if (!targetId && params.itemName) {
    const current = await getMealsAndGroceries();
    const items = (current?.groceryItems || []) as Array<{ id: string; itemName: string }>;
    const q = cleanTaskTitle(params.itemName);
    const matched = items.find(
      (i) => cleanTaskTitle(i.itemName) === q || cleanTaskTitle(i.itemName).includes(q)
    );
    if (!matched) {
      return { success: false, error: `Could not find grocery item matching "${params.itemName}".` };
    }
    targetId = matched.id;
  }

  const res = await mealsPost(
    makeInternalReq('/api/meals', 'POST', {
      id: targetId,
      isChecked: Boolean(params.isChecked),
    })
  );
  return await res.json();
}

/**
 * 14. Future-proof read-only query tool for any Kevin-OS Supabase table (current or newly added).
 * Strictly excludes system token/secret rows and auth/internal tables.
 */
export async function queryKevinOsTable(params: {
  table?: string;
  limit?: number;
  orderBy?: string;
  ascending?: boolean;
  equals?: Record<string, string | number | boolean>;
} = {}) {
  if (!params.table) {
    return {
      knownTables: [...KNOWN_SAFE_TABLES],
      note: 'Pass any non-secret Kevin-OS Supabase table name to read rows (including future tables added to Kevin-OS). System rows (__system_*) are automatically redacted.',
    };
  }

  const tableName = params.table.trim();
  const isKnownSafe = (KNOWN_SAFE_TABLES as readonly string[]).includes(tableName);
  if (!/^[a-z][a-z0-9_]{1,62}$/.test(tableName) || (!isKnownSafe && BLOCKED_TABLE_PATTERNS.test(tableName))) {
    return {
      success: false,
      error: `Table "${tableName}" is invalid or restricted for security.`,
    };
  }

  const sb = supabaseAdmin || supabase;
  if (!sb) {
    return { success: false, error: 'Supabase client is not configured.' };
  }

  const limit = Math.min(100, Math.max(1, params.limit || 25));
  let query = sb.from(tableName).select('*');

  if (params.equals) {
    for (const [col, val] of Object.entries(params.equals)) {
      if (/^[a-z][a-z0-9_]{0,62}$/.test(col)) {
        query = query.eq(col, val);
      }
    }
  }

  if (params.orderBy && /^[a-z][a-z0-9_]{0,62}$/.test(params.orderBy)) {
    query = query.order(params.orderBy, { ascending: Boolean(params.ascending) });
  }

  const { data, error } = await query.limit(limit);
  if (error) {
    return { success: false, error: error.message };
  }

  // Always strip system credential/cache rows (e.g. __system_google_tasks_token__)
  const safeRows = (data || []).filter((row: Record<string, unknown>) => {
    const uid = String(row.uid || row.id || '');
    return !uid.startsWith('__system_');
  });

  return {
    success: true,
    table: tableName,
    count: safeRows.length,
    rows: safeRows,
  };
}

/**
 * 16. Anki Overview & Daily Check-In Stats
 */
export async function getAnkiOverview() {
  const res = await ankiStatsGet();
  const data = await res.json();
  if (!data?.success) return data;
  if (data.needsMigration) {
    return {
      success: false,
      needsMigration: true,
      message:
        'Anki tables have not been created in Supabase yet. Run web/supabase_migrations/add_anki_tables.sql and start anki-bridge/sync.mjs.',
    };
  }
  const t = data.today;
  const dueRemaining = Number(t?.total_due_remaining || 0);
  return {
    success: true,
    date: t?.date,
    bridgeOnline: data.bridgeOnline,
    lastSyncedAt: t?.synced_at || data.syncState?.last_heartbeat_at || null,
    reviewsToday: t?.reviews_today || 0,
    reviewDueRemaining: t?.review_due_remaining || 0,
    learningRemaining: t?.learning_remaining || 0,
    newRemaining: t?.new_remaining || 0,
    totalDueRemaining: dueRemaining,
    estimatedMinsRemaining: data.studyPlan?.rawEstimatedMins || 0,
    recommendedStudyBlocks: data.studyPlan?.blocks || [],
    retentionPct: t?.retention_pct || 0,
    matureRetentionPct: t?.mature_retention_pct || 0,
    avgSecsPerCard: t?.avg_secs_per_card || 8.5,
    streakDays: t?.streak_days || 0,
    totalCards: t?.total_cards || 0,
    activeCards: t?.active_cards || 0,
    suspendedCards: t?.suspended_cards || 0,
    matureCards: t?.mature_cards || 0,
    leechCards: t?.leech_cards || 0,
    habitAutoChecked: Boolean(data.habitCompletedToday),
    pendingProposalsCount: data.pendingProposalsCount || 0,
    pendingActionsCount: data.pendingActionsCount || 0,
    dueCardsAlert: dueRemaining > 0,
    alertMessage:
      dueRemaining > 0
        ? `You still have ${dueRemaining} Anki review/learning cards due today (~${data.studyPlan?.rawEstimatedMins || 15} mins).`
        : 'All scheduled Anki reviews for today are complete!',
    deckBreakdown: (t?.deck_breakdown || []).slice(0, 20),
    examProjections: (data.examProjections || []).map(
      (p: {
        target: { name: string; examDate: string };
        daysUntilExam: number;
        cardsToUnlock: number;
        recommendedNewPerDay: number;
        peakDailyReviews: number;
      }) => ({
        exam: p.target.name,
        examDate: p.target.examDate,
        daysUntilExam: p.daysUntilExam,
        cardsToUnlock: p.cardsToUnlock,
        recommendedNewPerDay: p.recommendedNewPerDay,
        peakDailyReviews: p.peakDailyReviews,
      })
    ),
    biometricsTakeaways: data.biometricsInsights?.takeaways || [],
  };
}

/**
 * 17. Search Kevin's Anki cards (current, suspended, due, or leeches)
 */
export async function searchAnkiCards(params: {
  query?: string;
  deck?: string;
  tag?: string;
  status?: 'all' | 'due' | 'active' | 'suspended' | 'leech' | 'new';
  limit?: number;
} = {}) {
  const qs = new URLSearchParams();
  if (params.query) qs.set('q', params.query);
  if (params.deck) qs.set('deck', params.deck);
  if (params.tag) qs.set('tag', params.tag);
  if (params.status) qs.set('status', params.status);
  qs.set('limit', String(Math.min(60, Math.max(1, params.limit || 25))));

  const res = await ankiCardsGet(makeInternalReq(`/api/anki/cards?${qs.toString()}`));
  const data = await res.json();
  if (!data?.success) return data;

  return {
    success: true,
    needsMigration: Boolean(data.needsMigration),
    total: data.total || 0,
    decks: data.decks || [],
    cards: (data.cards || []).map((c: AnkiCard) => ({
      cardId: c.card_id,
      noteId: c.note_id,
      deckName: c.deck_name,
      modelName: c.model_name,
      front: c.front_text,
      back: c.back_text,
      extra: c.extra_text,
      tags: c.tags,
      suspended: c.suspended,
      queue: c.queue,
      dueDate: c.due_date,
      intervalDays: c.interval_days,
      reps: c.reps,
      lapses: c.lapses,
    })),
  };
}

/**
 * 18. Match suspended Anki cards against NotebookLM sources / lecture concepts
 */
export async function matchSuspendedAnkiCards(params: {
  sourceTitle?: string;
  sourceSummary?: string;
  concepts?: string[];
  deckFilter?: string;
  tagFilter?: string;
  maxMatches?: number;
}) {
  const res = await ankiMatchPost(
    makeInternalReq('/api/anki/match', 'POST', {
      mode: 'match_suspended',
      sourceTitle: params.sourceTitle,
      sourceText: params.sourceSummary,
      concepts: params.concepts,
      deckFilter: params.deckFilter,
      tagFilter: params.tagFilter,
      maxMatches: params.maxMatches || 25,
      useAiExpansion: true,
    })
  );
  return res.json();
}

/**
 * 19. Unsuspend Anki cards — defaults to 1-Click Approval Inbox unless Kevin explicitly overrides
 */
export async function unsuspendAnkiCards(params: {
  cardIds: number[];
  title?: string;
  sourceLabel?: string;
  reasoning?: string;
  requireApproval?: boolean;
}) {
  const sb = supabaseAdmin || supabase;
  const cardIds = (params.cardIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (cardIds.length === 0) {
    return { success: false, error: 'Provide at least one positive Anki cardId.' };
  }

  // Default ALWAYS stages in Approval Inbox unless user explicitly asks to bypass review
  const requireApproval = params.requireApproval !== false;

  if (!requireApproval) {
    const res = await ankiCardsPost(
      makeInternalReq('/api/anki/cards', 'POST', {
        action: 'unsuspend',
        cardIds,
        source: 'gemini_mcp',
      })
    );
    return res.json();
  }

  if (!sb) return { success: false, error: 'Supabase not configured.' };
  const { data: matchedRows, error: fetchErr } = await sb
    .from('anki_cards')
    .select('card_id, note_id, deck_name, front_text, tags')
    .in('card_id', cardIds);

  if (fetchErr && isMissingAnkiTableError(fetchErr)) {
    return { success: false, needsMigration: true, error: 'Run Supabase Anki migration first.' };
  }

  const matches: StagedCardMatchRef[] = (matchedRows || []).map((r) => ({
    cardId: Number(r.card_id),
    noteId: Number(r.note_id),
    deckName: String(r.deck_name || 'Schulich'),
    frontSnippet: stripClozeMarkup(String(r.front_text || '')).slice(0, 180),
    tags: Array.isArray(r.tags) ? r.tags : [],
  }));

  const deckName = matches[0]?.deckName || 'Schulich';
  const { data: proposal, error: pErr } = await sb
    .from('anki_staged_proposals')
    .insert({
      proposal_type: 'unsuspend_cards',
      title: params.title || `Unsuspend ${cardIds.length} matching card(s)`,
      source_label: params.sourceLabel || 'Gemini / NotebookLM',
      deck_name: deckName,
      payload: { cardIds, matches },
      reasoning:
        params.reasoning ||
        'Matched against uploaded NotebookLM source content; staged for 1-click approval on /anki.',
      status: 'pending',
    })
    .select('*')
    .single();

  if (pErr) return { success: false, error: pErr.message };

  return {
    success: true,
    stagedInApprovalInbox: true,
    proposalId: proposal.id,
    cardCount: cardIds.length,
    message: `Staged ${cardIds.length} card(s) to unsuspend in Kevin-OS /anki Approval Inbox (1-click approve to sync to Anki).`,
  };
}

/**
 * 20. Suspend Anki cards — defaults to 1-Click Approval Inbox unless Kevin explicitly overrides
 */
export async function suspendAnkiCards(params: {
  cardIds: number[];
  title?: string;
  sourceLabel?: string;
  reasoning?: string;
  requireApproval?: boolean;
}) {
  const sb = supabaseAdmin || supabase;
  const cardIds = (params.cardIds || []).map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (cardIds.length === 0) {
    return { success: false, error: 'Provide at least one positive Anki cardId.' };
  }

  const requireApproval = params.requireApproval !== false;
  if (!requireApproval) {
    const res = await ankiCardsPost(
      makeInternalReq('/api/anki/cards', 'POST', {
        action: 'suspend',
        cardIds,
        source: 'gemini_mcp',
      })
    );
    return res.json();
  }

  if (!sb) return { success: false, error: 'Supabase not configured.' };
  const { data: matchedRows } = await sb
    .from('anki_cards')
    .select('card_id, note_id, deck_name, front_text, tags')
    .in('card_id', cardIds);

  const matches: StagedCardMatchRef[] = (matchedRows || []).map((r) => ({
    cardId: Number(r.card_id),
    noteId: Number(r.note_id),
    deckName: String(r.deck_name || 'Schulich'),
    frontSnippet: stripClozeMarkup(String(r.front_text || '')).slice(0, 180),
    tags: Array.isArray(r.tags) ? r.tags : [],
  }));

  const { data: proposal, error: pErr } = await sb
    .from('anki_staged_proposals')
    .insert({
      proposal_type: 'suspend_cards',
      title: params.title || `Suspend ${cardIds.length} card(s)`,
      source_label: params.sourceLabel || 'Gemini',
      deck_name: matches[0]?.deckName || 'Schulich',
      payload: { cardIds, matches },
      reasoning: params.reasoning || 'Staged card suspension for 1-click approval on /anki.',
      status: 'pending',
    })
    .select('*')
    .single();

  if (pErr) return { success: false, error: pErr.message };

  return {
    success: true,
    stagedInApprovalInbox: true,
    proposalId: proposal.id,
    cardCount: cardIds.length,
    message: `Staged ${cardIds.length} card(s) to suspend in Kevin-OS /anki Approval Inbox.`,
  };
}

/**
 * 21. Add new Cloze/Basic Anki notes (e.g. from NotebookLM) — defaults to 1-Click Approval Inbox
 */
export async function addAnkiNotes(params: {
  deckName?: string;
  title?: string;
  sourceLabel?: string;
  reasoning?: string;
  requireApproval?: boolean;
  cards: Array<{
    deckName?: string;
    modelName?: 'Cloze' | 'Basic';
    front: string;
    back?: string;
    extra?: string;
    tags?: string[];
  }>;
}) {
  const sb = supabaseAdmin || supabase;
  if (!sb) return { success: false, error: 'Supabase not configured.' };
  if (!Array.isArray(params.cards) || params.cards.length === 0) {
    return { success: false, error: 'Provide at least one card to add.' };
  }

  const defaultDeck = (params.deckName || 'Schulich').trim();
  const requireApproval = params.requireApproval !== false;

  const { data: existingCards, error: exErr } = await fetchAllAnkiCards<
    Pick<AnkiCard, 'card_id' | 'front_text' | 'deck_name'>
  >('card_id, front_text, deck_name');

  if (exErr && isMissingAnkiTableError(exErr)) {
    return { success: false, needsMigration: true, error: 'Run Supabase Anki migration first.' };
  }

  const existingList = existingCards;

  const normalizedDrafts: StagedNewCardDraft[] = params.cards
    .filter((c) => c && typeof c.front === 'string' && c.front.trim().length > 2)
    .slice(0, 30)
    .map((c) => {
      const front = c.front.trim();
      const modelName = c.modelName || (/\{\{c\d+::/.test(front) ? 'Cloze' : 'Basic');
      const tags = Array.isArray(c.tags)
        ? c.tags.map((t) => String(t).trim().replace(/\s+/g, '_')).filter(Boolean)
        : ['source::notebooklm'];
      return {
        deckName: (c.deckName || defaultDeck).trim(),
        modelName,
        front,
        back: (c.back || '').trim(),
        extra: (c.extra || '').trim(),
        tags,
        duplicateWarning: findPotentialDuplicateCard(stripClozeMarkup(front), existingList),
      };
    });

  if (normalizedDrafts.length === 0) {
    return { success: false, error: 'No valid card drafts provided.' };
  }

  if (!requireApproval) {
    const added = [];
    for (const draft of normalizedDrafts) {
      const res = await ankiCardsPost(
        makeInternalReq('/api/anki/cards', 'POST', {
          action: 'add_note',
          deckName: draft.deckName,
          modelName: draft.modelName,
          front: draft.front,
          back: draft.back,
          extra: draft.extra,
          tags: draft.tags,
          source: 'gemini_mcp',
        })
      );
      added.push(await res.json());
    }
    return {
      success: true,
      stagedInApprovalInbox: false,
      queuedCount: added.length,
      duplicateWarnings: normalizedDrafts
        .map((d) => d.duplicateWarning)
        .filter(Boolean),
      message: `Queued ${added.length} new Anki card(s) directly to Anki Desktop sync queue.`,
    };
  }

  const { data: proposal, error: pErr } = await sb
    .from('anki_staged_proposals')
    .insert({
      proposal_type: 'new_cards',
      title:
        params.title || `Add ${normalizedDrafts.length} new card(s) to ${defaultDeck}`,
      source_label: params.sourceLabel || 'Gemini / NotebookLM',
      deck_name: defaultDeck,
      payload: { cards: normalizedDrafts },
      reasoning:
        params.reasoning ||
        'Drafted from NotebookLM / lecture notes; staged in Kevin-OS /anki 1-Click Approval Inbox.',
      status: 'pending',
    })
    .select('*')
    .single();

  if (pErr) return { success: false, error: pErr.message };

  return {
    success: true,
    stagedInApprovalInbox: true,
    proposalId: proposal.id,
    cardCount: normalizedDrafts.length,
    duplicateWarnings: normalizedDrafts.map((d) => d.duplicateWarning).filter(Boolean),
    message: `Staged ${normalizedDrafts.length} new card(s) in Kevin-OS /anki Approval Inbox for your 1-click review & sync.`,
  };
}

/**
 * 22. Auto-schedule today's Anki timeblock + Google Task around Kevin's classes/calendar
 */
export async function scheduleAnkiTodayTimeblock(params: {
  date?: string;
  includeNewCards?: boolean;
  allowSplit?: boolean;
  calendar?: CalendarName;
  commit?: boolean;
} = {}) {
  const res = await ankiScheduleTodayPost(
    makeInternalReq('/api/anki/schedule-today', 'POST', {
      date: params.date,
      includeNewCards: Boolean(params.includeNewCards),
      allowSplit: params.allowSplit !== false,
      calendar: params.calendar || 'School',
      commit: Boolean(params.commit),
    })
  );
  return res.json();
}

/**
 * 23. Get Anki leeches / weak topics grouped for remediation
 */
export async function getAnkiLeeches(params: { minLapses?: number } = {}) {
  const minLapses = Math.max(2, params.minLapses || 4);
  const res = await ankiLeechesGet(
    makeInternalReq(`/api/anki/leeches?minLapses=${minLapses}`)
  );
  return res.json();
}

/**
 * 24. Morning Brief (Readiness, Elentra Classes, Anki Due, Taper Mode, AI Coach Note)
 */
export async function getMorningBriefData(params: { refresh?: boolean } = {}) {
  const qs = params.refresh ? '?refresh=true' : '';
  const res = await morningBriefGet(makeInternalReq(`/api/brief/morning${qs}`));
  return res.json();
}

/**
 * 25. Sunday Weekly Executive Review across all Kevin-OS pillars
 */
export async function getWeeklyExecutiveReviewData(params: {
  weekEnd?: string;
  refresh?: boolean;
} = {}) {
  const sp = new URLSearchParams();
  if (params.weekEnd) sp.set('weekEnd', params.weekEnd);
  if (params.refresh) sp.set('refresh', 'true');
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  const res = await weeklyReviewGet(makeInternalReq(`/api/review/weekly${qs}`));
  return res.json();
}

/**
 * 26. Read Med School Portfolio / CaRMS Activity Log
 */
export async function getPortfolioEntries(params: { category?: string; query?: string } = {}) {
  const sp = new URLSearchParams();
  if (params.category) sp.set('category', params.category);
  if (params.query) sp.set('q', params.query);
  const qs = sp.toString() ? `?${sp.toString()}` : '';
  const res = await portfolioGet(makeInternalReq(`/api/portfolio${qs}`));
  return res.json();
}

/**
 * 27. Add a new Med School Portfolio / CaRMS entry
 */
export async function addPortfolioEntry(params: {
  category?: string;
  title: string;
  organization?: string;
  role?: string;
  start_date?: string;
  end_date?: string;
  is_ongoing?: boolean;
  hours?: number;
  verifier_name?: string;
  verifier_contact?: string;
  canmeds_roles?: string[];
  description?: string;
  carms_bullets?: string[];
  tags?: string[];
}) {
  const res = await portfolioPost(makeInternalReq('/api/portfolio', 'POST', params));
  return res.json();
}

/**
 * 28. Unified Email Inbox across Gmail (Cloud), Hotmail/Outlook (Cloud), and @uwo.ca (Thunderbird Bridge)
 */
export async function getEmailInbox(params: {
  account?: string;
  folder?: EmailFolderType | 'all';
  unreadOnly?: boolean;
  limit?: number;
  syncCloud?: boolean;
} = {}) {
  const inbox = await getUnifiedInbox({
    account: params.account,
    folder: params.folder || 'inbox',
    unreadOnly: Boolean(params.unreadOnly),
    limit: params.limit || 25,
    liveCloudSync: Boolean(params.syncCloud),
  });
  return {
    success: true,
    ...inbox,
    messages: inbox.messages.map((m) => ({
      id: m.id,
      provider: m.provider,
      accountEmail: m.account_email,
      folder: m.folder_name,
      subject: m.subject,
      from: m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email,
      date: m.date_iso,
      snippet: m.snippet,
      isRead: m.is_read,
      isStarred: m.is_starred,
      hasAttachments: m.has_attachments,
    })),
  };
}

/**
 * 29. Search Emails across all connected accounts (runs live Gmail/Hotmail search + Thunderbird cache search)
 */
export async function searchEmails(params: {
  query: string;
  account?: string;
  folder?: EmailFolderType | 'all';
  unreadOnly?: boolean;
  limit?: number;
  liveSearch?: boolean;
}) {
  const inbox = await getUnifiedInbox({
    account: params.account,
    folder: params.folder || 'all',
    unreadOnly: Boolean(params.unreadOnly),
    query: params.query,
    limit: params.limit || 20,
    liveCloudSync: params.liveSearch !== false,
  });
  return {
    success: true,
    totalMatches: inbox.messages.length,
    accounts: inbox.accounts.map((a) => ({
      email: a.email_address,
      provider: a.provider,
      label: a.account_label,
      unreadCount: a.unreadCount,
    })),
    messages: inbox.messages.map((m) => ({
      id: m.id,
      provider: m.provider,
      accountEmail: m.account_email,
      folder: m.folder_name,
      subject: m.subject,
      from: m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email,
      date: m.date_iso,
      snippet: m.snippet,
      isRead: m.is_read,
      isStarred: m.is_starred,
    })),
  };
}

/**
 * 30. Read Full Email Body & Thread Context
 */
export async function readEmail(params: { messageId: string }) {
  const { message, threadMessages } = await readUnifiedEmail(params.messageId);
  if (!message) {
    return { success: false, error: `Email "${params.messageId}" not found.` };
  }
  return {
    success: true,
    message,
    threadCount: threadMessages.length,
    threadMessages: threadMessages.map((m) => ({
      id: m.id,
      from: m.from_name ? `${m.from_name} <${m.from_email}>` : m.from_email,
      to: m.to_list,
      date: m.date_iso,
      subject: m.subject,
      bodyText: m.body_text || m.snippet,
    })),
  };
}

/**
 * 31. Create a Draft (new email or reply) across Gmail, Hotmail, or Thunderbird (@uwo.ca)
 */
export async function draftEmail(params: {
  account?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  bodyText: string;
  replyToMessageId?: string;
  replyAll?: boolean;
  rationale?: string;
}) {
  const actionType = params.replyToMessageId ? 'reply_draft' : 'draft';
  return proposeOrExecuteEmailAction({
    accountHint: params.account,
    actionType,
    payload: {
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: params.subject,
      bodyText: params.bodyText,
      replyToMessageId: params.replyToMessageId,
      replyAll: params.replyAll,
    },
    rationale: params.rationale || 'Drafted by Gemini via Kevin-OS MCP',
    source: 'gemini_mcp',
  });
}

/**
 * 32. Triage / Sort / Trash Emails across Gmail, Hotmail, or Thunderbird (@uwo.ca)
 */
export async function triageEmails(params: {
  action: 'archive' | 'move' | 'delete' | 'mark_read' | 'mark_unread' | 'star' | 'unstar';
  messageIds: string[];
  account?: string;
  targetFolder?: string;
  rationale?: string;
}) {
  return proposeOrExecuteEmailAction({
    accountHint: params.account,
    actionType: params.action,
    payload: {
      messageIds: params.messageIds,
      targetFolder: params.targetFolder,
    },
    rationale: params.rationale || `Email triage (${params.action}) requested via Gemini MCP`,
    source: 'gemini_mcp',
  });
}

/**
 * 33. Send Email or Reply across Gmail, Hotmail, or Thunderbird (@uwo.ca)
 * Defaults to Kevin-OS 1-click Approval Inbox (/email) unless auto_send_allowed is enabled on that account.
 */
export async function sendEmail(params: {
  account?: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject?: string;
  bodyText: string;
  replyToMessageId?: string;
  replyAll?: boolean;
  rationale?: string;
}) {
  const actionType = params.replyToMessageId ? 'reply_send' : 'send';
  return proposeOrExecuteEmailAction({
    accountHint: params.account,
    actionType,
    payload: {
      to: params.to,
      cc: params.cc,
      bcc: params.bcc,
      subject: params.subject,
      bodyText: params.bodyText,
      replyToMessageId: params.replyToMessageId,
      replyAll: params.replyAll,
    },
    rationale: params.rationale || 'Send requested via Gemini MCP',
    source: 'gemini_mcp',
  });
}

/**
 * 34. Search Clerkship Knowledge Vault (Slides + OCR + Notes + Panopto Transcripts + DSSG/ISGL + Anki + Q-Bank)
 */
export async function searchClerkshipVault(params: {
  query?: string;
  onlyCompleted?: boolean;
  sourceType?: 'all' | 'slide' | 'transcript' | 'notebook' | 'user_note' | 'assignment' | 'anki_card' | 'question';
  mode?: 'search' | 'approaches';
  limit?: number;
} = {}) {
  const sp = new URLSearchParams();
  if (params.query) sp.set('q', params.query);
  if (params.onlyCompleted) sp.set('onlyCompleted', 'true');
  if (params.sourceType && params.sourceType !== 'all') sp.set('sourceType', params.sourceType);
  if (params.mode) sp.set('mode', params.mode);
  if (params.limit) sp.set('limit', String(Math.min(60, Math.max(1, params.limit))));
  const res = await vaultSearchGet(makeInternalReq(`/api/school/vault/search?${sp.toString()}`));
  return res.json();
}

/**
 * 35. Get Schulich Med School Sessions and Attached Materials (Slides, OCR, Panopto Transcripts)
 */
export async function getSchoolSessionsAndMaterials(params: {
  startDate?: string;
  endDate?: string;
  blockId?: string;
  sessionId?: string;
  includeMaterialText?: boolean;
} = {}) {
  const sb = supabaseAdmin || supabase;
  if (!sb) return { success: false, error: 'Supabase not configured.' };

  if (params.sessionId) {
    const [sessRes, matsRes, nbRes] = await Promise.all([
      sb.from('school_sessions').select('*').eq('id', params.sessionId).maybeSingle(),
      sb
        .from('school_materials')
        .select(
          params.includeMaterialText
            ? '*'
            : 'id, session_id, file_name, file_type, page_count, ocr_status, elentra_url, local_path, created_at'
        )
        .eq('session_id', params.sessionId)
        .order('created_at', { ascending: true }),
      sb
        .from('school_notebooks')
        .select('id, title, is_completed, mcc_approaches, model_used, updated_at')
        .eq('session_id', params.sessionId)
        .maybeSingle(),
    ]);
    return {
      success: true,
      session: sessRes.data || null,
      materials: matsRes.data || [],
      notebook: nbRes.data || null,
    };
  }

  const sp = new URLSearchParams();
  if (params.startDate) sp.set('startDate', params.startDate);
  if (params.endDate) sp.set('endDate', params.endDate);
  if (params.blockId) sp.set('blockId', params.blockId);

  const res = await schoolSessionsGet(makeInternalReq(`/api/school/sessions?${sp.toString()}`));
  const json = await res.json();
  if (!json?.success || json?.needsMigration) return json;

  const sessions = Array.isArray(json.sessions) ? json.sessions : [];
  if (params.includeMaterialText && sessions.length > 0) {
    const ids = sessions.slice(0, 15).map((s: { id: string }) => s.id);
    const { data: mats } = await sb
      .from('school_materials')
      .select('id, session_id, file_name, file_type, page_count, extracted_text, slides_json, transcript_segments')
      .in('session_id', ids);
    return {
      ...json,
      materialsBySession: (mats || []).reduce(
        (acc: Record<string, unknown[]>, m: Record<string, unknown>) => {
          const sid = String(m.session_id || '');
          if (!acc[sid]) acc[sid] = [];
          acc[sid].push(m);
          return acc;
        },
        {}
      ),
    };
  }
  return json;
}

/**
 * 36. Save Frontier-Generated Lecture Notebook directly into Kevin-OS Supabase + Clerkship Vault
 */
export async function saveLectureNotebook(params: {
  sessionId: string;
  blockId?: string | null;
  title?: string;
  aiGeneratedJson?: NotebookStructuredJson;
  userNotesMarkdown?: string;
  slideAnnotations?: Record<string, string>;
  isCompleted?: boolean;
  mccApproaches?: string[];
  modelUsed?: string;
}) {
  const res = await schoolNotebooksPost(
    makeInternalReq('/api/school/notebooks', 'POST', {
      action: 'save',
      session_id: params.sessionId,
      block_id: params.blockId,
      title: params.title,
      ai_generated_json: params.aiGeneratedJson,
      user_notes_markdown: params.userNotesMarkdown,
      slide_annotations: params.slideAnnotations,
      is_completed: params.isCompleted,
      mcc_approaches: params.mccApproaches,
      model_used: params.modelUsed || 'antigravity-frontier',
    })
  );
  return res.json();
}

/**
 * 37. Save Frontier-Generated DSSG / ISGL / Clinical Skills Assignment Draft + Source Links
 */
export async function saveAssignmentDraft(params: {
  id?: string;
  sessionId?: string | null;
  blockId?: string | null;
  title: string;
  assignmentType?: SchoolAssignment['assignment_type'];
  dueDate?: string | null;
  promptText?: string;
  draftMarkdown: string;
  userEditedMarkdown?: string;
  citations?: AssignmentCitation[];
  status?: SchoolAssignment['status'];
  modelUsed?: string;
}) {
  const res = await schoolAssignmentsPost(
    makeInternalReq('/api/school/assignments', 'POST', {
      action: 'save',
      id: params.id,
      session_id: params.sessionId,
      block_id: params.blockId,
      title: params.title,
      assignment_type: params.assignmentType || 'dssg',
      due_date: params.dueDate,
      prompt_text: params.promptText,
      draft_markdown: params.draftMarkdown,
      user_edited_markdown: params.userEditedMarkdown ?? params.draftMarkdown,
      citations: params.citations,
      status: params.status || 'drafted',
      model_used: params.modelUsed || 'antigravity-frontier',
    })
  );
  return res.json();
}

/**
 * 38. Get Q-Bank Weak Spots (lowest accuracy topics) & Faculty Answer-Key Errata
 */
export async function getWeakSpotsAndErrata(params: {
  topic?: string;
  source?: string;
} = {}) {
  const sp = new URLSearchParams();
  if (params.topic) sp.set('topic', params.topic);
  if (params.source) sp.set('source', params.source);
  const res = await schoolQuestionsGet(makeInternalReq(`/api/school/questions?${sp.toString()}`));
  const json = await res.json();
  if (!json?.success) return json;
  return {
    success: true,
    needsMigration: Boolean(json.needsMigration),
    totalQuestions: Array.isArray(json.questions) ? json.questions.length : 0,
    weakSpots: json.weakSpots || [],
    errataQuestions: json.errataQuestions || [],
  };
}

/**
 * 39. Stage an In-House Schulich Anki Deck Audit into Kevin-OS 1-Click Approval Inbox (NEVER auto-mutates!)
 */
export async function stageAnkiDeckAudit(params: {
  title: string;
  deckName: string;
  sourceLabel?: string;
  sessionTitle?: string;
  reasoning?: string;
  edits?: StagedCardEditDiff[];
  outdated?: StagedOutdatedCardRef[];
  newCards?: StagedNewCardDraft[];
}) {
  const sb = supabaseAdmin || supabase;
  if (!sb) return { success: false, error: 'Supabase not configured.' };

  const edits = Array.isArray(params.edits) ? params.edits : [];
  const outdated = Array.isArray(params.outdated) ? params.outdated : [];
  const cards = Array.isArray(params.newCards) ? params.newCards : [];

  if (edits.length === 0 && outdated.length === 0 && cards.length === 0) {
    return { success: false, error: 'Provide at least one edit, outdated card, or new card to stage.' };
  }

  const { data: proposal, error } = await sb
    .from('anki_staged_proposals')
    .insert({
      proposal_type: 'deck_audit',
      title: params.title,
      source_label: params.sourceLabel || 'Antigravity Frontier Deck Audit',
      deck_name: params.deckName,
      payload: {
        edits,
        outdated,
        cards,
        sessionTitle: params.sessionTitle || params.title,
      },
      reasoning:
        params.reasoning ||
        `Staged ${edits.length} slide-synced edit(s), ${outdated.length} outdated/not-tested card(s) with Suspend/Delete choices, and ${cards.length} gap card(s) in Kevin-OS /school?tab=anki Approval Inbox.`,
      status: 'pending',
    })
    .select('*')
    .single();

  if (error) return { success: false, error: error.message };

  return {
    success: true,
    stagedInApprovalInbox: true,
    proposalId: proposal.id,
    counts: { edits: edits.length, outdated: outdated.length, newCards: cards.length },
    message: `Staged deck audit "${params.title}" in /school?tab=anki Approval Inbox (requires Kevin's 1-click approval before Anki changes).`,
  };
}

/**
 * 40. Write Pre-Written Notes or DSSG/ISGL Prep straight into Kevin's Cumulative Semester Google Doc (Block -> Week Subtab)
 */
export async function writeSessionToSemesterGdoc(params: {
  sessionId: string;
  customMarkdown?: string;
  runAnkiAudit?: boolean;
  deckFilter?: string;
}) {
  const res = await schoolGdocPost(
    makeInternalReq('/api/school/gdoc', 'POST', {
      action: 'write_session_notes',
      sessionId: params.sessionId,
      customMarkdown: params.customMarkdown,
      runAnkiAudit: params.runAnkiAudit !== false,
      deckFilter: params.deckFilter,
    })
  );
  return res.json();
}

/**
 * 41. Sync Kevin's Master Semester Google Doc edits & RED ("Discussed in Class") highlights back into Clerkship Vault
 */
export async function syncSemesterGdocToVault(params: {
  semesterKey?: 'winter-2027' | 'fall-2026' | 'all';
  blockShortCode?: string;
} = {}) {
  const res = await schoolGdocPost(
    makeInternalReq('/api/school/gdoc', 'POST', {
      action: 'sync_from_gdoc',
      semesterKey: params.semesterKey || 'all',
      ...(params.blockShortCode ? { blockShortCode: params.blockShortCode } : {}),
    })
  );
  return res.json();
}
