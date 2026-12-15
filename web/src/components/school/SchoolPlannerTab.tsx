'use client';

import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  GraduationCap,
  BookOpen,
  Calendar,
  CheckCircle2,
  Clock,
  RefreshCw,
  Search,
  Check,
  ChevronDown,
  ChevronUp,
  SlidersHorizontal,
  Undo2,
  CalendarDays,
  Sparkles,
  Database,
  ListTodo,
  CalendarCheck,
  CalendarClock,
  Bot,
  X,
  Zap,
  Brain,
  PlayCircle,
} from 'lucide-react';
import { SchoolEvent, SchoolCategory } from '@/types/school';
import { CalendarName } from '@/types/task';
import { StagedCardMatchRef } from '@/types/anki';
import { supabase } from '@/lib/supabase';
import {
  getTodayDateStr,
  addDaysToDateStr,
  getCalendarDateString,
  cleanTaskTitle,
  titlesMatch,
  extractModuleBracketMins,
  computeRecommendedModuleDuration,
} from '@/lib/date-utils';
import RescheduleModal from '@/components/tasks/RescheduleModal';
import GoogleTasksReconnectBanner from '@/components/tasks/GoogleTasksReconnectBanner';

function formatScheduledDate(dateStr?: string): string {
  if (!dateStr) return '';
  try {
    const today = getTodayDateStr();
    const tomorrow = addDaysToDateStr(today, 1);

    if (dateStr === today) {
      const d = new Date(dateStr + 'T12:00:00');
      return `Today (${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })})`;
    }
    if (dateStr === tomorrow) {
      const d = new Date(dateStr + 'T12:00:00');
      return `Tomorrow (${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' })})`;
    }

    const d = new Date(dateStr + 'T12:00:00');
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'America/New_York' });
  } catch {
    return dateStr;
  }
}

const CALENDAR_NAMES: CalendarName[] = ['School', 'Kevin Nguyen', 'Family', 'Volunteering'];

function getModuleRawDuration(event?: SchoolEvent | null): number {
  if (!event) return 45;
  const bracket = extractModuleBracketMins(event.summary);
  if (bracket !== null) return bracket;
  return event.duration && event.duration > 0 ? event.duration : 45;
}

function getRecommendedBlockDuration(event?: SchoolEvent | null): number {
  if (!event) return 60;
  if (event.category === 'module') {
    return computeRecommendedModuleDuration(getModuleRawDuration(event));
  }
  return event.duration || 60;
}

interface AiModuleRecommendation {
  uid: string;
  title: string;
  rawSummary: string;
  date: string;
  startTime: string;
  endTime: string;
  rawDurationMins: number;
  durationMins: number;
  calendar: CalendarName;
  reasoning: string;
}

interface DbSchoolRow {
  uid: string;
  title: string;
  category?: string;
  is_completed?: boolean;
  is_scheduled?: boolean;
  scheduled_date?: string;
  scheduled_time?: string;
  duration_mins?: number;
  target_calendar?: string;
  created_at?: string;
}

export interface SchoolPlannerTabProps {
  onOpenWeeklyWizard?: () => void;
  onOpenNotebookForTitle?: (title: string, elentraUid?: string) => void;
}

export default function SchoolPlannerTab({
  onOpenWeeklyWizard,
  onOpenNotebookForTitle,
}: SchoolPlannerTabProps) {
  const [events, setEvents] = useState<SchoolEvent[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingTasks, setSyncingTasks] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<number>(0);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [supabaseConnected, setSupabaseConnected] = useState(false);
  const [schedulingId, setSchedulingId] = useState<string | null>(null);
  const [tasksAuthError, setTasksAuthError] = useState(false);

  // Local & Supabase state tracking
  const [overrides, setOverrides] = useState<Record<string, SchoolCategory>>({});
  const [completions, setCompletions] = useState<Record<string, boolean>>({});
  const [scheduledItems, setScheduledItems] = useState<
    Record<string, { date: string; time: string; duration: number; calendar: string; isTaskOnly?: boolean }>
  >({});
  const [dbSchoolItems, setDbSchoolItems] = useState<DbSchoolRow[]>([]);

  // Schedule form state per card
  const [formState, setFormState] = useState<
    Record<string, { date: string; time: string; duration: number; calendar: string }>
  >({});
  const [reschedulingSchoolItem, setReschedulingSchoolItem] = useState<SchoolEvent | null>(null);

  // AI Recommended Module Scheduler state (batch + per-card)
  const [aiStartDate, setAiStartDate] = useState<string>(() => getTodayDateStr());
  const [aiEndDate, setAiEndDate] = useState<string>(() => addDaysToDateStr(getTodayDateStr(), 6));
  const [aiMaxPerDay, setAiMaxPerDay] = useState<number>(3);
  const [aiIncludeOverdue, setAiIncludeOverdue] = useState<boolean>(true);
  const [loadingAiRecs, setLoadingAiRecs] = useState<boolean>(false);
  const [aiRecommendations, setAiRecommendations] = useState<AiModuleRecommendation[]>([]);
  const [aiRecommendMsg, setAiRecommendMsg] = useState<string | null>(null);
  const [aiRecommendError, setAiRecommendError] = useState<string | null>(null);
  const [committingRecUid, setCommittingRecUid] = useState<string | null>(null);
  const [committingAllAi, setCommittingAllAi] = useState<boolean>(false);
  const [recommendingUid, setRecommendingUid] = useState<string | null>(null);
  const [autoAddingUid, setAutoAddingUid] = useState<string | null>(null);
  const [cardAiHints, setCardAiHints] = useState<
    Record<
      string,
      {
        date: string;
        startTime: string;
        endTime: string;
        rawDurationMins: number;
        durationMins: number;
        reasoning: string;
      }
    >
  >({});

  // School Sync -> Anki Suspended-Card Unsuspend Pipeline Modal
  const [ankiMatchModal, setAnkiMatchModal] = useState<{
    open: boolean;
    moduleTitle: string;
    loading: boolean;
    matches: StagedCardMatchRef[];
    selectedIds: number[];
    unsuspending: boolean;
    feedback: string | null;
  }>({
    open: false,
    moduleTitle: '',
    loading: false,
    matches: [],
    selectedIds: [],
    unsuspending: false,
    feedback: null,
  });

  const openAnkiMatchForModule = async (
    moduleTitle: string,
    description = '',
    onlyOpenIfMatches = false
  ) => {
    if (!onlyOpenIfMatches) {
      setAnkiMatchModal({
        open: true,
        moduleTitle,
        loading: true,
        matches: [],
        selectedIds: [],
        unsuspending: false,
        feedback: null,
      });
    }
    try {
      const res = await fetch('/api/anki/match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'match_suspended',
          sourceTitle: moduleTitle,
          sourceText: description,
          maxMatches: 25,
        }),
      });
      const data = await res.json();
      const matches: StagedCardMatchRef[] =
        data.success && Array.isArray(data.matches) ? data.matches : [];
      if (onlyOpenIfMatches && matches.length === 0) return;

      const preselected = matches
        .filter((m) => (m.matchScore || 0) >= 40)
        .map((m) => m.cardId);

      setAnkiMatchModal({
        open: true,
        moduleTitle,
        loading: false,
        matches,
        selectedIds: preselected.length > 0 ? preselected : matches.slice(0, 5).map((m) => m.cardId),
        unsuspending: false,
        feedback:
          matches.length === 0
            ? data.needsMigration
              ? 'Run the Anki Supabase migration & Windows Bridge first to unlock automatic suspended-card matching.'
              : 'No matching suspended Anki cards found for this module.'
            : null,
      });
    } catch {
      if (!onlyOpenIfMatches) {
        setAnkiMatchModal((prev) => ({
          ...prev,
          loading: false,
          feedback: 'Could not query Anki card mirror right now.',
        }));
      }
    }
  };

  const handleUnsuspendMatchedAnkiCards = async () => {
    if (ankiMatchModal.selectedIds.length === 0) return;
    setAnkiMatchModal((prev) => ({ ...prev, unsuspending: true, feedback: null }));
    try {
      const res = await fetch('/api/anki/cards', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'unsuspend',
          cardIds: ankiMatchModal.selectedIds,
          source: 'school_sync',
        }),
      });
      const data = await res.json();
      if (data.success) {
        const count = ankiMatchModal.selectedIds.length;
        setAnkiMatchModal((prev) => ({
          ...prev,
          unsuspending: false,
          matches: prev.matches.filter((m) => !prev.selectedIds.includes(m.cardId)),
          selectedIds: [],
          feedback: `Unsuspended ${count} matching Anki card${count === 1 ? '' : 's'}! Queued for Anki Desktop & AnkiWeb sync.`,
        }));
      }
    } catch {
      setAnkiMatchModal((prev) => ({
        ...prev,
        unsuspending: false,
        feedback: 'Failed to queue Anki unsuspend action.',
      }));
    }
  };

  const handleSchoolRescheduleSuccess = (rescheduled: {
    newDate: string;
    newTime: string;
    durationMins: number;
    deleted?: boolean;
  }) => {
    if (!reschedulingSchoolItem) return;
    const uid = reschedulingSchoolItem.uid;
    if (rescheduled.deleted) {
      const updated = { ...scheduledItems };
      delete updated[uid];
      setScheduledItems(updated);
      localStorage.setItem('kevin_school_scheduled', JSON.stringify(updated));
      setReschedulingSchoolItem(null);
      return;
    }
    const updated = {
      ...scheduledItems,
      [uid]: {
        date: rescheduled.newDate,
        time: rescheduled.newTime,
        duration: rescheduled.durationMins,
        calendar: reschedulingSchoolItem.scheduledCalendar || 'School',
        isTaskOnly: rescheduled.durationMins > 0 ? false : reschedulingSchoolItem.scheduledIsTaskOnly,
      },
    };
    setScheduledItems(updated);
    localStorage.setItem('kevin_school_scheduled', JSON.stringify(updated));
    setReschedulingSchoolItem(null);
  };

  const mutationSeqRef = useRef(0);

  // Load from Supabase (with fallback to localStorage)
  const loadStoredData = useCallback(async () => {
    const todayStr = getTodayDateStr();
    try {
      const storedOverrides = localStorage.getItem('kevin_school_overrides');
      if (storedOverrides) setOverrides(JSON.parse(storedOverrides));

      const storedCompletions = localStorage.getItem('kevin_school_completions');
      const parsedCompletions: Record<string, boolean> = storedCompletions ? JSON.parse(storedCompletions) : {};
      if (storedCompletions) setCompletions(parsedCompletions);

      const storedScheduled = localStorage.getItem('kevin_school_scheduled');
      if (storedScheduled) {
        const parsedSched = JSON.parse(storedScheduled) as Record<
          string,
          { date: string; time: string; duration: number; calendar: string; isTaskOnly?: boolean }
        >;
        for (const [uid, info] of Object.entries(parsedSched)) {
          if (!parsedCompletions[uid] && info.date && info.date < todayStr) {
            parsedSched[uid] = { ...info, date: todayStr };
          }
        }
        setScheduledItems(parsedSched);
      }
    } catch {
      // ignore
    }

    if (supabase) {
      try {
        const { data, error: supaErr } = await supabase.from('school_items').select('*');
        if (!supaErr && data) {
          const validData = (data as DbSchoolRow[]).filter(
            (r) => r.uid && !String(r.uid).startsWith('__system_')
          );
          setSupabaseConnected(true);
          setDbSchoolItems(validData);
          const newOverrides: Record<string, SchoolCategory> = {};
          const newCompletions: Record<string, boolean> = {};
          const newScheduled: Record<string, { date: string; time: string; duration: number; calendar: string; isTaskOnly?: boolean }> = {};
          const rolloverUids: string[] = [];

          for (const row of validData) {
            if (row.category) newOverrides[row.uid] = row.category as SchoolCategory;
            if (typeof row.is_completed === 'boolean') newCompletions[row.uid] = row.is_completed;
            if (row.is_scheduled && row.scheduled_date) {
              const effectiveDate =
                !row.is_completed && row.scheduled_date < todayStr ? todayStr : row.scheduled_date;
              if (effectiveDate !== row.scheduled_date) {
                rolloverUids.push(row.uid);
              }
              newScheduled[row.uid] = {
                date: effectiveDate,
                time: row.scheduled_time || '10:00 AM',
                duration: row.duration_mins || 0,
                calendar: row.target_calendar || 'School',
                isTaskOnly: !row.duration_mins || row.duration_mins === 0,
              };
            }
          }

          if (rolloverUids.length > 0) {
            supabase
              .from('school_items')
              .update({ scheduled_date: todayStr, updated_at: new Date().toISOString() })
              .in('uid', rolloverUids)
              .then();
          }

          setOverrides((prev) => ({ ...prev, ...newOverrides }));
          setCompletions((prev) => {
            const merged = { ...prev, ...newCompletions };
            try {
              localStorage.setItem('kevin_school_completions', JSON.stringify(merged));
            } catch {}
            return merged;
          });
          setScheduledItems((prev) => {
            const merged = { ...prev, ...newScheduled };
            try {
              localStorage.setItem('kevin_school_scheduled', JSON.stringify(merged));
            } catch {}
            return merged;
          });
        }
      } catch {
        // Table might not exist yet
      }
    }
  }, []);

  // Check Google Tasks completion status and sync with local/Supabase
  const syncGoogleTasks = useCallback(async (currentEvents: SchoolEvent[]) => {
    setSyncingTasks(true);
    const syncSeq = mutationSeqRef.current;
    try {
      const res = await fetch('/api/tasks/sync');
      const data = await res.json();
      setTasksAuthError(Boolean(data.tasksAuthError || data.results?.tasksAuthError));
      if (mutationSeqRef.current !== syncSeq) return;
      const completedList: string[] = data.completedTitles || data.results?.completedTitles || [];

      if (completedList.length > 0) {
        const cleanedCompleted = completedList.map(cleanTaskTitle).filter(Boolean);
        const newCompletions: Record<string, boolean> = {};
        const nowIso = new Date().toISOString();
        const rowsToUpsert: Array<{
          uid: string;
          title: string;
          category: string;
          is_completed: boolean;
          updated_at: string;
        }> = [];

        for (const ev of currentEvents) {
          const cleanSummary = cleanTaskTitle(ev.summary);
          const isMatch =
            completedList.includes(ev.summary) ||
            cleanedCompleted.some((t) => titlesMatch(t, cleanSummary));

          if (isMatch) {
            newCompletions[ev.uid] = true;
            rowsToUpsert.push({
              uid: ev.uid,
              title: ev.summary,
              category: ev.category || 'module',
              is_completed: true,
              updated_at: nowIso,
            });
          }
        }

        if (rowsToUpsert.length > 0 && supabase) {
          await supabase.from('school_items').upsert(rowsToUpsert);
        }

        if (Object.keys(newCompletions).length > 0) {
          setCompletions((prev) => {
            const merged = { ...prev, ...newCompletions };
            localStorage.setItem('kevin_school_completions', JSON.stringify(merged));
            return merged;
          });
        }
      }

      // Also discover and sync scheduled items from tasks table in Supabase
      if (supabase) {
        const todayStr = getTodayDateStr();
        const { data: dbTasks } = await supabase
          .from('tasks')
          .select('title, due_date, due_time, duration_mins, calendar_name, is_scheduled, is_completed, type')
          .or('is_scheduled.eq.true,type.eq.Task');

        if (dbTasks && dbTasks.length > 0) {
          const cleanedDbTasks = dbTasks
            .filter((t) => Boolean(t.title && t.due_date))
            .map((t) => ({ ...t, clean: cleanTaskTitle(t.title) }));

          const newSchedFromDb: Record<
            string,
            { date: string; time: string; duration: number; calendar: string; isTaskOnly?: boolean }
          > = {};
          const nowIso = new Date().toISOString();
          const updatePromises: PromiseLike<unknown>[] = [];

          for (const ev of currentEvents) {
            const cleanSummary = cleanTaskTitle(ev.summary);
            const matched = cleanedDbTasks.find((t) => titlesMatch(t.clean, cleanSummary));

            if (matched && matched.due_date) {
              const effectiveDate =
                !matched.is_completed && matched.due_date < todayStr ? todayStr : matched.due_date;

              newSchedFromDb[ev.uid] = {
                date: effectiveDate,
                time: matched.due_time || '10:00 AM',
                duration: matched.duration_mins || 60,
                calendar: matched.calendar_name || 'School',
                isTaskOnly: matched.type === 'Task' && !matched.is_scheduled,
              };

              updatePromises.push(
                supabase
                  .from('school_items')
                  .update({
                    is_scheduled: true,
                    scheduled_date: effectiveDate,
                    scheduled_time: matched.due_time || '10:00 AM',
                    duration_mins: matched.duration_mins || 60,
                    target_calendar: matched.calendar_name || 'School',
                    updated_at: nowIso,
                  })
                  .eq('uid', ev.uid)
              );
            }
          }

          if (updatePromises.length > 0) {
            await Promise.all(updatePromises).catch(() => {});
          }

          if (Object.keys(newSchedFromDb).length > 0) {
            setScheduledItems((prev) => {
              const merged = { ...prev, ...newSchedFromDb };
              try {
                localStorage.setItem('kevin_school_scheduled', JSON.stringify(merged));
              } catch {}
              return merged;
            });
          }
        }
      }

      if (mutationSeqRef.current === syncSeq) {
        await loadStoredData();
      }
    } catch (err) {
      console.error('Two-way task sync error:', err);
    } finally {
      setSyncingTasks(false);
    }
  }, [loadStoredData]);

  // Fetch school feed
  const fetchCalendar = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/school/fetch');
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to fetch');
      const fetched = data.events || [];
      setEvents(fetched);
      syncGoogleTasks(fetched);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCalendar();
    loadStoredData();

    // Re-sync when switching back to the School Sync tab after moving events in Google Calendar
    let lastSyncMs = Date.now();
    const onVisibilityOrFocus = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastSyncMs > 5_000) {
        lastSyncMs = Date.now();
        const syncSeq = mutationSeqRef.current;
        fetch('/api/tasks/sync')
          .then(() => {
            if (mutationSeqRef.current === syncSeq) {
              loadStoredData();
            }
          })
          .catch(() => {});
      }
    };
    window.addEventListener('focus', onVisibilityOrFocus);
    document.addEventListener('visibilitychange', onVisibilityOrFocus);
    return () => {
      window.removeEventListener('focus', onVisibilityOrFocus);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
    };
  }, [loadStoredData]);

  // Persist handlers (Updates LocalStorage + Supabase in parallel)
  const handleOverrideCategory = async (uid: string, newCat: SchoolCategory) => {
    const updated = { ...overrides, [uid]: newCat };
    setOverrides(updated);
    localStorage.setItem('kevin_school_overrides', JSON.stringify(updated));

    if (supabase) {
      const ev = events.find((e) => e.uid === uid);
      await supabase.from('school_items').upsert({
        uid,
        title: ev?.summary || 'Untitled',
        category: newCat,
        updated_at: new Date().toISOString(),
      });
    }
  };

  const handleToggleComplete = async (uid: string, completed: boolean) => {
    mutationSeqRef.current += 1;
    const updated = { ...completions, [uid]: completed };
    setCompletions(updated);
    localStorage.setItem('kevin_school_completions', JSON.stringify(updated));

    const ev = events.find((e) => e.uid === uid);
    const title = ev?.summary || 'Untitled';

    // 1. Sync directly to Google Tasks, Google Calendar, and Supabase via complete API
    if (title && title !== 'Untitled') {
      try {
        await fetch('/api/tasks/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title,
            calendar_name: 'School',
            completed,
          }),
        });
      } catch (err) {
        console.error('Failed to sync school module completion to Google Tasks:', err);
      }
    }

    // 2. Ensure the school_items row itself exists (for never-before-scheduled iCal items) and has latest timestamp
    if (supabase) {
      await supabase.from('school_items').upsert({
        uid,
        title,
        category: overrides[uid] || ev?.category || 'module',
        is_completed: completed,
        updated_at: new Date().toISOString(),
      });
    }

    // 3. School Sync -> Anki Pipeline: when completing an online module, find matching suspended Anki cards to unsuspend
    const effectiveCat = overrides[uid] || ev?.category || 'module';
    if (completed && effectiveCat === 'module' && title && title !== 'Untitled') {
      openAnkiMatchForModule(title, ev?.description || '', true);
    }
  };

  // Schedule handler: supports both calendar timeblocking and task-only creation
  const handleScheduleItem = async (
    uid: string,
    opts?: { skipCalendar?: boolean; isAssignmentDue?: boolean }
  ) => {
    const defaultEvent = events.find((e) => e.uid === uid);
    const eventDateObj = defaultEvent ? new Date(defaultEvent.dateObj) : new Date();
    const isTaskOnly = Boolean(opts?.skipCalendar || opts?.isAssignmentDue);

    const defaultTimeStr = defaultEvent?.isAllDay
      ? '11:59 PM'
      : eventDateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

    const effectiveCategory = (defaultEvent && (overrides[uid] || defaultEvent.category)) || 'module';
    const defaultDuration = isTaskOnly
      ? 0
      : getRecommendedBlockDuration(defaultEvent ? { ...defaultEvent, category: effectiveCategory } : null);

    const existing = formState[uid] || {
      date: getCalendarDateString(eventDateObj),
      time: isTaskOnly ? defaultTimeStr : '10:00 AM',
      duration: defaultDuration,
      calendar: 'School',
    };

    setSchedulingId(uid);
    mutationSeqRef.current += 1;

    try {
      // 1. Call backend route
      const scheduleRes = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: defaultEvent?.summary || 'Untitled',
          description: defaultEvent?.description || '',
          date: existing.date,
          time: existing.time,
          duration: existing.duration,
          calendar: existing.calendar,
          skipCalendar: isTaskOnly,
          category: effectiveCategory,
          isOnlineModule: effectiveCategory === 'module',
        }),
      });

      const schedData = await scheduleRes.json();
      if (!scheduleRes.ok) {
        console.error('Google schedule error:', schedData.error);
      }
      if (schedData.taskError) {
        console.warn('Google Tasks creation warning:', schedData.taskError);
        setTasksAuthError(true);
      }

      // 2. Update local state
      setScheduledItems((prev) => {
        const updated = { ...prev, [uid]: { ...existing, isTaskOnly } };
        try {
          localStorage.setItem('kevin_school_scheduled', JSON.stringify(updated));
        } catch {}
        return updated;
      });
      setAiRecommendations((prev) => prev.filter((r) => r.uid !== uid));
      setExpandedId(null);

      // 3. Upsert to Supabase
      if (supabase) {
        await supabase.from('school_items').upsert({
          uid,
          title: defaultEvent?.summary || 'Untitled',
          category: effectiveCategory,
          is_scheduled: true,
          scheduled_date: existing.date,
          scheduled_time: existing.time,
          duration_mins: existing.duration,
          target_calendar: existing.calendar,
          updated_at: new Date().toISOString(),
        });
      }
    } catch (err) {
      console.error('Failed to schedule:', err);
    } finally {
      setSchedulingId(null);
    }
  };

  // Batch AI Recommended Module Scheduler: scans Google Calendar + Schulich classes for open non-overlapping slots
  const handleGenerateBatchRecommendations = async () => {
    setLoadingAiRecs(true);
    setAiRecommendError(null);
    setAiRecommendMsg(null);
    try {
      const res = await fetch('/api/school/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'batch',
          startDate: aiStartDate,
          endDate: aiEndDate,
          includeOverdueModules: aiIncludeOverdue,
          maxModulesPerDay: aiMaxPerDay,
          commit: false,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        setAiRecommendError(data.error || 'Could not generate AI schedule recommendations.');
        return;
      }

      const slots: AiModuleRecommendation[] = Array.isArray(data.plannedSlots)
        ? data.plannedSlots.map(
            (s: {
              uid: string;
              title: string;
              rawSummary?: string;
              date: string;
              startTime: string;
              endTime?: string;
              rawDurationMins?: number;
              durationMins: number;
              reasoning?: string;
            }) => ({
              uid: s.uid,
              title: s.title,
              rawSummary: s.rawSummary || s.title,
              date: s.date,
              startTime: s.startTime,
              endTime: s.endTime || '',
              rawDurationMins: s.rawDurationMins || 45,
              durationMins: s.durationMins,
              calendar: 'School' as CalendarName,
              reasoning: s.reasoning || 'Recommended open slot avoiding classes and existing events.',
            })
          )
        : [];

      setAiRecommendations(slots);
      if (slots.length === 0) {
        setAiRecommendMsg(
          data.message || 'All incomplete online modules in this range are already scheduled.'
        );
      } else {
        const skippedNote =
          data.skippedCount && data.skippedCount > 0
            ? ` (${data.skippedCount} skipped due to full days)`
            : '';
        setAiRecommendMsg(
          `Found ${slots.length} non-overlapping timeblock${slots.length === 1 ? '' : 's'} using your +20m rounded-up-to-30m rule${skippedNote}. Review or click Add All below.`
        );
      }
    } catch (err) {
      setAiRecommendError(
        err instanceof Error ? err.message : 'Network error generating AI recommendations.'
      );
    } finally {
      setLoadingAiRecs(false);
    }
  };

  // Commit a single recommendation from the AI batch list to Google Calendar + Google Tasks + Supabase
  const commitRecommendationRow = async (rec: AiModuleRecommendation): Promise<boolean> => {
    mutationSeqRef.current += 1;
    const recCategory = overrides[rec.uid] || 'module';
    const scheduleRes = await fetch('/api/schedule', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: rec.rawSummary || rec.title,
        description: `AI Recommended Module Timeblock (${rec.rawDurationMins}m module -> ${rec.durationMins}m block). ${rec.reasoning}`,
        date: rec.date,
        time: rec.startTime,
        duration: rec.durationMins,
        calendar: rec.calendar,
        skipCalendar: false,
        category: recCategory,
        isOnlineModule: recCategory === 'module',
      }),
    });
    const schedData = await scheduleRes.json();
    if (!scheduleRes.ok || !schedData.success) {
      throw new Error(schedData.error || `Failed to schedule ${rec.title}`);
    }
    if (schedData.taskError) {
      setTasksAuthError(true);
    }

    setScheduledItems((prev) => {
      const updated = {
        ...prev,
        [rec.uid]: {
          date: rec.date,
          time: rec.startTime,
          duration: rec.durationMins,
          calendar: rec.calendar,
          isTaskOnly: false,
        },
      };
      try {
        localStorage.setItem('kevin_school_scheduled', JSON.stringify(updated));
      } catch {}
      return updated;
    });

    if (supabase) {
      await supabase.from('school_items').upsert({
        uid: rec.uid,
        title: rec.rawSummary || rec.title,
        category: overrides[rec.uid] || 'module',
        is_completed: false,
        is_scheduled: true,
        scheduled_date: rec.date,
        scheduled_time: rec.startTime,
        duration_mins: rec.durationMins,
        target_calendar: rec.calendar,
        updated_at: new Date().toISOString(),
      });
    }

    setAiRecommendations((prev) => prev.filter((item) => item.uid !== rec.uid));
    return true;
  };

  const handleCommitSingleRecommendation = async (rec: AiModuleRecommendation) => {
    setCommittingRecUid(rec.uid);
    setAiRecommendError(null);
    try {
      await commitRecommendationRow(rec);
      setAiRecommendMsg(
        `Added "${rec.title}" (${rec.durationMins}m) on ${formatScheduledDate(rec.date)} at ${rec.startTime} to Google Calendar & Google Tasks.`
      );
    } catch (err) {
      setAiRecommendError(
        err instanceof Error ? err.message : 'Failed to add recommended module.'
      );
    } finally {
      setCommittingRecUid(null);
    }
  };

  const handleCommitAllRecommendations = async () => {
    if (aiRecommendations.length === 0) return;
    setCommittingAllAi(true);
    setAiRecommendError(null);
    const snapshot = [...aiRecommendations];
    let addedCount = 0;
    const failedTitles: string[] = [];

    try {
      for (const rec of snapshot) {
        setCommittingRecUid(rec.uid);
        try {
          await commitRecommendationRow(rec);
          addedCount += 1;
        } catch {
          failedTitles.push(rec.title);
        }
      }
      if (addedCount > 0) {
        setAiRecommendMsg(
          `Scheduled ${addedCount} online module${addedCount === 1 ? '' : 's'} onto Google Calendar & Google Tasks!`
        );
      }
      if (failedTitles.length > 0) {
        setAiRecommendError(`Could not schedule: ${failedTitles.join(', ')}`);
      }
    } finally {
      setCommittingRecUid(null);
      setCommittingAllAi(false);
    }
  };

  // Per-card AI recommendation (preview or 1-click auto-add to Google Calendar & Google Tasks)
  const handleRecommendSingleModule = async (event: SchoolEvent, autoCommit = false) => {
    if (autoCommit) {
      setAutoAddingUid(event.uid);
    } else {
      setRecommendingUid(event.uid);
    }
    setAiRecommendError(null);

    try {
      const eventDateStr = getCalendarDateString(new Date(event.dateObj));
      const todayStr = getTodayDateStr();
      const preferredDate = eventDateStr >= todayStr ? eventDateStr : todayStr;
      const existingCalendar = (formState[event.uid]?.calendar || 'School') as CalendarName;

      const res = await fetch('/api/school/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'single',
          uid: event.uid,
          title: event.summary,
          rawSummary: event.summary,
          description: event.description,
          rawDurationMins: getModuleRawDuration(event),
          preferredDate,
          searchDays: 7,
          calendar: existingCalendar,
          autoCommit,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        setAiRecommendError(data.error || 'Could not find an AI recommended slot.');
        return;
      }
      if (data.taskError) {
        setTasksAuthError(true);
      }

      if (autoCommit && data.committed) {
        mutationSeqRef.current += 1;
        setScheduledItems((prev) => {
          const updated = {
            ...prev,
            [event.uid]: {
              date: data.date,
              time: data.startTime,
              duration: data.durationMins,
              calendar: data.calendar || existingCalendar,
              isTaskOnly: false,
            },
          };
          try {
            localStorage.setItem('kevin_school_scheduled', JSON.stringify(updated));
          } catch {}
          return updated;
        });
        setAiRecommendations((prev) => prev.filter((r) => r.uid !== event.uid));
        setExpandedId(null);
        setAiRecommendMsg(
          `AI Auto-Scheduled "${data.title}" (${data.rawDurationMins}m → ${data.durationMins}m) on ${formatScheduledDate(data.date)} at ${data.startTime} to Google Calendar & Google Tasks.`
        );
      } else {
        setFormState((prev) => ({
          ...prev,
          [event.uid]: {
            date: data.date,
            time: data.startTime,
            duration: data.durationMins,
            calendar: data.calendar || existingCalendar,
          },
        }));
        setCardAiHints((prev) => ({
          ...prev,
          [event.uid]: {
            date: data.date,
            startTime: data.startTime,
            endTime: data.endTime || '',
            rawDurationMins: data.rawDurationMins,
            durationMins: data.durationMins,
            reasoning: data.reasoning || 'Open slot selected avoiding classes & existing events.',
          },
        }));
        setExpandedId(event.uid);
      }
    } catch (err) {
      setAiRecommendError(
        err instanceof Error ? err.message : 'Failed to request AI slot recommendation.'
      );
    } finally {
      setRecommendingUid(null);
      setAutoAddingUid(null);
    }
  };

  // Processed and categorized events
  const categorized = useMemo(() => {
    const now = new Date();
    const todayMidnight = new Date();
    todayMidnight.setHours(0, 0, 0, 0);

    const activeMods: SchoolEvent[] = [];
    const activeAss: SchoolEvent[] = [];
    const upcomingCls: SchoolEvent[] = [];
    const compMods: SchoolEvent[] = [];
    const compAss: SchoolEvent[] = [];
    const pastCls: SchoolEvent[] = [];

    for (const e of events) {
      const effectiveCategory = overrides[e.uid] || e.category;
      const isDone = completions[e.uid] === true;
      const isSched = Boolean(scheduledItems[e.uid]);
      const eventDate = new Date(e.dateObj);

      // Check if past: All-day events compare to midnight; timed classes compare to current time
      let isPast = false;
      if (e.isAllDay) {
        isPast = eventDate.getTime() < todayMidnight.getTime();
      } else {
        const eventEndTime = eventDate.getTime() + (e.duration || 60) * 60 * 1000;
        isPast = eventEndTime < now.getTime();
      }

      const schedInfo = scheduledItems[e.uid];
      const enriched: SchoolEvent = {
        ...e,
        category: effectiveCategory,
        isCompleted: isDone,
        isScheduled: isSched,
        scheduledDate: schedInfo?.date,
        scheduledTime: schedInfo?.time,
        scheduledDuration: schedInfo?.duration,
        scheduledCalendar: schedInfo?.calendar,
        scheduledIsTaskOnly: schedInfo?.isTaskOnly,
      };

      if (effectiveCategory === 'module') {
        if (isDone) compMods.push(enriched);
        else activeMods.push(enriched);
      } else if (effectiveCategory === 'assignment') {
        if (isDone) compAss.push(enriched);
        else activeAss.push(enriched);
      } else {
        // Classes
        if (isPast || isDone) pastCls.push(enriched);
        else upcomingCls.push(enriched);
      }
    }

    // Safety fallback: ensure any completed item stored in Supabase school_items
    // that wasn't found in Elentra iCal events is still displayed in the completed tab!
    const seenUids = new Set(events.map((e) => e.uid));
    for (const row of dbSchoolItems) {
      if (row.is_completed && !seenUids.has(row.uid)) {
        const rowDate = row.scheduled_date || row.created_at || now.toISOString();
        const enrichedRow: SchoolEvent = {
          uid: row.uid,
          summary: row.title,
          description: '',
          location: '',
          dateStr: rowDate,
          dateObj: rowDate,
          isAllDay: true,
          duration: row.duration_mins || 60,
          category: (row.category as SchoolCategory) || 'module',
          isCompleted: true,
          isScheduled: Boolean(row.is_scheduled),
          scheduledDate: row.scheduled_date,
          scheduledTime: row.scheduled_time,
          scheduledDuration: row.duration_mins,
          scheduledCalendar: row.target_calendar,
        };
        if (enrichedRow.category === 'assignment') compAss.push(enrichedRow);
        else if (enrichedRow.category === 'class') pastCls.push(enrichedRow);
        else compMods.push(enrichedRow);
      }
    }

    // Sort completed lists reverse-chronologically so newly completed items appear at top
    compMods.sort((a, b) => new Date(b.dateObj).getTime() - new Date(a.dateObj).getTime());
    compAss.sort((a, b) => new Date(b.dateObj).getTime() - new Date(a.dateObj).getTime());
    pastCls.sort((a, b) => new Date(b.dateObj).getTime() - new Date(a.dateObj).getTime());

    return {
      activeMods,
      activeAss,
      upcomingCls,
      compMods,
      compAss,
      pastCls,
    };
  }, [events, overrides, completions, scheduledItems, dbSchoolItems]);

  const tabs = [
    { label: 'Active Modules', icon: GraduationCap, items: categorized.activeMods, badgeColor: 'bg-cyan-500/20 text-cyan-400 border-cyan-500/30' },
    { label: 'Active Assignments', icon: BookOpen, items: categorized.activeAss, badgeColor: 'bg-amber-500/20 text-amber-400 border-amber-500/30' },
    { label: 'Upcoming Classes', icon: Calendar, items: categorized.upcomingCls, badgeColor: 'bg-blue-500/20 text-blue-400 border-blue-500/30' },
    { label: 'Comp. Modules', icon: CheckCircle2, items: categorized.compMods, badgeColor: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' },
    { label: 'Comp. Assignments', icon: CheckCircle2, items: categorized.compAss, badgeColor: 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30' },
    { label: 'Past Classes', icon: Clock, items: categorized.pastCls, badgeColor: 'bg-zinc-500/20 text-zinc-400 border-zinc-500/30' },
  ];

  const currentItems = tabs[activeTab]?.items || [];
  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return currentItems;
    const q = searchQuery.toLowerCase();
    return currentItems.filter(
      (e) => e.summary.toLowerCase().includes(q) || e.description.toLowerCase().includes(q)
    );
  }, [currentItems, searchQuery]);

  return (
    <div className="space-y-6">
      {/* Planner & Elentra Controls Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs text-zinc-400">
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-zinc-900 border border-zinc-800">
            <Database className={`h-3 w-3 ${supabaseConnected ? 'text-emerald-400' : 'text-amber-400'}`} />
            <span>{supabaseConnected ? 'Supabase Live' : 'Local Storage Mode'}</span>
          </span>
          <span className="hidden sm:inline text-zinc-500">
            Calendar-aware · Protected sleep 11:00 PM – 7:00 AM
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {onOpenWeeklyWizard && (
            <button
              onClick={onOpenWeeklyWizard}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 transition shadow-sm shadow-indigo-500/20 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Plan My Week</span>
            </button>
          )}

          <button
            onClick={() => syncGoogleTasks(events)}
            disabled={syncingTasks}
            title="Check Google Tasks for completed items"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-white bg-zinc-900 border border-zinc-800 hover:border-zinc-700 transition cursor-pointer"
          >
            <ListTodo className={`h-3.5 w-3.5 ${syncingTasks ? 'animate-pulse text-cyan-400' : 'text-zinc-400'}`} />
            <span className="hidden md:inline">Sync Tasks</span>
          </button>

          <button
            onClick={fetchCalendar}
            disabled={loading}
            className="flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-300 hover:text-white bg-zinc-900 border border-zinc-800 hover:border-zinc-700 transition cursor-pointer"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin text-cyan-400' : ''}`} />
            <span className="hidden sm:inline">Refresh Feed</span>
          </button>
        </div>
      </div>

      {/* Main Content */}
      <div className="space-y-6">
        <GoogleTasksReconnectBanner
          visible={tasksAuthError}
          onReconnected={() => {
            setTasksAuthError(false);
            syncGoogleTasks(events);
          }}
        />

        {/* KPI Summary Cards */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="rounded-xl border border-zinc-800/80 bg-[#121218] p-4 shadow-sm">
            <div className="text-xs font-medium text-zinc-400 flex items-center justify-between">
              <span>Active Modules</span>
              <GraduationCap className="h-4 w-4 text-cyan-400" />
            </div>
            <div className="mt-2 text-2xl font-bold text-white tracking-tight">{categorized.activeMods.length}</div>
          </div>
          <div className="rounded-xl border border-zinc-800/80 bg-[#121218] p-4 shadow-sm">
            <div className="text-xs font-medium text-zinc-400 flex items-center justify-between">
              <span>Active Assignments</span>
              <BookOpen className="h-4 w-4 text-amber-400" />
            </div>
            <div className="mt-2 text-2xl font-bold text-white tracking-tight">{categorized.activeAss.length}</div>
          </div>
          <div className="rounded-xl border border-zinc-800/80 bg-[#121218] p-4 shadow-sm">
            <div className="text-xs font-medium text-zinc-400 flex items-center justify-between">
              <span>Upcoming Classes</span>
              <Calendar className="h-4 w-4 text-blue-400" />
            </div>
            <div className="mt-2 text-2xl font-bold text-white tracking-tight">{categorized.upcomingCls.length}</div>
          </div>
          <div className="rounded-xl border border-zinc-800/80 bg-[#121218] p-4 shadow-sm">
            <div className="text-xs font-medium text-zinc-400 flex items-center justify-between">
              <span>Completed Items</span>
              <CheckCircle2 className="h-4 w-4 text-emerald-400" />
            </div>
            <div className="mt-2 text-2xl font-bold text-white tracking-tight">
              {categorized.compMods.length + categorized.compAss.length}
            </div>
          </div>
        </div>

        {/* Search & Tabs Controls */}
        <div className="space-y-3">
          <div className="relative">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-zinc-400" />
            <input
              type="text"
              placeholder="Search across all modules, assignments, or lectures..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full bg-[#121218] border border-zinc-800 rounded-xl pl-10 pr-4 py-2.5 text-sm text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500/50 transition"
            />
          </div>

          {/* 6 Tabs - 0ms Instant Switch */}
          <div className="flex gap-2 overflow-x-auto pb-1 scrollbar-none">
            {tabs.map((tab, idx) => {
              const Icon = tab.icon;
              const isActive = activeTab === idx;
              return (
                <button
                  key={tab.label}
                  onClick={() => setActiveTab(idx)}
                  className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium whitespace-nowrap transition-all duration-150 ${
                    isActive
                      ? 'bg-zinc-800 text-white shadow-sm border border-zinc-700'
                      : 'bg-[#121218] text-zinc-400 hover:text-zinc-200 border border-zinc-800/60 hover:border-zinc-700'
                  }`}
                >
                  <Icon className={`h-3.5 w-3.5 ${isActive ? 'text-cyan-400' : 'text-zinc-400'}`} />
                  <span>{tab.label}</span>
                  <span className={`text-[11px] px-1.5 py-0.2 rounded-full border ${tab.badgeColor}`}>
                    {tab.items.length}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Error Notification */}
        {error && (
          <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-300 text-sm">
            {error}
          </div>
        )}

        {/* AI Recommended Module Scheduler Panel (Active Modules Tab) */}
        {activeTab === 0 && (
          <section className="rounded-2xl border border-indigo-500/30 bg-gradient-to-br from-[#141422] via-[#121218] to-[#0E1520] p-5 shadow-lg shadow-indigo-950/20 space-y-4">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="flex items-start gap-3">
                <div className="h-10 w-10 rounded-xl bg-gradient-to-tr from-indigo-500 to-cyan-500 flex items-center justify-center shadow-md shadow-indigo-500/20 shrink-0">
                  <Bot className="h-5 w-5 text-white" />
                </div>
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-white tracking-tight">
                      AI Recommended Module Scheduler
                    </h2>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 border border-indigo-500/30">
                      Rule: +20m → ceil 30m
                    </span>
                  </div>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Reviews all Google Calendars &amp; Schulich lectures to recommend open non-overlapping timeblocks (e.g. 45m module → 90m block) and adds them to Google Calendar &amp; Google Tasks.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  onClick={handleGenerateBatchRecommendations}
                  disabled={loadingAiRecs || committingAllAi}
                  className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-white bg-gradient-to-r from-indigo-500 to-cyan-500 hover:from-indigo-400 hover:to-cyan-400 disabled:opacity-60 transition shadow-md shadow-indigo-500/20 cursor-pointer"
                >
                  {loadingAiRecs ? (
                    <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>
                    {loadingAiRecs ? 'Scanning Calendar...' : 'Recommend Timeslots'}
                  </span>
                </button>

                {aiRecommendations.length > 0 && (
                  <button
                    onClick={handleCommitAllRecommendations}
                    disabled={committingAllAi || loadingAiRecs}
                    className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold text-emerald-950 bg-emerald-400 hover:bg-emerald-300 disabled:opacity-60 transition shadow-md shadow-emerald-500/20 cursor-pointer"
                  >
                    {committingAllAi ? (
                      <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Zap className="h-3.5 w-3.5" />
                    )}
                    <span>
                      {committingAllAi
                        ? 'Adding to Google...'
                        : `Auto-Add All (${aiRecommendations.length})`}
                    </span>
                  </button>
                )}
              </div>
            </div>

            {/* Scheduler Window Controls */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 text-xs">
              <div>
                <label className="text-zinc-400 block mb-1">From Date</label>
                <input
                  type="date"
                  value={aiStartDate}
                  onClick={(e) => (e.target as HTMLInputElement).showPicker?.()}
                  onChange={(e) => setAiStartDate(e.target.value)}
                  className="w-full bg-zinc-900/90 border border-zinc-700/80 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-indigo-400 [color-scheme:dark] cursor-pointer"
                />
              </div>

              <div>
                <label className="text-zinc-400 block mb-1">To Date</label>
                <input
                  type="date"
                  value={aiEndDate}
                  onClick={(e) => (e.target as HTMLInputElement).showPicker?.()}
                  onChange={(e) => setAiEndDate(e.target.value)}
                  className="w-full bg-zinc-900/90 border border-zinc-700/80 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-indigo-400 [color-scheme:dark] cursor-pointer"
                />
              </div>

              <div>
                <label className="text-zinc-400 block mb-1">Max Modules / Day</label>
                <select
                  value={aiMaxPerDay}
                  onChange={(e) => setAiMaxPerDay(parseInt(e.target.value, 10) || 3)}
                  className="w-full bg-zinc-900/90 border border-zinc-700/80 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-indigo-400"
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n} per day
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-zinc-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={aiIncludeOverdue}
                    onChange={(e) => setAiIncludeOverdue(e.target.checked)}
                    className="h-4 w-4 rounded border-zinc-700 bg-zinc-900 text-cyan-500 focus:ring-indigo-500"
                  />
                  <span>Include overdue modules</span>
                </label>
              </div>
            </div>

            {/* Status Banners */}
            {aiRecommendError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-300 text-xs flex items-center justify-between gap-2">
                <span>{aiRecommendError}</span>
                <button
                  onClick={() => setAiRecommendError(null)}
                  className="text-rose-400 hover:text-rose-200"
                  aria-label="Dismiss error"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {aiRecommendMsg && (
              <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/25 text-cyan-200 text-xs flex items-center justify-between gap-2">
                <span>{aiRecommendMsg}</span>
                <button
                  onClick={() => setAiRecommendMsg(null)}
                  className="text-cyan-400 hover:text-cyan-200"
                  aria-label="Dismiss message"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {/* Recommended Timeblocks Preview List */}
            {aiRecommendations.length > 0 && (
              <div className="space-y-2.5 pt-1">
                <div className="flex items-center justify-between text-xs text-zinc-400">
                  <span className="font-medium text-indigo-300">
                    {aiRecommendations.length} recommended timeblock{aiRecommendations.length === 1 ? '' : 's'} ready to add
                  </span>
                  <button
                    onClick={() => setAiRecommendations([])}
                    className="text-zinc-500 hover:text-zinc-300 transition"
                  >
                    Clear suggestions
                  </button>
                </div>

                <div className="space-y-2">
                  {aiRecommendations.map((rec) => {
                    const isRowBusy = committingRecUid === rec.uid;
                    return (
                      <div
                        key={rec.uid}
                        className="rounded-xl border border-indigo-500/25 bg-[#0F1019] p-3.5 space-y-2.5"
                      >
                        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2">
                          <div className="space-y-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-white leading-snug">
                                {rec.rawSummary}
                              </span>
                              <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                                {rec.rawDurationMins}m → {rec.durationMins}m block
                              </span>
                            </div>
                            <p className="text-[11px] text-zinc-400 leading-relaxed">
                              ✨ {rec.reasoning}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0 self-start">
                            <button
                              onClick={() => handleCommitSingleRecommendation(rec)}
                              disabled={isRowBusy || committingAllAi}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-white bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 disabled:opacity-60 transition cursor-pointer"
                            >
                              {isRowBusy ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <CalendarCheck className="h-3.5 w-3.5" />
                              )}
                              <span>{isRowBusy ? 'Adding...' : 'Add to Cal & Tasks'}</span>
                            </button>
                            <button
                              onClick={() =>
                                setAiRecommendations((prev) =>
                                  prev.filter((item) => item.uid !== rec.uid)
                                )
                              }
                              disabled={isRowBusy || committingAllAi}
                              className="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-200 bg-zinc-900 border border-zinc-800 hover:border-zinc-700 transition"
                              title="Dismiss this suggestion"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Inline Editable Slot Fields */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                          <div>
                            <label className="text-[10px] text-zinc-500 block mb-0.5">Date</label>
                            <input
                              type="date"
                              value={rec.date}
                              onClick={(e) => (e.target as HTMLInputElement).showPicker?.()}
                              onChange={(e) =>
                                setAiRecommendations((prev) =>
                                  prev.map((item) =>
                                    item.uid === rec.uid
                                      ? { ...item, date: e.target.value }
                                      : item
                                  )
                                )
                              }
                              className="w-full bg-zinc-900 border border-zinc-700/80 rounded-lg px-2 py-1 text-white focus:outline-none focus:border-cyan-500 [color-scheme:dark] cursor-pointer"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] text-zinc-500 block mb-0.5">Start Time</label>
                            <input
                              type="text"
                              value={rec.startTime}
                              onChange={(e) =>
                                setAiRecommendations((prev) =>
                                  prev.map((item) =>
                                    item.uid === rec.uid
                                      ? { ...item, startTime: e.target.value }
                                      : item
                                  )
                                )
                              }
                              className="w-full bg-zinc-900 border border-zinc-700/80 rounded-lg px-2 py-1 text-white font-mono focus:outline-none focus:border-cyan-500"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] text-zinc-500 block mb-0.5">Duration (Mins)</label>
                            <input
                              type="number"
                              min={15}
                              max={360}
                              step={15}
                              value={rec.durationMins}
                              onChange={(e) =>
                                setAiRecommendations((prev) =>
                                  prev.map((item) =>
                                    item.uid === rec.uid
                                      ? { ...item, durationMins: parseInt(e.target.value, 10) || rec.durationMins }
                                      : item
                                  )
                                )
                              }
                              className="w-full bg-zinc-900 border border-zinc-700/80 rounded-lg px-2 py-1 text-white font-mono focus:outline-none focus:border-cyan-500"
                            />
                          </div>

                          <div>
                            <label className="text-[10px] text-zinc-500 block mb-0.5">Calendar</label>
                            <select
                              value={rec.calendar}
                              onChange={(e) =>
                                setAiRecommendations((prev) =>
                                  prev.map((item) =>
                                    item.uid === rec.uid
                                      ? { ...item, calendar: e.target.value as CalendarName }
                                      : item
                                  )
                                )
                              }
                              className="w-full bg-zinc-900 border border-zinc-700/80 rounded-lg px-2 py-1 text-white focus:outline-none focus:border-cyan-500"
                            >
                              {CALENDAR_NAMES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Event List */}
        {loading ? (
          <div className="flex flex-col items-center justify-center py-24 space-y-3">
            <RefreshCw className="h-8 w-8 text-cyan-400 animate-spin" />
            <p className="text-sm text-zinc-400">Syncing live schedule from Schulich Elentra...</p>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="text-center py-20 border border-dashed border-zinc-800/80 rounded-2xl bg-[#121218]/40">
            <CheckCircle2 className="h-10 w-10 text-zinc-600 mx-auto mb-2" />
            <p className="text-sm font-medium text-zinc-400">No items found in this section</p>
            <p className="text-xs text-zinc-500 mt-1">Everything is caught up or filtered out.</p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-3.5">
            {filteredItems.map((event) => {
              const dateObj = new Date(event.dateObj);
              const isExpanded = expandedId === event.uid;
              const isAssignment = event.category === 'assignment';
              const isModule = event.category === 'module';
              const rawModuleMins = getModuleRawDuration(event);
              const recBlockMins = getRecommendedBlockDuration(event);
              const cardHint = cardAiHints[event.uid];
              const formattedDate = dateObj.toLocaleDateString('en-US', {
                weekday: 'short',
                month: 'short',
                day: 'numeric',
                year: 'numeric',
              });
              const formattedTime = event.isAllDay
                ? 'All Day'
                : dateObj.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

              const currentForm = formState[event.uid] || {
                date: event.scheduledDate || getCalendarDateString(dateObj),
                time: event.scheduledTime || (isAssignment ? formattedTime : '10:00 AM'),
                duration:
                  event.scheduledDuration && event.scheduledDuration > 0
                    ? event.scheduledDuration
                    : isAssignment
                    ? 60
                    : recBlockMins,
                calendar: event.scheduledCalendar || 'School',
              };

              return (
                <div
                  key={event.uid}
                  className={`rounded-2xl border transition-all duration-200 bg-[#121218] p-5 shadow-sm ${
                    event.isCompleted
                      ? 'border-zinc-800/80 opacity-70'
                      : event.isScheduled
                      ? 'border-emerald-500/40 shadow-emerald-500/5'
                      : 'border-zinc-800 hover:border-zinc-700'
                  }`}
                >
                  {/* Card Header */}
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                    <div className="space-y-1.5 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`text-[11px] font-semibold tracking-wider uppercase px-2.5 py-0.5 rounded-full border ${
                            event.category === 'module'
                              ? 'bg-cyan-500/10 text-cyan-400 border-cyan-500/20'
                              : event.category === 'assignment'
                              ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
                              : 'bg-blue-500/10 text-blue-400 border-blue-500/20'
                          }`}
                        >
                          {event.category}
                        </span>

                        {event.isScheduled && (
                          <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center gap-1">
                            <Sparkles className="h-3 w-3" />
                            {isAssignment ? 'Due Date in Google Tasks' : 'Already Scheduled'}
                          </span>
                        )}

                        {event.isCompleted && (
                          <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700 flex items-center gap-1">
                            <Check className="h-3 w-3 text-emerald-400" /> Completed
                          </span>
                        )}
                      </div>

                      <h3 className="text-base font-semibold text-white tracking-tight leading-snug">
                        {event.summary}
                      </h3>

                      <div className="flex flex-wrap items-center gap-3 text-xs text-zinc-400">
                        <span className="flex items-center gap-1 text-zinc-300">
                          <CalendarDays className="h-3.5 w-3.5 text-zinc-400" />
                          {isAssignment ? `Due: ${formattedDate}` : formattedDate}
                        </span>
                        <span className="flex items-center gap-1">
                          <Clock className="h-3.5 w-3.5 text-zinc-400" />
                          {isModule
                            ? `${formattedTime} (${rawModuleMins}m → ${recBlockMins}m rec. block)`
                            : `${formattedTime}${!isAssignment ? ` (${event.duration} mins)` : ''}`}
                        </span>
                        {event.location && (
                          <span className="text-zinc-500 text-xs truncate max-w-xs">
                            📍 {event.location}
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Quick Action Buttons */}
                    <div className="flex flex-wrap items-center gap-2 self-start">
                      {event.isCompleted ? (
                        <button
                          onClick={() => handleToggleComplete(event.uid, false)}
                          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-zinc-400 hover:text-white bg-zinc-800/80 hover:bg-zinc-800 border border-zinc-700/80 transition"
                        >
                          <Undo2 className="h-3.5 w-3.5" /> Undo
                        </button>
                      ) : (
                        <>
                          {/* Dedicated AI Slot & Auto-Add Buttons for Unscheduled Online Modules */}
                          {isModule && !event.isScheduled && (
                            <>
                              <button
                                onClick={() => handleRecommendSingleModule(event, false)}
                                disabled={recommendingUid === event.uid || autoAddingUid === event.uid}
                                title={`Recommend an open ${recBlockMins}m timeblock from your Google Calendar`}
                                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-indigo-300 hover:text-indigo-200 bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/35 disabled:opacity-60 transition shadow-sm cursor-pointer"
                              >
                                {recommendingUid === event.uid ? (
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Sparkles className="h-3.5 w-3.5" />
                                )}
                                <span>{recommendingUid === event.uid ? 'Finding Slot...' : 'AI Slot'}</span>
                              </button>

                              <button
                                onClick={() => handleRecommendSingleModule(event, true)}
                                disabled={autoAddingUid === event.uid || recommendingUid === event.uid}
                                title={`Auto-schedule a ${recBlockMins}m timeblock directly to Google Calendar & Google Tasks`}
                                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-cyan-300 hover:text-cyan-200 bg-cyan-500/15 hover:bg-cyan-500/25 border border-cyan-500/35 disabled:opacity-60 transition shadow-sm cursor-pointer"
                              >
                                {autoAddingUid === event.uid ? (
                                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Zap className="h-3.5 w-3.5" />
                                )}
                                <span>{autoAddingUid === event.uid ? 'Auto-Adding...' : 'AI Auto-Add'}</span>
                              </button>
                            </>
                          )}

                          {/* Open Editable Notebook */}
                          {onOpenNotebookForTitle && (
                            <button
                              onClick={() => onOpenNotebookForTitle(event.summary, event.uid)}
                              title="Open or pre-write editable lecture notes"
                              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-cyan-300 hover:text-cyan-200 bg-cyan-500/10 hover:bg-cyan-500/20 border border-cyan-500/30 transition shadow-sm cursor-pointer"
                            >
                              <BookOpen className="h-3.5 w-3.5" />
                              <span>Notes</span>
                            </button>
                          )}

                          {/* Find & Unsuspend Matching Anki Cards */}
                          {isModule && (
                            <button
                              onClick={() => openAnkiMatchForModule(event.summary, event.description, false)}
                              title="Find and unsuspend matching Anki cards for this module"
                              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-purple-300 hover:text-purple-200 bg-purple-500/15 hover:bg-purple-500/25 border border-purple-500/35 transition shadow-sm cursor-pointer"
                            >
                              <Brain className="h-3.5 w-3.5" />
                              <span>Anki</span>
                            </button>
                          )}

                          {/* Dedicated 1-Click Assignment Due Date Task Button */}
                          {isAssignment && !event.isScheduled && (
                            <button
                              onClick={() => handleScheduleItem(event.uid, { skipCalendar: true, isAssignmentDue: true })}
                              disabled={schedulingId === event.uid}
                              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-amber-300 hover:text-amber-200 bg-amber-500/10 hover:bg-amber-500/20 border border-amber-500/30 transition shadow-sm"
                            >
                              <ListTodo className="h-3.5 w-3.5" />
                              <span>{schedulingId === event.uid ? 'Adding to Tasks...' : 'Add Due Date to Tasks'}</span>
                            </button>
                          )}

                          <button
                            onClick={() => handleToggleComplete(event.uid, true)}
                            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-emerald-300 hover:text-emerald-200 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 transition shadow-sm"
                          >
                            <Check className="h-3.5 w-3.5" /> Mark Complete
                          </button>
                        </>
                      )}

                      {!event.isCompleted && (
                        <button
                          onClick={() => setExpandedId(isExpanded ? null : event.uid)}
                          className="p-1.5 rounded-lg text-zinc-400 hover:text-white bg-zinc-800/80 hover:bg-zinc-800 border border-zinc-700/80 transition"
                        >
                          {isExpanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Scheduled Graphic Box */}
                  {event.isScheduled && event.scheduledDate && (
                    <div className="mt-3.5 p-3 rounded-xl bg-gradient-to-r from-emerald-950/50 via-teal-950/30 to-[#121218] border border-emerald-500/40 flex items-center justify-between gap-3 shadow-md shadow-emerald-950/20">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="h-8.5 w-8.5 rounded-lg bg-emerald-500/20 border border-emerald-500/35 flex items-center justify-center text-emerald-400 shrink-0">
                          <CalendarCheck className="h-4.5 w-4.5" />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-[10px] uppercase font-bold tracking-wider text-emerald-300">
                              {event.scheduledIsTaskOnly ? 'Google Task Scheduled' : 'Timeblocked on Calendar'}
                            </span>
                            <span className="text-[9px] px-1.5 py-0.2 rounded font-mono font-semibold bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                              {event.scheduledCalendar || 'School'}
                            </span>
                          </div>
                          <div className="text-xs font-semibold text-white flex items-center gap-2 mt-0.5 flex-wrap">
                            <span className="text-emerald-200">
                              📅 {formatScheduledDate(event.scheduledDate)}
                            </span>
                            {event.scheduledTime && (
                              <>
                                <span className="text-zinc-600">•</span>
                                <span className="text-cyan-300 font-mono">
                                  ⏰ {event.scheduledTime}
                                </span>
                              </>
                            )}
                            {event.scheduledDuration && event.scheduledDuration > 0 && !event.scheduledIsTaskOnly && (
                              <>
                                <span className="text-zinc-600">•</span>
                                <span className="text-zinc-400 font-mono text-[11px]">
                                  ({event.scheduledDuration}m block)
                                </span>
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <button
                        onClick={() => setReschedulingSchoolItem(event)}
                        className="px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 border border-emerald-500/40 text-xs font-semibold flex items-center gap-1.5 transition shrink-0 cursor-pointer shadow-sm"
                        title="Reschedule this module or assignment"
                      >
                        <CalendarClock className="h-3.5 w-3.5" />
                        <span>Reschedule</span>
                      </button>
                    </div>
                  )}

                  {/* Card Description Snippet */}
                  {event.description && (
                    <p className="mt-3 text-xs text-zinc-400 line-clamp-2 leading-relaxed">
                      {event.description}
                    </p>
                  )}

                  {/* Expandable Scheduling & Overrides Panel */}
                  {isExpanded && !event.isCompleted && (
                    <div className="mt-4 pt-4 border-t border-zinc-800/80 space-y-4">
                      {/* Override Category Section */}
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-zinc-400 flex items-center gap-1">
                          <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-500" />
                          Category Override:
                        </span>
                        <select
                          value={event.category}
                          onChange={(e) =>
                            handleOverrideCategory(event.uid, e.target.value as SchoolCategory)
                          }
                          className="bg-zinc-900 border border-zinc-700 text-xs rounded-md px-2.5 py-1 text-zinc-200 focus:outline-none focus:border-cyan-500"
                        >
                          <option value="module">🎓 Online Module</option>
                          <option value="assignment">📝 Assignment</option>
                          <option value="class">🏫 Class / Lecture</option>
                        </select>
                      </div>

                      {/* Timeblock Scheduler Form */}
                      <div className="p-3.5 rounded-xl bg-[#0F0F14] border border-zinc-800/90 space-y-3">
                        <div className="text-xs font-semibold text-zinc-300 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            {isAssignment
                              ? '📅 Timeblock Study / Working Session on Google Calendar'
                              : '📅 Timeblock & Add to Google Tasks'}
                          </span>
                          {isModule && (
                            <button
                              onClick={() => handleRecommendSingleModule(event, false)}
                              disabled={recommendingUid === event.uid}
                              className="flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-medium text-indigo-300 hover:text-indigo-200 bg-indigo-500/15 hover:bg-indigo-500/25 border border-indigo-500/30 transition cursor-pointer"
                            >
                              {recommendingUid === event.uid ? (
                                <RefreshCw className="h-3 w-3 animate-spin" />
                              ) : (
                                <Sparkles className="h-3 w-3" />
                              )}
                              <span>
                                {recommendingUid === event.uid ? 'Scanning...' : 'Find AI Open Slot'}
                              </span>
                            </button>
                          )}
                        </div>

                        {cardHint && (
                          <div className="p-2.5 rounded-lg bg-indigo-500/10 border border-indigo-500/30 text-xs space-y-1">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="font-semibold text-indigo-200 flex items-center gap-1.5">
                                <Bot className="h-3.5 w-3.5 text-cyan-400" />
                                AI Recommendation: {formatScheduledDate(cardHint.date)} • {cardHint.startTime}
                                {cardHint.endTime ? ` – ${cardHint.endTime}` : ''} ({cardHint.durationMins}m)
                              </span>
                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                                {cardHint.rawDurationMins}m + 20m → {cardHint.durationMins}m
                              </span>
                            </div>
                            <p className="text-[11px] text-zinc-300 leading-relaxed">
                              {cardHint.reasoning}
                            </p>
                          </div>
                        )}

                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                          <div>
                            <label className="text-zinc-400 block mb-1">
                              {isAssignment ? 'Working Session Date' : 'Target Date'}
                            </label>
                            <input
                              type="date"
                              value={currentForm.date}
                              onClick={(e) => (e.target as HTMLInputElement).showPicker?.()}
                              onChange={(e) =>
                                setFormState({
                                  ...formState,
                                  [event.uid]: { ...currentForm, date: e.target.value },
                                })
                              }
                              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-cyan-500 [color-scheme:dark] cursor-pointer"
                            />
                          </div>

                          <div>
                            <label className="text-zinc-400 block mb-1">
                              {isAssignment ? 'Working Session Start Time' : 'Start Time (e.g. 10:00 AM)'}
                            </label>
                            <input
                              type="text"
                              placeholder="10:00 AM"
                              value={currentForm.time}
                              onChange={(e) =>
                                setFormState({
                                  ...formState,
                                  [event.uid]: { ...currentForm, time: e.target.value },
                                })
                              }
                              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-cyan-500 font-mono text-xs"
                            />
                          </div>

                          <div>
                            <label className="text-zinc-400 block mb-1">
                              {isAssignment
                                ? 'Working Session Duration (Mins)'
                                : isModule
                                ? `Duration (Mins) · Auto: ${rawModuleMins}m + 20m → ${recBlockMins}m`
                                : 'Duration (Mins)'}
                            </label>
                            <input
                              type="number"
                              min={1}
                              max={600}
                              value={currentForm.duration}
                              onChange={(e) =>
                                setFormState({
                                  ...formState,
                                  [event.uid]: {
                                    ...currentForm,
                                    duration: parseInt(e.target.value, 10) || 60,
                                  },
                                })
                              }
                              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-cyan-500"
                            />
                          </div>

                          <div>
                            <label className="text-zinc-400 block mb-1">Assign to Calendar</label>
                            <select
                              value={currentForm.calendar}
                              onChange={(e) =>
                                setFormState({
                                  ...formState,
                                  [event.uid]: { ...currentForm, calendar: e.target.value },
                                })
                              }
                              className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white focus:outline-none focus:border-cyan-500"
                            >
                              {CALENDAR_NAMES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        <div className="pt-1 flex items-center justify-end gap-2">
                          <button
                            onClick={() => handleScheduleItem(event.uid)}
                            disabled={schedulingId === event.uid}
                            className="px-4 py-1.5 rounded-lg bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 disabled:opacity-60 text-white text-xs font-medium shadow-md shadow-cyan-500/10 transition flex items-center gap-1.5"
                          >
                            {schedulingId === event.uid && <RefreshCw className="h-3 w-3 animate-spin" />}
                            <span>
                              {schedulingId === event.uid
                                ? 'Syncing to Google...'
                                : isAssignment
                                ? 'Add Working Session to Calendar'
                                : 'Add to Schedule & Calendar'}
                            </span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Reschedule Modal */}
      {reschedulingSchoolItem && (
        <RescheduleModal
          isOpen={Boolean(reschedulingSchoolItem)}
          onClose={() => setReschedulingSchoolItem(null)}
          item={{
            title: reschedulingSchoolItem.summary,
            schoolUid: reschedulingSchoolItem.uid,
            due_date: reschedulingSchoolItem.scheduledDate,
            due_time: reschedulingSchoolItem.scheduledTime,
            duration_mins: reschedulingSchoolItem.scheduledDuration,
            calendar_name: (reschedulingSchoolItem.scheduledCalendar || 'School') as CalendarName,
            type: reschedulingSchoolItem.scheduledIsTaskOnly ? 'Task' : 'Event',
          }}
          onSuccess={handleSchoolRescheduleSuccess}
        />
      )}

      {/* School Sync -> Anki Matching Suspended Cards Modal */}
      {ankiMatchModal.open && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-[#121218] border border-purple-500/40 p-5 space-y-4 shadow-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <div className="h-9 w-9 rounded-xl bg-purple-500/20 border border-purple-500/35 flex items-center justify-center shrink-0">
                  <Brain className="h-5 w-5 text-purple-300" />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    Unsuspend Matching Anki Cards
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5 line-clamp-1">
                    Module: {ankiMatchModal.moduleTitle}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setAnkiMatchModal((prev) => ({ ...prev, open: false }))}
                className="text-zinc-400 hover:text-white cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {ankiMatchModal.feedback && (
              <div className="p-3 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-xs text-cyan-200">
                {ankiMatchModal.feedback}
              </div>
            )}

            {ankiMatchModal.loading ? (
              <div className="py-12 text-center text-xs text-zinc-400">
                <RefreshCw className="h-6 w-6 text-purple-400 animate-spin mx-auto mb-2" />
                Scanning your suspended Anki cards for matching medical concepts...
              </div>
            ) : ankiMatchModal.matches.length > 0 ? (
              <>
                <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                  {ankiMatchModal.matches.map((m) => {
                    const checked = ankiMatchModal.selectedIds.includes(m.cardId);
                    return (
                      <label
                        key={m.cardId}
                        className={`flex items-start gap-2.5 p-3 rounded-xl border text-xs cursor-pointer transition ${
                          checked
                            ? 'bg-purple-500/10 border-purple-500/40'
                            : 'bg-[#0F1017] border-zinc-800 hover:border-zinc-700'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setAnkiMatchModal((prev) => ({
                              ...prev,
                              selectedIds: checked
                                ? prev.selectedIds.filter((id) => id !== m.cardId)
                                : [...prev.selectedIds, m.cardId],
                            }))
                          }
                          className="mt-0.5 h-3.5 w-3.5 rounded border-zinc-700 bg-zinc-900 text-purple-500"
                        />
                        <div className="flex-1 min-w-0 space-y-1">
                          <div className="text-white leading-snug">{m.frontSnippet}</div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                            {m.matchScore !== undefined && (
                              <span className="px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300 font-mono">
                                {m.matchScore}% match
                              </span>
                            )}
                            <span className="text-zinc-500 font-mono">{m.deckName}</span>
                            {m.matchedTerms && m.matchedTerms.length > 0 && (
                              <span className="text-cyan-400/80">
                                {m.matchedTerms.slice(0, 4).join(', ')}
                              </span>
                            )}
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-zinc-800">
                  <button
                    onClick={() =>
                      setAnkiMatchModal((prev) => ({
                        ...prev,
                        selectedIds:
                          prev.selectedIds.length === prev.matches.length
                            ? []
                            : prev.matches.map((m) => m.cardId),
                      }))
                    }
                    className="text-xs text-zinc-400 hover:text-white cursor-pointer"
                  >
                    {ankiMatchModal.selectedIds.length === ankiMatchModal.matches.length
                      ? 'Deselect all'
                      : 'Select all'}
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setAnkiMatchModal((prev) => ({ ...prev, open: false }))}
                      className="px-3 py-1.5 rounded-lg text-xs text-zinc-400 hover:text-white bg-zinc-900 border border-zinc-800 cursor-pointer"
                    >
                      Close
                    </button>
                    <button
                      onClick={handleUnsuspendMatchedAnkiCards}
                      disabled={ankiMatchModal.unsuspending || ankiMatchModal.selectedIds.length === 0}
                      className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg bg-gradient-to-r from-purple-500 to-cyan-500 hover:from-purple-400 hover:to-cyan-400 disabled:opacity-50 text-white text-xs font-semibold cursor-pointer"
                    >
                      <PlayCircle className="h-3.5 w-3.5" />
                      <span>
                        {ankiMatchModal.unsuspending
                          ? 'Unsuspending...'
                          : `Unsuspend Selected (${ankiMatchModal.selectedIds.length})`}
                      </span>
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex justify-end">
                <button
                  onClick={() => setAnkiMatchModal((prev) => ({ ...prev, open: false }))}
                  className="px-3.5 py-1.5 rounded-lg text-xs text-zinc-300 bg-zinc-900 border border-zinc-800 cursor-pointer"
                >
                  Close
                </button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
