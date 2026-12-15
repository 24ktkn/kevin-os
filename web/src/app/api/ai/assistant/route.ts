import { NextRequest, NextResponse } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  embedMultimodalContent,
  runGeminiInteraction,
} from '@/lib/gemini-client';
import {
  getAnkiOverview,
  getEmailInbox,
  getHabitsData,
  getHealthSummary,
  getJournalData,
  getMealsAndGroceries,
  getPortfolioEntries,
  getScheduleAndTasks,
  getSchoolModules,
  getWeakSpotsAndErrata,
  getWorkoutsData,
  getWorkoutTemplatesAndProgression,
  scheduleItem,
} from '@/lib/kevin-os-tools';
import { loadStudyTimerData } from '@/lib/study-timer-store';
import { addDaysToDateStr, getTodayDateStr } from '@/lib/date-utils';
import { KnowledgeSearchHit } from '@/types/school';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * POST /api/ai/assistant
 * All-Access Kevin-OS Global Gemini Assistant powering the persistent ⌘J drawer across
 * Kevin-OS Web, iPhone PWA, and the Electron Desktop App.
 * Dynamically grounds answers across EVERY module in Kevin-OS:
 * Health & Sleep · Workouts · Tasks & Google Calendar · Study Timer · Habits ·
 * Meals & Groceries · Daily Journal · CaRMS Portfolio · Email Hub · Anki · Clerkship Vault.
 */
export async function POST(req: NextRequest) {
  try {
    const sb = supabaseAdmin || supabase;
    const body = (await req.json().catch(() => ({}))) as {
      message?: string;
      pathname?: string;
      pageContext?: string;
      history?: Array<{ role: 'user' | 'assistant'; text: string }>;
      quickAction?: 'stage_anki_pearl' | 'schedule_study_block';
      actionPayload?: Record<string, unknown>;
    };

    // Optional direct 1-click actions invoked from Assistant reply cards
    if (body.quickAction === 'stage_anki_pearl' && sb) {
      const front = String(body.actionPayload?.front || '').trim();
      const extra = String(body.actionPayload?.extra || '').trim();
      const deckName = String(body.actionPayload?.deckName || 'Schulich').trim();
      if (!front) {
        return NextResponse.json({ success: false, error: 'Card front required.' }, { status: 400 });
      }
      const { data: prop } = await sb
        .from('anki_staged_proposals')
        .insert({
          proposal_type: 'new_cards',
          title: `Assistant Pearl Card → ${deckName}`,
          source_label: 'Kevin-OS Global Assistant',
          deck_name: deckName,
          reasoning: 'Staged directly from the Global Gemini Assistant drawer.',
          payload: {
            cards: [
              {
                deckName,
                modelName: /\{\{c\d+::/.test(front) ? 'Cloze' : 'Basic',
                front,
                back: '',
                extra,
                tags: ['source::assistant', 'new'],
              },
            ],
          },
          status: 'pending',
        })
        .select('*')
        .single();
      return NextResponse.json({ success: true, proposal: prop, message: 'Staged into Anki Approval Inbox!' });
    }

    if (body.quickAction === 'schedule_study_block') {
      const title = String(body.actionPayload?.title || 'Study Session').trim();
      const durationMins = Number(body.actionPayload?.durationMins) || 60;
      const date = String(body.actionPayload?.date || getTodayDateStr());
      const res = await scheduleItem({
        title,
        date,
        durationMins,
        calendar: 'School',
        autoFindEmptySlot: true,
      });
      return NextResponse.json({ success: true, scheduled: res });
    }

    const message = (body.message || '').trim();
    if (!message) {
      return NextResponse.json({ success: false, error: 'Message is required.' }, { status: 400 });
    }

    const pathname = String(body.pathname || '/');
    const todayStr = getTodayDateStr();
    const recentChatText = (body.history || [])
      .slice(-4)
      .map((h) => h.text)
      .join(' ');
    const combinedIntent = `${message} ${recentChatText}`.toLowerCase();

    // Smart multi-domain routing (always includes lightweight broad context for general check-ins!)
    const isBroadOverview =
      /overview|summary|how am i doing|check[- ]?in|brief|status|dashboard|everything|all my|recap|this week|today\b/i.test(
        message
      );

    const wantsHealth =
      isBroadOverview ||
      pathname.startsWith('/health') ||
      pathname.startsWith('/review') ||
      /\b(sleep|health|hrv|rhr|heart\s*rate|steps?|weight|bodyweight|readiness|recovery|spo2|temp|temperature|biometric|fatigue|tired|energy|nap|bedtime|wake|rem|deep\s*sleep|awake|efficiency|month|average|avg|trend|january|february|march|april|may|june|july|august|september|october|november|december)\b/i.test(
        combinedIntent
      );

    const wantsWorkouts =
      isBroadOverview ||
      pathname.startsWith('/workouts') ||
      pathname.startsWith('/health') ||
      /\b(workout|gym|lift|bench|squat|deadlift|pull|push|leg|upper|lower|volume|pr\b|prs\b|muscle|recovery|routine|template|exercise|training|calories|coach|strength|cardio\s*workout|run|running|bicep|tricep|chest|back|shoulder)\b/i.test(
        combinedIntent
      );

    const wantsSchedule =
      isBroadOverview ||
      pathname === '/' ||
      pathname.startsWith('/tasks') ||
      pathname.startsWith('/ai') ||
      pathname.startsWith('/school') ||
      /\b(schedule|calendar|task|tasks|today|tomorrow|yesterday|week|plan|due|deadline|timeblock|event|class|classes|module|modules|free|busy|slot|upcoming|overdue|agenda|elentra|exam|progress\s*test|pt\s*\d)\b/i.test(
        combinedIntent
      );

    const wantsStudyTimer =
      isBroadOverview ||
      pathname.startsWith('/study') ||
      pathname.startsWith('/school') ||
      pathname.startsWith('/review') ||
      /\b(study|studying|studied|timer|pomodoro|hours|focused|focus\s*time|project|block|time\s*spent)\b/i.test(
        combinedIntent
      );

    const wantsHabits =
      isBroadOverview ||
      pathname.startsWith('/habits') ||
      pathname.startsWith('/review') ||
      /\b(habit|habits|streak|streaks|consistenc|wake\s*up|routine)\b/i.test(combinedIntent);

    const wantsMeals =
      pathname.startsWith('/meals') ||
      /\b(meal|meals|food|eat|eating|grocery|groceries|costco|prep|recipe|recipes|protein|macro|dinner|lunch|breakfast|cook|shopping)\b/i.test(
        combinedIntent
      );

    const wantsJournal =
      pathname.startsWith('/journal') ||
      pathname.startsWith('/review') ||
      /\b(journal|journaling|reflect|reflection|mood|gratitude|diary|wrote|entry|entries|feeling|stress|stressed|win|wins)\b/i.test(
        combinedIntent
      );

    const wantsPortfolio =
      pathname.startsWith('/portfolio') ||
      /\b(carms|portfolio|research|publication|paper|abstract|poster|leadership|volunteer|award|cv|resume|extracurricular|mentor)\b/i.test(
        combinedIntent
      );

    const wantsEmail =
      pathname.startsWith('/email') ||
      /\b(email|emails|mail|inbox|unread|message|messages|reply|draft|sender|professor|uwo|gmail|hotmail|outlook|urgent)\b/i.test(
        combinedIntent
      );

    const wantsAnki =
      isBroadOverview ||
      pathname.startsWith('/anki') ||
      pathname.startsWith('/school') ||
      /\b(anki|card|cards|review|due|deck|leech|leeches|retention|flashcard|fsrs)\b/i.test(
        combinedIntent
      );

    const wantsSchoolVault =
      pathname.startsWith('/school') ||
      /\b(slide|slides|lecture|note|notes|module|dssg|isgl|exam|quiz|weak\s*spot|errata|anatomy|clinical|nicole|cardiology|respirology|gi\b|gu\b|heme|drug|mechanism|pathophys|diagnos|treat|treatment|symptom|syndrome|ecg|ekg|murmur|fever|sepsis|school|med|schulich|mcc|nbme)\b/i.test(
        combinedIntent
      );

    const domainsAccessed: string[] = [];

    // Fetch ALL relevant Kevin-OS domains concurrently!
    const [
      healthCtx,
      workoutsCtx,
      workoutTemplatesCtx,
      scheduleCtx,
      modulesCtx,
      studyTimerCtx,
      habitsCtx,
      mealsCtx,
      journalCtx,
      portfolioCtx,
      emailCtx,
      ankiCtx,
      weakSpotsCtx,
      vaultHits,
    ] = await Promise.all([
      wantsHealth
        ? getHealthSummary({ timeframe: 'all', includeDailyPoints: true }).catch(() => null)
        : Promise.resolve(null),
      wantsWorkouts
        ? getWorkoutsData({ includeExerciseLogs: true }).catch(() => null)
        : Promise.resolve(null),
      wantsWorkouts
        ? getWorkoutTemplatesAndProgression().catch(() => null)
        : Promise.resolve(null),
      wantsSchedule
        ? getScheduleAndTasks({
            startDate: addDaysToDateStr(todayStr, -1),
            endDate: addDaysToDateStr(todayStr, 7),
            includeCompleted: true,
            syncFirst: false,
          }).catch(() => null)
        : Promise.resolve(null),
      wantsSchedule
        ? getSchoolModules({ onlyUnscheduled: true, onlyIncomplete: true }).catch(() => null)
        : Promise.resolve(null),
      wantsStudyTimer
        ? loadStudyTimerData()
            .then(({ projects, sessions }) => {
              const totalByProject: Record<string, { name: string; totalMins: number; sessionsCount: number }> = {};
              for (const p of projects) {
                totalByProject[p.id] = { name: p.name, totalMins: 0, sessionsCount: 0 };
              }
              let totalAllMins = 0;
              let weekMins = 0;
              let todayMins = 0;
              const weekStart = addDaysToDateStr(todayStr, -6);
              for (const s of sessions) {
                const mins = Math.round((Number(s.duration_seconds) || 0) / 60);
                const d = String(s.ended_at || s.started_at || '').slice(0, 10);
                totalAllMins += mins;
                if (d === todayStr) todayMins += mins;
                if (d >= weekStart) weekMins += mins;
                if (totalByProject[s.project_id]) {
                  totalByProject[s.project_id].totalMins += mins;
                  totalByProject[s.project_id].sessionsCount += 1;
                }
              }
              return {
                todayMins,
                last7DaysMins: weekMins,
                allTimeMins: totalAllMins,
                projects: Object.values(totalByProject),
                recentSessions: sessions.slice(0, 12).map((s) => ({
                  project: totalByProject[s.project_id]?.name || s.project_id,
                  date: String(s.ended_at || s.started_at || '').slice(0, 10),
                  durationMins: Math.round((Number(s.duration_seconds) || 0) / 60),
                  mode: s.mode,
                  notes: s.notes || '',
                })),
              };
            })
            .catch(() => null)
        : Promise.resolve(null),
      wantsHabits ? getHabitsData().catch(() => null) : Promise.resolve(null),
      wantsMeals ? getMealsAndGroceries().catch(() => null) : Promise.resolve(null),
      wantsJournal ? getJournalData({ recentDays: 14 }).catch(() => null) : Promise.resolve(null),
      wantsPortfolio ? getPortfolioEntries().catch(() => null) : Promise.resolve(null),
      wantsEmail ? getEmailInbox({ limit: 15 }).catch(() => null) : Promise.resolve(null),
      wantsAnki ? getAnkiOverview().catch(() => null) : Promise.resolve(null),
      wantsSchoolVault ? getWeakSpotsAndErrata().catch(() => null) : Promise.resolve(null),
      wantsSchoolVault
        ? (async (): Promise<KnowledgeSearchHit[]> => {
            if (!sb) return [];
            try {
              const emb = await embedMultimodalContent({ text: message });
              const rpc = await sb.rpc('search_school_knowledge', {
                query_text: message,
                query_embedding: emb,
                match_count: 6,
                only_completed: false,
                source_filter: null,
              });
              if (!rpc.error && Array.isArray(rpc.data)) {
                return rpc.data as KnowledgeSearchHit[];
              }
              const { data: fb } = await sb
                .from('school_knowledge_chunks')
                .select(
                  'id, block_id, session_id, source_type, source_id, title, subtitle, content, slide_number, image_url, panopto_url, mcc_tags, is_completed_source'
                )
                .or(`title.ilike.%${message.slice(0, 40)}%,content.ilike.%${message.slice(0, 40)}%`)
                .limit(5);
              return (fb || []).map((r) => ({
                ...(r as Omit<KnowledgeSearchHit, 'keyword_score' | 'semantic_score' | 'combined_score'>),
                keyword_score: 0.5,
                semantic_score: 0,
                combined_score: 0.5,
              }));
            } catch {
              return [];
            }
          })()
        : Promise.resolve([] as KnowledgeSearchHit[]),
    ]);

    const contextBlocks: string[] = [];

    if (body.pageContext) {
      contextBlocks.push(`CURRENT SCREEN CONTEXT:\n${body.pageContext.slice(0, 3000)}`);
    }

    if (healthCtx) {
      domainsAccessed.push('Health & Sleep');
      const compactHealth = {
        latestDay: healthCtx.latestDay,
        allTimeSummary: healthCtx.summary,
        monthlyRollups: healthCtx.monthlyRollups || [],
        last31Days: (healthCtx.dailyMetrics || []).map((d: Record<string, unknown>) => ({
          date: d.date,
          sleepHours: d.sleepHours,
          sleepDuration: d.sleepDuration,
          sleepTime: d.sleepTime,
          wakeTime: d.wakeTime,
          deepMins: d.deepSleepMins,
          remMins: d.remSleepMins,
          hrv: d.hrv,
          rhr: d.rhr,
          steps: d.steps,
          bodyweight: d.bodyweight,
          workoutMins: d.workoutDuration,
        })),
      };
      contextBlocks.push(
        `HEALTH, SLEEP & BIOMETRICS DATA (exact real records from Kevin's biometrics & Google Health):\n${JSON.stringify(compactHealth).slice(0, 14000)}`
      );
    }

    if (workoutsCtx || workoutTemplatesCtx) {
      domainsAccessed.push('Workouts');
      contextBlocks.push(
        `WORKOUTS, PRS & MUSCLE RECOVERY:\n${JSON.stringify({
          workouts: workoutsCtx,
          templatesAndProgression: workoutTemplatesCtx,
        }).slice(0, 8000)}`
      );
    }

    if (scheduleCtx) {
      domainsAccessed.push('Calendar & Tasks');
      contextBlocks.push(
        `CALENDAR, TASKS & ELENTRA CLASSES (${addDaysToDateStr(todayStr, -1)} to ${addDaysToDateStr(todayStr, 7)}):\n${JSON.stringify(scheduleCtx).slice(0, 9000)}`
      );
    }

    if (modulesCtx) {
      contextBlocks.push(
        `UNSCHEDULED SCHOOL ONLINE MODULES:\n${JSON.stringify(modulesCtx).slice(0, 3000)}`
      );
    }

    if (studyTimerCtx) {
      domainsAccessed.push('Study Timer');
      contextBlocks.push(
        `STUDY TIMER LOGS & SUBJECT TOTALS:\n${JSON.stringify(studyTimerCtx).slice(0, 4000)}`
      );
    }

    if (habitsCtx) {
      domainsAccessed.push('Habits');
      contextBlocks.push(`HABIT TRACKER & STREAKS:\n${JSON.stringify(habitsCtx).slice(0, 3500)}`);
    }

    if (mealsCtx) {
      domainsAccessed.push('Meals & Groceries');
      contextBlocks.push(`MEAL PREP & COSTCO GROCERY LIST:\n${JSON.stringify(mealsCtx).slice(0, 4000)}`);
    }

    if (journalCtx) {
      domainsAccessed.push('Journal');
      contextBlocks.push(`RECENT DAILY JOURNAL ENTRIES (14 days):\n${JSON.stringify(journalCtx).slice(0, 5000)}`);
    }

    if (portfolioCtx) {
      domainsAccessed.push('CaRMS Portfolio');
      contextBlocks.push(`CaRMS PORTFOLIO ENTRIES:\n${JSON.stringify(portfolioCtx).slice(0, 4500)}`);
    }

    if (emailCtx) {
      domainsAccessed.push('Email Hub');
      contextBlocks.push(`UNIFIED EMAIL INBOX (Gmail, Outlook & @uwo.ca):\n${JSON.stringify(emailCtx).slice(0, 6000)}`);
    }

    if (ankiCtx) {
      domainsAccessed.push('Anki');
      contextBlocks.push(`ANKI STATUS & STATS:\n${JSON.stringify(ankiCtx).slice(0, 3000)}`);
    }

    if (weakSpotsCtx) {
      contextBlocks.push(`MED SCHOOL WEAK SPOTS & ERRATA:\n${JSON.stringify(weakSpotsCtx).slice(0, 3000)}`);
    }

    if (vaultHits.length > 0) {
      domainsAccessed.push('Clerkship Vault');
      const vaultText = vaultHits
        .map(
          (h, i) =>
            `[Vault #${i + 1} · ${h.source_type} · ${h.title}${h.slide_number ? ` Slide ${h.slide_number}` : ''}]\n${h.content.slice(0, 1200)}`
        )
        .join('\n\n');
      contextBlocks.push(`RETRIEVED CLERKSHIP KNOWLEDGE VAULT MATCHES:\n${vaultText}`);
    }

    const systemInstruction = `You are the built-in All-Access Global Gemini Assistant inside Kevin-OS (Kevin Nguyen's complete personal operating system for Schulich Medicine & Dentistry, health/sleep biometrics, workouts, tasks/calendar, study timer, habits, meal prep, daily journal, CaRMS portfolio, email, and Anki).
- Today's date: ${todayStr} (America/New_York) · Current page: ${pathname}
- You have direct read access to ALL of Kevin's live Kevin-OS data provided below. Always answer directly from his actual numbers, dates, monthly rollups, logs, tasks, workouts, emails, and notes—NEVER fabricate metrics or claim you don't have access when the data is provided below.
- When analyzing monthly/date-range health or sleep stats (e.g. November & December sleep averages), report exact averages, day counts tracked, and notable trends from the provided monthlyRollups and dailyMetrics (and if a month has 0 tracked days, state that clearly).
- Protected sleep rule: NEVER recommend scheduling between 11:00 PM and 7:00 AM.
- When answering medical school questions, ground strictly in Kevin's retrieved Clerkship Knowledge Vault slides/notes first (citing the lecture & slide number) and flag any general medical knowledge outside his slides with †.
- Keep replies concise, crisp, scannable (clean headings + bullets + **bold key numbers/terms**).`;

    const historyStr = (body.history || [])
      .slice(-10)
      .map((h) => `${h.role === 'user' ? 'Kevin' : 'Assistant'}: ${h.text}`)
      .join('\n\n');

    const promptParts = [
      ...contextBlocks,
      historyStr ? `RECENT CHAT:\n${historyStr}` : '',
      `KEVIN: ${message}`,
    ].filter(Boolean);

    const aiRes = await runGeminiInteraction({
      tier: 'in_app',
      systemInstruction,
      input: promptParts.join('\n\n'),
      temperature: 0.25,
    });

    return NextResponse.json({
      success: true,
      reply: aiRes.text,
      modelUsed: aiRes.modelUsed,
      domainsAccessed: Array.from(new Set(domainsAccessed)),
      vaultCitations: vaultHits.slice(0, 4).map((h) => ({
        id: h.id,
        title: h.title,
        subtitle: h.subtitle,
        sourceType: h.source_type,
        slideNumber: h.slide_number,
        imageUrl: h.image_url,
        panoptoUrl: h.panopto_url,
        sessionId: h.session_id,
      })),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : 'Assistant error' },
      { status: 500 }
    );
  }
}
