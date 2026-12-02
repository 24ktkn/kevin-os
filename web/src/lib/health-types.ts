export type HealthIngestOrigin = 'google_health_api' | 'apple_health' | 'manual';

export type HealthSourceDevice =
  | 'amazfit_balance_2'
  | 'fitbit_air'
  | 'iphone'
  | 'apple_watch'
  | 'scale'
  | 'hevy'
  | 'manual'
  | 'other';

export type StepBucketSourceDevice =
  | 'amazfit_balance_2'
  | 'fitbit_air'
  | 'iphone'
  | 'apple_watch'
  | 'other';

export type DailyBaselineMetricType =
  | 'sleep_minutes'
  | 'deep_sleep_minutes'
  | 'rem_sleep_minutes'
  | 'light_sleep_minutes'
  | 'awake_sleep_minutes'
  | 'sleep_efficiency'
  | 'hrv_ms'
  | 'rhr_bpm'
  | 'spo2_pct'
  | 'skin_temp_delta_c'
  | 'bodyweight_lbs'
  | 'flights_climbed';

export interface RawHealthSampleInput {
  ingest_origin: HealthIngestOrigin;
  source_device: HealthSourceDevice;
  source_platform?: string | null;
  source_app?: string | null;
  metric_type: 'steps' | 'floors' | 'distance_m';
  start_time: string; // ISO UTC
  end_time: string;   // ISO UTC
  value: number;
  unit?: string;
  external_id?: string | null;
  raw_payload?: Record<string, unknown>;
}

export interface RawDailyBaselineInput {
  local_date: string; // YYYY-MM-DD (Eastern Time)
  ingest_origin: HealthIngestOrigin;
  source_device: HealthSourceDevice;
  metric_type: DailyBaselineMetricType;
  value: number;
  metadata?: Record<string, unknown>;
}

export interface RawWorkoutInput {
  id?: string;
  ingest_origin: HealthIngestOrigin;
  source_device: HealthSourceDevice;
  source_platform?: string | null;
  source_app?: string | null;
  external_id: string;
  activity_type: string;
  display_name?: string | null;
  start_time: string; // ISO UTC
  end_time: string;   // ISO UTC
  duration_sec: number;
  active_kcal?: number | null;
  avg_hr?: number | null;
  max_hr?: number | null;
  distance_m?: number | null;
  has_gps: boolean;
  raw_payload?: Record<string, unknown>;
}

export interface CanonicalStepBucketRow {
  bucket_start: string; // ISO UTC aligned to 15-min boundary
  local_date: string;   // YYYY-MM-DD
  steps: number;
  chosen_source: StepBucketSourceDevice;
  amazfit_steps: number | null;
  iphone_steps: number | null;
  fitbit_raw_steps: number | null;
  apple_watch_steps: number | null;
  bicep_multiplier_applied: number;
  is_calibration_bucket: boolean;
  reconciled_at?: string;
}

export interface CanonicalWorkoutRow {
  canonical_key: string;
  local_date: string; // YYYY-MM-DD
  activity_type: string;
  display_name: string | null;
  start_time: string; // ISO UTC
  end_time: string;   // ISO UTC
  duration_sec: number;
  active_kcal: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  hr_source: string | null;
  distance_m: number | null;
  has_gps: boolean;
  primary_source: HealthSourceDevice;
  primary_raw_id?: string | null;
  duplicate_raw_ids: string[];
  duplicate_sources: string[];
  hr_drift_flag: boolean;
  hr_drift_bpm: number | null;
  reconciled_at?: string;
}

export interface SourcesUsedMap {
  steps?: string[];
  workouts?: string[];
  flights_climbed?: string | null;
  sleep?: string | null;
  hrv?: string | null;
  rhr?: string | null;
  spo2?: string | null;
  skin_temp?: string | null;
  bodyweight?: string | null;
  [key: string]: unknown;
}

export interface ReconciledDailyBiometrics {
  date: string; // YYYY-MM-DD
  steps: number;
  hrv: number;
  sleep_duration: string;
  sleep_hours: number;
  rhr: number;
  bodyweight: number;
  wake_time: string;
  sleep_time: string;
  workout_calories: number;
  workout_duration: number;
  // Extended dual-device fields
  deep_sleep_mins: number | null;
  rem_sleep_mins: number | null;
  light_sleep_mins: number | null;
  awake_sleep_mins: number | null;
  sleep_efficiency: number | null;
  spo2_pct: number | null;
  skin_temp_delta_c: number | null;
  flights_climbed: number | null;
  workout_count: number;
  bicep_calibration_ratio: number | null;
  hr_drift_alert: boolean;
  sources_used: SourcesUsedMap;
  manual_overrides?: Record<string, boolean>;
}

export interface BicepCalibrationAudit {
  ratio: number | null;
  calibrationBuckets: number;
  fitbitFallbackBuckets: number;
  amazfitPrimaryBuckets: number;
  iphoneFallbackBuckets: number;
  totalAmazfitCalSteps: number;
  totalFitbitCalSteps: number;
  multiplierEnabled: boolean;
}

export interface GoogleHealthRawBundle {
  startDate: string;
  endDate: string;
  samples: RawHealthSampleInput[];
  baselines: RawDailyBaselineInput[];
  workouts: RawWorkoutInput[];
  droppedEchoes: number;
  dataSourcesSeen: Record<string, number>;
  diagnostics: Record<string, string>;
}

export const DEVICE_DISPLAY_LABELS: Record<string, string> = {
  amazfit_balance_2: 'Balance 2',
  fitbit_air: 'Fitbit Air',
  iphone: 'iPhone',
  apple_watch: 'Apple Watch',
  scale: 'Smart Scale',
  hevy: 'Hevy',
  manual: 'Manual',
  other: 'Other',
};

export function formatDeviceLabel(device?: string | null): string {
  if (!device) return 'Unknown';
  return DEVICE_DISPLAY_LABELS[device] || device;
}

export function formatActivityLabel(activityType?: string | null, displayName?: string | null): string {
  if (displayName && displayName.trim() && displayName.trim().toLowerCase() !== 'workout') {
    return displayName.trim();
  }
  if (!activityType) return 'Workout';
  return activityType
    .replace(/_/g, ' ')
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
