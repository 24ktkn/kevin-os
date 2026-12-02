-- =========================================================================
-- Kevin-OS: Schulich Med School Command Center & Clerkship Knowledge Vault
-- Run once in your Supabase SQL Editor:
-- https://supabase.com/dashboard/project/lqjdolzbzxrqlpykospy/sql/new
-- =========================================================================

-- 0. Enable pgvector for multimodal Clerkship Knowledge Vault search (gemini-embedding-2)
CREATE EXTENSION IF NOT EXISTS vector;

-- 1. Student Study Profile & AI Model Settings (Singleton)
CREATE TABLE IF NOT EXISTS public.school_study_profile (
    id TEXT PRIMARY KEY DEFAULT 'default',
    student_name TEXT NOT NULL DEFAULT 'Kevin Nguyen',
    school_name TEXT NOT NULL DEFAULT 'Schulich School of Medicine & Dentistry (UWO)',
    program_year TEXT NOT NULL DEFAULT 'M1',
    sleep_start TEXT NOT NULL DEFAULT '23:00', -- 11:00 PM protected sleep start
    sleep_end TEXT NOT NULL DEFAULT '07:00',   -- 7:00 AM protected sleep end
    onedrive_root_path TEXT NOT NULL DEFAULT 'C:\Users\Kevin\OneDrive - The University of Western Ontario\Schulich Medicine',
    gdrive_folder_id TEXT NOT NULL DEFAULT '1QXJNIdtrUL5H1I8XsqRcbtjH7u957EBw',
    in_app_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
    heavy_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
    ocr_model TEXT NOT NULL DEFAULT 'gemini-4-hydrogen',
    paid_api_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    use_google_search_grounding BOOLEAN NOT NULL DEFAULT FALSE,
    notes_mirror_enabled BOOLEAN NOT NULL DEFAULT TRUE,
    anki_active_cap INT NOT NULL DEFAULT 65,
    dssg_style_exemplar TEXT NOT NULL DEFAULT '',
    isgl_style_exemplar TEXT NOT NULL DEFAULT '',
    never_do_rules TEXT[] NOT NULL DEFAULT ARRAY['Never schedule study blocks between 11:00 PM and 7:00 AM', 'Never overlap existing Google Calendar events or Elentra classes'],
    desktop_last_seen_at TIMESTAMPTZ,
    elentra_sso_status TEXT NOT NULL DEFAULT 'disconnected', -- connected | expired | disconnected
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.school_study_profile (id)
VALUES ('default')
ON CONFLICT (id) DO NOTHING;

-- 2. Academic Blocks / Courses (e.g., Foundations of Medicine, Principles of Medicine 1/2)
CREATE TABLE IF NOT EXISTS public.school_blocks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    academic_year TEXT NOT NULL DEFAULT 'First Year',
    name TEXT NOT NULL,
    short_code TEXT NOT NULL DEFAULT 'FOM',
    folder_subpath TEXT NOT NULL DEFAULT '',
    start_date TEXT, -- YYYY-MM-DD
    end_date TEXT,   -- YYYY-MM-DD
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    emphasis_markers JSONB NOT NULL DEFAULT '[]'::jsonb,
    exam_dates JSONB NOT NULL DEFAULT '[]'::jsonb,
    anki_base_deck TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (academic_year, name)
);

-- Seed Schulich Year 1 blocks safely
INSERT INTO public.school_blocks (academic_year, name, short_code, folder_subpath, is_active, anki_base_deck)
VALUES
    ('First Year', 'Foundations of Medicine', 'FoM', 'First Year\Foundations of Medicine', TRUE, 'FoM'),
    ('First Year', 'Principles of Medicine 1', 'PoM1', 'Misc\Principles of Medicine', FALSE, 'PoM1')
ON CONFLICT (academic_year, name) DO NOTHING;

-- 3. Individual Curriculum Sessions (Lectures, Modules, ISGL, DSSG/CoW, Anatomy, Clinical Skills)
CREATE TABLE IF NOT EXISTS public.school_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    block_id UUID REFERENCES public.school_blocks(id) ON DELETE SET NULL,
    elentra_uid TEXT UNIQUE,
    session_code TEXT NOT NULL DEFAULT '', -- e.g. S01, W04-L02
    week_number INT,
    title TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'lecture', -- lecture | module | isgl | dssg | anatomy | clinical_skills | reading | practice | assignment | class
    lecturer TEXT NOT NULL DEFAULT '',
    session_date TEXT, -- YYYY-MM-DD
    duration_mins INT NOT NULL DEFAULT 60,
    elentra_url TEXT NOT NULL DEFAULT '',
    panopto_url TEXT NOT NULL DEFAULT '',
    panopto_delivery_id TEXT NOT NULL DEFAULT '',
    objectives TEXT[] NOT NULL DEFAULT '{}',
    mcc_presentations TEXT[] NOT NULL DEFAULT '{}',
    anki_deck_name TEXT NOT NULL DEFAULT '',
    anki_tag_prefix TEXT NOT NULL DEFAULT '',
    status_flags JSONB NOT NULL DEFAULT '{"pulled":false,"captions_ready":false,"captions_pending":false,"notes_ready":false,"assignment_drafted":false,"anki_audited":false,"oc_ready":false,"completed":false}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_sessions_block ON public.school_sessions (block_id);
CREATE INDEX IF NOT EXISTS idx_school_sessions_date ON public.school_sessions (session_date DESC);
CREATE INDEX IF NOT EXISTS idx_school_sessions_category ON public.school_sessions (category);
CREATE INDEX IF NOT EXISTS idx_school_sessions_week ON public.school_sessions (week_number);

-- 4. Ingested Course Materials (Slides PDF/PPTX, Handouts, DOCX, Panopto SRT/TXT, Practice Qs)
CREATE TABLE IF NOT EXISTS public.school_materials (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES public.school_sessions(id) ON DELETE SET NULL,
    block_id UUID REFERENCES public.school_blocks(id) ON DELETE SET NULL,
    file_name TEXT NOT NULL,
    original_file_name TEXT NOT NULL DEFAULT '',
    file_type TEXT NOT NULL DEFAULT 'slides_pdf', -- slides_pdf | pptx | docx | transcript_srt | transcript_txt | practice_qs | handout | reading | dssg_guide | isgl_module | anatomy_lab | apkg
    category TEXT NOT NULL DEFAULT 'lecture',
    sha256_hash TEXT UNIQUE,
    local_path TEXT NOT NULL DEFAULT '',
    gdrive_file_id TEXT NOT NULL DEFAULT '',
    storage_prefix TEXT NOT NULL DEFAULT '',
    page_count INT NOT NULL DEFAULT 0,
    extracted_text TEXT NOT NULL DEFAULT '',
    slides_json JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ slideNumber, text, ocrText, imageUrl, highlightScore, isDiagram, caption }]
    transcript_segments JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ timeStr, startSecs, text }]
    processed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_materials_session ON public.school_materials (session_id);
CREATE INDEX IF NOT EXISTS idx_school_materials_block ON public.school_materials (block_id);
CREATE INDEX IF NOT EXISTS idx_school_materials_type ON public.school_materials (file_type);

-- 5. Editable Slide-Synced Lecture Notebooks (Pre-Written by Gemini + Inline Personal Annotations)
CREATE TABLE IF NOT EXISTS public.school_notebooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID UNIQUE REFERENCES public.school_sessions(id) ON DELETE CASCADE,
    block_id UUID REFERENCES public.school_blocks(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    ai_generated_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    user_notes_markdown TEXT NOT NULL DEFAULT '',
    slide_annotations JSONB NOT NULL DEFAULT '{}'::jsonb, -- { [slideNumOrBlockId]: "User markdown notes..." }
    md_mirror_path TEXT NOT NULL DEFAULT '',
    model_used TEXT NOT NULL DEFAULT '',
    is_completed BOOLEAN NOT NULL DEFAULT FALSE,
    mcc_approaches TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_notebooks_block ON public.school_notebooks (block_id);
CREATE INDEX IF NOT EXISTS idx_school_notebooks_completed ON public.school_notebooks (is_completed);

-- 6. Assignments & Small-Group Prep (DSSG / Case of the Week / ISGL / Anatomy Labs)
CREATE TABLE IF NOT EXISTS public.school_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    session_id UUID REFERENCES public.school_sessions(id) ON DELETE SET NULL,
    block_id UUID REFERENCES public.school_blocks(id) ON DELETE SET NULL,
    title TEXT NOT NULL,
    assignment_type TEXT NOT NULL DEFAULT 'dssg', -- dssg | isgl | case_of_the_week | anatomy_lab | clinical_skills | reflection | other
    due_date TEXT, -- YYYY-MM-DD
    source_material_id UUID REFERENCES public.school_materials(id) ON DELETE SET NULL,
    prompt_text TEXT NOT NULL DEFAULT '',
    draft_markdown TEXT NOT NULL DEFAULT '',
    user_edited_markdown TEXT NOT NULL DEFAULT '',
    citations_json JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ label, url, type, slideRef }]
    progressive_parts_json JSONB NOT NULL DEFAULT '[]'::jsonb, -- [{ partLabel, prompt, draft, unlocked }] for Case of the Week
    status TEXT NOT NULL DEFAULT 'pending', -- pending | drafted | reviewed | submitted
    model_used TEXT NOT NULL DEFAULT '',
    md_mirror_path TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_assignments_block ON public.school_assignments (block_id);
CREATE INDEX IF NOT EXISTS idx_school_assignments_type ON public.school_assignments (assignment_type);
CREATE INDEX IF NOT EXISTS idx_school_assignments_status ON public.school_assignments (status);

-- 7. Question Bank (Immutable Stable IDs for Permanent Answer History + Errata Tracking)
CREATE TABLE IF NOT EXISTS public.school_questions (
    id TEXT PRIMARY KEY, -- Immutable e.g. FOM-W03-PQ-04, FOM-OC-S12-01, FOM-NBME-S12-03
    block_id UUID REFERENCES public.school_blocks(id) ON DELETE SET NULL,
    session_id UUID REFERENCES public.school_sessions(id) ON DELETE SET NULL,
    course_name TEXT NOT NULL DEFAULT 'Foundations of Medicine',
    week_label TEXT NOT NULL DEFAULT 'Week 1',
    source TEXT NOT NULL DEFAULT 'prof', -- prof | qbank | tbl | oc | nbme | anatomy_pin | ecg
    question_num INT,
    topic TEXT NOT NULL DEFAULT 'General',
    objective TEXT NOT NULL DEFAULT '',
    stem TEXT NOT NULL,
    intro_html TEXT NOT NULL DEFAULT '',
    options_json JSONB NOT NULL DEFAULT '[]'::jsonb, -- [["A", "Option text"], ...]
    answer_keys TEXT[] NOT NULL DEFAULT '{}',        -- ["C"] or multi-select ["A","D"]
    keyed BOOLEAN NOT NULL DEFAULT TRUE,
    why_json JSONB NOT NULL DEFAULT '{}'::jsonb,     -- {"A":"Wrong. ...","C":"Correct. ..."}
    explanation TEXT NOT NULL DEFAULT '',
    hint TEXT NOT NULL DEFAULT '',
    ref TEXT NOT NULL DEFAULT '',
    images_json JSONB NOT NULL DEFAULT '[]'::jsonb,  -- [{ url, caption, masked }]
    errata TEXT NOT NULL DEFAULT '',                 -- Non-empty -> appears in Answer-Key Fixes tab
    note TEXT NOT NULL DEFAULT '',
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_questions_block ON public.school_questions (block_id);
CREATE INDEX IF NOT EXISTS idx_school_questions_session ON public.school_questions (session_id);
CREATE INDEX IF NOT EXISTS idx_school_questions_source ON public.school_questions (source);
CREATE INDEX IF NOT EXISTS idx_school_questions_topic ON public.school_questions (topic);

-- 8. Question Attempt History (1 row per question with latest pick, tries, flag & strikethroughs)
CREATE TABLE IF NOT EXISTS public.school_question_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    question_id TEXT UNIQUE NOT NULL REFERENCES public.school_questions(id) ON DELETE CASCADE,
    picked TEXT[] NOT NULL DEFAULT '{}',
    is_correct BOOLEAN NOT NULL DEFAULT FALSE,
    tries INT NOT NULL DEFAULT 1,
    flagged BOOLEAN NOT NULL DEFAULT FALSE,
    strikethroughs TEXT[] NOT NULL DEFAULT '{}',
    last_attempted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_school_q_attempts_correct ON public.school_question_attempts (is_correct);
CREATE INDEX IF NOT EXISTS idx_school_q_attempts_flagged ON public.school_question_attempts (flagged);

-- 9. Clerkship Knowledge Vault (Hybrid Full-Text + Slide Vision OCR + gemini-embedding-2 Multimodal Vector Index)
CREATE TABLE IF NOT EXISTS public.school_knowledge_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    block_id UUID REFERENCES public.school_blocks(id) ON DELETE SET NULL,
    session_id UUID REFERENCES public.school_sessions(id) ON DELETE CASCADE,
    source_type TEXT NOT NULL DEFAULT 'slide', -- slide | notebook | user_note | transcript | assignment | question | anki_card | approach
    source_id TEXT NOT NULL DEFAULT '',
    title TEXT NOT NULL DEFAULT '',
    subtitle TEXT NOT NULL DEFAULT '',
    content TEXT NOT NULL DEFAULT '',
    slide_number INT,
    image_url TEXT NOT NULL DEFAULT '',
    panopto_url TEXT NOT NULL DEFAULT '',
    mcc_tags TEXT[] NOT NULL DEFAULT '{}',
    is_completed_source BOOLEAN NOT NULL DEFAULT FALSE,
    search_tsv TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('english', coalesce(title, '') || ' ' || coalesce(subtitle, '') || ' ' || coalesce(content, ''))
    ) STORED,
    embedding vector(768),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_tsv ON public.school_knowledge_chunks USING GIN (search_tsv);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_mcc ON public.school_knowledge_chunks USING GIN (mcc_tags);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_session ON public.school_knowledge_chunks (session_id);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_source_type ON public.school_knowledge_chunks (source_type);
CREATE INDEX IF NOT EXISTS idx_knowledge_chunks_embedding ON public.school_knowledge_chunks USING hnsw (embedding vector_cosine_ops);

-- Hybrid Search RPC: blends PostgreSQL full-text rank + pgvector cosine similarity
CREATE OR REPLACE FUNCTION public.search_school_knowledge(
    query_text TEXT DEFAULT '',
    query_embedding vector(768) DEFAULT NULL,
    match_count INT DEFAULT 25,
    only_completed BOOLEAN DEFAULT FALSE,
    source_filter TEXT DEFAULT NULL
)
RETURNS TABLE (
    id UUID,
    block_id UUID,
    session_id UUID,
    source_type TEXT,
    source_id TEXT,
    title TEXT,
    subtitle TEXT,
    content TEXT,
    slide_number INT,
    image_url TEXT,
    panopto_url TEXT,
    mcc_tags TEXT[],
    is_completed_source BOOLEAN,
    keyword_score FLOAT,
    semantic_score FLOAT,
    combined_score FLOAT
)
LANGUAGE sql
STABLE
AS $$
    WITH scored AS (
        SELECT
            k.id,
            k.block_id,
            k.session_id,
            k.source_type,
            k.source_id,
            k.title,
            k.subtitle,
            k.content,
            k.slide_number,
            k.image_url,
            k.panopto_url,
            k.mcc_tags,
            k.is_completed_source,
            CASE
                WHEN coalesce(trim(query_text), '') = '' THEN 0.0
                ELSE ts_rank_cd(k.search_tsv, websearch_to_tsquery('english', query_text))::float
            END AS kw,
            CASE
                WHEN query_embedding IS NULL OR k.embedding IS NULL THEN 0.0
                ELSE GREATEST(0.0, 1.0 - (k.embedding <=> query_embedding))::float
            END AS sem
        FROM public.school_knowledge_chunks k
        WHERE (NOT only_completed OR k.is_completed_source = TRUE)
          AND (source_filter IS NULL OR source_filter = '' OR source_filter = 'all' OR k.source_type = source_filter)
          AND (
              coalesce(trim(query_text), '') = ''
              OR k.search_tsv @@ websearch_to_tsquery('english', query_text)
              OR k.title ILIKE '%' || query_text || '%'
              OR k.content ILIKE '%' || query_text || '%'
              OR (query_embedding IS NOT NULL AND k.embedding IS NOT NULL)
          )
    )
    SELECT
        s.id,
        s.block_id,
        s.session_id,
        s.source_type,
        s.source_id,
        s.title,
        s.subtitle,
        s.content,
        s.slide_number,
        s.image_url,
        s.panopto_url,
        s.mcc_tags,
        s.is_completed_source,
        s.kw AS keyword_score,
        s.sem AS semantic_score,
        (s.kw * 0.45 + s.sem * 0.55 + CASE WHEN s.kw > 0 THEN 0.15 ELSE 0.0 END) AS combined_score
    FROM scored s
    ORDER BY combined_score DESC, s.kw DESC, s.sem DESC
    LIMIT GREATEST(1, LEAST(match_count, 100));
$$;

-- 10. Manual Selective Weekly Prep Runs (tracks Plan My Week Wizard runs)
CREATE TABLE IF NOT EXISTS public.school_weekly_prep_runs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    execution_mode TEXT NOT NULL DEFAULT 'in_app', -- in_app | antigravity_handoff
    selected_config JSONB NOT NULL DEFAULT '{}'::jsonb,
    step_statuses JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    status TEXT NOT NULL DEFAULT 'pending', -- pending | running | completed | partial | failed
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_weekly_prep_runs_created ON public.school_weekly_prep_runs (created_at DESC);

-- 11. Supabase Storage Bucket for Compressed Cropped Slide JPEGs & Masked Q-Bank Crops
INSERT INTO storage.buckets (id, name, public)
VALUES ('school-slides', 'school-slides', true)
ON CONFLICT (id) DO NOTHING;

DO $$
BEGIN
    DROP POLICY IF EXISTS "Public read school-slides" ON storage.objects;
    DROP POLICY IF EXISTS "Public insert school-slides" ON storage.objects;
    DROP POLICY IF EXISTS "Public update school-slides" ON storage.objects;
    DROP POLICY IF EXISTS "Public delete school-slides" ON storage.objects;
    CREATE POLICY "Public read school-slides" ON storage.objects FOR SELECT USING (bucket_id = 'school-slides');
    CREATE POLICY "Public insert school-slides" ON storage.objects FOR INSERT WITH CHECK (bucket_id = 'school-slides');
    CREATE POLICY "Public update school-slides" ON storage.objects FOR UPDATE USING (bucket_id = 'school-slides');
    CREATE POLICY "Public delete school-slides" ON storage.objects FOR DELETE USING (bucket_id = 'school-slides');
END $$;

-- 12. RLS Policies matching Kevin-OS tables
DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'school_study_profile',
        'school_blocks',
        'school_sessions',
        'school_materials',
        'school_notebooks',
        'school_assignments',
        'school_questions',
        'school_question_attempts',
        'school_knowledge_chunks',
        'school_weekly_prep_runs'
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
