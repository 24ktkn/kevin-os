export type SchoolCategory = 'module' | 'assignment' | 'class';

export type CurriculumSessionCategory =
  | 'lecture'
  | 'module'
  | 'isgl'
  | 'dssg'
  | 'anatomy'
  | 'clinical_skills'
  | 'reading'
  | 'practice'
  | 'assignment'
  | 'class';

export type SchoolMaterialType =
  | 'slides_pdf'
  | 'pptx'
  | 'docx'
  | 'module_txt'
  | 'transcript_srt'
  | 'transcript_txt'
  | 'practice_qs'
  | 'handout'
  | 'reading'
  | 'dssg_guide'
  | 'isgl_module'
  | 'anatomy_lab'
  | 'apkg';

export type SchoolCommandTab =
  | 'planner'
  | 'workspace'
  | 'studio'
  | 'study'
  | 'notebooks'
  | 'assignments'
  | 'qbank'
  | 'weakspots'
  | 'anki'
  | 'vault'
  | 'tutor';

export interface SchoolEvent {
  uid: string;
  summary: string;
  description: string;
  location?: string;
  url?: string;
  dateStr: string;
  isAllDay: boolean;
  dateObj: string; // ISO string
  duration: number; // in minutes
  category: SchoolCategory;
  isScheduled?: boolean;
  isCompleted?: boolean;
  scheduledTime?: string;
  scheduledDate?: string;
  scheduledDuration?: number;
  scheduledCalendar?: string;
  scheduledIsTaskOnly?: boolean;
}

export interface SchoolFetchResponse {
  events: SchoolEvent[];
  error?: string;
  lastUpdated: string;
}

export interface SchoolStudyProfile {
  id: string;
  student_name: string;
  school_name: string;
  program_year: string;
  sleep_start: string; // '23:00'
  sleep_end: string;   // '07:00'
  onedrive_root_path: string;
  gdrive_folder_id: string;
  in_app_model: string;
  heavy_model: string;
  ocr_model: string;
  paid_api_enabled: boolean;
  use_google_search_grounding: boolean;
  notes_mirror_enabled: boolean;
  anki_active_cap: number;
  dssg_style_exemplar: string;
  isgl_style_exemplar: string;
  never_do_rules: string[];
  desktop_last_seen_at?: string | null;
  elentra_sso_status: 'connected' | 'expired' | 'disconnected';
  updated_at?: string;
}

export interface SchoolBlock {
  id: string;
  academic_year: string;
  name: string;
  short_code: string;
  folder_subpath: string;
  start_date?: string | null;
  end_date?: string | null;
  is_active: boolean;
  emphasis_markers: Array<{ label: string; pattern?: string; notes?: string }>;
  exam_dates: Array<{ name: string; date: string; covers?: string }>;
  anki_base_deck: string;
  created_at?: string;
  updated_at?: string;
}

export interface SessionStatusFlags {
  pulled: boolean;
  captions_ready: boolean;
  captions_pending: boolean;
  notes_ready: boolean;
  assignment_drafted: boolean;
  anki_audited: boolean;
  oc_ready: boolean;
  completed: boolean;
  custom_tags?: string[];
}

export interface SchoolSession {
  id: string;
  block_id?: string | null;
  elentra_uid?: string | null;
  session_code: string;
  week_number?: number | null;
  title: string;
  category: CurriculumSessionCategory;
  lecturer: string;
  session_date?: string | null;
  duration_mins: number;
  elentra_url: string;
  panopto_url: string;
  panopto_delivery_id: string;
  objectives: string[];
  mcc_presentations: string[];
  anki_deck_name: string;
  anki_tag_prefix: string;
  status_flags: SessionStatusFlags;
  created_at?: string;
  updated_at?: string;
  // Hydrated curriculum metadata returned by GET /api/school/sessions
  semester_key?: 'fall-2026' | 'winter-2027' | 'other';
  academic_year?: string;
  block_name?: string;
  block_short_code?: string;
  block_week_number?: number;
  week_monday?: string;
  week_range_label?: string;
  material_count?: number;
  tags?: string[];
  gdoc_url?: string;
}

export interface SlideAsset {
  slideNumber: number;
  text: string;
  ocrText?: string;
  imageUrl?: string;
  highlightScore?: number;
  isDiagram?: boolean;
  caption?: string;
}

export interface TranscriptSegment {
  timeStr: string;   // e.g. '14:32'
  startSecs: number; // e.g. 872
  text: string;
}

export interface SchoolMaterial {
  id: string;
  session_id?: string | null;
  block_id?: string | null;
  file_name: string;
  original_file_name: string;
  file_type: SchoolMaterialType;
  category: string;
  sha256_hash?: string | null;
  local_path: string;
  gdrive_file_id: string;
  storage_prefix: string;
  page_count: number;
  extracted_text: string;
  slides_json: SlideAsset[];
  transcript_segments: TranscriptSegment[];
  processed_at?: string | null;
  created_at?: string;
  updated_at?: string;
}

export interface NotebookSaidSignal {
  point: string;
  timeStr: string;
  startSecs?: number;
  panoptoUrl?: string;
  isNotTested?: boolean;
}

export interface NotebookBulletRow {
  id: string;
  bullets: string[];
  slideNumber?: number | null;
  slideImageUrl?: string;
  slideCaption?: string;
}

export interface NotebookContentBlock {
  id: string;
  heading: string;
  highYield?: boolean;
  isGapCheck?: boolean;
  rows: NotebookBulletRow[];
}

export interface NotebookComparisonTable {
  afterBlockIndex?: number;
  title: string;
  cols: string[];
  rows: string[][];
  highlightRows?: number[];
  note?: string;
  slides?: number[];
}

export interface NotebookMermaidMap {
  title: string;
  why: string;
  mermaid: string;
  notes?: string[];
}

export interface NotebookStructuredJson {
  sid?: string;
  title?: string;
  meta?: string;
  objectives?: string[];
  terms?: Array<[string, string]>;
  dont_confuse?: string[];
  big_picture?: string;
  eli5?: Array<[string, string]>;
  said_in_lecture?: NotebookSaidSignal[];
  blocks?: NotebookContentBlock[];
  tables?: NotebookComparisonTable[];
  mermaid_maps?: NotebookMermaidMap[];
  objectives_map?: Array<[string, string, string]>;
  mnemonics?: Array<[string, string]>;
  disagreements?: string[];
  unverified?: string[];
}

export interface SchoolNotebook {
  id: string;
  session_id: string;
  block_id?: string | null;
  title: string;
  ai_generated_json: NotebookStructuredJson;
  user_notes_markdown: string;
  slide_annotations: Record<string, string>;
  md_mirror_path: string;
  model_used: string;
  is_completed: boolean;
  mcc_approaches: string[];
  created_at?: string;
  updated_at?: string;
}

export interface AssignmentCitation {
  label: string;
  url?: string;
  type: 'slide' | 'web' | 'guideline' | 'textbook';
  slideRef?: string;
}

export interface ProgressiveCasePart {
  partLabel: string;
  prompt: string;
  draft: string;
  unlocked: boolean;
}

export interface SchoolAssignment {
  id: string;
  session_id?: string | null;
  block_id?: string | null;
  title: string;
  assignment_type: 'dssg' | 'isgl' | 'case_of_the_week' | 'anatomy_lab' | 'clinical_skills' | 'reflection' | 'other';
  due_date?: string | null;
  source_material_id?: string | null;
  prompt_text: string;
  draft_markdown: string;
  user_edited_markdown: string;
  citations_json: AssignmentCitation[];
  progressive_parts_json: ProgressiveCasePart[];
  status: 'pending' | 'drafted' | 'reviewed' | 'submitted';
  model_used: string;
  md_mirror_path: string;
  created_at?: string;
  updated_at?: string;
}

export type QuestionSource = 'prof' | 'qbank' | 'tbl' | 'oc' | 'nbme' | 'anatomy_pin' | 'ecg';

export interface QuestionImageRef {
  url: string;
  caption?: string;
  masked?: boolean;
}

export interface SchoolQuestion {
  id: string;
  block_id?: string | null;
  session_id?: string | null;
  course_name: string;
  week_label: string;
  source: QuestionSource;
  question_num?: number | null;
  topic: string;
  objective: string;
  stem: string;
  intro_html: string;
  options_json: Array<[string, string]>;
  answer_keys: string[];
  keyed: boolean;
  why_json: Record<string, string>;
  explanation: string;
  hint: string;
  ref: string;
  images_json: QuestionImageRef[];
  errata: string;
  note: string;
  created_at?: string;
  updated_at?: string;
}

export interface SchoolQuestionAttempt {
  id: string;
  question_id: string;
  picked: string[];
  is_correct: boolean;
  tries: number;
  flagged: boolean;
  strikethroughs: string[];
  last_attempted_at: string;
}

export interface KnowledgeSearchHit {
  id: string;
  block_id?: string | null;
  session_id?: string | null;
  source_type: string;
  source_id: string;
  title: string;
  subtitle: string;
  content: string;
  slide_number?: number | null;
  image_url: string;
  panopto_url: string;
  mcc_tags: string[];
  is_completed_source: boolean;
  keyword_score: number;
  semantic_score: number;
  combined_score: number;
}

export interface WeeklyPrepRun {
  id: string;
  start_date: string;
  end_date: string;
  execution_mode: 'in_app' | 'antigravity_handoff';
  selected_config: Record<string, unknown>;
  step_statuses: Array<{ step: string; status: 'pending' | 'running' | 'done' | 'skipped' | 'failed'; detail?: string }>;
  summary_json: Record<string, unknown>;
  status: 'pending' | 'running' | 'completed' | 'partial' | 'failed';
  created_at: string;
  completed_at?: string | null;
}

export type MedTutorMode =
  | 'check_model'
  | 'quiz_me'
  | 'socratic'
  | 'anatomy_whiteboard'
  | 'rapid_review'
  | 'lecture_2x'
  | 'teach_back'
  | 'tosce_sp';

export interface DesktopBridgeApi {
  isDesktop: boolean;
  getStatus: () => Promise<{
    ankiConnected: boolean;
    elentraSsoStatus: 'connected' | 'expired' | 'disconnected';
    watcherActive: boolean;
    oneDriveRoot: string;
    appVersion: string;
  }>;
  openElentraLogin: () => Promise<{ ok: boolean; status: string }>;
  pullElentraWeek: (opts: {
    startDate?: string;
    endDate?: string;
    weekNumber?: number;
    blockName?: string;
    sessionUids?: string[];
    sessions?: Array<{
      id: string;
      title: string;
      elentra_uid?: string | null;
      elentra_url?: string;
      block_id?: string | null;
      block_name?: string;
      week_number?: number | null;
      semester_key?: string;
      category?: string;
      session_date?: string | null;
    }>;
  }) => Promise<{
    ok: boolean;
    ssoExpired?: boolean;
    pulledFiles: Array<{
      fileName: string;
      localPath: string;
      category: string;
      sessionTitle?: string;
      sessionId?: string;
      materialId?: string;
      slideCount?: number;
    }>;
    pulledCaptions: Array<{
      sessionTitle: string;
      sessionId?: string;
      deliveryId: string;
      localPath: string;
      segmentCount: number;
    }>;
    missingRecordings: string[];
    sessionResults?: Array<{
      sessionId?: string;
      sessionTitle: string;
      elentraUrl?: string;
      filesFound: number;
      filesDownloaded: Array<{ fileName: string; localPath: string; slideCount?: number }>;
      captionsDownloaded: number;
      panoptoUrls: string[];
      status: 'downloaded' | 'no_files_posted' | 'no_url' | 'error';
      note?: string;
    }>;
    error?: string;
  }>;
  onCompileProgress?: (
    callback: (event: {
      index: number;
      total: number;
      sessionId?: string;
      sessionTitle: string;
      stage: 'opening' | 'downloading' | 'captions' | 'done' | 'empty' | 'error';
      detail: string;
    }) => void
  ) => () => void;
  openModuleCaptureWindow?: (opts: {
    sessionId: string;
    sessionTitle: string;
    elentraUid?: string;
    elentraUrl?: string;
    panoptoUrl?: string;
    blockId?: string | null;
    blockName?: string;
    weekNumber?: number | null;
    semesterKey?: string;
    category?: string;
  }) => Promise<{ ok: boolean; error?: string }>;
  onCaptureUpdate?: (
    callback: (event: {
      sessionId: string;
      kind: 'download' | 'module_snapshot' | 'panopto_captions' | 'error';
      fileName?: string;
      detail: string;
    }) => void
  ) => () => void;
  scanLocalFolder: (opts?: { subpath?: string; maxFiles?: number }) => Promise<{
    ok: boolean;
    processed: number;
    skipped: number;
    errors: string[];
  }>;
  mirrorMarkdownNote: (opts: { relativePath: string; content: string }) => Promise<{ ok: boolean; fullPath?: string; error?: string }>;
  openLocalPath: (targetPath: string) => Promise<{ ok: boolean }>;
  triggerAnkiSync: () => Promise<{ ok: boolean }>;
  openFloatingTimer?: (initialState?: FloatingTimerSyncPayload) => Promise<{ ok: boolean; error?: string }>;
  closeFloatingTimer?: () => Promise<{ ok: boolean }>;
  syncFloatingTimer?: (payload: FloatingTimerSyncPayload) => void;
  onFloatingTimerAction?: (callback: (action: FloatingTimerAction) => void) => () => void;
}

export interface FloatingTimerSyncPayload {
  active: boolean;
  isRunning: boolean;
  mode: 'stopwatch' | 'timer' | 'pomodoro' | 'idle';
  label: string;
  sublabel: string;
  emoji: string;
  accentColor: string;
  displayClock: string;
  progress: number;
  isPomo: boolean;
  isPomoBreak: boolean;
  isTimerDone: boolean;
  pomoRound?: number;
  pomoTotalRounds?: number;
  pomoCompletedInCycle?: number;
  defaultProjectName?: string;
  defaultProjectEmoji?: string;
  statusToast?: string | null;
}

export type FloatingTimerAction =
  | { type: 'toggle_pause' }
  | { type: 'advance_pomo' }
  | { type: 'finish_log' }
  | {
      type: 'quick_start';
      mode: 'pomodoro' | 'stopwatch';
      focusMins?: number;
      shortBreakMins?: number;
    }
  | { type: 'focus_main' };

declare global {
  interface Window {
    kevinDesktop?: DesktopBridgeApi;
  }
}
