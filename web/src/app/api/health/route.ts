import { NextRequest, NextResponse } from 'next/server';
import { getGoogleSheetsClient, SPREADSHEET_ID } from '@/lib/google-sheets';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  parseSleepDuration as baseParseSleep,
  formatDisplayTime as baseFormatTime,
  getCalendarDateString,
} from '@/lib/date-utils';
import { syncAndReconcileGoogleHealth } from '@/lib/health-reconciler';
import { computeDailyReadiness } from '@/lib/readiness';

export const dynamic = 'force-dynamic';

export function parseSleepDuration(val: string | number | undefined): { text: string; hours: number } {
  const parsed = baseParseSleep(val);
  if (parsed.hours <= 0) {
    return { text: 'No data', hours: 0 };
  }
  return parsed;
}

export function formatDisplayTime(str?: string): string {
  if (!str || str === '0' || str.toLowerCase() === 'nan') return 'No data';
  try {
    const cleaned = String(str).replace(/\u202f/g, ' ').replace(/\s+at\s+/i, ' ').trim();
    const d = new Date(cleaned);
    if (!isNaN(d.getTime())) {
      return d.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true,
        timeZone: 'America/New_York',
      });
    }
    const timeMatch = cleaned.match(/\b(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)\b/i);
    if (timeMatch) return timeMatch[1].trim();
    return baseFormatTime(str, 'No data');
  } catch {
    return str;
  }
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url);
    const requestedDate = url.searchParams.get('date')?.trim();

    const sb = supabaseAdmin || supabase;
    const todayEastern = getCalendarDateString(undefined, 'America/New_York');

    // 1. Primary: Load from Supabase biometrics (and auto-sync from Google Health if today's sleep is not yet recorded)
    if (sb) {
      try {
        let query = sb.from('biometrics').select('*');
        if (requestedDate) {
          query = query.eq('date', requestedDate);
        } else {
          query = query.order('date', { ascending: false }).limit(1);
        }

        const { data: initialRecords, error } = await query;
        let records = initialRecords;
        const firstRow = !error && records && records.length > 0 ? records[0] : null;
        const needsMorningGoogleSync =
          !requestedDate &&
          (!firstRow ||
            String(firstRow.date).trim() < todayEastern ||
            !(Number(firstRow.sleep_hours) > 0));

        if (needsMorningGoogleSync) {
          try {
            const syncRes = await syncAndReconcileGoogleHealth(3);
            if (syncRes.syncedCount > 0) {
              const refreshed = await sb
                .from('biometrics')
                .select('*')
                .order('date', { ascending: false })
                .limit(1);
              if (!refreshed.error && refreshed.data && refreshed.data.length > 0) {
                records = refreshed.data;
              }
            }
          } catch {
            // Non-fatal if Google Health has no new records yet
          }
        }

        if (!error && records && records.length > 0) {
          const target = records[0];

          // Fetch latest valid bodyweight if current day's bodyweight was not logged
          let bodyweight = parseFloat(String(target.bodyweight || '0')) || 0;
          if (bodyweight <= 50 || bodyweight >= 400) {
            const { data: latestWeight } = await sb
              .from('biometrics')
              .select('bodyweight')
              .gt('bodyweight', 50)
              .lt('bodyweight', 400)
              .order('date', { ascending: false })
              .limit(1)
              .maybeSingle();
            if (latestWeight?.bodyweight) {
              bodyweight = parseFloat(String(latestWeight.bodyweight));
            } else {
              bodyweight = 170.0;
            }
          }

          const rawDateStr = String(target.date).trim();
          let formattedDate = rawDateStr;
          try {
            const d = new Date(rawDateStr + 'T12:00:00');
            formattedDate = d.toLocaleDateString('en-US', {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
              timeZone: 'America/New_York',
            });
          } catch {
            // keep raw string
          }

          const sleepParsed = parseSleepDuration(target.sleep_duration || target.sleep_hours);
          const rawSteps = parseInt(String(target.steps || '0'), 10) || 0;
          const rawHrv = parseFloat(String(target.hrv || '0')) || 0;
          const rawRhr = parseFloat(String(target.rhr || '0')) || 0;
          const wakeTime = String(target.wake_time || '').trim();
          const sleepTime = String(target.sleep_time || '').trim();
          const workoutCal = parseFloat(String(target.workout_calories || '0')) || 0;
          const workoutDur = parseFloat(String(target.workout_duration || '0')) || 0;

          // Compute Daily Readiness Score (0-100) using rolling 14-day personal biometrics baseline
          const { data: recent16 } = await sb
            .from('biometrics')
            .select(
              'date, sleep_hours, deep_sleep_mins, rem_sleep_mins, sleep_efficiency, hrv, rhr, steps, workout_duration, workout_calories, spo2_pct, skin_temp_delta_c'
            )
            .lte('date', rawDateStr)
            .order('date', { ascending: false })
            .limit(16);

          const readiness = computeDailyReadiness(recent16 || [target]);

          return NextResponse.json({
            success: true,
            data: {
              date: formattedDate,
              raw_date: rawDateStr,
              steps: rawSteps,
              steps_goal: 10000,
              steps_percentage: Math.min(100, Math.round((rawSteps / 10000) * 100)),
              hrv: Math.round(rawHrv),
              sleep_duration: sleepParsed.text,
              sleep_hours: sleepParsed.hours || Number(target.sleep_hours) || 0,
              sleep_time: formatDisplayTime(sleepTime),
              wake_time: formatDisplayTime(wakeTime),
              rhr: Math.round(rawRhr),
              bodyweight,
              workout_calories: Math.round(workoutCal),
              workout_duration: Math.round(workoutDur),
              deep_sleep_mins: target.deep_sleep_mins != null ? Math.round(Number(target.deep_sleep_mins)) : null,
              rem_sleep_mins: target.rem_sleep_mins != null ? Math.round(Number(target.rem_sleep_mins)) : null,
              light_sleep_mins: target.light_sleep_mins != null ? Math.round(Number(target.light_sleep_mins)) : null,
              awake_sleep_mins: target.awake_sleep_mins != null ? Math.round(Number(target.awake_sleep_mins)) : null,
              sleep_efficiency: target.sleep_efficiency != null ? Number(target.sleep_efficiency) : null,
              spo2_pct: target.spo2_pct != null ? Number(target.spo2_pct) : null,
              skin_temp_delta_c: target.skin_temp_delta_c != null ? Number(target.skin_temp_delta_c) : null,
              flights_climbed: target.flights_climbed != null ? Number(target.flights_climbed) : null,
              workout_count: Number(target.workout_count || 0),
              bicep_calibration_ratio:
                target.bicep_calibration_ratio != null ? Number(target.bicep_calibration_ratio) : null,
              hr_drift_alert: Boolean(target.hr_drift_alert),
              sources_used: target.sources_used || {},
              readiness,
            },
            readiness,
          });
        } else if (!error && requestedDate) {
          return NextResponse.json({ success: true, data: null });
        }
      } catch (sbErr) {
        console.warn('Supabase biometrics fetch warning:', sbErr);
      }
    }

    // 2. Fallback to Google Sheets
    const sheets = getGoogleSheetsClient();
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId: SPREADSHEET_ID,
      range: 'health_metrics!A1:J1000',
    });

    const rows = res.data.values;
    if (!rows || rows.length < 2) {
      return NextResponse.json({
        success: true,
        data: null,
        message: 'No health metrics found',
      });
    }

    const headers = rows[0].map((h: string) => String(h).trim().toLowerCase());
    const dateIdx = headers.indexOf('date');
    const stepsIdx = headers.indexOf('steps');
    const hrvIdx = headers.indexOf('hrv');
    const sleepIdx = headers.indexOf('sleep duration');
    const rhrIdx = headers.indexOf('rhr');
    const weightIdx = headers.indexOf('bodyweight');
    const wakeIdx = headers.indexOf('wake time');
    const sleepTimeIdx = headers.indexOf('sleep time');
    const wCalIdx = headers.indexOf('workout calories');
    const wDurIdx = headers.indexOf('workout duration');

    const dataRows = rows.slice(1).filter((r) => r[dateIdx] && String(r[dateIdx]).trim() !== '');
    if (dataRows.length === 0) {
      return NextResponse.json({ success: true, data: null });
    }

    let targetRow = dataRows[dataRows.length - 1];
    if (requestedDate) {
      const match = dataRows.find((r) => String(r[dateIdx]).trim() === requestedDate);
      if (!match) {
        return NextResponse.json({ success: true, data: null });
      }
      targetRow = match;
    }

    let bodyweight = 170.0;
    for (let i = dataRows.length - 1; i >= 0; i--) {
      const val = parseFloat(String(dataRows[i][weightIdx]));
      if (!isNaN(val) && val > 50 && val < 400) {
        bodyweight = val;
        break;
      }
    }

    const rawSteps = parseInt(String(targetRow[stepsIdx] || '0').replace(/,/g, ''), 10) || 0;
    const rawHrv = parseFloat(String(targetRow[hrvIdx] || '0')) || 0;
    const sleepParsed = parseSleepDuration(targetRow[sleepIdx]);
    const rawRhr = parseFloat(String(targetRow[rhrIdx] || '0')) || 0;
    const wakeTime = String(targetRow[wakeIdx] || '').trim();
    const sleepTime = String(targetRow[sleepTimeIdx] || '').trim();
    const workoutCal = parseFloat(String(targetRow[wCalIdx] || '0')) || 0;
    const workoutDur = parseFloat(String(targetRow[wDurIdx] || '0')) || 0;

    const rawDateStr = String(targetRow[dateIdx]).trim();
    let formattedDate = rawDateStr;
    try {
      const d = new Date(rawDateStr + 'T12:00:00');
      formattedDate = d.toLocaleDateString('en-US', {
        weekday: 'short',
        month: 'short',
        day: 'numeric',
        timeZone: 'America/New_York',
      });
    } catch {
      // keep raw string
    }

    return NextResponse.json({
      success: true,
      data: {
        date: formattedDate,
        raw_date: rawDateStr,
        steps: rawSteps,
        steps_goal: 10000,
        steps_percentage: Math.min(100, Math.round((rawSteps / 10000) * 100)),
        hrv: Math.round(rawHrv),
        sleep_duration: sleepParsed.text,
        sleep_hours: sleepParsed.hours,
        sleep_time: formatDisplayTime(sleepTime),
        wake_time: formatDisplayTime(wakeTime),
        rhr: Math.round(rawRhr),
        bodyweight,
        workout_calories: Math.round(workoutCal),
        workout_duration: Math.round(workoutDur),
      },
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown error';
    console.error('Error fetching health metrics:', errorMsg);
    return NextResponse.json({ error: errorMsg }, { status: 500 });
  }
}

export { POST } from './sync/route';
