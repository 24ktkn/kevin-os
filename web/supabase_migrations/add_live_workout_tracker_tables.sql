-- =========================================================================
-- Kevin-OS Live Workout Tracker & AI Gym Coach Schema
-- Replaces Hevy with native live workout tracking, strength-optimal double
-- progression, RPE logging, wearable HR/kcal linking, and 1-click AI coach
-- routine proposals while preserving 100% of existing `workout_logs`.
-- =========================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Reusable Workout Split Templates (Push, Pull, Legs & Abs, Custom)
CREATE TABLE IF NOT EXISTS public.workout_templates (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    split_day TEXT NOT NULL,
    target_muscles TEXT[] NOT NULL DEFAULT '{}',
    default_rest_secs INTEGER NOT NULL DEFAULT 120,
    color TEXT NOT NULL DEFAULT 'cyan',
    sort_order INTEGER NOT NULL DEFAULT 0,
    is_archived BOOLEAN NOT NULL DEFAULT false,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workout_templates_order
    ON public.workout_templates (is_archived, sort_order ASC, created_at ASC);

-- 2. Ordered Exercises inside Each Template (with Progression & Rest Config)
CREATE TABLE IF NOT EXISTS public.workout_template_exercises (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID NOT NULL REFERENCES public.workout_templates(id) ON DELETE CASCADE,
    exercise_name TEXT NOT NULL,
    muscle_group TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    target_sets INTEGER NOT NULL DEFAULT 3,
    rep_range_min INTEGER NOT NULL DEFAULT 6,
    rep_range_max INTEGER NOT NULL DEFAULT 10,
    target_rpe NUMERIC(3,1) NOT NULL DEFAULT 8.0,
    default_rest_secs INTEGER NOT NULL DEFAULT 120,
    weight_increment_lbs NUMERIC(5,2) NOT NULL DEFAULT 5.0,
    progression_style TEXT NOT NULL DEFAULT 'double_progression' CHECK (
        progression_style IN ('double_progression', 'linear_strength', 'bodyweight_reps', 'cardio')
    ),
    superset_group TEXT,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workout_template_exercises_tpl
    ON public.workout_template_exercises (template_id, sort_order ASC);

-- 3. Live & Completed Workout Sessions (Linked to Fitbit Air / Balance 2 Telemetry)
CREATE TABLE IF NOT EXISTS public.workout_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    template_id UUID REFERENCES public.workout_templates(id) ON DELETE SET NULL,
    date DATE NOT NULL,
    split_day TEXT NOT NULL,
    title TEXT,
    status TEXT NOT NULL DEFAULT 'in_progress' CHECK (
        status IN ('in_progress', 'completed', 'discarded')
    ),
    started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    ended_at TIMESTAMPTZ,
    duration_mins INTEGER NOT NULL DEFAULT 0,
    total_volume_lbs DOUBLE PRECISION NOT NULL DEFAULT 0,
    total_sets INTEGER NOT NULL DEFAULT 0,
    avg_rpe NUMERIC(3,1),
    pr_count INTEGER NOT NULL DEFAULT 0,
    readiness_score_at_start INTEGER,
    biometrics_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    linked_canonical_workout_key TEXT,
    wearable_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
    draft_state JSONB NOT NULL DEFAULT '{}'::jsonb,
    ai_debrief JSONB,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_workout_sessions_status_date
    ON public.workout_sessions (status, date DESC, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_workout_sessions_date
    ON public.workout_sessions (date DESC, started_at DESC);

-- 4. AI Gym Coach 1-Click Approval Proposals (Routine Optimization / Deloads / Swaps)
CREATE TABLE IF NOT EXISTS public.workout_coach_proposals (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    scope TEXT NOT NULL CHECK (
        scope IN ('routine_update', 'deload', 'exercise_swap', 'volume_tweak', 'rest_tweak')
    ),
    template_id UUID REFERENCES public.workout_templates(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    rationale TEXT NOT NULL,
    evidence_summary TEXT,
    proposed_diff JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'applied', 'dismissed')
    ),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    resolved_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_workout_coach_proposals_status
    ON public.workout_coach_proposals (status, created_at DESC);

-- 5. Non-Breaking Extension to Existing `public.workout_logs`
-- Preserves all 301+ historical Hevy rows & all existing Kevin-OS consumers.
ALTER TABLE IF EXISTS public.workout_logs
    ADD COLUMN IF NOT EXISTS session_id UUID REFERENCES public.workout_sessions(id) ON DELETE SET NULL;
ALTER TABLE IF EXISTS public.workout_logs
    ADD COLUMN IF NOT EXISTS set_type TEXT DEFAULT 'working';
ALTER TABLE IF EXISTS public.workout_logs
    ADD COLUMN IF NOT EXISTS rpe NUMERIC(3,1);
ALTER TABLE IF EXISTS public.workout_logs
    ADD COLUMN IF NOT EXISTS rest_secs INTEGER;
ALTER TABLE IF EXISTS public.workout_logs
    ADD COLUMN IF NOT EXISTS is_pr BOOLEAN DEFAULT false;
ALTER TABLE IF EXISTS public.workout_logs
    ADD COLUMN IF NOT EXISTS notes TEXT;

CREATE INDEX IF NOT EXISTS idx_workout_logs_session_id
    ON public.workout_logs (session_id)
    WHERE session_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_workout_logs_exercise_date
    ON public.workout_logs (exercise, date DESC);

-- 6. Enable RLS & Policies Matching Kevin-OS Conventions
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'workout_templates',
        'workout_template_exercises',
        'workout_sessions',
        'workout_coach_proposals'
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
