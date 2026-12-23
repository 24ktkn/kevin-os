export interface BiometricHistoryRow {
  date: string;
  sleep_hours?: number | null;
  deep_sleep_mins?: number | null;
  rem_sleep_mins?: number | null;
  sleep_efficiency?: number | null;
  hrv?: number | null;
  rhr?: number | null;
  steps?: number | null;
  workout_duration?: number | null;
  workout_calories?: number | null;
  spo2_pct?: number | null;
  skin_temp_delta_c?: number | null;
}

export interface ReadinessResult {
  score: number; // 0-100
  tier: 'Peak' | 'Good' | 'Moderate' | 'Recovery';
  color: 'emerald' | 'cyan' | 'amber' | 'rose';
  headline: string;
  recommendation: string;
  breakdown: {
    sleepPts: number; // /40
    hrvPts: number;   // /30
    rhrPts: number;   // /20
    loadPts: number;  // /10
  };
  baselines: {
    avgSleep14d: number | null;
    avgHrv14d: number | null;
    avgRhr14d: number | null;
  };
  dataDate: string | null;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Piecewise-linear interpolation across sorted [x, y] control points.
 * Prevents flat step-function cliffs that cause consecutive days to pin to identical scores.
 */
function interpolate(x: number, points: Array<[number, number]>): number {
  if (points.length === 0) return 0;
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (x <= x1) {
      const t = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
      return y0 + t * (y1 - y0);
    }
  }
  return points[points.length - 1][1];
}

/**
 * Computes a continuous Oura/Whoop-style Daily Readiness Score (0-100) from Kevin's
 * biometrics compared against his prior rolling 14-day personal baselines, incorporating
 * sleep duration, restorative stages (Deep + REM), sleep efficiency, 3-day sleep balance,
 * continuous HRV & RHR deviation, skin temperature / SpO2 signals, and recent strain.
 */
export function computeDailyReadiness(
  rowsNewestFirst: BiometricHistoryRow[]
): ReadinessResult {
  if (!rowsNewestFirst || rowsNewestFirst.length === 0) {
    return {
      score: 0,
      tier: 'Moderate',
      color: 'cyan',
      headline: 'Awaiting Biometrics',
      recommendation: 'Sync Google Health to calculate today’s Readiness Score.',
      breakdown: { sleepPts: 0, hrvPts: 0, rhrPts: 0, loadPts: 0 },
      baselines: { avgSleep14d: null, avgHrv14d: null, avgRhr14d: null },
      dataDate: null,
    };
  }

  // Pick the most recent day with real sleep/HRV/RHR data
  const latestIdx = rowsNewestFirst.findIndex(
    (r) => Number(r.sleep_hours || 0) > 0 || Number(r.hrv || 0) > 0 || Number(r.rhr || 0) > 0
  );
  const resolvedIdx = latestIdx >= 0 ? latestIdx : 0;
  const latest = rowsNewestFirst[resolvedIdx];

  // Compute baselines from the PRIOR 14 days (excluding `latest` when enough history exists)
  // so today's reading is evaluated against prior norms rather than pulling its own baseline.
  const priorRows = rowsNewestFirst.slice(resolvedIdx + 1, resolvedIdx + 15);
  const baselinePool = priorRows.length >= 3 ? priorRows : rowsNewestFirst.slice(resolvedIdx, resolvedIdx + 15);

  const avgPositive = (vals: number[]) =>
    vals.length > 0 ? Math.round((vals.reduce((s, n) => s + n, 0) / vals.length) * 10) / 10 : null;

  const avgSleep14d = avgPositive(
    baselinePool.map((r) => Number(r.sleep_hours || 0)).filter((v) => v >= 2 && v <= 16)
  );
  const avgHrv14d = avgPositive(
    baselinePool.map((r) => Number(r.hrv || 0)).filter((v) => v >= 10 && v <= 250)
  );
  const avgRhr14d = avgPositive(
    baselinePool.map((r) => Number(r.rhr || 0)).filter((v) => v >= 35 && v <= 120)
  );

  // 1. Sleep Score (0..40 pts):
  //    - Duration curve (0..26) peaking at 8.5h (mild oversleep taper > 10h)
  //    - Architecture & efficiency (0..10): Deep+REM mins & sleep_efficiency from Fitbit Air
  //    - 3-day sleep balance (0..4): captures multi-night sleep debt recovery
  const sleep = Number(latest.sleep_hours || 0);
  let sleepRaw = 24;
  if (sleep > 0) {
    const durationPts = interpolate(sleep, [
      [3.0, 3],
      [4.0, 7],
      [5.0, 11.5],
      [6.0, 16.5],
      [7.0, 21.5],
      [7.5, 23.4],
      [8.0, 25.0],
      [8.5, 26.0],
      [9.5, 26.0],
      [11.0, 24.0],
    ]);

    const deep = latest.deep_sleep_mins != null ? Number(latest.deep_sleep_mins) : null;
    const rem = latest.rem_sleep_mins != null ? Number(latest.rem_sleep_mins) : null;
    const eff = latest.sleep_efficiency != null ? Number(latest.sleep_efficiency) : null;

    let qualityPts: number;
    if ((deep != null && deep > 0) || (rem != null && rem > 0) || (eff != null && eff > 0)) {
      const restorativeMins = (deep ?? 0) + (rem ?? 0);
      const restorativePct = sleep > 0 ? restorativeMins / (sleep * 60) : 0;
      // Combine absolute restorative minutes (target ~200m) + stage ratio (target ~42%)
      const stagePts =
        restorativeMins > 0
          ? interpolate(restorativeMins, [
              [60, 1.0],
              [120, 3.0],
              [170, 4.7],
              [215, 6.0],
            ]) *
              0.7 +
            interpolate(restorativePct, [
              [0.2, 1.0],
              [0.32, 3.5],
              [0.42, 6.0],
            ]) *
              0.3
          : interpolate(sleep, [
              [4.0, 1.5],
              [7.0, 4.2],
              [8.5, 5.5],
            ]);

      const effPts =
        eff != null && eff > 0
          ? interpolate(eff, [
              [78, 0.5],
              [86, 1.8],
              [92, 3.0],
              [97.5, 4.0],
            ])
          : 3.0;

      qualityPts = clamp(stagePts + effPts, 0, 10);
    } else {
      qualityPts = interpolate(sleep, [
        [4.0, 2.0],
        [6.5, 5.8],
        [7.5, 7.6],
        [8.5, 9.2],
      ]);
    }

    const recent3Sleep = rowsNewestFirst
      .slice(resolvedIdx, resolvedIdx + 3)
      .map((r) => Number(r.sleep_hours || 0))
      .filter((v) => v >= 2 && v <= 16);
    const avg3Sleep =
      recent3Sleep.length > 0
        ? recent3Sleep.reduce((s, n) => s + n, 0) / recent3Sleep.length
        : sleep;
    const balancePts = interpolate(avg3Sleep, [
      [5.0, 0.0],
      [6.0, 1.2],
      [6.8, 2.5],
      [7.4, 3.6],
      [7.8, 4.0],
    ]);

    sleepRaw = clamp(durationPts + qualityPts + balancePts, 4, 40);
  }
  const sleepPts = Math.round(sleepRaw);

  // 2. HRV vs prior 14-day personal baseline (0..30 pts, continuous curve)
  const hrv = Number(latest.hrv || 0);
  let hrvRaw = 20;
  if (hrv > 0 && avgHrv14d && avgHrv14d > 0) {
    const ratio = hrv / avgHrv14d;
    hrvRaw = interpolate(ratio, [
      [0.65, 5],
      [0.78, 11],
      [0.88, 16.5],
      [0.95, 20.5],
      [1.0, 23.0],
      [1.08, 25.8],
      [1.18, 28.0],
      [1.3, 30.0],
    ]);
  } else if (hrv > 0) {
    hrvRaw = interpolate(hrv, [
      [25, 10],
      [45, 20],
      [65, 26],
      [85, 30],
    ]);
  }
  const hrvPts = Math.round(clamp(hrvRaw, 4, 30));

  // 3. Resting Heart Rate vs prior 14-day baseline + Skin Temp / SpO2 vitals (0..20 pts)
  const rhr = Number(latest.rhr || 0);
  let rhrRaw = 14;
  if (rhr > 0 && avgRhr14d && avgRhr14d > 0) {
    const diff = rhr - avgRhr14d; // lower RHR = better recovery
    rhrRaw = interpolate(diff, [
      [-6.0, 20.0],
      [-4.0, 18.6],
      [-2.0, 16.8],
      [0.0, 14.5],
      [2.0, 11.5],
      [4.5, 8.0],
      [7.5, 4.0],
    ]);
  } else if (rhr > 0) {
    rhrRaw = interpolate(rhr, [
      [48, 19],
      [56, 16],
      [64, 12],
      [75, 7],
    ]);
  }

  // Apply gentle autonomic stress adjustment for elevated skin temp deviation or low SpO2
  const skinTempDelta =
    latest.skin_temp_delta_c != null ? Number(latest.skin_temp_delta_c) : null;
  if (skinTempDelta != null && Number.isFinite(skinTempDelta)) {
    const absTemp = Math.abs(skinTempDelta);
    if (absTemp >= 0.45) {
      rhrRaw -= Math.min(4.0, (absTemp - 0.35) * 4.0);
    }
  }
  const spo2 = latest.spo2_pct != null ? Number(latest.spo2_pct) : null;
  if (spo2 != null && Number.isFinite(spo2) && spo2 > 70 && spo2 < 95) {
    rhrRaw -= Math.min(4.0, (95 - spo2) * 1.5);
  }
  const rhrPts = Math.round(clamp(rhrRaw, 3, 20));

  // 4. Recovery / Training Load Balance from prior 2 days' strain (0..10 pts)
  const prevDay = rowsNewestFirst[resolvedIdx + 1];
  const prev2Day = rowsNewestFirst[resolvedIdx + 2];
  const prevDur = Number(prevDay?.workout_duration || 0);
  const prevSteps = Number(prevDay?.steps || 0);
  const prev2Dur = Number(prev2Day?.workout_duration || 0);

  let loadRaw = 8.0;
  if (prevDur >= 95 || prevSteps >= 16000) {
    loadRaw = 5.5; // High strain yesterday — active recovery needed
  } else if (prevDur >= 80 || prevSteps >= 13500) {
    loadRaw = 6.5; // Heavy session yesterday (e.g. 90m hockey/lifting)
  } else if (prevDur >= 35 && prevDur < 80) {
    loadRaw = 9.5; // Sweet-spot training stimulus
  } else if (prevDur > 0 && prevDur < 35) {
    loadRaw = 8.8; // Light mobility/cardio session
  } else if (prevSteps >= 6500) {
    loadRaw = 9.2; // Active recovery day
  } else if (prev2Dur >= 60) {
    loadRaw = 9.0; // Supercompensation after a full rest day following hard training
  } else {
    loadRaw = 7.8; // Low movement yesterday — ready to ramp activity
  }

  // Accumulated back-to-back heavy load penalty
  if (prevDur >= 75 && prev2Dur >= 75) {
    loadRaw -= 1.5;
  }
  const loadPts = Math.round(clamp(loadRaw, 3, 10));

  const score = clamp(sleepPts + hrvPts + rhrPts + loadPts, 15, 100);

  let tier: ReadinessResult['tier'] = 'Good';
  let color: ReadinessResult['color'] = 'cyan';
  let headline = 'Solid Readiness';
  let recommendation =
    'Good balance of sleep and autonomic recovery — tackle your core Schulich modules and Anki queue normally.';

  if (score >= 85) {
    tier = 'Peak';
    color = 'emerald';
    headline = 'Peak Cognitive & Physical Readiness';
    recommendation =
      'Great recovery window — front-load your heaviest medical modules, push progressive overload in the gym, and knock out new Anki cards.';
  } else if (score >= 70) {
    tier = 'Good';
    color = 'cyan';
    headline = 'Ready to Perform';
    recommendation =
      'Steady recovery — stick to your scheduled modules, Anki reviews, and normal training intensity.';
  } else if (score >= 55) {
    tier = 'Moderate';
    color = 'amber';
    headline = 'Moderate Recovery';
    recommendation =
      'Slightly elevated fatigue — split long Anki reviews into two blocks, protect an early bedtime, and keep gym sets crisp without grinding to failure.';
  } else {
    tier = 'Recovery';
    color = 'rose';
    headline = 'Recovery Priority Day';
    recommendation =
      'Low sleep or suppressed HRV — focus strictly on must-do Anki reviews & mandatory classes, defer optional modules, and prioritize 8h sleep tonight.';
  }

  return {
    score,
    tier,
    color,
    headline,
    recommendation,
    breakdown: { sleepPts, hrvPts, rhrPts, loadPts },
    baselines: { avgSleep14d, avgHrv14d, avgRhr14d },
    dataDate: latest.date || null,
  };
}
