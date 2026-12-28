export type SchulichSemesterKey = 'fall-2026' | 'winter-2027' | 'other';

export interface SchulichBlockDefinition {
  semesterKey: SchulichSemesterKey;
  academicYearLabel: string; // Stored in school_blocks.academic_year e.g. 'Fall 2026' | 'Winter 2027'
  name: string;
  shortCode: string;
  folderSubpath: string;
  startDate: string; // YYYY-MM-DD (inclusive)
  endDate: string;   // YYYY-MM-DD (inclusive)
  isActiveDefault: boolean;
  ankiBaseDeck: string;
  examDates: Array<{ label: string; date: string }>;
  /** Optional non-instructional break week Monday YYYY-MM-DD to skip when numbering weeks */
  skipWeekMondays?: string[];
}

export interface SessionCurriculumPlacement {
  semesterKey: SchulichSemesterKey;
  academicYearLabel: string;
  blockName: string;
  blockShortCode: string;
  semesterWeekNumber: number; // 1-based instructional week within the semester (never null!)
  blockWeekNumber: number;    // 1-based week within that block (e.g. Cardio W1..W5)
  weekMonday: string;         // YYYY-MM-DD Monday of that week
  weekSunday: string;         // YYYY-MM-DD Sunday of that week
  weekRangeLabel: string;     // e.g. "Jan 4 – Jan 10"
}

/**
 * Verified Schulich Medicine 2026–2027 block boundaries derived directly from
 * Kevin's Elentra iCal curriculum & Progress Test milestones.
 */
export const ACTIVE_SEMESTER_KEY: SchulichSemesterKey = 'winter-2027';
export const ACTIVE_ACADEMIC_YEAR_LABEL = 'Winter 2027';
export const ACTIVE_COURSE_NAME = 'Principles of Medicine';

/**
 * Returns true if an Anki deck name belongs to an archived/prior semester
 * (e.g. Fall 2026 FoM / FoM_CLim / FoM Johnny / Archive::*).
 * Used so Winter 2027 Anki audits, card matching, and Vault searches never
 * accidentally pull or unsuspend last semester's cards!
 */
export function isArchivedSemesterAnkiDeck(deckName?: string | null): boolean {
  const d = String(deckName || '').trim();
  if (!d) return false;
  return /^(?:archive(?:::|$)|fom(?:[\s_:]|$)|foundations\s+of\s+medicine(?:::|$))/i.test(d);
}

/**
 * Determines whether a school_blocks row belongs to a given semester ('winter-2027' | 'fall-2026').
 */
export function isBlockInSemester(
  block: { academic_year?: string | null; short_code?: string | null; name?: string | null },
  semesterKey: 'winter-2027' | 'fall-2026' = 'winter-2027'
): boolean {
  const ay = String(block.academic_year || '').toLowerCase();
  const sc = String(block.short_code || '').toLowerCase();
  const nm = String(block.name || '').toLowerCase();
  const isWinter =
    ay.includes('winter') ||
    ['cardio', 'resp', 'gi', 'gu', 'review', 'pom1', 'pom'].includes(sc) ||
    nm.includes('principles of medicine');
  const isFall =
    ay.includes('fall') ||
    ['b1', 'b2', 'b3', 'b4', 'fom', 'heme', 'i&i'].includes(sc) ||
    nm.includes('foundations of medicine');
  return semesterKey === 'winter-2027' ? isWinter && !isFall : isFall && !isWinter;
}

export const SCHULICH_2026_2027_BLOCKS: SchulichBlockDefinition[] = [
  // ── FALL 2026 (Foundations of Medicine — 4 Blocks, Weeks 1–15 + PT 1–3 & Final Exam) ──
  {
    semesterKey: 'fall-2026',
    academicYearLabel: 'Fall 2026',
    name: 'Block 1',
    shortCode: 'B1',
    folderSubpath: 'First Year\\Foundations of Medicine',
    startDate: '2026-08-31',
    endDate: '2026-09-27',
    isActiveDefault: false,
    ankiBaseDeck: 'FoM',
    examDates: [
      { label: 'Progress Test #1 (PT 1)', date: '2026-09-25' },
    ],
  },
  {
    semesterKey: 'fall-2026',
    academicYearLabel: 'Fall 2026',
    name: 'Block 2',
    shortCode: 'B2',
    folderSubpath: 'First Year\\Foundations of Medicine',
    startDate: '2026-09-28',
    endDate: '2026-10-25',
    isActiveDefault: false,
    ankiBaseDeck: 'FoM',
    examDates: [
      { label: 'Progress Test #2 (PT 2)', date: '2026-10-23' },
    ],
  },
  {
    semesterKey: 'fall-2026',
    academicYearLabel: 'Fall 2026',
    name: 'Block 3',
    shortCode: 'B3',
    folderSubpath: 'First Year\\Foundations of Medicine',
    startDate: '2026-10-26',
    endDate: '2026-11-22',
    isActiveDefault: false,
    ankiBaseDeck: 'FoM::Hematology',
    examDates: [
      { label: 'Progress Test #3 (PT 3)', date: '2026-11-20' },
      { label: 'Clinical Skills 1 TOSCE', date: '2026-11-23' },
    ],
  },
  {
    semesterKey: 'fall-2026',
    academicYearLabel: 'Fall 2026',
    name: 'Block 4',
    shortCode: 'B4',
    folderSubpath: 'First Year\\Foundations of Medicine',
    startDate: '2026-11-23',
    endDate: '2026-12-31',
    isActiveDefault: false,
    ankiBaseDeck: 'FoM::I&I',
    examDates: [
      { label: 'Fall Final Summative Exam', date: '2026-12-17' },
    ],
  },

  // ── WINTER / SPRING 2027 (Principles of Medicine) ──
  {
    semesterKey: 'winter-2027',
    academicYearLabel: 'Winter 2027',
    name: 'Cardiology',
    shortCode: 'Cardio',
    folderSubpath: 'First Year\\Principles of Medicine\\Cardiology',
    startDate: '2027-01-04',
    endDate: '2027-02-07',
    isActiveDefault: true,
    ankiBaseDeck: 'PoM::Cardiology',
    examDates: [
      { label: 'Progress Test #1 (Cardiology)', date: '2027-02-12' },
    ],
  },
  {
    semesterKey: 'winter-2027',
    academicYearLabel: 'Winter 2027',
    name: 'Respirology & ENT',
    shortCode: 'Resp',
    folderSubpath: 'First Year\\Principles of Medicine\\Respirology',
    startDate: '2027-02-08',
    endDate: '2027-03-07',
    isActiveDefault: false,
    ankiBaseDeck: 'PoM::Respirology',
    examDates: [
      { label: 'Progress Test #1', date: '2027-02-12' },
      { label: 'Progress Test #2 (Respirology)', date: '2027-03-12' },
    ],
  },
  {
    semesterKey: 'winter-2027',
    academicYearLabel: 'Winter 2027',
    name: 'Gastroenterology (GI)',
    shortCode: 'GI',
    folderSubpath: 'First Year\\Principles of Medicine\\Gastroenterology',
    startDate: '2027-03-08',
    endDate: '2027-04-08',
    isActiveDefault: false,
    ankiBaseDeck: 'PoM::GI',
    skipWeekMondays: ['2027-03-15'], // Spring Break / Reading Week
    examDates: [
      { label: 'Progress Test #2', date: '2027-03-12' },
      { label: 'Progress Test #3 (GI)', date: '2027-04-16' },
    ],
  },
  {
    semesterKey: 'winter-2027',
    academicYearLabel: 'Winter 2027',
    name: 'Genitourinary (GU)',
    shortCode: 'GU',
    folderSubpath: 'First Year\\Principles of Medicine\\Genitourinary',
    startDate: '2027-04-09',
    endDate: '2027-05-09',
    isActiveDefault: false,
    ankiBaseDeck: 'PoM::GU',
    examDates: [
      { label: 'Progress Test #3', date: '2027-04-16' },
      { label: 'Anatomy Summative Exam', date: '2027-04-30' },
    ],
  },
  {
    semesterKey: 'winter-2027',
    academicYearLabel: 'Winter 2027',
    name: 'Review & Discovery',
    shortCode: 'Review',
    folderSubpath: 'First Year\\Principles of Medicine\\Review',
    startDate: '2027-05-10',
    endDate: '2027-06-30',
    isActiveDefault: false,
    ankiBaseDeck: 'PoM',
    examDates: [
      { label: 'CS1 TOSCE', date: '2027-05-12' },
      { label: 'Final Integrated Assessment', date: '2027-05-20' },
    ],
  },
];

const SEMESTER_ANCHORS: Record<
  Exclude<SchulichSemesterKey, 'other'>,
  { startMonday: string; skipMondays: string[]; label: string }
> = {
  'fall-2026': {
    startMonday: '2026-08-31',
    skipMondays: [],
    label: 'Fall 2026',
  },
  'winter-2027': {
    startMonday: '2027-01-04',
    skipMondays: ['2027-03-15'], // Spring Break
    label: 'Winter 2027',
  },
};

export function getMondayOfDate(dateStr: string): string {
  const clean = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '2027-01-04';
  const d = new Date(`${clean}T12:00:00Z`);
  const day = d.getUTCDay(); // 0=Sun, 1=Mon, ..., 6=Sat
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  return d.toISOString().slice(0, 10);
}

export function addDaysIso(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function formatShortDateRange(mondayIso: string, sundayIso: string): string {
  const fmt = (iso: string) => {
    const d = new Date(`${iso}T12:00:00Z`);
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
  };
  return `${fmt(mondayIso)} – ${fmt(sundayIso)}`;
}

function countInstructionalWeeks(
  anchorMonday: string,
  targetMonday: string,
  skipMondays: string[] = []
): number {
  const aMs = new Date(`${anchorMonday}T12:00:00Z`).getTime();
  const tMs = new Date(`${targetMonday}T12:00:00Z`).getTime();
  const rawDiff = Math.floor((tMs - aMs) / (7 * 86_400_000));
  if (rawDiff < 0) return 1;
  let skipped = 0;
  for (const sk of skipMondays) {
    if (sk > anchorMonday && sk < targetMonday) {
      skipped += 1;
    }
  }
  return Math.max(1, rawDiff + 1 - skipped);
}

export function inferSemesterKeyFromDate(dateStr: string): SchulichSemesterKey {
  const clean = String(dateStr || '').slice(0, 10);
  if (clean >= '2026-08-01' && clean <= '2026-12-31') return 'fall-2026';
  if (clean >= '2027-01-01' && clean <= '2027-07-31') return 'winter-2027';
  return 'other';
}

/**
 * Classifies any Elentra session date (and optional title) into its exact
 * Schulich Semester, Block (Cardiology, Respirology, GI, GU, FoM, Heme, I&I),
 * and consistent 1-based instructional Week # (never null!).
 */
export function classifySchulichSession(
  sessionDate: string | null | undefined,
  title = ''
): SessionCurriculumPlacement {
  const cleanDate = String(sessionDate || '').slice(0, 10);
  const weekMonday = getMondayOfDate(cleanDate || '2027-01-04');
  const weekSunday = addDaysIso(weekMonday, 6);
  const weekRangeLabel = formatShortDateRange(weekMonday, weekSunday);

  // Special case: Friday Progress Test belongs to the block it tests!
  const titleLower = title.toLowerCase();
  if (/progress\s*test\s*#?\s*1\b/i.test(titleLower) && cleanDate.startsWith('2027-')) {
    const cardio = SCHULICH_2026_2027_BLOCKS.find((b) => b.shortCode === 'Cardio')!;
    return {
      semesterKey: 'winter-2027',
      academicYearLabel: cardio.academicYearLabel,
      blockName: cardio.name,
      blockShortCode: cardio.shortCode,
      semesterWeekNumber: countInstructionalWeeks('2027-01-04', weekMonday, ['2027-03-15']),
      blockWeekNumber: 5,
      weekMonday,
      weekSunday,
      weekRangeLabel,
    };
  }
  if (/progress\s*test\s*#?\s*2\b/i.test(titleLower) && cleanDate.startsWith('2027-')) {
    const resp = SCHULICH_2026_2027_BLOCKS.find((b) => b.shortCode === 'Resp')!;
    return {
      semesterKey: 'winter-2027',
      academicYearLabel: resp.academicYearLabel,
      blockName: resp.name,
      blockShortCode: resp.shortCode,
      semesterWeekNumber: countInstructionalWeeks('2027-01-04', weekMonday, ['2027-03-15']),
      blockWeekNumber: 4,
      weekMonday,
      weekSunday,
      weekRangeLabel,
    };
  }
  if (/progress\s*test\s*#?\s*3\b/i.test(titleLower) && cleanDate.startsWith('2027-')) {
    const gi = SCHULICH_2026_2027_BLOCKS.find((b) => b.shortCode === 'GI')!;
    return {
      semesterKey: 'winter-2027',
      academicYearLabel: gi.academicYearLabel,
      blockName: gi.name,
      blockShortCode: gi.shortCode,
      semesterWeekNumber: countInstructionalWeeks('2027-01-04', weekMonday, ['2027-03-15']),
      blockWeekNumber: 4,
      weekMonday,
      weekSunday,
      weekRangeLabel,
    };
  }

  // Exact range lookup against known 2026–2027 blocks
  const matchedBlock =
    SCHULICH_2026_2027_BLOCKS.find(
      (b) => cleanDate >= b.startDate && cleanDate <= b.endDate
    ) ||
    (cleanDate >= '2026-08-01' && cleanDate < '2026-08-31'
      ? SCHULICH_2026_2027_BLOCKS[0]
      : null);

  if (matchedBlock && matchedBlock.semesterKey !== 'other') {
    const semAnchor = SEMESTER_ANCHORS[matchedBlock.semesterKey];
    const semesterWeekNumber = countInstructionalWeeks(
      semAnchor.startMonday,
      weekMonday,
      semAnchor.skipMondays
    );
    const blockAnchorMonday = getMondayOfDate(matchedBlock.startDate);
    const blockWeekNumber = countInstructionalWeeks(
      blockAnchorMonday,
      weekMonday,
      matchedBlock.skipWeekMondays || []
    );

    return {
      semesterKey: matchedBlock.semesterKey,
      academicYearLabel: matchedBlock.academicYearLabel,
      blockName: matchedBlock.name,
      blockShortCode: matchedBlock.shortCode,
      semesterWeekNumber,
      blockWeekNumber,
      weekMonday,
      weekSunday,
      weekRangeLabel,
    };
  }

  // Fallback for future M2+ years: infer semester & week from date
  const year = cleanDate ? parseInt(cleanDate.slice(0, 4), 10) : 2027;
  const month = cleanDate ? parseInt(cleanDate.slice(5, 7), 10) : 1;
  const isFall = month >= 8;
  const fallbackAnchor = isFall ? `${year}-09-01` : `${year}-01-04`;
  const semesterWeekNumber = countInstructionalWeeks(
    getMondayOfDate(fallbackAnchor),
    weekMonday
  );

  return {
    semesterKey: 'other',
    academicYearLabel: isFall ? `Fall ${year}` : `Winter ${year}`,
    blockName: isFall ? 'Fall Block' : 'Winter Block',
    blockShortCode: isFall ? 'FALL' : 'WIN',
    semesterWeekNumber,
    blockWeekNumber: semesterWeekNumber,
    weekMonday,
    weekSunday,
    weekRangeLabel,
  };
}

/**
 * Extracts bracketed online module duration in minutes from Elentra summaries,
 * supporting `(45 min)`, `(45 mins)`, `(90 minutes)`, `(55min)`, `FLAG (30 min)`.
 */
export function extractElentraModuleMinutes(summary: string): number | null {
  const m = String(summary || '').match(/\(\s*(\d{1,3})\s*(?:minutes?|mins?)\s*\)/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Returns true if a session is an Anatomy topic (either primary category `anatomy`,
 * tagged `#Anatomy`, dedicated Anatomy hub, or Anatomy/cadaver/dissection title).
 */
export function isAnatomySession(session?: {
  title?: string | null;
  category?: string | null;
  tags?: string[] | null;
  elentra_uid?: string | null;
} | null): boolean {
  if (!session) return false;
  const cat = String(session.category || '').toLowerCase();
  const uid = String(session.elentra_uid || '').toLowerCase();
  if (cat === 'anatomy') return true;
  if (uid.includes('dedicated:') && uid.includes('anatomy')) return true;
  if (
    Array.isArray(session.tags) &&
    session.tags.some((t) => /^anatomy$/i.test(String(t || '').trim()))
  ) {
    return true;
  }
  return /\banatomy\b|cadaver|dissection|bell\s*ringer/i.test(String(session.title || ''));
}

/**
 * Returns true if a session is an Online Module — either primary category `module`,
 * tagged `#Online Module` / `#Module`, OR carrying a bracketed Elentra minute duration
 * like `(118 minutes)` / `(83 min)` (including timed Anatomy online modules!).
 */
export function isOnlineModuleSession(session?: {
  title?: string | null;
  category?: string | null;
  tags?: string[] | null;
} | null): boolean {
  if (!session) return false;
  const cat = String(session.category || '').toLowerCase();
  if (cat === 'module') return true;
  if (
    Array.isArray(session.tags) &&
    session.tags.some((t) => /^(?:online\s*module|module)$/i.test(String(t || '').trim()))
  ) {
    return true;
  }
  // Any Anatomy / Lecture / Class session with timed minutes in brackets is an Online Module
  if (
    (cat === '' || cat === 'anatomy' || cat === 'lecture' || cat === 'class') &&
    extractElentraModuleMinutes(session.title || '') !== null
  ) {
    return true;
  }
  return false;
}

/**
 * True specifically when a session is BOTH an Online Module (bracketed minutes) AND Anatomy
 * — distinct from scheduled in-class Anatomy sessions like "Clinical Anatomy of the Heart".
 */
export function isTimedAnatomyModule(session?: {
  title?: string | null;
  category?: string | null;
  tags?: string[] | null;
  elentra_uid?: string | null;
} | null): boolean {
  if (!session) return false;
  return isAnatomySession(session) && isOnlineModuleSession(session);
}

/**
 * Matches a session against a category filter chip/dropdown so timed Anatomy modules
 * appear under BOTH `module` AND `anatomy` filters!
 */
export function sessionMatchesCategoryFilter(
  session: {
    title?: string | null;
    category?: string | null;
    tags?: string[] | null;
    elentra_uid?: string | null;
  },
  filter: string
): boolean {
  if (!filter || filter === 'all') return true;
  if (session.category === filter) return true;
  if (filter === 'module' && isOnlineModuleSession(session)) return true;
  if (filter === 'anatomy' && isAnatomySession(session)) return true;
  return false;
}

/**
 * Kevin's exact 7 flat course folder headings inside OneDrive & Google Drive:
 * Anatomy | Clinical Skills | DSSG | ISGL | Lecture Slides | Practice | Readings
 */
export const KEVIN_COURSE_FOLDERS = [
  'Anatomy',
  'Clinical Skills',
  'DSSG',
  'ISGL',
  'Lecture Slides',
  'Practice',
  'Readings',
] as const;

export type KevinCourseFolder = (typeof KEVIN_COURSE_FOLDERS)[number];

export function resolveCourseFolderName(
  category?: string | null,
  fileType?: string | null,
  fileName = '',
  sessionTitle = ''
): KevinCourseFolder {
  const cat = String(category || '').toLowerCase();
  const ft = String(fileType || '').toLowerCase();
  const fnOnly = String(fileName || '').toLowerCase();
  const titleLow = String(sessionTitle || '').toLowerCase();
  const fn = `${fnOnly} ${titleLow}`;

  // Mini-Text PDF Notes (from Anatomy online modules) ALWAYS go to Anatomy
  const fnNorm = fnOnly.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  const isMiniTextNotes = /\bmini\s*(?:text|pdf)\b|\bminipdf\b|\btext\s*notes?\b/i.test(fnNorm);
  if (isMiniTextNotes) {
    return 'Anatomy';
  }

  // Timed Anatomy Online Modules (e.g. "(118 minutes) Anatomy of the Heart and Mediastinum"):
  //   - Mini-Text PDF Notes -> Anatomy (handled above)
  //   - Readings / Case Reports -> Readings
  //   - Lecture / Slides PDF/PPTX -> Lecture Slides!
  const isTimedAnatomyMod =
    extractElentraModuleMinutes(sessionTitle) !== null &&
    /\banatomy\b|cadaver|dissection|bell\s*ringer/i.test(titleLow);
  if (isTimedAnatomyMod) {
    if (cat === 'reading' || ft === 'reading' || /\breadings?\b|\bcase\s*reports?\b|\barticles?\b/.test(fnOnly)) {
      return 'Readings';
    }
    return 'Lecture Slides';
  }

  if (cat === 'anatomy' || ft === 'anatomy_lab' || /\banatomy\b|cadaver|dissection|bell\s*ringer/.test(fn)) {
    return 'Anatomy';
  }
  if (cat === 'clinical_skills' || /clinical\s*skills|\bcs1\b|\bcs2\b|\btosce\b|\bosce\b/.test(fn)) {
    return 'Clinical Skills';
  }
  if (cat === 'dssg' || ft === 'dssg_guide' || /\bdssg\b|case\s*of\s*the\s*week|\bcotw\b/.test(fn)) {
    return 'DSSG';
  }
  if (cat === 'isgl' || ft === 'isgl_module' || /\bisgl\b/.test(fn)) {
    return 'ISGL';
  }
  if (
    cat === 'practice' ||
    cat === 'assignment' ||
    ft === 'practice_qs' ||
    /\bquiz\b|\bpractice\b|\bqbank\b|progress\s*test|\bpt\s*\d\b|nicole/.test(fn)
  ) {
    return 'Practice';
  }
  if (cat === 'reading' || ft === 'reading' || /\breadings?\b|\bcase\s*reports?\b|\barticles?\b/.test(fn)) {
    return 'Readings';
  }
  return 'Lecture Slides';
}

export type DedicatedTabKey = 'nicoles_notes' | 'clinical_skills' | 'anatomy' | 'isgl';

export interface DedicatedTabDefinition {
  key: DedicatedTabKey;
  title: string;
  icon: string;
  color: string;
  defaultCategory: 'reading' | 'clinical_skills' | 'anatomy' | 'isgl';
  subtitle: string;
}

export const DEDICATED_WORKSPACE_TABS: DedicatedTabDefinition[] = [
  {
    key: 'nicoles_notes',
    title: "Nicole's Notes",
    icon: '📘',
    color: '#f43f5e',
    defaultCategory: 'reading',
    subtitle: 'High-level in-house review PDF & consolidated study aide',
  },
  {
    key: 'clinical_skills',
    title: 'Clinical Skills',
    icon: '🩺',
    color: '#f59e0b',
    defaultCategory: 'clinical_skills',
    subtitle: 'CS1 / CS2 / TOSCE / Interviewing & physical exam notes',
  },
  {
    key: 'anatomy',
    title: 'Anatomy',
    icon: '🦴',
    color: '#eab308',
    defaultCategory: 'anatomy',
    subtitle: 'Gross anatomy labs, cadaver dissection & bell-ringer prep',
  },
  {
    key: 'isgl',
    title: 'ISGL',
    icon: '🔬',
    color: '#10b981',
    defaultCategory: 'isgl',
    subtitle: 'Longitudinal ISGL sessions, prep guides & small-group notes',
  },
];

export function getBlockReviewTabTitle(blockShortCode: string): string {
  switch (String(blockShortCode || '').toLowerCase()) {
    case 'cardio':
      return 'PT 1 Review';
    case 'resp':
      return 'PT 2 Review';
    case 'gi':
      return 'PT 3 Review';
    case 'gu':
      return 'PT 4 Review';
    case 'review':
      return 'Final Exam Review';
    case 'b1':
    case 'fom':
      return 'PT 1 Review';
    case 'b2':
      return 'PT 2 Review';
    case 'b3':
    case 'heme':
      return 'PT 3 Review';
    case 'b4':
    case 'i&i':
      return 'Final Exam Review';
    default:
      return 'PT / Exam Review';
  }
}

export function getBlockReviewSectionTitles(blockShortCode: string): string[] {
  return [getBlockReviewTabTitle(blockShortCode), 'Weekly Quizzes', 'Practice Questions'];
}

export interface SessionCategoryMeta {
  value:
    | 'module'
    | 'lecture'
    | 'dssg'
    | 'isgl'
    | 'anatomy'
    | 'clinical_skills'
    | 'assignment'
    | 'practice'
    | 'reading'
    | 'class';
  label: string;
  shortLabel: string;
  icon: string;
  badgeClass: string;
}

export const SESSION_CATEGORY_OPTIONS: SessionCategoryMeta[] = [
  {
    value: 'module',
    label: 'Module',
    shortLabel: 'MOD',
    icon: '💻',
    badgeClass: 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40',
  },
  {
    value: 'lecture',
    label: 'Lecture',
    shortLabel: 'LEC',
    icon: '🎓',
    badgeClass: 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40',
  },
  {
    value: 'dssg',
    label: 'DSSG',
    shortLabel: 'DSSG',
    icon: '👥',
    badgeClass: 'bg-teal-500/20 text-teal-200 border-teal-500/40',
  },
  {
    value: 'isgl',
    label: 'ISGL',
    shortLabel: 'ISGL',
    icon: '🔬',
    badgeClass: 'bg-violet-500/20 text-violet-200 border-violet-500/40',
  },
  {
    value: 'anatomy',
    label: 'Anatomy',
    shortLabel: 'ANAT',
    icon: '🦴',
    badgeClass: 'bg-amber-500/20 text-amber-200 border-amber-500/40',
  },
  {
    value: 'clinical_skills',
    label: 'Clinical',
    shortLabel: 'CLIN',
    icon: '🩺',
    badgeClass: 'bg-sky-500/20 text-sky-200 border-sky-500/40',
  },
  {
    value: 'assignment',
    label: 'Assignment',
    shortLabel: 'ASGN',
    icon: '📋',
    badgeClass: 'bg-fuchsia-500/20 text-fuchsia-200 border-fuchsia-500/40',
  },
  {
    value: 'practice',
    label: 'Exam / Review',
    shortLabel: 'EXAM',
    icon: '📝',
    badgeClass: 'bg-orange-500/20 text-orange-200 border-orange-500/40',
  },
  {
    value: 'reading',
    label: 'Reading',
    shortLabel: 'READ',
    icon: '📖',
    badgeClass: 'bg-blue-500/20 text-blue-200 border-blue-500/40',
  },
  {
    value: 'class',
    label: 'Class',
    shortLabel: 'CLS',
    icon: '🏫',
    badgeClass: 'bg-zinc-700/60 text-zinc-200 border-zinc-600/60',
  },
];

export function getSessionCategoryMeta(category?: string | null): SessionCategoryMeta {
  const norm = String(category || 'lecture').toLowerCase().trim();
  return (
    SESSION_CATEGORY_OPTIONS.find((c) => c.value === norm) ||
    SESSION_CATEGORY_OPTIONS[1] // Lecture default
  );
}

/**
 * Strips any legacy OneNote symbol prefix (`*`, `**`, `+`, `++`, `=`, `==`, `^`, `^^`)
 * OR custom Kevin-OS status/category heading prefix (`🟢 [COMPLETE] 💻 Module · `)
 * to recover the clean base lecture/assignment title.
 */
export function stripSessionHeadingPrefix(raw: string): string {
  let s = String(raw || '').trim();
  // Strip status emoji + bracketed tag e.g. "🟢 [COMPLETE] " or "🔴 [INCOMPLETE] "
  s = s.replace(/^(?:🟢|🔴|✅|⭕)\s*/u, '');
  s = s.replace(/^\[(?:COMPLETE|COMPLETED|DONE|INCOMPLETE|IN PROGRESS|TODO)\]\s*/i, '');
  // Strip custom category emoji + label + separator e.g. "💻 Module · " or "[MODULE] "
  s = s.replace(
    /^(?:💻|🎓|👥|🔬|🦴|🩺|📋|📝|📖|🏫|📌)\s*(?:Module|Lecture|DSSG|ISGL|Anatomy|Clinical(?:\s+Skills)?|Assignment|Exam\s*\/\s*Review|Practice|Reading|Class|Other)\s*[·:\-|]\s*/iu,
    ''
  );
  s = s.replace(
    /^\[(?:MOD|MODULE|LEC|LECTURE|DSSG|ISGL|ANAT|ANATOMY|CLIN|CLINICAL|ASGN|ASSIGNMENT|EXAM|PRACTICE|READ|READING|CLS|CLASS)\]\s*/i,
    ''
  );
  // Strip legacy OneNote symbols if present
  s = s.replace(/^(?:\*\*|\*|\+\+|\+|==|=|\^\^|\^)\s*/, '');
  return s.trim();
}

/**
 * Returns the compact custom icon + status symbol prefix (replaces legacy `* / + / = / ^`).
 */
export function getOneNoteSymbolPrefix(
  category: string,
  isCompleted: boolean
): string {
  const meta = getSessionCategoryMeta(category);
  return `${isCompleted ? '🟢' : '🔴'} ${meta.icon} `;
}

/**
 * Formats a clear, color-coded heading title for Kevin's Master Semester Google Doc:
 * - Complete: `🟢 [COMPLETE] 💻 Module · Title` (rendered with Green banner highlight)
 * - Incomplete / In Progress: `🔴 [INCOMPLETE] 💻 Module · Title` (rendered with Red banner highlight)
 */
export function formatOneNoteHeadingTitle(
  title: string,
  category: string,
  isCompleted: boolean
): string {
  const clean = stripSessionHeadingPrefix(title);
  const meta = getSessionCategoryMeta(category);
  const statusTag = isCompleted ? '🟢 [COMPLETE]' : '🔴 [INCOMPLETE]';
  return `${statusTag} ${meta.icon} ${meta.label} · ${clean}`;
}

export const formatSessionDocHeadingTitle = formatOneNoteHeadingTitle;

/**
 * Parses completion status & clean title from EITHER the new custom status/category heading format
 * (`🟢 [COMPLETE] 💻 Module · Title` / `🔴 [INCOMPLETE] 🎓 Lecture · Title`) OR legacy OneNote symbols.
 */
export function parseOneNoteCompletionFromHeading(heading: string): {
  cleanTitle: string;
  isCompleted: boolean | null;
  symbol: string;
  category?: string | null;
} {
  const trimmed = String(heading || '').trim();
  const cleanTitle = stripSessionHeadingPrefix(trimmed);

  // Detect new Green/Red status tags
  let isCompleted: boolean | null = null;
  let symbol = '';
  if (/^(?:🟢|✅)|^\[(?:COMPLETE|COMPLETED|DONE)\]/iu.test(trimmed)) {
    isCompleted = true;
    symbol = '🟢';
  } else if (/^(?:🔴|⭕)|^\[(?:INCOMPLETE|IN PROGRESS|TODO)\]/iu.test(trimmed)) {
    isCompleted = false;
    symbol = '🔴';
  } else {
    // Legacy OneNote symbol fallback
    const m = trimmed.match(/^(\*\*|\*|\+\+|\+|==|=|\^\^|\^)\s*(.+)$/);
    if (m) {
      symbol = m[1];
      isCompleted = symbol.length === 1;
    }
  }

  // Detect optional category label
  let category: string | null = null;
  for (const opt of SESSION_CATEGORY_OPTIONS) {
    if (
      trimmed.includes(`${opt.icon} ${opt.label}`) ||
      new RegExp(`\\[${opt.shortLabel}\\]|\\[${opt.label}\\]`, 'i').test(trimmed)
    ) {
      category = opt.value;
      break;
    }
  }

  return { cleanTitle, isCompleted, symbol, category };
}

