-- =========================================================================
-- Kevin-OS: Dual-Wearable Health Deduplication & Reconciliation Pipeline
-- Devices: Google Fitbit Air (bicep) + Amazfit Balance 2 (wrist) + iPhone
-- Run once in your Supabase SQL Editor:
-- https://supabase.com/dashboard/project/lqjdolzbzxrqlpykospy/sql/new
-- =========================================================================

-- =========================================================================
-- 1. RAW LAYER (Immutable sensor archive; overlaps preserved for auditing)
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.raw_health_samples (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- Deterministic fingerprint keyed by (ingest_origin, source_device, metric_type, start_time, end_time)
    -- Intentionally excludes `value` so updated in-progress buckets upsert cleanly instead of double-counting.
    source_fingerprint TEXT NOT NULL UNIQUE,
    ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('google_health_api', 'apple_health', 'manual')),
    source_device TEXT NOT NULL CHECK (
        source_device IN (
            'amazfit_balance_2',
            'fitbit_air',
            'iphone',
            'apple_watch',
            'scale',
            'hevy',
            'manual',
            'other'
        )
    ),
    source_platform TEXT,
    source_app TEXT,
    metric_type TEXT NOT NULL, -- 'steps', 'floors', 'distance_m'
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    value DOUBLE PRECISION NOT NULL,
    unit TEXT NOT NULL DEFAULT 'count',
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_raw_health_samples_metric_time
    ON public.raw_health_samples (metric_type, start_time, end_time);

CREATE INDEX IF NOT EXISTS idx_raw_health_samples_device_time
    ON public.raw_health_samples (source_device, start_time DESC);

CREATE TABLE IF NOT EXISTS public.raw_daily_baselines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    local_date DATE NOT NULL,
    ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('google_health_api', 'apple_health', 'manual')),
    source_device TEXT NOT NULL CHECK (
        source_device IN (
            'amazfit_balance_2',
            'fitbit_air',
            'iphone',
            'apple_watch',
            'scale',
            'hevy',
            'manual',
            'other'
        )
    ),
    metric_type TEXT NOT NULL,
    -- Supported metric_type values:
    -- 'sleep_minutes', 'deep_sleep_minutes', 'rem_sleep_minutes', 'light_sleep_minutes',
    -- 'awake_sleep_minutes', 'sleep_efficiency', 'hrv_ms', 'rhr_bpm', 'spo2_pct',
    -- 'skin_temp_delta_c', 'bodyweight_lbs', 'flights_climbed'
    value DOUBLE PRECISION NOT NULL,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_raw_daily_baseline UNIQUE (local_date, metric_type, source_device, ingest_origin)
);

CREATE INDEX IF NOT EXISTS idx_raw_daily_baselines_date_metric
    ON public.raw_daily_baselines (local_date DESC, metric_type);

CREATE TABLE IF NOT EXISTS public.raw_workouts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    ingest_origin TEXT NOT NULL CHECK (ingest_origin IN ('google_health_api', 'apple_health', 'manual')),
    source_device TEXT NOT NULL CHECK (
        source_device IN (
            'amazfit_balance_2',
            'fitbit_air',
            'iphone',
            'apple_watch',
            'scale',
            'hevy',
            'manual',
            'other'
        )
    ),
    source_platform TEXT,
    source_app TEXT,
    external_id TEXT NOT NULL,
    activity_type TEXT NOT NULL,
    display_name TEXT,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    duration_sec INTEGER NOT NULL,
    active_kcal DOUBLE PRECISION,
    avg_hr DOUBLE PRECISION,
    max_hr DOUBLE PRECISION,
    distance_m DOUBLE PRECISION,
    has_gps BOOLEAN NOT NULL DEFAULT false,
    raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    ingested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT uq_raw_workout_source UNIQUE (ingest_origin, source_device, external_id)
);

CREATE INDEX IF NOT EXISTS idx_raw_workouts_time
    ON public.raw_workouts (start_time DESC, end_time DESC);

-- =========================================================================
-- 2. CANONICAL LAYER (Deduplicated single source of truth for Kevin-OS)
-- =========================================================================

-- 15-minute step buckets prevent partial watch-off hours (e.g. hockey/soccer)
-- from discarding Fitbit Air steps or poisoning bicep step calibration.
CREATE TABLE IF NOT EXISTS public.canonical_step_buckets (
    bucket_start TIMESTAMPTZ PRIMARY KEY,
    local_date DATE NOT NULL,
    steps INTEGER NOT NULL,
    chosen_source TEXT NOT NULL CHECK (
        chosen_source IN ('amazfit_balance_2', 'fitbit_air', 'iphone', 'apple_watch', 'other')
    ),
    amazfit_steps DOUBLE PRECISION,
    iphone_steps DOUBLE PRECISION,
    fitbit_raw_steps DOUBLE PRECISION,
    apple_watch_steps DOUBLE PRECISION,
    bicep_multiplier_applied DOUBLE PRECISION NOT NULL DEFAULT 1.0,
    is_calibration_bucket BOOLEAN NOT NULL DEFAULT false,
    reconciled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_canonical_step_buckets_date
    ON public.canonical_step_buckets (local_date DESC);

CREATE INDEX IF NOT EXISTS idx_canonical_step_buckets_cal
    ON public.canonical_step_buckets (local_date DESC)
    WHERE is_calibration_bucket = true;

-- Deduplicated cardio/wearable exercise sessions (separate from Hevy `workout_logs`)
CREATE TABLE IF NOT EXISTS public.canonical_workouts (
    canonical_key TEXT PRIMARY KEY,
    local_date DATE NOT NULL,
    activity_type TEXT NOT NULL,
    display_name TEXT,
    start_time TIMESTAMPTZ NOT NULL,
    end_time TIMESTAMPTZ NOT NULL,
    duration_sec INTEGER NOT NULL,
    active_kcal DOUBLE PRECISION,
    avg_hr DOUBLE PRECISION,
    max_hr DOUBLE PRECISION,
    hr_source TEXT,
    distance_m DOUBLE PRECISION,
    has_gps BOOLEAN NOT NULL DEFAULT false,
    primary_source TEXT NOT NULL CHECK (
        primary_source IN (
            'amazfit_balance_2',
            'fitbit_air',
            'iphone',
            'apple_watch',
            'hevy',
            'manual',
            'other'
        )
    ),
    primary_raw_id UUID REFERENCES public.raw_workouts(id) ON DELETE CASCADE,
    duplicate_raw_ids UUID[] NOT NULL DEFAULT '{}',
    duplicate_sources TEXT[] NOT NULL DEFAULT '{}',
    hr_drift_flag BOOLEAN NOT NULL DEFAULT false,
    hr_drift_bpm DOUBLE PRECISION,
    reconciled_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_canonical_workouts_date
    ON public.canonical_workouts (local_date DESC, start_time DESC);

-- =========================================================================
-- 3. EXTEND EXISTING `public.biometrics` AS CANONICAL DAILY TABLE
-- Preserves 100% of historical data & all existing Kevin-OS consumers
-- (Home, /health, Morning Brief, Weekly Review, Anki Retention, Readiness, MCP)
-- =========================================================================

ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS deep_sleep_mins DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS rem_sleep_mins DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS light_sleep_mins DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS awake_sleep_mins DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS sleep_efficiency DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS spo2_pct DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS skin_temp_delta_c DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS flights_climbed DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS workout_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS bicep_calibration_ratio DOUBLE PRECISION;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS hr_drift_alert BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS sources_used JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE IF EXISTS public.biometrics ADD COLUMN IF NOT EXISTS manual_overrides JSONB NOT NULL DEFAULT '{}'::jsonb;

-- =========================================================================
-- 4. ENABLE RLS & POLICIES MATCHING KEVIN-OS CONVENTIONS
-- =========================================================================

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'raw_health_samples',
        'raw_daily_baselines',
        'raw_workouts',
        'canonical_step_buckets',
        'canonical_workouts'
    ]
    LOOP
        EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
        EXECUTE format('DROP POLICY IF EXISTS "Allow public read on %I" ON public.%I;', tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS "Allow public insert on %I" ON public.%I;', tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS "Allow public update on %I" ON public.%I;', tbl, tbl);
        EXECUTE format('DROP POLICY IF EXISTS "Allow public delete on %I" ON public.%I;', tbl, tbl);
        EXECUTE format('CREATE POLICY "Allow public read on %I" ON public.%I FOR SELECT USING (true);', tbl, tbl);
        EXECUTE format('CREATE POLICY "Allow public insert on %I" ON public.%I FOR INSERT WITH CHECK (true);', tbl, tbl);
        EXECUTE format('CREATE POLICY "Allow public update on %I" ON public.%I FOR UPDATE USING (true);', tbl, tbl);
        EXECUTE format('CREATE POLICY "Allow public delete on %I" ON public.%I FOR DELETE USING (true);', tbl, tbl);
    END LOOP;
END $$;
