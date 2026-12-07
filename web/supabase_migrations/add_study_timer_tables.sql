-- =========================================================================
-- Kevin-OS: Latent-Style Study Timer & Subject/Project Running Totals
-- Optional upgrade (API already persists seamlessly via Supabase fallback).
-- Run in Supabase SQL Editor if you want dedicated relational tables:
-- https://supabase.com/dashboard/project/lqjdolzbzxrqlpykospy/sql/new
-- =========================================================================

CREATE TABLE IF NOT EXISTS public.study_projects (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    name TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '📚',
    color TEXT NOT NULL DEFAULT '#06b6d4',
    target_hours NUMERIC,
    goal_period TEXT NOT NULL DEFAULT 'total', -- total | weekly | daily
    calendar_name TEXT NOT NULL DEFAULT 'School',
    is_archived BOOLEAN NOT NULL DEFAULT FALSE,
    sort_order INT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.study_timer_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    project_id UUID NOT NULL REFERENCES public.study_projects(id) ON DELETE CASCADE,
    mode TEXT NOT NULL DEFAULT 'stopwatch', -- stopwatch | timer | manual
    started_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ NOT NULL,
    duration_seconds INT NOT NULL DEFAULT 0,
    paused_seconds INT NOT NULL DEFAULT 0,
    target_seconds INT,
    notes TEXT NOT NULL DEFAULT '',
    calendar_name TEXT NOT NULL DEFAULT 'School',
    calendar_event_id TEXT,
    calendar_synced BOOLEAN NOT NULL DEFAULT FALSE,
    calendar_error TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_study_timer_sessions_project ON public.study_timer_sessions (project_id);
CREATE INDEX IF NOT EXISTS idx_study_timer_sessions_ended ON public.study_timer_sessions (ended_at DESC);

ALTER TABLE public.study_projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.study_timer_sessions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'study_projects' AND policyname = 'Allow public all on study_projects') THEN
    CREATE POLICY "Allow public all on study_projects" ON public.study_projects FOR ALL USING (true) WITH CHECK (true);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'study_timer_sessions' AND policyname = 'Allow public all on study_timer_sessions') THEN
    CREATE POLICY "Allow public all on study_timer_sessions" ON public.study_timer_sessions FOR ALL USING (true) WITH CHECK (true);
  END IF;
END $$;
