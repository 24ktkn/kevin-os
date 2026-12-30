import crypto from 'crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  addDaysToDateStr,
  DEFAULT_TIMEZONE,
  getTimezoneOffsetStr,
} from '@/lib/date-utils';
import { getOsSettings, isWakeTimeOnTime } from '@/lib/habit-automations';
import { mirrorHabitToSheets } from '@/lib/google-sheets';
import {
  fetchGoogleHealthRawBundle,
  toEasternDateStr,
} from '@/lib/google-health';
import {
  BicepCalibrationAudit,
  CanonicalStepBucketRow,
  CanonicalWorkoutRow,
  DailyBaselineMetricType,
  HealthSourceDevice,
  RawDailyBaselineInput,
  RawHealthSampleInput,
  RawWorkoutInput,
  ReconciledDailyBiometrics,
  SourcesUsedMap,
  StepBucketSourceDevice,
} from '@/lib/health-types';

// =========================================================================
// PRIORITY & TUNING CONFIGURATION
// Adjust device rankings here without touching database schema.
// =========================================================================

export const HEALTH_PRIORITY_CONFIG = {
  // Empirical Dec 2 audit showed Fitbit Air (right bicep) matches Balance 2 within 0.5% (1.005x)
  // while iPhone misses watch-off/pocketless steps and spikes noisily; prioritize wearables over iPhone.
  steps: [
    'amazfit_balance_2',
    'fitbit_air',
    'apple_watch',
    'iphone',
  ] as StepBucketSourceDevice[],
  workouts: [
    'amazfit_balance_2',
    'fitbit_air',
    'apple_watch',
    'hevy',
    'iphone',
    'other',
  ] as HealthSourceDevice[],
  // Strength / weightlifting sessions prefer Fitbit Air (right bicep) over Balance 2 (wrist)
  // because forearm flexion and bar grip disrupt wrist optical HR during heavy lifting.
  // GPS, treadmill/cardio, and sports continue using `workouts` (Balance 2 #1).
  strengthWorkouts: [
    'fitbit_air',
    'amazfit_balance_2',
    'apple_watch',
    'hevy',
    'iphone',
    'other',
  ] as HealthSourceDevice[],
  recovery: [
    'fitbit_air',
    'amazfit_balance_2',
    'apple_watch',
  ] as HealthSourceDevice[],
  bodyweight: [
    'manual',
    'scale',
    'fitbit_air',
    'amazfit_balance_2',
    'apple_watch',
    'other',
  ] as HealthSourceDevice[],
  flights_climbed: [
    'iphone',
    'amazfit_balance_2',
    'apple_watch',
  ] as HealthSourceDevice[],

  bucketMinutes: 15,
  workoutOverlapThreshold: 0.30, // 30% of shorter workout triggers dedup
  hrDriftAlertBpm: 12.0,         // Flag overlapping workouts if avg HR diverges >= 12 bpm
  applyBicepMultiplier: true,
  minCalibrationStepsPerBucket: 120, // >= 120 steps per 15-min on BOTH devices (active locomotion)
  minRollingCalibrationFitbitSteps: 500,
  calibrationClamp: [0.85, 1.35] as [number, number],
  calibrationLookbackDays: 7,
};

const RECOVERY_BASELINE_METRICS: DailyBaselineMetricType[] = [
  'sleep_minutes',
  'deep_sleep_minutes',
  'rem_sleep_minutes',
  'light_sleep_minutes',
  'awake_sleep_minutes',
  'sleep_efficiency',
  'hrv_ms',
  'rhr_bpm',
  'spo2_pct',
  'skin_temp_delta_c',
];

export function isMissingSchemaError(err: { code?: string; message?: string } | null | undefined): boolean {
  if (!err) return false;
  const code = String(err.code || '');
  const msg = String(err.message || '');
  return (
    code === '42P01' ||
    code === '42703' ||
    code === 'PGRST204' ||
    code === 'PGRST205' ||
    /does not exist|could not find the table|could not find the .* column/i.test(msg)
  );
}

/**
 * Deterministic SHA-256 fingerprint for raw interval samples.
 * Intentionally EXCLUDES `value` so updated in-progress buckets overwrite cleanly instead of double-counting.
 */
export function makeSampleFingerprint(sample: RawHealthSampleInput): string {
  const keyParts = [
    sample.ingest_origin,
    sample.source_device,
    sample.metric_type,
    new Date(sample.start_time).toISOString(),
    new Date(sample.end_time).toISOString(),
  ];
  return crypto.createHash('sha256').update(keyParts.join('|')).digest('hex');
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

function enumerateDates(startDate: string, endDate: string): string[] {
  const dates: string[] = [];
  let cursor = startDate;
  let guard = 0;
  while (cursor <= endDate && guard < 120) {
    dates.push(cursor);
    cursor = addDaysToDateStr(cursor, 1);
    guard += 1;
  }
  return dates;
}

function getEasternDayBoundsUtc(startDate: string, endDate: string): {
  winStartIso: string;
  winEndIso: string;
  winStartMs: number;
  winEndMs: number;
} {
  const nextAfterEnd = addDaysToDateStr(endDate, 1);
  const startOff = getTimezoneOffsetStr(startDate, DEFAULT_TIMEZONE);
  const endOff = getTimezoneOffsetStr(nextAfterEnd, DEFAULT_TIMEZONE);
  const startDt = new Date(`${startDate}T00:00:00${startOff}`);
  const endDt = new Date(`${nextAfterEnd}T00:00:00${endOff}`);
  return {
    winStartIso: startDt.toISOString(),
    winEndIso: endDt.toISOString(),
    winStartMs: startDt.getTime(),
    winEndMs: endDt.getTime(),
  };
}

// =========================================================================
// 1. PURE WORKOUT OVERLAP RECONCILIATION (Connected Components / Union-Find)
// =========================================================================

export function computeWorkoutOverlapRatio(
  a: Pick<RawWorkoutInput, 'start_time' | 'end_time'>,
  b: Pick<RawWorkoutInput, 'start_time' | 'end_time'>
): number {
  const aStart = new Date(a.start_time).getTime();
  const aEnd = new Date(a.end_time).getTime();
  const bStart = new Date(b.start_time).getTime();
  const bEnd = new Date(b.end_time).getTime();
  if ([aStart, aEnd, bStart, bEnd].some(Number.isNaN)) return 0;

  const overlapMs = Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
  const minDurMs = Math.min(aEnd - aStart, bEnd - bStart);
  return minDurMs > 0 ? overlapMs / minDurMs : 0;
}

const OPTICAL_WEARABLE_DEVICES = new Set<HealthSourceDevice>([
  'amazfit_balance_2',
  'fitbit_air',
  'apple_watch',
]);

function isShortWearableFragment(w: RawWorkoutInput, clusterMaxWearableDurSec: number): boolean {
  if (!OPTICAL_WEARABLE_DEVICES.has(w.source_device)) return false;
  return clusterMaxWearableDurSec >= 1200 && (w.duration_sec || 0) <= clusterMaxWearableDurSec / 2;
}

const EXPLICIT_CARDIO_OR_SPORT_RE =
  /\b(run|running|treadmill|jog|jogging|walk|walking|hike|hiking|cycl|cycling|bike|biking|spin|swim|swimming|elliptical|stair|rowing|hockey|soccer|football|basketball|tennis|table tennis|pickleball|badminton|squash|skating|ski|snowboard|golf|sport)\b/;

const STRENGTH_WORKOUT_RE =
  /\b(strength|weightlift|weightlifting|weight\s*lift|weight\s*train|weights|resistance|calisthenics|bodyweight|crossfit|kettlebell|powerlift|hypertrophy|core\s*train|free\s*train|gym|circuit\s*train)\b/;

function normalizeWorkoutLabel(
  w: Pick<RawWorkoutInput, 'activity_type' | 'display_name'>
): string {
  return `${w.activity_type || ''} ${w.display_name || ''}`
    .toLowerCase()
    .replace(/[_/-]+/g, ' ')
    .trim();
}

export function isStrengthWorkoutSession(
  w: Pick<RawWorkoutInput, 'activity_type' | 'display_name' | 'has_gps'>
): boolean {
  if (w.has_gps) return false;
  const text = normalizeWorkoutLabel(w);
  if (!text || EXPLICIT_CARDIO_OR_SPORT_RE.test(text)) return false;
  return STRENGTH_WORKOUT_RE.test(text);
}

function isExplicitCardioOrSportSession(
  w: Pick<RawWorkoutInput, 'activity_type' | 'display_name' | 'has_gps'>
): boolean {
  if (w.has_gps) return true;
  const text = normalizeWorkoutLabel(w);
  return Boolean(text && EXPLICIT_CARDIO_OR_SPORT_RE.test(text));
}

function compareWorkoutRank(
  a: RawWorkoutInput,
  b: RawWorkoutInput,
  clusterMaxWearableDurSec: number,
  clusterIsStrength: boolean
): number {
  // Never let a short wearable auto-walk fragment (e.g. 11m Walk on Balance 2)
  // swallow a full overlapping sport session (e.g. 70m Table Tennis on Fitbit Air).
  const aFrag = isShortWearableFragment(a, clusterMaxWearableDurSec) ? 1 : 0;
  const bFrag = isShortWearableFragment(b, clusterMaxWearableDurSec) ? 1 : 0;
  if (aFrag !== bFrag) return aFrag - bFrag;

  const priorityList = clusterIsStrength
    ? HEALTH_PRIORITY_CONFIG.strengthWorkouts
    : HEALTH_PRIORITY_CONFIG.workouts;

  const rankOf = (dev: HealthSourceDevice) => {
    const idx = priorityList.indexOf(dev);
    return idx === -1 ? 99 : idx;
  };
  const devDiff = rankOf(a.source_device) - rankOf(b.source_device);
  if (devDiff !== 0) return devDiff;

  const gpsDiff = (a.has_gps ? 0 : 1) - (b.has_gps ? 0 : 1);
  if (gpsDiff !== 0) return gpsDiff;

  const hrDiff = (a.avg_hr != null ? 0 : 1) - (b.avg_hr != null ? 0 : 1);
  if (hrDiff !== 0) return hrDiff;

  return (b.duration_sec || 0) - (a.duration_sec || 0);
}

/**
 * Transitive union-find clustering of overlapping workouts (>= 30% overlap of shorter session).
 * Preserves watch-off Fitbit Air games (hockey/soccer), prefers Fitbit Air (right bicep) over
 * Amazfit Balance 2 (wrist) for strength/weightlifting sessions, keeps Amazfit Balance 2 #1
 * for GPS/cardio/treadmill/sports, suppresses Hevy/openGym logger duplicates, fills missing HR
 * from duplicates if BLE dropped, and flags HR drift >= 12 bpm across overlapping devices.
 */
export function reconcileWorkoutsPure(
  rawWorkouts: RawWorkoutInput[],
  startDate: string,
  endDate: string
): CanonicalWorkoutRow[] {
  if (rawWorkouts.length === 0) return [];

  const sorted = [...rawWorkouts].sort(
    (a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
  );

  // Union-Find over indices 0..n-1
  const n = sorted.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    let r = x;
    while (parent[r] !== r) r = parent[r];
    let cur = x;
    while (parent[cur] !== r) {
      const next = parent[cur];
      parent[cur] = r;
      cur = next;
    }
    return r;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      // Short-circuit: since sorted by start_time, if j starts after i ends + 1ms, no overlap possible
      if (new Date(sorted[j].start_time).getTime() >= new Date(sorted[i].end_time).getTime()) {
        break;
      }
      if (
        computeWorkoutOverlapRatio(sorted[i], sorted[j]) >=
        HEALTH_PRIORITY_CONFIG.workoutOverlapThreshold
      ) {
        union(i, j);
      }
    }
  }

  const clusterMap = new Map<number, RawWorkoutInput[]>();
  for (let i = 0; i < n; i++) {
    const root = find(i);
    const list = clusterMap.get(root) || [];
    list.push(sorted[i]);
    clusterMap.set(root, list);
  }

  const canonicalRows: CanonicalWorkoutRow[] = [];

  for (const cluster of clusterMap.values()) {
    const clusterMaxWearableDurSec = cluster.reduce(
      (maxDur, w) =>
        OPTICAL_WEARABLE_DEVICES.has(w.source_device)
          ? Math.max(maxDur, w.duration_sec || 0)
          : maxDur,
      0
    );
    const nonFragments = cluster.filter(
      (w) => !isShortWearableFragment(w, clusterMaxWearableDurSec)
    );
    const clusterHasCardioOrGps = nonFragments.some((w) => isExplicitCardioOrSportSession(w));
    const clusterIsStrength =
      !clusterHasCardioOrGps && nonFragments.some((w) => isStrengthWorkoutSession(w));

    const ranked = [...cluster].sort((a, b) =>
      compareWorkoutRank(a, b, clusterMaxWearableDurSec, clusterIsStrength)
    );
    const winner = ranked[0];
    const dupes = ranked.slice(1);

    const localDay = toEasternDateStr(winner.start_time);
    if (!localDay || localDay < startDate || localDay > endDate) {
      continue;
    }

    // Passive sensor audit: check avg HR divergence across comparable-length overlapping wearables
    // (excludes short auto-walk fragments so a 10m walk avg HR vs 70m sport avg HR doesn't false-alarm)
    const hrByDevice = new Map<string, number>();
    for (const c of ranked) {
      if (
        c.avg_hr != null &&
        c.avg_hr > 30 &&
        !isShortWearableFragment(c, clusterMaxWearableDurSec) &&
        !hrByDevice.has(c.source_device)
      ) {
        hrByDevice.set(c.source_device, c.avg_hr);
      }
    }
    const hrValues = Array.from(hrByDevice.values());
    const hrDriftBpm =
      hrValues.length >= 2
        ? Math.round((Math.max(...hrValues) - Math.min(...hrValues)) * 10) / 10
        : null;
    const hrDriftFlag =
      hrDriftBpm !== null && hrDriftBpm >= HEALTH_PRIORITY_CONFIG.hrDriftAlertBpm;

    // Smart HR & calorie fallback if winner lacked HR (e.g. BLE drop or Hevy-only fallback)
    let effectiveAvgHr = winner.avg_hr ?? null;
    let hrSource: string | null = winner.avg_hr != null ? winner.source_device : null;
    if (effectiveAvgHr === null) {
      const hrDonor = dupes.find((d) => d.avg_hr != null && d.avg_hr > 30);
      if (hrDonor) {
        effectiveAvgHr = hrDonor.avg_hr ?? null;
        hrSource = hrDonor.source_device;
      }
    }

    let effectiveMaxHr = winner.max_hr ?? null;
    if (effectiveMaxHr === null) {
      const maxDonor = dupes.find((d) => d.max_hr != null && d.max_hr > 30);
      if (maxDonor) effectiveMaxHr = maxDonor.max_hr ?? null;
    }

    let effectiveKcal = winner.active_kcal ?? null;
    if (effectiveKcal === null || effectiveKcal <= 0) {
      const calDonor = dupes.find((d) => d.active_kcal != null && d.active_kcal > 0);
      if (calDonor) effectiveKcal = calDonor.active_kcal ?? null;
    }

    const canonicalKey = `${winner.source_device}:${winner.external_id}`;
    const duplicateRawIds = dupes.map((d) => d.id).filter((id): id is string => Boolean(id));
    const duplicateSources = Array.from(new Set(dupes.map((d) => d.source_device)));

    canonicalRows.push({
      canonical_key: canonicalKey,
      local_date: localDay,
      activity_type: winner.activity_type,
      display_name: winner.display_name ?? null,
      start_time: new Date(winner.start_time).toISOString(),
      end_time: new Date(winner.end_time).toISOString(),
      duration_sec: winner.duration_sec,
      active_kcal: effectiveKcal,
      avg_hr: effectiveAvgHr,
      max_hr: effectiveMaxHr,
      hr_source: hrSource,
      distance_m: winner.distance_m ?? null,
      has_gps: winner.has_gps,
      primary_source: winner.source_device,
      primary_raw_id: winner.id ?? null,
      duplicate_raw_ids: duplicateRawIds,
      duplicate_sources: duplicateSources,
      hr_drift_flag: hrDriftFlag,
      hr_drift_bpm: hrDriftBpm,
    });
  }

  canonicalRows.sort(
    (a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
  );

  return canonicalRows;
}

// =========================================================================
// 2. PURE 15-MINUTE STEP BUCKETING & ROLLING BICEP CALIBRATION
// =========================================================================

export function splitIntervalIntoBuckets(
  startMs: number,
  endMs: number,
  value: number,
  bucketMinutes = HEALTH_PRIORITY_CONFIG.bucketMinutes
): Array<{ bucketStartMs: number; value: number }> {
  const bucketMs = bucketMinutes * 60_000;
  if (!Number.isFinite(startMs) || !Number.isFinite(value) || value <= 0) return [];
  if (!Number.isFinite(endMs) || endMs <= startMs) {
    const aligned = Math.floor(startMs / bucketMs) * bucketMs;
    return [{ bucketStartMs: aligned, value }];
  }

  const totalMs = endMs - startMs;
  const slices: Array<{ bucketStartMs: number; value: number }> = [];
  let cursor = startMs;

  while (cursor < endMs) {
    const bucketStartMs = Math.floor(cursor / bucketMs) * bucketMs;
    const bucketEndMs = bucketStartMs + bucketMs;
    const segEnd = Math.min(endMs, bucketEndMs);
    const fraction = (segEnd - cursor) / totalMs;
    slices.push({ bucketStartMs, value: value * fraction });
    cursor = segEnd;
  }

  return slices;
}

export interface PriorCalibrationBucket {
  local_date: string;
  amazfit_steps: number | null;
  fitbit_raw_steps: number | null;
}

function computeRollingRatioFromPool(
  pool: PriorCalibrationBucket[],
  targetDate: string
): {
  ratio: number | null;
  count: number;
  sumAmazfit: number;
  sumFitbit: number;
} {
  const minDate = addDaysToDateStr(targetDate, -HEALTH_PRIORITY_CONFIG.calibrationLookbackDays);
  let sumAmazfit = 0;
  let sumFitbit = 0;
  let count = 0;

  for (const b of pool) {
    if (b.local_date >= minDate && b.local_date <= targetDate) {
      const a = Number(b.amazfit_steps || 0);
      const f = Number(b.fitbit_raw_steps || 0);
      if (a > 0 && f > 0) {
        sumAmazfit += a;
        sumFitbit += f;
        count += 1;
      }
    }
  }

  if (sumFitbit < HEALTH_PRIORITY_CONFIG.minRollingCalibrationFitbitSteps) {
    return { ratio: null, count, sumAmazfit: Math.round(sumAmazfit), sumFitbit: Math.round(sumFitbit) };
  }

  const rawRatio = sumAmazfit / sumFitbit;
  const [minClamp, maxClamp] = HEALTH_PRIORITY_CONFIG.calibrationClamp;
  const clamped = Math.round(Math.max(minClamp, Math.min(maxClamp, rawRatio)) * 1000) / 1000;
  return {
    ratio: clamped,
    count,
    sumAmazfit: Math.round(sumAmazfit),
    sumFitbit: Math.round(sumFitbit),
  };
}

/**
 * Allocates raw step intervals into 15-minute buckets, resolves device priority
 * (`amazfit_balance_2 -> iphone -> apple_watch -> fitbit_air`) with mid-bucket watch-off protection,
 * excludes watch-off workouts from calibration, and computes a rolling 7-day bicep offset multiplier.
 */
export function reconcileStepBucketsPure(
  rawStepSamples: RawHealthSampleInput[],
  canonicalWorkouts: CanonicalWorkoutRow[],
  priorCalibrationBuckets: PriorCalibrationBucket[],
  startDate: string,
  endDate: string
): {
  buckets: CanonicalStepBucketRow[];
  ratioByDate: Map<string, number | null>;
  audit: BicepCalibrationAudit;
} {
  const { winStartMs, winEndMs } = getEasternDayBoundsUtc(startDate, endDate);
  const bucketMs = HEALTH_PRIORITY_CONFIG.bucketMinutes * 60_000;

  // Watch-off workout intervals (Fitbit Air recorded a game like hockey/soccer while Balance 2 was off)
  const watchOffWorkoutWindows = canonicalWorkouts
    .filter((w) => w.primary_source === 'fitbit_air')
    .map((w) => ({
      startMs: new Date(w.start_time).getTime(),
      endMs: new Date(w.end_time).getTime(),
    }));

  const overlapsWatchOffWorkout = (bStartMs: number): boolean => {
    const bEndMs = bStartMs + bucketMs;
    return watchOffWorkoutWindows.some((w) => bStartMs < w.endMs && bEndMs > w.startMs);
  };

  // Accumulate steps per (bucketStartMs, source_device)
  const bucketTotals = new Map<number, Partial<Record<StepBucketSourceDevice, number>>>();
  for (const s of rawStepSamples) {
    if (s.metric_type !== 'steps') continue;
    const dev = s.source_device as StepBucketSourceDevice;
    if (
      dev !== 'amazfit_balance_2' &&
      dev !== 'iphone' &&
      dev !== 'apple_watch' &&
      dev !== 'fitbit_air'
    ) {
      continue;
    }
    const startMs = new Date(s.start_time).getTime();
    const endMs = new Date(s.end_time).getTime();
    for (const slice of splitIntervalIntoBuckets(startMs, endMs, s.value)) {
      if (slice.bucketStartMs < winStartMs || slice.bucketStartMs >= winEndMs) continue;
      let devMap = bucketTotals.get(slice.bucketStartMs);
      if (!devMap) {
        devMap = {};
        bucketTotals.set(slice.bucketStartMs, devMap);
      }
      devMap[dev] = (devMap[dev] || 0) + slice.value;
    }
  }

  // Pass 1: Identify calibration buckets in this window and combine with prior 7-day lookback pool
  const sortedBucketTimes = Array.from(bucketTotals.keys()).sort((a, b) => a - b);
  const windowCalPool: PriorCalibrationBucket[] = [];
  const calFlagByBucket = new Map<number, boolean>();
  const dateByBucket = new Map<number, string>();

  for (const bStartMs of sortedBucketTimes) {
    const devMap = bucketTotals.get(bStartMs)!;
    const localDay = toEasternDateStr(new Date(bStartMs));
    dateByBucket.set(bStartMs, localDay);

    const amazfit = devMap.amazfit_balance_2 || 0;
    const fitbit = devMap.fitbit_air || 0;
    const isCal =
      !overlapsWatchOffWorkout(bStartMs) &&
      amazfit >= HEALTH_PRIORITY_CONFIG.minCalibrationStepsPerBucket &&
      fitbit >= HEALTH_PRIORITY_CONFIG.minCalibrationStepsPerBucket;

    calFlagByBucket.set(bStartMs, isCal);
    if (isCal) {
      windowCalPool.push({
        local_date: localDay,
        amazfit_steps: Math.round(amazfit * 10) / 10,
        fitbit_raw_steps: Math.round(fitbit * 10) / 10,
      });
    }
  }

  // Filter prior pool strictly to dates BEFORE startDate so we never double-count the recomputed window
  const combinedCalPool: PriorCalibrationBucket[] = [
    ...priorCalibrationBuckets.filter((b) => b.local_date < startDate),
    ...windowCalPool,
  ];

  // Precompute rolling 7-day bicep calibration ratio for every date in [startDate, endDate]
  const ratioByDate = new Map<string, number | null>();
  for (const d of enumerateDates(startDate, endDate)) {
    ratioByDate.set(d, computeRollingRatioFromPool(combinedCalPool, d).ratio);
  }

  // Pass 2: Pick winning source per 15-min bucket & apply rolling bicep ratio when falling back to Fitbit Air
  const buckets: CanonicalStepBucketRow[] = [];
  let amazfitPrimaryBuckets = 0;
  let iphoneFallbackBuckets = 0;
  let fitbitFallbackBuckets = 0;

  for (const bStartMs of sortedBucketTimes) {
    const devMap = bucketTotals.get(bStartMs)!;
    const localDay = dateByBucket.get(bStartMs)!;

    const amazfit = devMap.amazfit_balance_2 || 0;
    const iphone = devMap.iphone || 0;
    const appleWatch = devMap.apple_watch || 0;
    const fitbit = devMap.fitbit_air || 0;

    let chosenSource: StepBucketSourceDevice | null = null;
    let chosenVal = 0;

    // Smart mid-bucket watch-off protection:
    // If Balance 2 logged only a tiny trace (<25 steps taking watch off) while Fitbit Air logged
    // active movement (>=100 steps and >=4x Balance 2) in the same 15-min bucket, keep Fitbit Air!
    const midBucketWatchOff =
      amazfit > 0 && amazfit < 25 && fitbit >= 100 && fitbit >= amazfit * 4 && iphone < 50;

    if (midBucketWatchOff) {
      chosenSource = 'fitbit_air';
      chosenVal = fitbit;
    } else {
      for (const dev of HEALTH_PRIORITY_CONFIG.steps) {
        const val = devMap[dev] || 0;
        if (val > 0) {
          chosenSource = dev;
          chosenVal = val;
          break;
        }
      }
    }

    if (!chosenSource) continue;

    let multiplier = 1.0;
    const dayRatio = ratioByDate.get(localDay) ?? null;
    if (
      chosenSource === 'fitbit_air' &&
      HEALTH_PRIORITY_CONFIG.applyBicepMultiplier &&
      dayRatio !== null
    ) {
      multiplier = dayRatio;
      chosenVal = chosenVal * multiplier;
    }

    if (chosenSource === 'amazfit_balance_2') amazfitPrimaryBuckets += 1;
    else if (chosenSource === 'iphone') iphoneFallbackBuckets += 1;
    else if (chosenSource === 'fitbit_air') fitbitFallbackBuckets += 1;

    buckets.push({
      bucket_start: new Date(bStartMs).toISOString(),
      local_date: localDay,
      steps: Math.round(chosenVal),
      chosen_source: chosenSource,
      amazfit_steps: amazfit > 0 ? Math.round(amazfit * 10) / 10 : null,
      iphone_steps: iphone > 0 ? Math.round(iphone * 10) / 10 : null,
      fitbit_raw_steps: fitbit > 0 ? Math.round(fitbit * 10) / 10 : null,
      apple_watch_steps: appleWatch > 0 ? Math.round(appleWatch * 10) / 10 : null,
      bicep_multiplier_applied: multiplier,
      is_calibration_bucket: Boolean(calFlagByBucket.get(bStartMs)),
    });
  }

  const endAudit = computeRollingRatioFromPool(combinedCalPool, endDate);
  const audit: BicepCalibrationAudit = {
    ratio: endAudit.ratio,
    calibrationBuckets: endAudit.count,
    fitbitFallbackBuckets,
    amazfitPrimaryBuckets,
    iphoneFallbackBuckets,
    totalAmazfitCalSteps: endAudit.sumAmazfit,
    totalFitbitCalSteps: endAudit.sumFitbit,
    multiplierEnabled: HEALTH_PRIORITY_CONFIG.applyBicepMultiplier,
  };

  return { buckets, ratioByDate, audit };
}

// =========================================================================
// 3. PURE DAILY BIOMETRICS ROLLUP (Projects directly into `public.biometrics`)
// =========================================================================

export interface ExistingBiometricsSnapshot {
  date: string;
  steps?: number | null;
  hrv?: number | null;
  sleep_duration?: string | null;
  sleep_hours?: number | null;
  rhr?: number | null;
  bodyweight?: number | null;
  wake_time?: string | null;
  sleep_time?: string | null;
  workout_calories?: number | null;
  workout_duration?: number | null;
  manual_overrides?: Record<string, boolean> | null;
}

export function reconcileDailyBiometricsPure(params: {
  startDate: string;
  endDate: string;
  stepBuckets: CanonicalStepBucketRow[];
  canonicalWorkouts: CanonicalWorkoutRow[];
  rawBaselines: RawDailyBaselineInput[];
  ratioByDate: Map<string, number | null>;
  existingByDate: Map<string, ExistingBiometricsSnapshot>;
  latestKnownWeight: number;
}): ReconciledDailyBiometrics[] {
  const {
    startDate,
    endDate,
    stepBuckets,
    canonicalWorkouts,
    rawBaselines,
    ratioByDate,
    existingByDate,
    latestKnownWeight,
  } = params;

  // Group step buckets by local_date
  const stepsByDay = new Map<string, number>();
  const stepSourcesByDay = new Map<string, Set<string>>();
  for (const b of stepBuckets) {
    stepsByDay.set(b.local_date, (stepsByDay.get(b.local_date) || 0) + b.steps);
    let srcSet = stepSourcesByDay.get(b.local_date);
    if (!srcSet) {
      srcSet = new Set<string>();
      stepSourcesByDay.set(b.local_date, srcSet);
    }
    srcSet.add(b.chosen_source);
  }

  // Group canonical workouts by local_date
  const workoutsByDay = new Map<string, CanonicalWorkoutRow[]>();
  for (const w of canonicalWorkouts) {
    const arr = workoutsByDay.get(w.local_date) || [];
    arr.push(w);
    workoutsByDay.set(w.local_date, arr);
  }

  // Group raw baselines by local_date -> metric_type -> source_device -> row
  const baselinesByDay = new Map<
    string,
    Map<DailyBaselineMetricType, Map<HealthSourceDevice, RawDailyBaselineInput>>
  >();
  for (const b of rawBaselines) {
    if (b.local_date < startDate || b.local_date > endDate) continue;
    let mMap = baselinesByDay.get(b.local_date);
    if (!mMap) {
      mMap = new Map();
      baselinesByDay.set(b.local_date, mMap);
    }
    let dMap = mMap.get(b.metric_type);
    if (!dMap) {
      dMap = new Map();
      mMap.set(b.metric_type, dMap);
    }
    // Prefer manual ingest_origin over automated if same device key
    const existing = dMap.get(b.source_device);
    if (!existing || b.ingest_origin === 'manual') {
      dMap.set(b.source_device, b);
    }
  }

  const pickBaseline = (
    dateStr: string,
    metric: DailyBaselineMetricType,
    priority: HealthSourceDevice[]
  ): { row: RawDailyBaselineInput; device: HealthSourceDevice } | null => {
    const dMap = baselinesByDay.get(dateStr)?.get(metric);
    if (!dMap || dMap.size === 0) return null;
    for (const dev of priority) {
      const hit = dMap.get(dev);
      if (hit) return { row: hit, device: dev };
    }
    // Fallback to any remaining source if none in explicit list
    const firstEntry = dMap.entries().next();
    if (!firstEntry.done) {
      return { row: firstEntry.value[1], device: firstEntry.value[0] };
    }
    return null;
  };

  let runningWeight = latestKnownWeight > 50 && latestKnownWeight < 400 ? latestKnownWeight : 175.0;
  const results: ReconciledDailyBiometrics[] = [];

  for (const dStr of enumerateDates(startDate, endDate)) {
    const existing = existingByDate.get(dStr);
    const overrides = (existing?.manual_overrides || {}) as Record<string, boolean>;

    const daySteps = stepsByDay.get(dStr) || 0;
    const dayWorkouts = workoutsByDay.get(dStr) || [];
    const dayBaselines = baselinesByDay.get(dStr);

    const hasAnyRawSignal =
      daySteps > 0 ||
      dayWorkouts.length > 0 ||
      Boolean(dayBaselines && dayBaselines.size > 0);

    // Never upsert empty all-zero rows for untracked / future days
    if (!hasAnyRawSignal) continue;

    const sourcesUsed: SourcesUsedMap = {};
    const stepSrcs = Array.from(stepSourcesByDay.get(dStr) || []).sort();
    if (stepSrcs.length > 0) sourcesUsed.steps = stepSrcs;

    // Workouts rollup
    const workoutCount = dayWorkouts.length;
    const workoutCalories = Math.round(
      dayWorkouts.reduce((sum, w) => sum + Number(w.active_kcal || 0), 0)
    );
    const workoutDuration = Math.round(
      dayWorkouts.reduce((sum, w) => sum + Number(w.duration_sec || 0), 0) / 60
    );
    const hrDriftAlert = dayWorkouts.some((w) => w.hr_drift_flag);
    if (dayWorkouts.length > 0) {
      sourcesUsed.workouts = Array.from(new Set(dayWorkouts.map((w) => w.primary_source)));
    }

    // Recovery & sleep (Fitbit Air > Amazfit Balance 2 > Apple Watch)
    const recoveryValues: Partial<Record<DailyBaselineMetricType, number>> = {};
    let sleepMeta: Record<string, unknown> = {};

    for (const metric of RECOVERY_BASELINE_METRICS) {
      const picked = pickBaseline(dStr, metric, HEALTH_PRIORITY_CONFIG.recovery);
      if (picked) {
        recoveryValues[metric] = picked.row.value;
        if (metric === 'sleep_minutes') {
          sourcesUsed.sleep = picked.device;
          sleepMeta = picked.row.metadata || {};
        } else if (metric === 'hrv_ms') {
          sourcesUsed.hrv = picked.device;
        } else if (metric === 'rhr_bpm') {
          sourcesUsed.rhr = picked.device;
        } else if (metric === 'spo2_pct') {
          sourcesUsed.spo2 = picked.device;
        } else if (metric === 'skin_temp_delta_c') {
          sourcesUsed.skin_temp = picked.device;
        }
      }
    }

    // Sleep formatting
    const rawSleepMins = recoveryValues.sleep_minutes ?? 0;
    const rawSleepHours = rawSleepMins > 0 ? Math.round((rawSleepMins / 60) * 10) / 10 : 0;
    const rawSleepText = rawSleepHours > 0 ? `${rawSleepHours.toFixed(1)}h` : '0.0h';
    const rawWakeTime = typeof sleepMeta.wake_time === 'string' ? sleepMeta.wake_time : '';
    const rawSleepTime = typeof sleepMeta.sleep_time === 'string' ? sleepMeta.sleep_time : '';

    // Flights climbed
    const pickedFlights = pickBaseline(dStr, 'flights_climbed', HEALTH_PRIORITY_CONFIG.flights_climbed);
    const flightsClimbed = pickedFlights ? Math.round(pickedFlights.row.value * 10) / 10 : null;
    if (pickedFlights) sourcesUsed.flights_climbed = pickedFlights.device;

    // Bodyweight (manual > smart scale > fitbit_air > balance 2 > fallback)
    const pickedWeight = pickBaseline(dStr, 'bodyweight_lbs', HEALTH_PRIORITY_CONFIG.bodyweight);
    let bodyweight =
      existing?.bodyweight && existing.bodyweight > 50 && existing.bodyweight < 400
        ? Number(existing.bodyweight)
        : runningWeight;
    if (pickedWeight && pickedWeight.row.value > 50 && pickedWeight.row.value < 400) {
      bodyweight = Math.round(pickedWeight.row.value * 10) / 10;
      sourcesUsed.bodyweight = pickedWeight.device;
    }
    if (bodyweight > 50 && bodyweight < 400) runningWeight = bodyweight;

    // Respect explicit manual overrides from /health Edit Modal or Cmd+K
    const finalSteps =
      overrides.steps && existing?.steps != null
        ? Number(existing.steps)
        : daySteps > 0
          ? daySteps
          : Number(existing?.steps || 0);

    const finalHrv =
      overrides.hrv && existing?.hrv != null
        ? Number(existing.hrv)
        : recoveryValues.hrv_ms != null
          ? Math.round(recoveryValues.hrv_ms * 10) / 10
          : Number(existing?.hrv || 0);

    const finalRhr =
      overrides.rhr && existing?.rhr != null
        ? Number(existing.rhr)
        : recoveryValues.rhr_bpm != null
          ? Math.round(recoveryValues.rhr_bpm)
          : Number(existing?.rhr || 0);

    const finalSleepHours =
      overrides.sleep && existing?.sleep_hours != null
        ? Number(existing.sleep_hours)
        : rawSleepHours > 0
          ? rawSleepHours
          : Number(existing?.sleep_hours || 0);

    const finalSleepDuration =
      overrides.sleep && existing?.sleep_duration
        ? String(existing.sleep_duration)
        : rawSleepHours > 0
          ? rawSleepText
          : existing?.sleep_duration || '0.0h';

    const finalWakeTime =
      overrides.wake_time && existing?.wake_time
        ? String(existing.wake_time)
        : rawWakeTime || existing?.wake_time || '';

    const finalSleepTime =
      overrides.sleep_time && existing?.sleep_time
        ? String(existing.sleep_time)
        : rawSleepTime || existing?.sleep_time || '';

    const finalWeight =
      overrides.bodyweight && existing?.bodyweight && existing.bodyweight > 50
        ? Number(existing.bodyweight)
        : bodyweight;

    const finalWorkoutCalories =
      overrides.workout_calories && existing?.workout_calories != null
        ? Number(existing.workout_calories)
        : workoutCount > 0
          ? workoutCalories
          : Number(existing?.workout_calories || 0);

    const finalWorkoutDuration =
      overrides.workout_duration && existing?.workout_duration != null
        ? Number(existing.workout_duration)
        : workoutCount > 0
          ? workoutDuration
          : Number(existing?.workout_duration || 0);

    results.push({
      date: dStr,
      steps: finalSteps,
      hrv: finalHrv,
      sleep_duration: finalSleepDuration,
      sleep_hours: finalSleepHours,
      rhr: finalRhr,
      bodyweight: finalWeight,
      wake_time: finalWakeTime,
      sleep_time: finalSleepTime,
      workout_calories: finalWorkoutCalories,
      workout_duration: finalWorkoutDuration,
      deep_sleep_mins: recoveryValues.deep_sleep_minutes ?? null,
      rem_sleep_mins: recoveryValues.rem_sleep_minutes ?? null,
      light_sleep_mins: recoveryValues.light_sleep_minutes ?? null,
      awake_sleep_mins: recoveryValues.awake_sleep_minutes ?? null,
      sleep_efficiency: recoveryValues.sleep_efficiency ?? null,
      spo2_pct: recoveryValues.spo2_pct ?? null,
      skin_temp_delta_c: recoveryValues.skin_temp_delta_c ?? null,
      flights_climbed: flightsClimbed,
      workout_count: workoutCount,
      bicep_calibration_ratio: ratioByDate.get(dStr) ?? null,
      hr_drift_alert: hrDriftAlert,
      sources_used: sourcesUsed,
      manual_overrides: overrides,
    });
  }

  return results;
}

// =========================================================================
// 4. SUPABASE I/O HELPERS (Paginated Reads + Idempotent Chunked Upserts)
// =========================================================================

async function fetchAllPaginated<T>(
  queryFactory: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { code?: string; message?: string } | null }>
): Promise<{ data: T[]; error: { code?: string; message?: string } | null }> {
  const all: T[] = [];
  const pageSize = 1000;
  let offset = 0;

  while (offset < 50_000) {
    const { data, error } = await queryFactory(offset, offset + pageSize - 1);
    if (error) return { data: all, error };
    if (!data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
    offset += pageSize;
  }

  return { data: all, error: null };
}

async function persistRawLayer(
  sb: SupabaseClient,
  samples: RawHealthSampleInput[],
  baselines: RawDailyBaselineInput[],
  workouts: RawWorkoutInput[]
): Promise<{
  migrated: boolean;
  ingestedSamples: number;
  ingestedBaselines: number;
  ingestedWorkouts: number;
}> {
  // Deduplicate in-batch before upserting so Postgres ON CONFLICT never hits duplicate keys in one statement
  const sampleMap = new Map<string, Record<string, unknown>>();
  for (const s of samples) {
    const fp = makeSampleFingerprint(s);
    const prev = sampleMap.get(fp);
    // If same interval appears twice in one fetch, keep the larger value (e.g., latest cumulative bucket)
    if (!prev || Number(s.value) >= Number(prev.value || 0)) {
      sampleMap.set(fp, {
        source_fingerprint: fp,
        ingest_origin: s.ingest_origin,
        source_device: s.source_device,
        source_platform: s.source_platform ?? null,
        source_app: s.source_app ?? null,
        metric_type: s.metric_type,
        start_time: s.start_time,
        end_time: s.end_time,
        value: s.value,
        unit: s.unit || 'count',
        raw_payload: s.raw_payload || {},
      });
    }
  }
  const sampleRows = Array.from(sampleMap.values());

  const baselineMap = new Map<string, Record<string, unknown>>();
  for (const b of baselines) {
    const key = `${b.local_date}|${b.metric_type}|${b.source_device}|${b.ingest_origin}`;
    baselineMap.set(key, {
      local_date: b.local_date,
      ingest_origin: b.ingest_origin,
      source_device: b.source_device,
      metric_type: b.metric_type,
      value: b.value,
      metadata: b.metadata || {},
    });
  }
  const baselineRows = Array.from(baselineMap.values());

  const workoutMap = new Map<string, Record<string, unknown>>();
  for (const w of workouts) {
    const key = `${w.ingest_origin}|${w.source_device}|${w.external_id}`;
    workoutMap.set(key, {
      ingest_origin: w.ingest_origin,
      source_device: w.source_device,
      source_platform: w.source_platform ?? null,
      source_app: w.source_app ?? null,
      external_id: w.external_id,
      activity_type: w.activity_type,
      display_name: w.display_name ?? null,
      start_time: w.start_time,
      end_time: w.end_time,
      duration_sec: w.duration_sec,
      active_kcal: w.active_kcal ?? null,
      avg_hr: w.avg_hr ?? null,
      max_hr: w.max_hr ?? null,
      distance_m: w.distance_m ?? null,
      has_gps: Boolean(w.has_gps),
      raw_payload: w.raw_payload || {},
    });
  }
  const workoutRows = Array.from(workoutMap.values());

  // Probe/upsert raw tables; if migration hasn't been executed yet, return migrated=false cleanly
  for (const chunk of chunkArray(sampleRows, 500)) {
    const { error } = await sb
      .from('raw_health_samples')
      .upsert(chunk, { onConflict: 'source_fingerprint' });
    if (error) {
      if (isMissingSchemaError(error)) {
        return { migrated: false, ingestedSamples: 0, ingestedBaselines: 0, ingestedWorkouts: 0 };
      }
      throw new Error(`raw_health_samples upsert failed: ${error.message}`);
    }
  }

  for (const chunk of chunkArray(baselineRows, 500)) {
    const { error } = await sb
      .from('raw_daily_baselines')
      .upsert(chunk, { onConflict: 'local_date,metric_type,source_device,ingest_origin' });
    if (error) {
      if (isMissingSchemaError(error)) {
        return { migrated: false, ingestedSamples: 0, ingestedBaselines: 0, ingestedWorkouts: 0 };
      }
      throw new Error(`raw_daily_baselines upsert failed: ${error.message}`);
    }
  }

  for (const chunk of chunkArray(workoutRows, 200)) {
    const { error } = await sb
      .from('raw_workouts')
      .upsert(chunk, { onConflict: 'ingest_origin,source_device,external_id' });
    if (error) {
      if (isMissingSchemaError(error)) {
        return { migrated: false, ingestedSamples: 0, ingestedBaselines: 0, ingestedWorkouts: 0 };
      }
      throw new Error(`raw_workouts upsert failed: ${error.message}`);
    }
  }

  // If all 3 arrays were empty, check if raw_health_samples exists
  if (sampleRows.length === 0 && baselineRows.length === 0 && workoutRows.length === 0) {
    const { error } = await sb.from('raw_health_samples').select('id').limit(1);
    if (error && isMissingSchemaError(error)) {
      return { migrated: false, ingestedSamples: 0, ingestedBaselines: 0, ingestedWorkouts: 0 };
    }
  }

  return {
    migrated: true,
    ingestedSamples: sampleRows.length,
    ingestedBaselines: baselineRows.length,
    ingestedWorkouts: workoutRows.length,
  };
}

async function evaluateAutoHabitsForDays(
  sb: SupabaseClient,
  days: ReconciledDailyBiometrics[]
): Promise<void> {
  if (days.length === 0) return;
  const settings = await getOsSettings();
  const dates = days.map((d) => d.date);

  const { data: existingHabits } = await sb
    .from('habits')
    .select('date, wake_up_on_time, gym_workout, journaling, anki')
    .in('date', dates);

  const habitMap = new Map(
    (existingHabits || []).map((h) => [String(h.date).slice(0, 10), h])
  );
  const nowIso = new Date().toISOString();

  for (const day of days) {
    const existingHabit = habitMap.get(day.date);
    const autoGym =
      day.workout_duration >= settings.gym_min_duration_mins ||
      day.workout_calories >= settings.gym_min_calories;
    const autoWake = isWakeTimeOnTime(day.wake_time, settings.wake_cutoff_time);

    const needsGymUpdate = autoGym && (!existingHabit || !existingHabit.gym_workout);
    const needsWakeUpdate = autoWake && (!existingHabit || !existingHabit.wake_up_on_time);
    if (!needsGymUpdate && !needsWakeUpdate) continue;

    const habitPayload: Record<string, unknown> = {
      date: day.date,
      wake_up_on_time: needsWakeUpdate ? true : Boolean(existingHabit?.wake_up_on_time),
      gym_workout: needsGymUpdate ? true : Boolean(existingHabit?.gym_workout),
      journaling: Boolean(existingHabit?.journaling),
      anki: Boolean(existingHabit?.anki),
      updated_at: nowIso,
    };

    const { error: hErr } = await sb.from('habits').upsert(habitPayload, { onConflict: 'date' });
    if (hErr && hErr.code === '42703') {
      const fallbackPayload = { ...habitPayload };
      delete fallbackPayload.anki;
      await sb.from('habits').upsert(fallbackPayload, { onConflict: 'date' });
    }

    if (needsGymUpdate) mirrorHabitToSheets(day.date, 'Gym Workout', true).catch(() => {});
    if (needsWakeUpdate) mirrorHabitToSheets(day.date, 'Wake Up On Time', true).catch(() => {});
  }
}

export interface SyncAndReconcileResult {
  success: boolean;
  needsMigration: boolean;
  startDate: string;
  endDate: string;
  syncedCount: number;
  droppedEchoes: number;
  rawIngested: {
    samples: number;
    baselines: number;
    workouts: number;
  };
  reconciled: {
    stepBuckets: number;
    canonicalWorkouts: number;
    dailyBiometrics: number;
  };
  bicepAudit: BicepCalibrationAudit;
  metrics: ReconciledDailyBiometrics[];
  workouts: CanonicalWorkoutRow[];
  dataSourcesSeen: Record<string, number>;
  diagnostics: Record<string, string>;
}

/**
 * Full end-to-end Option A pipeline:
 * 1. Fetches raw multi-device streams from Google Health API v4 (Fitbit Air + Balance 2/Zepp + iPhone + Scale + Hevy)
 * 2. Persists immutable raw tables in Supabase (with graceful in-memory fallback if migration hasn't been run yet)
 * 3. Reconciles overlapping workouts (union-find >=30% overlap + BLE HR drift audit)
 * 4. Reconciles 15-minute step buckets (`Balance 2 -> iPhone -> Fitbit Air`) + rolling 7-day bicep calibration
 * 5. Projects deduplicated daily biometrics into `public.biometrics` (preserving manual edits & running auto-habits)
 */
export async function syncAndReconcileGoogleHealth(
  daysBack = 7
): Promise<SyncAndReconcileResult> {
  const bundle = await fetchGoogleHealthRawBundle(daysBack);
  const sb = supabaseAdmin || supabase;

  if (!sb) {
    throw new Error('Supabase client is not configured.');
  }

  const { startDate, endDate } = bundle;
  const { winStartIso, winEndIso } = getEasternDayBoundsUtc(startDate, endDate);
  const paddedWorkoutStartIso = new Date(
    new Date(winStartIso).getTime() - 4 * 3600_000
  ).toISOString();
  const paddedWorkoutEndIso = new Date(
    new Date(winEndIso).getTime() + 4 * 3600_000
  ).toISOString();
  const calLookbackStart = addDaysToDateStr(
    startDate,
    -HEALTH_PRIORITY_CONFIG.calibrationLookbackDays
  );

  // 1. Persist raw layer (or detect that SQL migration hasn't been applied yet)
  const rawPersist = await persistRawLayer(
    sb,
    bundle.samples,
    bundle.baselines,
    bundle.workouts
  );

  // 2. Load existing biometrics & latest valid bodyweight for manual_overrides + weight carry-forward
  const [existingBioRes, latestWeightRes] = await Promise.all([
    sb
      .from('biometrics')
      .select('*')
      .gte('date', startDate)
      .lte('date', endDate),
    sb
      .from('biometrics')
      .select('bodyweight')
      .gt('bodyweight', 50)
      .lt('bodyweight', 400)
      .order('date', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);

  const existingByDate = new Map<string, ExistingBiometricsSnapshot>();
  for (const r of existingBioRes.data || []) {
    existingByDate.set(String(r.date).slice(0, 10), r as ExistingBiometricsSnapshot);
  }
  const latestKnownWeight =
    latestWeightRes.data?.bodyweight && Number(latestWeightRes.data.bodyweight) > 50
      ? Number(latestWeightRes.data.bodyweight)
      : 175.0;

  let rawWorkoutsForWindow: RawWorkoutInput[] = bundle.workouts;
  let rawStepsForWindow: RawHealthSampleInput[] = bundle.samples;
  let rawBaselinesForWindow: RawDailyBaselineInput[] = bundle.baselines;
  let priorCalBuckets: PriorCalibrationBucket[] = [];

  // If raw tables exist, read back the full raw window from Supabase so previously synced records
  // (or manual baselines) participate in deterministic reconciliation!
  if (rawPersist.migrated) {
    const [rwRes, rsRes, rbRes, priorCalRes] = await Promise.all([
      fetchAllPaginated<RawWorkoutInput>((from, to) =>
        sb
          .from('raw_workouts')
          .select('*')
          .gte('start_time', paddedWorkoutStartIso)
          .lt('start_time', paddedWorkoutEndIso)
          .order('start_time', { ascending: true })
          .range(from, to)
      ),
      fetchAllPaginated<RawHealthSampleInput>((from, to) =>
        sb
          .from('raw_health_samples')
          .select('ingest_origin,source_device,source_platform,source_app,metric_type,start_time,end_time,value,unit')
          .eq('metric_type', 'steps')
          .lt('start_time', winEndIso)
          .gt('end_time', winStartIso)
          .order('start_time', { ascending: true })
          .range(from, to)
      ),
      fetchAllPaginated<RawDailyBaselineInput>((from, to) =>
        sb
          .from('raw_daily_baselines')
          .select('local_date,ingest_origin,source_device,metric_type,value,metadata')
          .gte('local_date', startDate)
          .lte('local_date', endDate)
          .range(from, to)
      ),
      fetchAllPaginated<PriorCalibrationBucket>((from, to) =>
        sb
          .from('canonical_step_buckets')
          .select('local_date,amazfit_steps,fitbit_raw_steps')
          .eq('is_calibration_bucket', true)
          .gte('local_date', calLookbackStart)
          .lt('local_date', startDate)
          .range(from, to)
      ),
    ]);

    if (!rwRes.error) rawWorkoutsForWindow = rwRes.data;
    if (!rsRes.error) rawStepsForWindow = rsRes.data;
    if (!rbRes.error) rawBaselinesForWindow = rbRes.data;
    if (!priorCalRes.error) priorCalBuckets = priorCalRes.data;
  }

  // 3. Pure reconciliation (Workouts -> 15-min Step Buckets + Bicep Calibration -> Daily Biometrics)
  const canonicalWorkouts = reconcileWorkoutsPure(rawWorkoutsForWindow, startDate, endDate);
  const { buckets: stepBuckets, ratioByDate, audit: bicepAudit } = reconcileStepBucketsPure(
    rawStepsForWindow,
    canonicalWorkouts,
    priorCalBuckets,
    startDate,
    endDate
  );
  const dailyRows = reconcileDailyBiometricsPure({
    startDate,
    endDate,
    stepBuckets,
    canonicalWorkouts,
    rawBaselines: rawBaselinesForWindow,
    ratioByDate,
    existingByDate,
    latestKnownWeight,
  });

  const nowIso = new Date().toISOString();

  // 4. Persist canonical tables (safe upsert-then-prune-stale pattern so data is never blanked mid-flight)
  if (rawPersist.migrated) {
    // 4a. Canonical workouts
    const newWorkoutKeys = new Set(canonicalWorkouts.map((w) => w.canonical_key));
    if (canonicalWorkouts.length > 0) {
      const cwPayloads = canonicalWorkouts.map((w) => ({
        ...w,
        reconciled_at: nowIso,
      }));
      for (const chunk of chunkArray(cwPayloads, 200)) {
        const { error } = await sb
          .from('canonical_workouts')
          .upsert(chunk, { onConflict: 'canonical_key' });
        if (error && !isMissingSchemaError(error)) {
          console.warn('canonical_workouts upsert warning:', error.message);
        }
      }
    }
    const { data: existingCw } = await sb
      .from('canonical_workouts')
      .select('canonical_key')
      .gte('local_date', startDate)
      .lte('local_date', endDate);
    const staleWorkoutKeys = (existingCw || [])
      .map((r) => String(r.canonical_key))
      .filter((k) => !newWorkoutKeys.has(k));
    if (staleWorkoutKeys.length > 0) {
      await sb.from('canonical_workouts').delete().in('canonical_key', staleWorkoutKeys);
    }

    // 4b. Canonical 15-min step buckets
    const newBucketKeys = new Set(stepBuckets.map((b) => b.bucket_start));
    if (stepBuckets.length > 0) {
      const sbPayloads = stepBuckets.map((b) => ({
        ...b,
        reconciled_at: nowIso,
      }));
      for (const chunk of chunkArray(sbPayloads, 500)) {
        const { error } = await sb
          .from('canonical_step_buckets')
          .upsert(chunk, { onConflict: 'bucket_start' });
        if (error && !isMissingSchemaError(error)) {
          console.warn('canonical_step_buckets upsert warning:', error.message);
        }
      }
    }
    const { data: existingBuckets } = await fetchAllPaginated<{ bucket_start: string }>((from, to) =>
      sb
        .from('canonical_step_buckets')
        .select('bucket_start')
        .gte('local_date', startDate)
        .lte('local_date', endDate)
        .range(from, to)
    );
    const staleBucketStarts = existingBuckets
      .map((r) => new Date(r.bucket_start).toISOString())
      .filter((k) => !newBucketKeys.has(k));
    for (const chunk of chunkArray(staleBucketStarts, 200)) {
      await sb.from('canonical_step_buckets').delete().in('bucket_start', chunk);
    }
  }

  // 5. Upsert canonical daily projections into `public.biometrics`
  let needsMigration = !rawPersist.migrated;
  if (dailyRows.length > 0) {
    const fullPayloads = dailyRows.map((d) => ({
      date: d.date,
      steps: d.steps,
      hrv: d.hrv,
      sleep_duration: d.sleep_duration,
      sleep_hours: d.sleep_hours,
      rhr: d.rhr,
      bodyweight: d.bodyweight,
      wake_time: d.wake_time,
      sleep_time: d.sleep_time,
      workout_calories: d.workout_calories,
      workout_duration: d.workout_duration,
      deep_sleep_mins: d.deep_sleep_mins,
      rem_sleep_mins: d.rem_sleep_mins,
      light_sleep_mins: d.light_sleep_mins,
      awake_sleep_mins: d.awake_sleep_mins,
      sleep_efficiency: d.sleep_efficiency,
      spo2_pct: d.spo2_pct,
      skin_temp_delta_c: d.skin_temp_delta_c,
      flights_climbed: d.flights_climbed,
      workout_count: d.workout_count,
      bicep_calibration_ratio: d.bicep_calibration_ratio,
      hr_drift_alert: d.hr_drift_alert,
      sources_used: d.sources_used,
      manual_overrides: d.manual_overrides || {},
      updated_at: nowIso,
    }));

    const { error: bioErr } = await sb
      .from('biometrics')
      .upsert(fullPayloads, { onConflict: 'date' });

    if (bioErr && isMissingSchemaError(bioErr)) {
      // Extended columns not added yet -> fall back cleanly to existing base columns!
      needsMigration = true;
      const basePayloads = dailyRows.map((d) => ({
        date: d.date,
        steps: d.steps,
        hrv: d.hrv,
        sleep_duration: d.sleep_duration,
        sleep_hours: d.sleep_hours,
        rhr: d.rhr,
        bodyweight: d.bodyweight,
        wake_time: d.wake_time,
        sleep_time: d.sleep_time,
        workout_calories: d.workout_calories,
        workout_duration: d.workout_duration,
        updated_at: nowIso,
      }));
      const { error: baseErr } = await sb
        .from('biometrics')
        .upsert(basePayloads, { onConflict: 'date' });
      if (baseErr) {
        throw new Error(`biometrics upsert failed: ${baseErr.message}`);
      }
    } else if (bioErr) {
      throw new Error(`biometrics upsert failed: ${bioErr.message}`);
    }

    // Trigger Wake Up On Time & Gym Workout auto-habits
    await evaluateAutoHabitsForDays(sb, dailyRows).catch((err) =>
      console.warn('Auto-habit evaluation warning:', err)
    );
  }

  return {
    success: true,
    needsMigration,
    startDate,
    endDate,
    syncedCount: dailyRows.length,
    droppedEchoes: bundle.droppedEchoes,
    rawIngested: {
      samples: rawPersist.ingestedSamples,
      baselines: rawPersist.ingestedBaselines,
      workouts: rawPersist.ingestedWorkouts,
    },
    reconciled: {
      stepBuckets: stepBuckets.length,
      canonicalWorkouts: canonicalWorkouts.length,
      dailyBiometrics: dailyRows.length,
    },
    bicepAudit,
    metrics: dailyRows,
    workouts: canonicalWorkouts,
    dataSourcesSeen: bundle.dataSourcesSeen,
    diagnostics: bundle.diagnostics,
  };
}
