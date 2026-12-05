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
export const SCHULICH_2026_2027_BLOCKS: SchulichBlockDefinition[] = [
  // ── FALL 2026 (Foundations of Medicine) ──
  {
    semesterKey: 'fall-2026',
    academicYearLabel: 'Fall 2026',
    name: 'Foundations of Medicine',
    shortCode: 'FoM',
    folderSubpath: 'First Year\\Foundations of Medicine',
    startDate: '2026-08-31',
    endDate: '2026-10-25',
    isActiveDefault: false,
    ankiBaseDeck: 'FoM',
    examDates: [
      { label: 'Foundations Mid-Block Assessments', date: '2026-10-23' },
    ],
  },
  {
    semesterKey: 'fall-2026',
    academicYearLabel: 'Fall 2026',
    name: 'Hematology',
    shortCode: 'Heme',
    folderSubpath: 'First Year\\Foundations of Medicine\\Hematology',
    startDate: '2026-10-26',
    endDate: '2026-11-22',
    isActiveDefault: false,
    ankiBaseDeck: 'FoM::Hematology',
    examDates: [
      { label: 'Clinical Skills 1 TOSCE', date: '2026-11-23' },
    ],
  },
  {
    semesterKey: 'fall-2026',
    academicYearLabel: 'Fall 2026',
    name: 'Infection & Immunity',
    shortCode: 'I&I',
    folderSubpath: 'First Year\\Foundations of Medicine\\Infection & Immunity',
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
 * Kevin's exact OneNote prefix convention:
 * Doubled symbol = Incomplete / needs review; Single symbol = Completed.
 * - Online Module: `**` -> `*`
 * - In-Class Lecture / IC / ILGE / Class: `++` -> `+`
 * - DSSG / Case of the Week: `==` -> `=`
 * - ISGL: `^^` -> `^`
 */
export function getOneNoteSymbolPrefix(
  category: string,
  isCompleted: boolean
): string {
  switch (category) {
    case 'module':
      return isCompleted ? '*' : '**';
    case 'dssg':
      return isCompleted ? '=' : '==';
    case 'isgl':
      return isCompleted ? '^' : '^^';
    case 'lecture':
    case 'class':
    case 'anatomy':
    case 'clinical_skills':
    case 'reading':
      return isCompleted ? '+' : '++';
    default:
      return isCompleted ? '+' : '++';
  }
}

export function formatOneNoteHeadingTitle(
  title: string,
  category: string,
  isCompleted: boolean
): string {
  const stripped = String(title || '')
    .replace(/^(?:\*\*|\*|\+\+|\+|==|=|\^\^|\^)\s*/, '')
    .trim();
  const prefix = getOneNoteSymbolPrefix(category, isCompleted);
  return `${prefix}${stripped}`;
}

/**
 * Detects whether a heading in Google Docs was flipped from doubled (incomplete)
 * to single (completed) by Kevin.
 */
export function parseOneNoteCompletionFromHeading(heading: string): {
  cleanTitle: string;
  isCompleted: boolean | null;
  symbol: string;
} {
  const trimmed = String(heading || '').trim();
  const m = trimmed.match(/^(\*\*|\*|\+\+|\+|==|=|\^\^|\^)\s*(.+)$/);
  if (!m) return { cleanTitle: trimmed, isCompleted: null, symbol: '' };
  const sym = m[1];
  const isCompleted = sym.length === 1;
  return { cleanTitle: m[2].trim(), isCompleted, symbol: sym };
}

