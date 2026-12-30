import { google } from 'googleapis';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import { addDaysToDateStr, DEFAULT_TIMEZONE, getTodayDateStr, getTimezoneOffsetStr } from '@/lib/date-utils';
import {
  GoogleHealthRawBundle,
  HealthSourceDevice,
  RawDailyBaselineInput,
  RawHealthSampleInput,
  RawWorkoutInput,
} from '@/lib/health-types';
import fs from 'fs';
import path from 'path';

export const SYSTEM_HEALTH_TOKEN_UID = '__system_google_health_token__';
export const GOOGLE_HEALTH_BASE_URL = 'https://health.googleapis.com/v4';
export const OAUTH_PLAYGROUND_REDIRECT = 'https://developers.google.com/oauthplayground';

export const GOOGLE_HEALTH_SCOPES = [
  'https://www.googleapis.com/auth/googlehealth.activity_and_fitness.readonly',
  'https://www.googleapis.com/auth/googlehealth.sleep.readonly',
  'https://www.googleapis.com/auth/googlehealth.health_metrics_and_measurements.readonly',
];

function cleanEnvVal(val?: string): string {
  return (val || '').replace(/^["']|["']$/g, '').trim();
}

let runtimeHealthRefreshToken = '';
let runtimeHealthClientId = '';
let runtimeHealthClientSecret = '';
let lastHealthTokenDbCheckMs = 0;

export function getGoogleHealthOAuthConfig() {
  const clientId = cleanEnvVal(
    runtimeHealthClientId ||
      process.env.GOOGLE_HEALTH_CLIENT_ID ||
      process.env.GOOGLE_TASKS_CLIENT_ID
  );
  const clientSecret = cleanEnvVal(
    runtimeHealthClientSecret ||
      process.env.GOOGLE_HEALTH_CLIENT_SECRET ||
      process.env.GOOGLE_TASKS_CLIENT_SECRET
  );
  const authUrl = clientId
    ? `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(
        clientId
      )}&redirect_uri=${encodeURIComponent(
        OAUTH_PLAYGROUND_REDIRECT
      )}&response_type=code&scope=${encodeURIComponent(
        GOOGLE_HEALTH_SCOPES.join(' ')
      )}&access_type=offline&prompt=consent`
    : '';

  return { clientId, clientSecret, authUrl };
}

/**
 * Persists the Google Health OAuth refresh token (and OAuth client credentials) to Supabase and local .env.local.
 */
export async function saveGoogleHealthRefreshToken(newToken: string): Promise<void> {
  const cleaned = cleanEnvVal(newToken);
  if (!cleaned) return;

  runtimeHealthRefreshToken = cleaned;
  lastHealthTokenDbCheckMs = Date.now();

  const { clientId, clientSecret } = getGoogleHealthOAuthConfig();
  const payloadStr =
    clientId && clientSecret
      ? JSON.stringify({ refreshToken: cleaned, clientId, clientSecret })
      : cleaned;

  const sb = supabaseAdmin || supabase;
  if (sb) {
    try {
      await sb.from('school_items').upsert({
        uid: SYSTEM_HEALTH_TOKEN_UID,
        title: 'System Google Health OAuth Token',
        category: 'system',
        is_completed: false,
        is_scheduled: false,
        target_calendar: payloadStr,
        updated_at: new Date().toISOString(),
      });
    } catch (err) {
      console.warn('Could not persist Google Health refresh token to Supabase:', err);
    }
  }

  try {
    const envPath = path.join(process.cwd(), '.env.local');
    if (fs.existsSync(envPath)) {
      const content = fs.readFileSync(envPath, 'utf8');
      if (content.includes('GOOGLE_HEALTH_REFRESH_TOKEN=')) {
        const updated = content.replace(
          /^GOOGLE_HEALTH_REFRESH_TOKEN=.*$/m,
          `GOOGLE_HEALTH_REFRESH_TOKEN="${cleaned}"`
        );
        fs.writeFileSync(envPath, updated, 'utf8');
      } else {
        fs.appendFileSync(envPath, `\nGOOGLE_HEALTH_REFRESH_TOKEN="${cleaned}"\n`, 'utf8');
      }
    }
  } catch {
    // Ignore on read-only serverless filesystems
  }
}

/**
 * Loads the Google Health refresh token (and OAuth client credentials if bundled) from Supabase or environment variables.
 */
export async function loadGoogleHealthRefreshTokenFromDb(force = false): Promise<string> {
  const now = Date.now();
  if (!force && runtimeHealthRefreshToken && now - lastHealthTokenDbCheckMs < 60_000) {
    return runtimeHealthRefreshToken;
  }

  const sb = supabaseAdmin || supabase;
  if (sb) {
    try {
      const { data } = await sb
        .from('school_items')
        .select('target_calendar')
        .eq('uid', SYSTEM_HEALTH_TOKEN_UID)
        .maybeSingle();

      lastHealthTokenDbCheckMs = now;
      if (data?.target_calendar) {
        const raw = String(data.target_calendar).trim();
        if (raw.startsWith('{')) {
          try {
            const parsed = JSON.parse(raw);
            if (parsed.refreshToken) runtimeHealthRefreshToken = cleanEnvVal(parsed.refreshToken);
            if (parsed.clientId) runtimeHealthClientId = cleanEnvVal(parsed.clientId);
            if (parsed.clientSecret) runtimeHealthClientSecret = cleanEnvVal(parsed.clientSecret);
          } catch {
            runtimeHealthRefreshToken = cleanEnvVal(raw);
          }
        } else {
          const dbToken = cleanEnvVal(raw);
          if (dbToken) {
            runtimeHealthRefreshToken = dbToken;
          }
        }
      }
    } catch {
      // Ignore DB lookup errors
    }
  }

  return runtimeHealthRefreshToken || cleanEnvVal(process.env.GOOGLE_HEALTH_REFRESH_TOKEN);
}

/**
 * Returns a fresh OAuth2 access token for the Google Health API v4.
 */
export async function getGoogleHealthAccessTokenAsync(forceReload = false): Promise<{
  accessToken: string | null;
  hasCredentials: boolean;
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  authUrl: string;
  error?: string;
}> {
  const refreshToken = await loadGoogleHealthRefreshTokenFromDb(forceReload);
  const { clientId, clientSecret, authUrl } = getGoogleHealthOAuthConfig();

  if (!clientId || !clientSecret || !refreshToken) {
    return {
      accessToken: null,
      hasCredentials: false,
      clientId,
      clientSecret,
      refreshToken,
      authUrl,
      error: !refreshToken
        ? 'Google Health has not been authorized yet.'
        : 'Missing OAuth Client ID or Secret.',
    };
  }

  try {
    const oauth2Client = new google.auth.OAuth2(
      clientId,
      clientSecret,
      OAUTH_PLAYGROUND_REDIRECT
    );
    oauth2Client.setCredentials({ refresh_token: refreshToken });
    const tokenRes = await oauth2Client.getAccessToken();
    const accessToken = tokenRes?.token || null;

    if (!accessToken) {
      return {
        accessToken: null,
        hasCredentials: true,
        clientId,
        clientSecret,
        refreshToken,
        authUrl,
        error: 'Failed to obtain access token from Google Health refresh token.',
      };
    }

    return {
      accessToken,
      hasCredentials: true,
      clientId,
      clientSecret,
      refreshToken,
      authUrl,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      accessToken: null,
      hasCredentials: true,
      clientId,
      clientSecret,
      refreshToken,
      authUrl,
      error: msg,
    };
  }
}

/**
 * Verifies that an access token can successfully query the Google Health v4 API.
 */
export async function verifyGoogleHealthToken(accessToken: string): Promise<{
  ok: boolean;
  identity?: Record<string, unknown>;
  error?: string;
}> {
  try {
    const res = await fetch(
      `${GOOGLE_HEALTH_BASE_URL}/users/me/dataTypes/daily-resting-heart-rate/dataPoints?pageSize=1`,
      {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
        cache: 'no-store',
      }
    );

    if (res.ok) {
      const data = await res.json().catch(() => ({}));
      return { ok: true, identity: data };
    }

    const errJson = await res.json().catch(() => ({}));
    const errMsg =
      errJson?.error?.message ||
      errJson?.error_description ||
      `HTTP ${res.status} ${res.statusText}`;
    return { ok: false, error: errMsg };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface GoogleHealthDailySummary {
  date: string;
  steps?: number;
  rhr?: number;
  hrv?: number;
  weight?: number;
  sleep?: number;
  sleepTime?: string;
  wakeTime?: string;
  workoutCalories?: number;
  workoutDuration?: number;
  deepSleepMins?: number | null;
  remSleepMins?: number | null;
  lightSleepMins?: number | null;
  awakeSleepMins?: number | null;
  sleepEfficiency?: number | null;
  spo2Pct?: number | null;
  skinTempDeltaC?: number | null;
  flightsClimbed?: number | null;
  workoutCount?: number;
}

export interface GoogleHealthDataSource {
  platform?: string;
  recordingMethod?: string;
  device?: {
    formFactor?: string;
    displayName?: string;
    manufacturer?: string;
  };
  application?: {
    packageName?: string;
    displayName?: string;
  };
}

export interface ClassifiedDataSource {
  device: HealthSourceDevice | null; // null => aggregator echo that MUST be dropped
  platform: string;
  app: string;
  summaryKey: string;
}

/**
 * Maps a Google Health API v4 `dataSource` provenance block into a canonical Kevin-OS device key.
 * Returns `device: null` for aggregator echoes (e.g. Fitbit Air written to Apple Health and echoed
 * back into Google Health under `platform: HEALTH_KIT`).
 */
export function classifyGoogleHealthDataSource(
  ds?: GoogleHealthDataSource | null
): ClassifiedDataSource {
  const platform = String(ds?.platform || '').toUpperCase();
  const recordingMethod = String(ds?.recordingMethod || '').toUpperCase();
  const pkg = String(ds?.application?.packageName || '').trim();
  const appName = String(ds?.application?.displayName || '').trim();
  const devName = String(ds?.device?.displayName || '').trim();
  const mfg = String(ds?.device?.manufacturer || '').trim();
  const formFactor = String(ds?.device?.formFactor || '').toUpperCase();

  const app = pkg || appName || devName || platform || 'unknown';
  const combined = `${pkg} ${appName} ${devName} ${mfg}`.toLowerCase();
  const summaryKey = `${platform || 'UNKNOWN'}:${pkg || devName || formFactor || 'default'}`;

  // 1. Strip Apple Health -> Google Health echo loops of Fitbit / Google Health
  if (
    platform === 'HEALTH_KIT' &&
    /(fitbit|google\.health|google\.fit|com\.google\.android\.apps\.fitness|com\.google\.health)/i.test(
      combined
    )
  ) {
    return { device: null, platform, app, summaryKey: `ECHO:${summaryKey}` };
  }

  // 2. Native Fitbit / Google wearable stream
  if (platform === 'FITBIT') {
    if (recordingMethod === 'MANUAL') {
      return { device: 'manual', platform, app: devName || 'Fitbit Manual', summaryKey };
    }
    return { device: 'fitbit_air', platform, app: devName || 'Fitbit Air', summaryKey };
  }

  // 3. Amazfit Balance 2 via Zepp -> Apple Health (`com.huami.watch` / zepp / amazfit)
  if (/(huami|zepp|amazfit)/i.test(combined)) {
    return { device: 'amazfit_balance_2', platform, app: pkg || 'com.huami.watch', summaryKey };
  }

  // 4. Strength logger apps synced via Apple Health (`com.hevyapp.hevy`, `ch.opengym.app`)
  if (/(hevy|opengym)/i.test(combined)) {
    return { device: 'hevy', platform, app: pkg || appName || 'strength_logger', summaryKey };
  }

  // 5. Smart scales synced via Apple Health (`com.qingniu.arboleaf`, Withings, Renpho, etc.)
  if (/(arboleaf|qingniu|withings|renpho|eufy|wyze|fitdays|garmin.*index)/i.test(combined)) {
    return { device: 'scale', platform, app: pkg || appName || 'scale', summaryKey };
  }

  // 6. iPhone native HealthKit sensor (`com.apple.health` + PHONE formFactor or iPhone name)
  if (
    formFactor === 'PHONE' ||
    (pkg.toLowerCase() === 'com.apple.health' && /iphone/i.test(devName))
  ) {
    // Third-party apps running on iPhone (e.g. timeatlaslabs.com.Pat) stay 'other' unless Apple Health
    if (pkg && !pkg.toLowerCase().startsWith('com.apple.health')) {
      return { device: 'other', platform, app: pkg, summaryKey };
    }
    return { device: 'iphone', platform, app: pkg || 'com.apple.health', summaryKey };
  }

  // 7. Legacy Apple Watch via Apple Health (`com.apple.health` + Apple Inc. without PHONE formFactor)
  if (
    platform === 'HEALTH_KIT' &&
    pkg.toLowerCase() === 'com.apple.health' &&
    (/apple\s*watch/i.test(devName) || (/apple/i.test(mfg) && formFactor !== 'PHONE') || !devName)
  ) {
    return { device: 'apple_watch', platform, app: pkg, summaryKey };
  }

  if (recordingMethod === 'MANUAL') {
    return { device: 'manual', platform, app, summaryKey };
  }

  return { device: 'other', platform, app, summaryKey };
}

export function toEasternDateStr(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (isNaN(d.getTime())) return '';
  return d.toLocaleDateString('en-CA', { timeZone: DEFAULT_TIMEZONE });
}

export function toEasternTime12h(dateInput: Date | string): string {
  const d = typeof dateInput === 'string' ? new Date(dateInput) : dateInput;
  if (isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: DEFAULT_TIMEZONE,
  });
}

function parseCivilDateObj(obj: unknown): string {
  if (!obj) return '';
  if (typeof obj === 'string') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(obj.trim())) return obj.trim();
    return toEasternDateStr(obj);
  }
  const o = obj as Record<string, unknown>;
  const d = (o.date || o) as Record<string, unknown>;
  if (d && typeof d.year === 'number' && typeof d.month === 'number' && typeof d.day === 'number') {
    return `${d.year}-${String(d.month).padStart(2, '0')}-${String(d.day).padStart(2, '0')}`;
  }
  if (typeof o.physicalTime === 'string') return toEasternDateStr(o.physicalTime);
  if (o.civilTime) return parseCivilDateObj(o.civilTime);
  return '';
}

function parseDurationSeconds(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.round(val);
  if (typeof val === 'string') {
    const n = parseFloat(val.replace(/s$/i, ''));
    if (Number.isFinite(n) && n > 0) return Math.round(n);
  }
  return 0;
}

function extractPointId(name?: string | null): string {
  if (!name) return '';
  const parts = String(name).split('/');
  return parts[parts.length - 1] || String(name);
}

async function fetchHealthEndpoint(
  accessToken: string,
  pathAndQuery: string,
  init?: RequestInit
): Promise<Record<string, unknown>> {
  const url = `${GOOGLE_HEALTH_BASE_URL}${pathAndQuery}`;
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: 'application/json',
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  });

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Google Health API ${res.status} on ${pathAndQuery}: ${text.slice(0, 240)}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

/**
 * Fetches all pages of a Google Health v4 `dataPoints` or `dataPoints:reconcile` endpoint,
 * stopping early if `stopBeforeDate` is supplied and an entire page falls older than it.
 */
async function fetchPaginatedPoints(
  accessToken: string,
  basePathAndQuery: string,
  options: {
    maxPages?: number;
    stopBeforeDate?: string;
    extractDate?: (dp: Record<string, unknown>) => string;
  } = {}
): Promise<Record<string, unknown>[]> {
  const maxPages = options.maxPages ?? 8;
  const all: Record<string, unknown>[] = [];
  let pageToken = '';

  for (let page = 0; page < maxPages; page++) {
    const sep = basePathAndQuery.includes('?') ? '&' : '?';
    const url = pageToken
      ? `${basePathAndQuery}${sep}pageToken=${encodeURIComponent(pageToken)}`
      : basePathAndQuery;

    const data = await fetchHealthEndpoint(accessToken, url);
    const pts = Array.isArray(data.dataPoints)
      ? (data.dataPoints as Record<string, unknown>[])
      : Array.isArray(data.reconciledDataPoints)
        ? (data.reconciledDataPoints as Record<string, unknown>[])
        : [];

    if (pts.length === 0) break;
    all.push(...pts);

    // Early-stop for newest-first endpoints without server-side date filters
    if (options.stopBeforeDate && options.extractDate) {
      let newestOnPage = '';
      for (const p of pts) {
        const dStr = options.extractDate(p);
        if (dStr && dStr > newestOnPage) newestOnPage = dStr;
      }
      if (newestOnPage && newestOnPage < options.stopBeforeDate) {
        break;
      }
    }

    pageToken = typeof data.nextPageToken === 'string' ? data.nextPageToken : '';
    if (!pageToken) break;
  }

  return all;
}

interface ParsedSleepSession {
  localDate: string;
  sourceDevice: HealthSourceDevice;
  dataPointId: string;
  asleepMins: number;
  inSleepPeriodMins: number;
  deepMins: number | null;
  remMins: number | null;
  lightMins: number | null;
  awakeMins: number | null;
  efficiency: number | null;
  sleepTime12h: string;
  wakeTime12h: string;
  bedtimeIso: string;
  waketimeIso: string;
  isMainSleep: boolean;
  isNap: boolean;
  sourceApp: string;
}

function parseSleepDataPoint(
  dp: Record<string, unknown>,
  sourceDevice: HealthSourceDevice,
  sourceApp: string
): ParsedSleepSession | null {
  const sl = (dp.sleep || dp) as Record<string, unknown>;
  const iv = (sl.interval || {}) as Record<string, unknown>;
  const startRaw = String(iv.startTime || sl.startTime || '');
  const endRaw = String(iv.endTime || sl.endTime || '');
  if (!startRaw || !endRaw) return null;

  const startDate = new Date(startRaw);
  const endDate = new Date(endRaw);
  if (isNaN(startDate.getTime()) || isNaN(endDate.getTime()) || endDate <= startDate) return null;

  const localDate = toEasternDateStr(endDate);
  if (!localDate) return null;

  const metadata = (sl.metadata || {}) as Record<string, unknown>;
  const isMainSleep = Boolean(metadata.mainSleep);
  const isNap = Boolean(metadata.nap);

  const summary = (sl.summary || sl.sleepSummary || {}) as Record<string, unknown>;
  let deepMins: number | null = null;
  let remMins: number | null = null;
  let lightMins: number | null = null;
  let awakeMins: number | null = null;

  if (Array.isArray(summary.stagesSummary)) {
    for (const st of summary.stagesSummary as Array<Record<string, unknown>>) {
      const t = String(st.type || st.stage || '').toUpperCase();
      const mins = parseFloat(String(st.minutes ?? 0));
      if (!Number.isFinite(mins)) continue;
      if (t === 'DEEP') deepMins = (deepMins ?? 0) + mins;
      else if (t === 'REM') remMins = (remMins ?? 0) + mins;
      else if (t === 'LIGHT' || t === 'CORE') lightMins = (lightMins ?? 0) + mins;
      else if (t === 'AWAKE' || t === 'WAKE') awakeMins = (awakeMins ?? 0) + mins;
    }
  } else if (Array.isArray(sl.stages) && sl.stages.length > 0) {
    let deepMs = 0;
    let remMs = 0;
    let lightMs = 0;
    let awakeMs = 0;
    for (const st of sl.stages as Array<Record<string, unknown>>) {
      const t = String(st.type || st.stage || '').toUpperCase();
      const stIv = (st.interval || st) as Record<string, unknown>;
      const sMs = new Date(String(stIv.startTime || '')).getTime();
      const eMs = new Date(String(stIv.endTime || '')).getTime();
      if (isNaN(sMs) || isNaN(eMs) || eMs <= sMs) continue;
      const dur = eMs - sMs;
      if (t === 'DEEP') deepMs += dur;
      else if (t === 'REM') remMs += dur;
      else if (t === 'LIGHT' || t === 'CORE') lightMs += dur;
      else if (t.includes('AWAKE') || t === 'WAKE' || t.includes('OUT_OF_BED')) awakeMs += dur;
    }
    if (deepMs > 0) deepMins = Math.round(deepMs / 60_000);
    if (remMs > 0) remMins = Math.round(remMs / 60_000);
    if (lightMs > 0) lightMins = Math.round(lightMs / 60_000);
    if (awakeMs > 0) awakeMins = Math.round(awakeMs / 60_000);
  }

  let asleepMins = parseFloat(String(summary.minutesAsleep ?? sl.minutesAsleep ?? 0)) || 0;
  if (asleepMins <= 0 && (deepMins !== null || remMins !== null || lightMins !== null)) {
    asleepMins = (deepMins ?? 0) + (remMins ?? 0) + (lightMins ?? 0);
  }

  const totalIntervalMins = (endDate.getTime() - startDate.getTime()) / 60_000;
  const inSleepPeriodMins =
    parseFloat(String(summary.minutesInSleepPeriod ?? 0)) || totalIntervalMins;

  if (asleepMins <= 0 && totalIntervalMins > 0 && totalIntervalMins < 24 * 60) {
    asleepMins = totalIntervalMins;
  }
  if (asleepMins <= 0 || asleepMins > 20 * 60) return null;

  if (awakeMins === null && summary.minutesAwake !== undefined) {
    const aw = parseFloat(String(summary.minutesAwake));
    if (Number.isFinite(aw) && aw >= 0) awakeMins = aw;
  }

  const efficiency =
    inSleepPeriodMins > 0
      ? Math.min(100, Math.round((asleepMins / inSleepPeriodMins) * 1000) / 10)
      : null;

  return {
    localDate,
    sourceDevice,
    dataPointId: extractPointId(String(dp.name || dp.dataPointName || metadata.externalId || '')),
    asleepMins: Math.round(asleepMins * 10) / 10,
    inSleepPeriodMins: Math.round(inSleepPeriodMins * 10) / 10,
    deepMins: deepMins !== null ? Math.round(deepMins) : null,
    remMins: remMins !== null ? Math.round(remMins) : null,
    lightMins: lightMins !== null ? Math.round(lightMins) : null,
    awakeMins: awakeMins !== null ? Math.round(awakeMins) : null,
    efficiency,
    sleepTime12h: toEasternTime12h(startDate),
    wakeTime12h: toEasternTime12h(endDate),
    bedtimeIso: startDate.toISOString(),
    waketimeIso: endDate.toISOString(),
    isMainSleep,
    isNap,
    sourceApp,
  };
}

function chooseBetterSleepSession(
  a: ParsedSleepSession,
  b: ParsedSleepSession
): ParsedSleepSession {
  // Prefer non-nap mainSleep -> non-nap longest -> mainSleep longest -> longest
  const rank = (s: ParsedSleepSession) => {
    if (!s.isNap && s.isMainSleep) return 3;
    if (!s.isNap) return 2;
    if (s.isMainSleep) return 1;
    return 0;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return rb > ra ? b : a;
  return b.asleepMins > a.asleepMins ? b : a;
}

/**
 * Fetches raw, source-tagged health intervals, workouts, and daily baselines
 * from Google Health API v4 (Option A unified pipe: Fitbit Air + Amazfit Balance 2 via Zepp/HealthKit + iPhone).
 */
export async function fetchGoogleHealthRawBundle(daysBack = 7): Promise<GoogleHealthRawBundle> {
  const { accessToken, error } = await getGoogleHealthAccessTokenAsync();
  if (!accessToken) {
    throw new Error(error || 'Not authenticated with Google Health API.');
  }

  const safeDays = Math.min(90, Math.max(1, Math.round(daysBack)));
  const todayStr = getTodayDateStr(DEFAULT_TIMEZONE);
  const startDate = addDaysToDateStr(todayStr, -safeDays);
  const tomorrowStr = addDaysToDateStr(todayStr, 1);
  // Pad interval queries 1 day earlier so midnight-crossing workouts & sleep are captured cleanly
  const paddedStartDate = addDaysToDateStr(startDate, -1);
  const startOffset = getTimezoneOffsetStr(paddedStartDate, DEFAULT_TIMEZONE);
  const winStartIso = new Date(`${paddedStartDate}T00:00:00${startOffset}`).toISOString();

  const samples: RawHealthSampleInput[] = [];
  const baselines: RawDailyBaselineInput[] = [];
  const workouts: RawWorkoutInput[] = [];
  let droppedEchoes = 0;
  const dataSourcesSeen: Record<string, number> = {};
  const diagnostics: Record<string, string> = {};

  const trackSource = (key: string) => {
    dataSourcesSeen[key] = (dataSourcesSeen[key] || 0) + 1;
  };

  // Helper to deduplicate daily baseline rows per (local_date, metric_type, source_device) in memory
  const baselineMap = new Map<string, RawDailyBaselineInput>();
  const putBaseline = (row: RawDailyBaselineInput) => {
    if (!row.local_date || row.local_date < startDate || row.local_date > todayStr) return;
    const key = `${row.local_date}|${row.metric_type}|${row.source_device}|${row.ingest_origin}`;
    baselineMap.set(key, row);
  };

  await Promise.all([
    // 1. STEPS (raw interval stream across Fitbit Air, Amazfit Balance 2, iPhone, Apple Watch)
    (async () => {
      try {
        const filter = encodeURIComponent(`steps.interval.start_time >= "${winStartIso}"`);
        const pts = await fetchPaginatedPoints(
          accessToken,
          `/users/me/dataTypes/steps/dataPoints?pageSize=2500&filter=${filter}`,
          { maxPages: 12 }
        );

        let kept = 0;
        for (const dp of pts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`steps:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }
          // Only accept known step-counting hardware (ignore random third-party apps)
          if (
            classified.device !== 'amazfit_balance_2' &&
            classified.device !== 'fitbit_air' &&
            classified.device !== 'iphone' &&
            classified.device !== 'apple_watch'
          ) {
            continue;
          }

          const s = (dp.steps || dp) as Record<string, unknown>;
          const iv = (s.interval || dp.interval || {}) as Record<string, unknown>;
          const startRaw = String(iv.startTime || s.startTime || '');
          const endRaw = String(iv.endTime || s.endTime || startRaw);
          const count = parseFloat(String(s.count ?? s.countSum ?? 0));
          if (!startRaw || !Number.isFinite(count) || count <= 0) continue;

          const startDt = new Date(startRaw);
          const endDt = new Date(endRaw || startRaw);
          if (isNaN(startDt.getTime())) continue;
          const safeEnd = isNaN(endDt.getTime()) || endDt <= startDt
            ? new Date(startDt.getTime() + 60_000)
            : endDt;

          samples.push({
            ingest_origin: 'google_health_api',
            source_device: classified.device,
            source_platform: classified.platform,
            source_app: classified.app,
            metric_type: 'steps',
            start_time: startDt.toISOString(),
            end_time: safeEnd.toISOString(),
            value: count,
            unit: 'count',
            external_id: extractPointId(String(dp.name || '')) || null,
          });
          kept += 1;
        }
        diagnostics.steps = `ok (${kept}/${pts.length} pts)`;
      } catch (e: unknown) {
        diagnostics.steps = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 2. FLOORS / FLIGHTS CLIMBED (`floors` only supports reconcile/rollup/dailyRollUp, NOT list)
    (async () => {
      try {
        const [startY, startM, startD] = startDate.split('-').map(Number);
        const [endY, endM, endD] = tomorrowStr.split('-').map(Number);
        const rollupData = await fetchHealthEndpoint(
          accessToken,
          '/users/me/dataTypes/floors/dataPoints:dailyRollUp',
          {
            method: 'POST',
            body: JSON.stringify({
              range: {
                start: {
                  date: { year: startY, month: startM, day: startD },
                  time: { hours: 0, minutes: 0, seconds: 0 },
                },
                end: {
                  date: { year: endY, month: endM, day: endD },
                  time: { hours: 0, minutes: 0, seconds: 0 },
                },
              },
              windowSizeDays: 1,
            }),
          }
        );

        const rollupPoints = (rollupData.rollupDataPoints ||
          rollupData.dailyRollupDataPoints ||
          []) as Array<Record<string, unknown>>;

        let floorDays = 0;
        for (const pt of rollupPoints) {
          const dStr = parseCivilDateObj(pt.civilStartTime || pt.startDate || pt.startTime);
          const floorsObj = (pt.floors ||
            (pt.rollupValue as Record<string, unknown> | undefined)?.floors ||
            {}) as Record<string, unknown>;
          const count = parseFloat(String(floorsObj.countSum ?? floorsObj.count ?? 0));
          if (dStr && Number.isFinite(count) && count > 0) {
            putBaseline({
              local_date: dStr,
              ingest_origin: 'google_health_api',
              source_device: 'iphone', // Fitbit Air lacks an altimeter; floors come from iPhone/Apple Health
              metric_type: 'flights_climbed',
              value: Math.round(count * 10) / 10,
              metadata: { endpoint: 'floors:dailyRollUp' },
            });
            floorDays += 1;
          }
        }
        diagnostics.floors = `ok (${floorDays} days)`;
      } catch (e: unknown) {
        diagnostics.floors = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 3. WORKOUTS / EXERCISE (filtered by civil_start_time, preserving all devices for overlap dedup)
    (async () => {
      try {
        const filter = encodeURIComponent(
          `exercise.interval.civil_start_time >= "${paddedStartDate}T00:00:00"`
        );
        let pts: Record<string, unknown>[] = [];
        try {
          pts = await fetchPaginatedPoints(
            accessToken,
            `/users/me/dataTypes/exercise/dataPoints?pageSize=100&filter=${filter}`,
            { maxPages: 6 }
          );
        } catch {
          // Fallback to unfiltered newest-first pagination if filter ever fails
          pts = await fetchPaginatedPoints(
            accessToken,
            `/users/me/dataTypes/exercise/dataPoints?pageSize=100`,
            {
              maxPages: 4,
              stopBeforeDate: paddedStartDate,
              extractDate: (dp) => {
                const ex = (dp.exercise || dp) as Record<string, unknown>;
                const iv = (ex.interval || {}) as Record<string, unknown>;
                return parseCivilDateObj(iv.startTime || ex.startTime);
              },
            }
          );
        }

        let kept = 0;
        for (const dp of pts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`exercise:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }

          const ex = (dp.exercise || dp) as Record<string, unknown>;
          const iv = (ex.interval || {}) as Record<string, unknown>;
          const startRaw = String(iv.startTime || ex.startTime || '');
          const endRaw = String(iv.endTime || ex.endTime || '');
          if (!startRaw) continue;

          const startDt = new Date(startRaw);
          if (isNaN(startDt.getTime())) continue;

          let endDt = endRaw ? new Date(endRaw) : new Date(NaN);
          let durSec = !isNaN(endDt.getTime()) && endDt > startDt
            ? Math.round((endDt.getTime() - startDt.getTime()) / 1000)
            : 0;

          const activeDurSec = parseDurationSeconds(
            ex.activeDuration ||
              (ex.metricsSummary as Record<string, unknown> | undefined)?.activeDuration
          );
          if (durSec <= 0 && activeDurSec > 0) {
            durSec = activeDurSec;
            endDt = new Date(startDt.getTime() + durSec * 1000);
          }
          if (durSec <= 0 || durSec > 16 * 3600 || isNaN(endDt.getTime())) continue;

          const localDay = toEasternDateStr(startDt);
          if (localDay < paddedStartDate || localDay > tomorrowStr) continue;

          const ms = (ex.metricsSummary || {}) as Record<string, unknown>;
          const cals = parseFloat(
            String(
              ms.caloriesKcal ??
                (ex.activeEnergyBurned as { energy?: { value?: unknown } } | undefined)?.energy
                  ?.value ??
                ex.caloriesKcal ??
                ex.caloriesBurned ??
                ''
            )
          );
          const avgHr = parseFloat(
            String(ms.averageHeartRateBeatsPerMinute ?? ms.averageHeartRate ?? '')
          );
          const maxHr = parseFloat(
            String(ms.maxHeartRateBeatsPerMinute ?? ms.maxHeartRate ?? '')
          );
          const distMm = parseFloat(String(ms.distanceMillimeters ?? ''));
          const distM = Number.isFinite(distMm) && distMm > 0 ? Math.round((distMm / 1000) * 10) / 10 : null;

          const extId =
            extractPointId(String(dp.name || '')) ||
            `${classified.device}_${startDt.toISOString()}_${endDt.toISOString()}`;

          workouts.push({
            ingest_origin: 'google_health_api',
            source_device: classified.device,
            source_platform: classified.platform,
            source_app: classified.app,
            external_id: extId,
            activity_type: String(ex.exerciseType || 'WORKOUT'),
            display_name: ex.displayName ? String(ex.displayName) : null,
            start_time: startDt.toISOString(),
            end_time: endDt.toISOString(),
            duration_sec: durSec,
            active_kcal: Number.isFinite(cals) && cals > 0 ? Math.round(cals * 10) / 10 : null,
            avg_hr: Number.isFinite(avgHr) && avgHr > 30 && avgHr < 240 ? Math.round(avgHr * 10) / 10 : null,
            max_hr: Number.isFinite(maxHr) && maxHr > 30 && maxHr < 250 ? Math.round(maxHr * 10) / 10 : null,
            distance_m: distM,
            has_gps: Boolean(ex.hasGps || (ex.exerciseMetadata as Record<string, unknown> | undefined)?.hasGps),
            raw_payload: {
              dataSource: dp.dataSource || null,
              metricsSummary: ms,
            },
          });
          kept += 1;
        }
        diagnostics.exercise = `ok (${kept}/${pts.length} pts)`;
      } catch (e: unknown) {
        diagnostics.exercise = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 4. SLEEP (`sleep:list` preserves device provenance; `sleep:reconcile` fills any server-reconciled gaps)
    (async () => {
      try {
        const sleepFilter = encodeURIComponent(
          `sleep.interval.civil_end_time >= "${startDate}T00:00:00" AND sleep.interval.civil_end_time < "${tomorrowStr}T00:00:00"`
        );

        const [listPts, reconcilePts] = await Promise.all([
          fetchPaginatedPoints(
            accessToken,
            `/users/me/dataTypes/sleep/dataPoints?pageSize=50&filter=${sleepFilter}`,
            { maxPages: 4 }
          ).catch(() => [] as Record<string, unknown>[]),
          fetchPaginatedPoints(
            accessToken,
            `/users/me/dataTypes/sleep/dataPoints:reconcile?pageSize=50&filter=${sleepFilter}`,
            { maxPages: 4 }
          ).catch(() => [] as Record<string, unknown>[]),
        ]);

        const seenIds = new Set<string>();
        const bestByDateDevice = new Map<string, ParsedSleepSession>();

        for (const dp of listPts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`sleep:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }
          const parsed = parseSleepDataPoint(dp, classified.device, classified.app);
          if (!parsed || parsed.localDate < startDate || parsed.localDate > todayStr) continue;
          if (parsed.dataPointId) seenIds.add(parsed.dataPointId);

          const key = `${parsed.localDate}|${parsed.sourceDevice}`;
          const prev = bestByDateDevice.get(key);
          bestByDateDevice.set(key, prev ? chooseBetterSleepSession(prev, parsed) : parsed);
        }

        // Cross-check reconcile endpoint in case Fitbit native sleep only appears in :reconcile
        const datesSeenInList = new Set(Array.from(bestByDateDevice.values()).map((s) => s.localDate));
        for (const dp of reconcilePts) {
          const dpId = extractPointId(String(dp.dataPointName || dp.name || ''));
          if (dpId && seenIds.has(dpId)) continue;
          // If reconcile returned a session not in list, treat as fitbit_air only if that date isn't already covered
          const parsed = parseSleepDataPoint(dp, 'fitbit_air', 'google_health_reconcile');
          if (!parsed || parsed.localDate < startDate || parsed.localDate > todayStr) continue;
          if (datesSeenInList.has(parsed.localDate)) continue;

          const key = `${parsed.localDate}|${parsed.sourceDevice}`;
          const prev = bestByDateDevice.get(key);
          bestByDateDevice.set(key, prev ? chooseBetterSleepSession(prev, parsed) : parsed);
        }

        for (const sl of bestByDateDevice.values()) {
          const sleepMeta = {
            sleep_time: sl.sleepTime12h,
            wake_time: sl.wakeTime12h,
            bedtime_iso: sl.bedtimeIso,
            waketime_iso: sl.waketimeIso,
            main_sleep: sl.isMainSleep,
            is_nap: sl.isNap,
            in_sleep_period_mins: sl.inSleepPeriodMins,
            data_point_id: sl.dataPointId,
            source_app: sl.sourceApp,
          };

          putBaseline({
            local_date: sl.localDate,
            ingest_origin: 'google_health_api',
            source_device: sl.sourceDevice,
            metric_type: 'sleep_minutes',
            value: sl.asleepMins,
            metadata: sleepMeta,
          });
          if (sl.deepMins !== null) {
            putBaseline({
              local_date: sl.localDate,
              ingest_origin: 'google_health_api',
              source_device: sl.sourceDevice,
              metric_type: 'deep_sleep_minutes',
              value: sl.deepMins,
              metadata: { source_app: sl.sourceApp },
            });
          }
          if (sl.remMins !== null) {
            putBaseline({
              local_date: sl.localDate,
              ingest_origin: 'google_health_api',
              source_device: sl.sourceDevice,
              metric_type: 'rem_sleep_minutes',
              value: sl.remMins,
              metadata: { source_app: sl.sourceApp },
            });
          }
          if (sl.lightMins !== null) {
            putBaseline({
              local_date: sl.localDate,
              ingest_origin: 'google_health_api',
              source_device: sl.sourceDevice,
              metric_type: 'light_sleep_minutes',
              value: sl.lightMins,
              metadata: { source_app: sl.sourceApp },
            });
          }
          if (sl.awakeMins !== null) {
            putBaseline({
              local_date: sl.localDate,
              ingest_origin: 'google_health_api',
              source_device: sl.sourceDevice,
              metric_type: 'awake_sleep_minutes',
              value: sl.awakeMins,
              metadata: { source_app: sl.sourceApp },
            });
          }
          if (sl.efficiency !== null) {
            putBaseline({
              local_date: sl.localDate,
              ingest_origin: 'google_health_api',
              source_device: sl.sourceDevice,
              metric_type: 'sleep_efficiency',
              value: sl.efficiency,
              metadata: { source_app: sl.sourceApp },
            });
          }
        }

        diagnostics.sleep = `ok (${bestByDateDevice.size} night-device sessions; list=${listPts.length}, rec=${reconcilePts.length})`;
      } catch (e: unknown) {
        diagnostics.sleep = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 5. DAILY RESTING HEART RATE (list for provenance + reconcile fallback for any missing date)
    (async () => {
      try {
        const extractRhrDate = (dp: Record<string, unknown>) => {
          const r = (dp.dailyRestingHeartRate || dp.restingHeartRate || dp) as Record<string, unknown>;
          return parseCivilDateObj(r.date || r.sampleTime || dp.date);
        };

        const [pts, recPts] = await Promise.all([
          fetchPaginatedPoints(
            accessToken,
            '/users/me/dataTypes/daily-resting-heart-rate/dataPoints?pageSize=100',
            { maxPages: 5, stopBeforeDate: startDate, extractDate: extractRhrDate }
          ).catch(() => [] as Record<string, unknown>[]),
          fetchPaginatedPoints(
            accessToken,
            '/users/me/dataTypes/daily-resting-heart-rate/dataPoints:reconcile?pageSize=100',
            { maxPages: 3, stopBeforeDate: startDate, extractDate: extractRhrDate }
          ).catch(() => [] as Record<string, unknown>[]),
        ]);

        const datesFound = new Set<string>();
        for (const dp of pts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`rhr:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }
          const r = (dp.dailyRestingHeartRate || dp.restingHeartRate || dp) as Record<string, unknown>;
          const dStr = parseCivilDateObj(r.date || r.sampleTime || dp.date);
          const bpm = parseFloat(
            String(r.beatsPerMinute ?? r.averageBeatsPerMinute ?? r.restingHeartRateBpm ?? r.value ?? 0)
          );
          if (dStr && dStr >= startDate && dStr <= todayStr && bpm > 25 && bpm < 200) {
            datesFound.add(dStr);
            putBaseline({
              local_date: dStr,
              ingest_origin: 'google_health_api',
              source_device: classified.device,
              metric_type: 'rhr_bpm',
              value: Math.round(bpm * 10) / 10,
              metadata: { source_app: classified.app },
            });
          }
        }

        // Fill any date returned by :reconcile that didn't appear in :list (e.g. Fitbit computed RHR)
        for (const dp of recPts) {
          const r = (dp.dailyRestingHeartRate || dp.restingHeartRate || dp) as Record<string, unknown>;
          const dStr = parseCivilDateObj(r.date || r.sampleTime || dp.date);
          const bpm = parseFloat(
            String(r.beatsPerMinute ?? r.averageBeatsPerMinute ?? r.restingHeartRateBpm ?? r.value ?? 0)
          );
          if (dStr && dStr >= startDate && dStr <= todayStr && !datesFound.has(dStr) && bpm > 25 && bpm < 200) {
            datesFound.add(dStr);
            putBaseline({
              local_date: dStr,
              ingest_origin: 'google_health_api',
              source_device: 'fitbit_air',
              metric_type: 'rhr_bpm',
              value: Math.round(bpm * 10) / 10,
              metadata: { source_app: 'google_health_reconcile' },
            });
          }
        }
        diagnostics.rhr = `ok (${datesFound.size} days / list=${pts.length}, rec=${recPts.length})`;
      } catch (e: unknown) {
        diagnostics.rhr = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 6. DAILY HEART RATE VARIABILITY (RMSSD from Fitbit Air > Amazfit Balance 2 > Apple Watch)
    (async () => {
      try {
        const pts = await fetchPaginatedPoints(
          accessToken,
          '/users/me/dataTypes/daily-heart-rate-variability/dataPoints?pageSize=100',
          {
            maxPages: 5,
            stopBeforeDate: startDate,
            extractDate: (dp) => {
              const h = (dp.dailyHeartRateVariability || dp.heartRateVariability || dp) as Record<string, unknown>;
              return parseCivilDateObj(h.date || h.sampleTime || dp.date);
            },
          }
        );

        let kept = 0;
        for (const dp of pts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`hrv:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }
          const h = (dp.dailyHeartRateVariability || dp.heartRateVariability || dp) as Record<string, unknown>;
          const dStr = parseCivilDateObj(h.date || h.sampleTime || dp.date);
          const ms = parseFloat(
            String(
              h.averageHeartRateVariabilityMilliseconds ??
                h.rootMeanSquareOfSuccessiveDifferencesMilliseconds ??
                h.rmssdMilliseconds ??
                h.dailyRmssd ??
                h.rmssd ??
                h.value ??
                0
            )
          );
          if (dStr && dStr >= startDate && dStr <= todayStr && ms > 0 && ms < 300) {
            putBaseline({
              local_date: dStr,
              ingest_origin: 'google_health_api',
              source_device: classified.device,
              metric_type: 'hrv_ms',
              value: Math.round(ms * 10) / 10,
              metadata: {
                source_app: classified.app,
                deep_sleep_rmssd: h.deepSleepRootMeanSquareOfSuccessiveDifferencesMilliseconds ?? null,
              },
            });
            kept += 1;
          }
        }
        diagnostics.hrv = `ok (${kept}/${pts.length} pts)`;
      } catch (e: unknown) {
        diagnostics.hrv = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 7. DAILY OXYGEN SATURATION (SpO2 %)
    (async () => {
      try {
        const pts = await fetchPaginatedPoints(
          accessToken,
          '/users/me/dataTypes/daily-oxygen-saturation/dataPoints?pageSize=100',
          {
            maxPages: 5,
            stopBeforeDate: startDate,
            extractDate: (dp) => {
              const o = (dp.dailyOxygenSaturation || dp.oxygenSaturation || dp) as Record<string, unknown>;
              return parseCivilDateObj(o.date || dp.date);
            },
          }
        );

        let kept = 0;
        for (const dp of pts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`spo2:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }
          const o = (dp.dailyOxygenSaturation || dp.oxygenSaturation || dp) as Record<string, unknown>;
          const dStr = parseCivilDateObj(o.date || dp.date);
          const pct = parseFloat(String(o.averagePercentage ?? o.percentage ?? o.value ?? 0));
          if (dStr && dStr >= startDate && dStr <= todayStr && pct >= 70 && pct <= 100) {
            putBaseline({
              local_date: dStr,
              ingest_origin: 'google_health_api',
              source_device: classified.device,
              metric_type: 'spo2_pct',
              value: Math.round(pct * 10) / 10,
              metadata: {
                lower: o.lowerBoundPercentage ?? null,
                upper: o.upperBoundPercentage ?? null,
                source_app: classified.app,
              },
            });
            kept += 1;
          }
        }
        diagnostics.spo2 = `ok (${kept}/${pts.length} pts)`;
      } catch (e: unknown) {
        diagnostics.spo2 = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 8. DAILY SLEEP SKIN TEMPERATURE DERIVATIONS (Δ°C from baseline; unlocks after ~3 Fitbit Air nights)
    (async () => {
      try {
        const pts = await fetchPaginatedPoints(
          accessToken,
          '/users/me/dataTypes/daily-sleep-temperature-derivations/dataPoints?pageSize=60',
          {
            maxPages: 3,
            stopBeforeDate: startDate,
            extractDate: (dp) => {
              const t = (dp.dailySleepTemperatureDerivations ||
                dp.dailySleepTemperatureDerivation ||
                dp) as Record<string, unknown>;
              return parseCivilDateObj(t.date || dp.date);
            },
          }
        );

        let kept = 0;
        for (const dp of pts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`skin_temp:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }
          const t = (dp.dailySleepTemperatureDerivations ||
            dp.dailySleepTemperatureDerivation ||
            dp) as Record<string, unknown>;
          const dStr = parseCivilDateObj(t.date || dp.date);
          const nightlyC = parseFloat(String(t.nightlyTemperatureCelsius ?? 'NaN'));
          const baselineC = parseFloat(String(t.baselineTemperatureCelsius ?? 'NaN'));
          let delta = NaN;
          if (Number.isFinite(nightlyC) && Number.isFinite(baselineC)) {
            delta = nightlyC - baselineC;
          } else {
            const rawDelta =
              t.nightlyRelativeTemperatureCelsius ??
              t.relativeTemperatureCelsius ??
              t.temperatureDeltaCelsius ??
              t.deltaCelsius ??
              t.value;
            if (rawDelta !== undefined && rawDelta !== null) {
              delta = parseFloat(String(rawDelta));
            }
          }
          if (dStr && dStr >= startDate && dStr <= todayStr && Number.isFinite(delta) && Math.abs(delta) < 10) {
            putBaseline({
              local_date: dStr,
              ingest_origin: 'google_health_api',
              source_device: classified.device,
              metric_type: 'skin_temp_delta_c',
              value: Math.round(delta * 100) / 100,
              metadata: {
                source_app: classified.app,
                nightly_temp_c: Number.isFinite(nightlyC) ? Math.round(nightlyC * 100) / 100 : null,
                baseline_temp_c: Number.isFinite(baselineC) ? Math.round(baselineC * 100) / 100 : null,
              },
            });
            kept += 1;
          }
        }
        diagnostics.skinTemp = `ok (${kept}/${pts.length} pts)`;
      } catch (e: unknown) {
        diagnostics.skinTemp = e instanceof Error ? e.message : String(e);
      }
    })(),

    // 9. BODYWEIGHT (Arboleaf smart scale / manual / Fitbit / Zepp)
    (async () => {
      try {
        const pts = await fetchPaginatedPoints(
          accessToken,
          '/users/me/dataTypes/weight/dataPoints?pageSize=100',
          {
            maxPages: 4,
            stopBeforeDate: startDate,
            extractDate: (dp) => {
              const w = (dp.weight || dp.bodyWeight || dp) as Record<string, unknown>;
              const st = w.sampleTime as Record<string, unknown> | string | undefined;
              return parseCivilDateObj(
                (typeof st === 'object' && st ? st.physicalTime || st.civilTime : st) ||
                  w.date ||
                  w.time
              );
            },
          }
        );

        // Keep newest sample per (date, source_device) — weight list is newest-first
        const seenWeightKey = new Set<string>();
        let kept = 0;
        for (const dp of pts) {
          const classified = classifyGoogleHealthDataSource(dp.dataSource as GoogleHealthDataSource);
          trackSource(`weight:${classified.summaryKey}`);
          if (classified.device === null) {
            droppedEchoes += 1;
            continue;
          }
          const w = (dp.weight || dp.bodyWeight || dp) as Record<string, unknown>;
          const st = w.sampleTime as Record<string, unknown> | string | undefined;
          const dStr = parseCivilDateObj(
            (typeof st === 'object' && st ? st.physicalTime || st.civilTime : st) ||
              w.date ||
              w.time
          );
          if (!dStr || dStr < startDate || dStr > todayStr) continue;

          let lbs = 0;
          if (w.weightGrams !== undefined) {
            lbs = Number(w.weightGrams) / 453.59237;
          } else if (w.grams !== undefined) {
            lbs = Number(w.grams) / 453.59237;
          } else if (w.weightKilograms !== undefined || w.kilograms !== undefined) {
            lbs = Number(w.weightKilograms ?? w.kilograms) * 2.20462262;
          } else if (w.weightPounds !== undefined || w.pounds !== undefined) {
            lbs = Number(w.weightPounds ?? w.pounds);
          } else if (w.mass && typeof w.mass === 'object') {
            const mass = w.mass as { unit?: string; value?: number };
            const u = String(mass.unit || '').toUpperCase();
            const v = Number(mass.value || 0);
            if (u.includes('GRAM') && !u.includes('KILO')) lbs = v / 453.59237;
            else if (u.includes('KILO') || u === 'KG') lbs = v * 2.20462262;
            else lbs = v;
          }

          const key = `${dStr}|${classified.device}`;
          if (lbs > 50 && lbs < 400 && !seenWeightKey.has(key)) {
            seenWeightKey.add(key);
            putBaseline({
              local_date: dStr,
              ingest_origin: 'google_health_api',
              source_device: classified.device,
              metric_type: 'bodyweight_lbs',
              value: Math.round(lbs * 10) / 10,
              metadata: { source_app: classified.app },
            });
            kept += 1;
          }
        }
        diagnostics.weight = `ok (${kept}/${pts.length} pts)`;
      } catch (e: unknown) {
        diagnostics.weight = e instanceof Error ? e.message : String(e);
      }
    })(),
  ]);

  baselines.push(...baselineMap.values());

  return {
    startDate,
    endDate: todayStr,
    samples,
    baselines,
    workouts,
    droppedEchoes,
    dataSourcesSeen,
    diagnostics,
  };
}
