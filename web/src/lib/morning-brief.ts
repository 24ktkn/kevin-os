import { NextRequest } from 'next/server';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { getTodayDateStr } from '@/lib/date-utils';
import { getOsSettings } from '@/lib/habit-automations';
import { getDetectedElentraExams } from '@/lib/elentra-exams';
import { getElentraBusyBlocksForDate } from '@/lib/elentra-calendar';
import { isMissingAnkiTableError } from '@/lib/anki-utils';
import { runGeminiInteraction } from '@/lib/gemini-client';
import { GET as healthGet } from '@/app/api/health/route';
import { GET as habitsGet } from '@/app/api/habits/route';
import { GET as ankiStatsGet } from '@/app/api/anki/stats/route';
import { syncAndReconcileGoogleHealth } from '@/lib/health-reconciler';
import { MorningBriefPayload } from '@/types/digests';

export interface NtfyPushResult {
  sent: boolean;
  error?: string;
}

export async function generateCoachNoteWithAI(brief: MorningBriefPayload): Promise<string> {
  const classPhrase =
    brief.classesToday.length > 0
      ? `around your ${brief.classesToday.length} class${brief.classesToday.length === 1 ? '' : 'es'} today`
      : 'on your open schedule today';
  const fallback = brief.taper.inTaperMode
    ? `Exam Taper Mode is active (${brief.taper.nextMajorExam} in ${brief.taper.daysUntil}d). Protect your ${brief.anki?.dueRemaining || 0} Anki reviews (~${brief.anki?.estimatedMins || 0}m) first ${classPhrase}.`
    : `Readiness is ${brief.readiness?.score ?? '—'}/100 (${brief.readiness?.sleepDuration || 'sleep N/A'}). Knock out ${brief.anki?.dueRemaining || 0} Anki due cards (~${brief.anki?.estimatedMins || 0}m) and ${brief.tasksTodayCount} planned task${brief.tasksTodayCount === 1 ? '' : 's'} ${classPhrase}.`;

  const prompt = `You are Kevin-OS Morning Coach for Kevin Nguyen (Schulich medical student).
Write a crisp, motivating 2-to-3 sentence morning game plan based on today's exact numbers (no bullet spam, no greetings fluff):
- Date: ${brief.date}
- Readiness: ${
    brief.readiness
      ? `${brief.readiness.score}/100 (${brief.readiness.tier}), Sleep ${brief.readiness.sleepDuration}, HRV ${brief.readiness.hrv}ms, RHR ${brief.readiness.rhr}bpm, Wake ${brief.readiness.wakeTime}${
          brief.readiness.dataDate && brief.readiness.dataDate !== brief.date
            ? ` [last synced ${brief.readiness.dataDate}]`
            : ''
        }`
      : 'Not synced yet'
  }
- Anki Due: ${brief.anki ? `${brief.anki.dueRemaining} cards (~${brief.anki.estimatedMins}m), Streak ${brief.anki.streakDays}d` : 'N/A'}
- Exam Taper: ${brief.taper.message}
- Schulich Classes Today (${brief.classesToday.length}): ${brief.classesToday.map((c) => `${c.startTime} ${c.title}`).join('; ') || 'None'}
- Outstanding Tasks Today (${brief.tasksTodayCount}): ${brief.topTasks.map((t) => `${t.time ? t.time + ' ' : ''}${t.title}`).join('; ') || 'None'}`;

  try {
    const res = await Promise.race([
      runGeminiInteraction({
        tier: 'in_app',
        input: prompt,
        temperature: 0.35,
      }),
      new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Morning coach AI timed out')), 22_000)
      ),
    ]);
    const text = res.text?.trim();
    if (text) return text;
  } catch (err) {
    console.warn(
      'Morning brief AI coach note fallback:',
      err instanceof Error ? err.message : String(err)
    );
  }
  return fallback;
}

export async function sendNtfyNotification(params: {
  server: string;
  topic: string;
  title: string;
  body: string;
  priority?: 'default' | 'high';
  tags?: string;
}): Promise<NtfyPushResult> {
  const topic = params.topic.trim();
  if (!topic) return { sent: false, error: 'No ntfy.sh topic configured yet.' };
  const server = (params.server || 'https://ntfy.sh').replace(/\/$/, '');
  const tags = (params.tags || 'sunrise,brain')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    // Publish as JSON to the ntfy server root so UTF-8/emojis in Title/Message never fail Node's ASCII ByteString header check
    const res = await fetch(`${server}/`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        topic,
        title: params.title,
        message: params.body,
        priority: params.priority === 'high' ? 4 : 3,
        tags,
        click: 'https://kevin-os-xr4m.vercel.app',
        actions: [
          { action: 'view', label: 'Open Kevin-OS', url: 'https://kevin-os-xr4m.vercel.app' },
          { action: 'view', label: 'Open Anki', url: 'https://kevin-os-xr4m.vercel.app/anki' },
        ],
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      return {
        sent: false,
        error: `ntfy HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`,
      };
    }
    return { sent: true };
  } catch (err) {
    return { sent: false, error: err instanceof Error ? err.message : 'ntfy push failed' };
  } finally {
    clearTimeout(timer);
  }
}

export function formatPushBody(brief: MorningBriefPayload): string {
  const lines: string[] = [];
  if (brief.readiness) {
    lines.push(
      `Readiness ${brief.readiness.score}/100 (${brief.readiness.tier}) · Sleep ${brief.readiness.sleepDuration} · HRV ${brief.readiness.hrv}ms`
    );
  }
  if (brief.anki) {
    lines.push(
      `Anki: ${brief.anki.dueRemaining} due (~${brief.anki.estimatedMins}m) · Streak ${brief.anki.streakDays}d${
        brief.anki.pendingProposals > 0 ? ` · ${brief.anki.pendingProposals} AI inbox` : ''
      }`
    );
  }
  if (brief.taper.inTaperMode && brief.taper.nextMajorExam) {
    lines.push(`🔥 Exam Taper: ${brief.taper.nextMajorExam} in ${brief.taper.daysUntil}d`);
  }
  lines.push(
    `Schedule: ${brief.classesToday.length} Schulich class(es) · ${brief.tasksTodayCount} task(s) today`
  );
  lines.push('');
  lines.push(brief.coachNote);
  return lines.join('\n');
}

export async function buildMorningBrief(options?: {
  syncHealthFirst?: boolean;
}): Promise<MorningBriefPayload> {
  const todayStr = getTodayDateStr();
  const sb = supabaseAdmin || supabase;
  const settings = await getOsSettings();

  if (options?.syncHealthFirst !== false) {
    // Run a rolling 3-day dual-device reconciliation before generating the brief
    // so overnight Fitbit Air sleep/HRV and delayed Zepp syncs are always fresh.
    await syncAndReconcileGoogleHealth(3).catch((err) => {
      console.warn('Morning brief pre-sync health warning (non-fatal):', err);
    });
  }

  const [healthRes, habitsRes, ankiRes, classesToday, taperStatus, tasksRes, latestBioMeta] =
    await Promise.all([
      healthGet(new NextRequest('http://localhost/api/health'))
        .then((r) => r.json())
        .catch(() => null),
      habitsGet().then((r) => r.json()).catch(() => null),
      ankiStatsGet().then((r) => r.json()).catch(() => null),
      getElentraBusyBlocksForDate(todayStr).catch(() => []),
      getDetectedElentraExams(settings.exam_taper_days),
      sb
        ? sb
            .from('tasks')
            .select('title, due_time, calendar_name, is_completed, type')
            .eq('is_completed', false)
            .lte('due_date', todayStr)
            .order('due_time', { ascending: true, nullsFirst: false })
            .limit(30)
        : Promise.resolve({ data: [] }),
      sb
        ? sb
            .from('biometrics')
            .select('date, updated_at')
            .order('date', { ascending: false })
            .limit(1)
            .maybeSingle()
        : Promise.resolve({ data: null }),
    ]);

  const hData = healthRes?.data || null;
  const readinessObj = hData?.readiness || healthRes?.readiness || null;

  const ankiToday = ankiRes?.today || null;
  const habitsList = Array.isArray(habitsRes?.habits) ? habitsRes.habits : [];
  const habitsDone = habitsList.filter((h: { completedToday?: boolean }) => h.completedToday).length;

  const rawTasks = (tasksRes?.data || []) as Array<{
    title: string;
    due_time?: string;
    calendar_name?: string;
  }>;
  const seenTitles = new Set<string>();
  const dedupTasks = [];
  for (const t of rawTasks) {
    const clean = String(t.title || '')
      .replace(/^[^\w(]+/, '')
      .replace(/^\[Task\]\s*/i, '')
      .trim();
    const key = clean.toLowerCase();
    if (!clean || seenTitles.has(key)) continue;
    seenTitles.add(key);
    dedupTasks.push({
      title: clean,
      time: t.due_time || '',
      calendar: t.calendar_name || 'School',
    });
  }

  const scoreStr = readinessObj?.score ? `Readiness ${readinessObj.score}/100` : 'Morning Brief';
  const ankiStr = ankiToday ? `${ankiToday.total_due_remaining || 0} Anki due` : '';
  const taperTag = taperStatus.inTaperMode
    ? `🔥 Taper (${taperStatus.daysUntilNextMajorExam}d to ${taperStatus.nextMajorExam?.name})`
    : '';
  const headline = [scoreStr, ankiStr, taperTag].filter(Boolean).join(' · ');

  const brief: MorningBriefPayload = {
    date: todayStr,
    generatedAt: new Date().toISOString(),
    headline,
    coachNote: '',
    readiness: hData
      ? {
          score: readinessObj?.score ?? 0,
          tier: readinessObj?.tier ?? 'Good',
          sleepDuration: hData.sleep_duration || 'No data',
          sleepHours: Number(hData.sleep_hours || 0),
          hrv: Number(hData.hrv || 0),
          rhr: Number(hData.rhr || 0),
          wakeTime: hData.wake_time || 'No data',
          dataDate: readinessObj?.dataDate || hData.raw_date || null,
          biometricsUpdatedAt: latestBioMeta?.data?.updated_at || null,
        }
      : null,
    anki: ankiToday
      ? {
          dueRemaining: Number(ankiToday.total_due_remaining || 0),
          reviewDue: Number(ankiToday.review_due_remaining || 0),
          learningRem: Number(ankiToday.learning_remaining || 0),
          estimatedMins: Number(ankiRes?.studyPlan?.rawEstimatedMins || 0),
          streakDays: Number(ankiToday.streak_days || 0),
          pendingProposals: Number(ankiRes?.pendingProposalsCount || 0),
        }
      : null,
    taper: {
      inTaperMode: taperStatus.inTaperMode,
      nextMajorExam: taperStatus.nextMajorExam?.name || null,
      daysUntil: taperStatus.daysUntilNextMajorExam,
      examDate: taperStatus.nextMajorExam?.examDate || null,
      message: taperStatus.taperMessage,
    },
    classesToday: classesToday.map((c) => ({
      title: c.title,
      startTime: c.startTime12h,
      endTime: c.endTime12h,
    })),
    tasksTodayCount: dedupTasks.length,
    topTasks: dedupTasks.slice(0, 5),
    habitsCompletedCount: habitsDone,
    habitsTotalCount: habitsList.length || 4,
  };

  brief.coachNote = await generateCoachNoteWithAI(brief);
  return brief;
}

/**
 * Determines whether today's cached morning brief is stale because newer overnight
 * biometrics (sleep, HRV, RHR) arrived since it was generated (e.g., if the brief
 * was first cached at 1-4 AM before Kevin woke up).
 */
export async function isCachedBriefStale(cachedBrief: MorningBriefPayload): Promise<boolean> {
  const sb = supabaseAdmin || supabase;
  if (!sb) return false;

  // Legacy cached rows without dataDate should refresh once so they adopt the new readiness & date tracking
  if (!cachedBrief.readiness?.dataDate) {
    return true;
  }

  const { data: latestBio } = await sb
    .from('biometrics')
    .select('date, sleep_hours, hrv, rhr, updated_at')
    .order('date', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!latestBio) return false;

  // Newer day of biometrics synced since brief was built
  if (String(latestBio.date) > String(cachedBrief.readiness.dataDate)) {
    return true;
  }

  // Same date, but sleep/HRV/RHR updated meaningfully after brief was generated
  if (
    latestBio.updated_at &&
    cachedBrief.generatedAt &&
    new Date(latestBio.updated_at).getTime() > new Date(cachedBrief.generatedAt).getTime()
  ) {
    const sleepChanged =
      Math.abs(Number(latestBio.sleep_hours || 0) - Number(cachedBrief.readiness.sleepHours || 0)) >= 0.05;
    const hrvChanged =
      Math.round(Number(latestBio.hrv || 0)) !== Math.round(Number(cachedBrief.readiness.hrv || 0));
    const rhrChanged =
      Math.round(Number(latestBio.rhr || 0)) !== Math.round(Number(cachedBrief.readiness.rhr || 0));
    if (sleepChanged || hrvChanged || rhrChanged) {
      return true;
    }
  }

  return false;
}

/**
 * Generates (or refreshes) today's Morning Brief and optionally pushes it via ntfy.sh.
 * Used by BOTH the HTTP route (`POST /api/brief/morning`) and the private Vercel Schedule
 * (`POST /api/schedules/morning-brief`). Always preserves `pushed_via_ntfy = true` once sent.
 */
export async function executeMorningBriefPush(params: {
  wantsPush: boolean;
  skipIfAlreadyPushed: boolean;
  ntfyTopicOverride?: string;
  ntfyServerOverride?: string;
}): Promise<{
  skipped?: boolean;
  reason?: string;
  brief?: MorningBriefPayload;
  pushResult?: NtfyPushResult;
}> {
  const settings = await getOsSettings();
  const todayStr = getTodayDateStr();
  const digestId = `morning:${todayStr}`;
  const sb = supabaseAdmin || supabase;

  let existingPushed = false;
  let existingPushedAt: string | null = null;

  if (sb) {
    const { data: existing } = await sb
      .from('os_digests')
      .select('pushed_via_ntfy, pushed_at')
      .eq('id', digestId)
      .maybeSingle();
    existingPushed = Boolean(existing?.pushed_via_ntfy);
    existingPushedAt = existing?.pushed_at || null;
  }

  if (params.skipIfAlreadyPushed && params.wantsPush) {
    if (!settings.morning_brief_enabled) {
      return { skipped: true, reason: 'Morning brief disabled in os_settings.' };
    }
    if (existingPushed) {
      return {
        skipped: true,
        reason: `Already pushed morning brief for ${todayStr}.`,
      };
    }
  }

  const brief = await buildMorningBrief({ syncHealthFirst: true });
  let pushResult: NtfyPushResult = { sent: false };

  if (params.wantsPush) {
    const topic = (params.ntfyTopicOverride || settings.ntfy_topic || '').trim();
    const server = (params.ntfyServerOverride || settings.ntfy_server || 'https://ntfy.sh').trim();
    pushResult = await sendNtfyNotification({
      server,
      topic,
      title: `Kevin-OS · ${brief.headline}`,
      body: formatPushBody(brief),
      priority: brief.taper.inTaperMode ? 'high' : 'default',
      tags: brief.taper.inTaperMode ? 'fire,brain' : 'sunrise,brain',
    });
  }

  const nowIso = new Date().toISOString();
  const finalPushed = Boolean(existingPushed || pushResult.sent);
  const finalPushedAt = pushResult.sent ? nowIso : existingPushedAt;

  if (sb) {
    const { error: uErr } = await sb.from('os_digests').upsert(
      {
        id: digestId,
        digest_type: 'morning',
        date: todayStr,
        headline: brief.headline,
        summary_text: brief.coachNote,
        payload_json: brief,
        pushed_via_ntfy: finalPushed,
        pushed_at: finalPushedAt,
        updated_at: nowIso,
      },
      { onConflict: 'id' }
    );
    if (uErr && !isMissingAnkiTableError(uErr)) {
      console.warn('os_digests upsert warning:', uErr.message);
    }
  }

  return {
    brief: {
      ...brief,
      pushedViaNtfy: finalPushed,
      pushedAt: finalPushedAt,
    },
    pushResult,
  };
}
