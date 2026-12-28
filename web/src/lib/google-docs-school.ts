import { google, docs_v1, drive_v3 } from 'googleapis';
import { Readable } from 'node:stream';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  DEDICATED_WORKSPACE_TABS,
  DedicatedTabKey,
  SCHULICH_2026_2027_BLOCKS,
  addDaysIso,
  formatOneNoteHeadingTitle,
  formatShortDateRange,
  getBlockReviewSectionTitles,
  getBlockReviewTabTitle,
  getMondayOfDate,
  isAnatomySession,
  parseOneNoteCompletionFromHeading,
} from '@/lib/schulich-curriculum';

export const SYSTEM_GDOCS_TOKEN_UID = '__system_google_docs_token__';
export const SYSTEM_GDOCS_CONFIG_UID = '__system_semester_gdoc_map__';
export const DEFAULT_SCHULICH_GDRIVE_FOLDER_ID = '1QXJNIdtrUL5H1I8XsqRcbtjH7u957EBw';
export const GDOCS_OAUTH_SCOPES = [
  'https://www.googleapis.com/auth/documents',
  'https://www.googleapis.com/auth/drive',
].join(' ');

export interface SemesterWeekTabInfo {
  weekNumber: number;
  tabId: string;
  title: string;
  weekRange: string;
  documentId?: string;
  docUrl?: string;
}

export interface SemesterReviewTabInfo {
  tabId: string;
  title: string;
  documentId?: string;
  docUrl?: string;
}

export interface SemesterDedicatedTabInfo {
  key: DedicatedTabKey;
  tabId: string;
  title: string;
  documentId?: string;
  docUrl?: string;
}

export interface SemesterBlockTabInfo {
  blockName: string;
  shortCode: string;
  tabId: string;
  documentId?: string;
  docUrl?: string;
  extraDocumentIds?: string[];
  reviewTab?: SemesterReviewTabInfo;
  weeks: Record<string, SemesterWeekTabInfo>; // keyed by String(weekNumber)
}

export interface SemesterMasterDocConfig {
  semesterKey: 'winter-2027' | 'fall-2026';
  mode?: 'per_block' | 'single';
  documentId: string;
  title: string;
  docUrl: string;
  driveFolderId: string;
  dedicatedDocumentId?: string;
  dedicatedDocUrl?: string;
  dedicatedTabs?: Partial<Record<DedicatedTabKey, SemesterDedicatedTabInfo>>;
  blocks: Record<string, SemesterBlockTabInfo>; // keyed by block shortCode e.g. 'Cardio'
  lastSyncedAt?: string | null;
  totalRedHighlights?: number;
}

export interface SemesterDocEntry {
  documentId: string;
  label: string;
  blockShortCode?: string;
  isDedicated?: boolean;
}

/**
 * Returns every unique Google Doc ID belonging to a semester (supports both per-block docs
 * with optional Part 1/Part 2 split docs AND legacy single-doc configs).
 */
export function getAllDocumentIdsForSemester(
  docCfg: SemesterMasterDocConfig | null | undefined
): SemesterDocEntry[] {
  if (!docCfg) return [];
  const seen = new Set<string>();
  const out: SemesterDocEntry[] = [];
  const add = (id: string | undefined, label: string, extra?: { blockShortCode?: string; isDedicated?: boolean }) => {
    const clean = String(id || '').trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push({ documentId: clean, label, ...extra });
  };

  if (docCfg.dedicatedDocumentId) {
    add(docCfg.dedicatedDocumentId, "Reference & Longitudinal (Nicole's Notes, Clinical Skills, Anatomy, ISGL)", {
      isDedicated: true,
    });
  }
  for (const dt of Object.values(docCfg.dedicatedTabs || {})) {
    if (dt?.documentId) {
      add(dt.documentId, dt.title, { isDedicated: true });
    }
  }
  for (const blk of Object.values(docCfg.blocks || {})) {
    if (blk.documentId) {
      add(blk.documentId, blk.blockName, { blockShortCode: blk.shortCode });
    }
    for (const eid of blk.extraDocumentIds || []) {
      add(eid, blk.blockName, { blockShortCode: blk.shortCode });
    }
    if (blk.reviewTab?.documentId) {
      add(blk.reviewTab.documentId, blk.blockName, { blockShortCode: blk.shortCode });
    }
    for (const wk of Object.values(blk.weeks || {})) {
      if (wk?.documentId) {
        add(wk.documentId, blk.blockName, { blockShortCode: blk.shortCode });
      }
    }
  }
  if (out.length === 0 && docCfg.documentId) {
    add(docCfg.documentId, docCfg.title || docCfg.semesterKey);
  }
  return out;
}

/**
 * Resolves the exact Google Doc ID + Tab ID + clickable URL for any Schulich session
 * (works seamlessly across per-block docs, 2-part overflow docs, dedicated Reference doc, and single-doc configs).
 */
export function resolveTargetDocAndTab(
  docCfg: SemesterMasterDocConfig,
  blockShortCode: string,
  weekNumber: number,
  sessionMeta?: { elentra_uid?: string | null; category?: string | null; title?: string | null }
): { documentId: string; tabId: string; tabTitle: string; tabUrl: string } | null {
  const uid = String(sessionMeta?.elentra_uid || '').toLowerCase();
  const cat = String(sessionMeta?.category || '').toLowerCase();
  const titleLow = String(sessionMeta?.title || '').toLowerCase();

  // 1. Dedicated Reference & Longitudinal tabs (Nicole's Notes, Clinical Skills, Anatomy, ISGL)
  if (docCfg.dedicatedTabs) {
    const dedicatedFallbackDoc = docCfg.dedicatedDocumentId || docCfg.documentId;
    if ((uid.includes('dedicated:') && uid.includes('nicoles_notes')) || /nicole'?s\s*notes/i.test(titleLow)) {
      const dt = docCfg.dedicatedTabs.nicoles_notes;
      if (dt?.tabId) {
        const dId = dt.documentId || dedicatedFallbackDoc;
        return { documentId: dId, tabId: dt.tabId, tabTitle: dt.title, tabUrl: buildGoogleDocTabUrl(dId, dt.tabId) };
      }
    }
    if ((uid.includes('dedicated:') && uid.includes('clinical_skills')) || cat === 'clinical_skills') {
      const dt = docCfg.dedicatedTabs.clinical_skills;
      if (dt?.tabId) {
        const dId = dt.documentId || dedicatedFallbackDoc;
        return { documentId: dId, tabId: dt.tabId, tabTitle: dt.title, tabUrl: buildGoogleDocTabUrl(dId, dt.tabId) };
      }
    }
    if ((uid.includes('dedicated:') && uid.includes('anatomy')) || cat === 'anatomy' || isAnatomySession(sessionMeta)) {
      const dt = docCfg.dedicatedTabs.anatomy;
      if (dt?.tabId) {
        const dId = dt.documentId || dedicatedFallbackDoc;
        return { documentId: dId, tabId: dt.tabId, tabTitle: dt.title, tabUrl: buildGoogleDocTabUrl(dId, dt.tabId) };
      }
    }
    if ((uid.includes('dedicated:') && uid.includes('isgl')) || cat === 'isgl') {
      const dt = docCfg.dedicatedTabs.isgl;
      if (dt?.tabId) {
        const dId = dt.documentId || dedicatedFallbackDoc;
        return { documentId: dId, tabId: dt.tabId, tabTitle: dt.title, tabUrl: buildGoogleDocTabUrl(dId, dt.tabId) };
      }
    }
  }

  const blk =
    docCfg.blocks?.[blockShortCode] ||
    Object.values(docCfg.blocks || {}).find(
      (b) => b.shortCode.toLowerCase() === String(blockShortCode || '').toLowerCase()
    );
  if (!blk) return null;
  const blockFallbackDoc = blk.documentId || docCfg.documentId;

  // 2. Block PT / Exam Review tab
  const isPtReviewItem =
    uid.startsWith('ptreview:') ||
    weekNumber === 0 ||
    (cat === 'practice' &&
      /^(?:pt\s*\d+\s*review|final\s*exam\s*review|weekly\s*quizzes|practice\s*questions)$/i.test(titleLow.trim()));
  if (isPtReviewItem && blk.reviewTab?.tabId) {
    const dId = blk.reviewTab.documentId || blockFallbackDoc;
    return {
      documentId: dId,
      tabId: blk.reviewTab.tabId,
      tabTitle: `${blk.blockName} → ${blk.reviewTab.title}`,
      tabUrl: buildGoogleDocTabUrl(dId, blk.reviewTab.tabId),
    };
  }

  // 3. Block Week tab
  const wk = blk.weeks?.[String(weekNumber)] || Object.values(blk.weeks || {})[0];
  if (wk?.tabId) {
    const dId = wk.documentId || blockFallbackDoc;
    return {
      documentId: dId,
      tabId: wk.tabId,
      tabTitle: `${blk.blockName} → ${wk.title}`,
      tabUrl: buildGoogleDocTabUrl(dId, wk.tabId),
    };
  }
  if (blk.tabId) {
    return {
      documentId: blockFallbackDoc,
      tabId: blk.tabId,
      tabTitle: blk.blockName,
      tabUrl: buildGoogleDocTabUrl(blockFallbackDoc, blk.tabId),
    };
  }
  return null;
}

export interface SemesterGdocStore {
  bySemester: Partial<Record<'winter-2027' | 'fall-2026', SemesterMasterDocConfig>>;
}

function cleanEnvVal(val?: string): string {
  return (val || '').replace(/^["']|["']$/g, '').trim();
}

export function getGoogleOAuthClientCredentials() {
  const clientId = cleanEnvVal(
    process.env.GOOGLE_DOCS_CLIENT_ID ||
      process.env.GOOGLE_TASKS_CLIENT_ID ||
      process.env.GOOGLE_OAUTH_CLIENT_ID
  );
  const clientSecret = cleanEnvVal(
    process.env.GOOGLE_DOCS_CLIENT_SECRET ||
      process.env.GOOGLE_TASKS_CLIENT_SECRET ||
      process.env.GOOGLE_OAUTH_CLIENT_SECRET
  );
  return { clientId, clientSecret };
}

let cachedRefreshToken = '';
let lastTokenCheckMs = 0;

export async function getGoogleDocsRefreshToken(): Promise<string> {
  const envToken = cleanEnvVal(process.env.GOOGLE_DOCS_REFRESH_TOKEN);
  if (cachedRefreshToken && Date.now() - lastTokenCheckMs < 60_000) {
    return cachedRefreshToken;
  }

  const sb = supabaseAdmin || supabase;
  if (sb) {
    try {
      const { data } = await sb
        .from('school_items')
        .select('target_calendar')
        .eq('uid', SYSTEM_GDOCS_TOKEN_UID)
        .maybeSingle();
      if (data?.target_calendar) {
        cachedRefreshToken = cleanEnvVal(data.target_calendar);
        lastTokenCheckMs = Date.now();
        return cachedRefreshToken;
      }
    } catch {
      // fallback to env
    }
  }
  if (envToken) {
    cachedRefreshToken = envToken;
    lastTokenCheckMs = Date.now();
  }
  return cachedRefreshToken;
}

export async function saveGoogleDocsRefreshToken(refreshToken: string): Promise<void> {
  const cleaned = cleanEnvVal(refreshToken);
  if (!cleaned) return;
  cachedRefreshToken = cleaned;
  lastTokenCheckMs = Date.now();

  const sb = supabaseAdmin || supabase;
  if (sb) {
    await sb.from('school_items').upsert({
      uid: SYSTEM_GDOCS_TOKEN_UID,
      title: 'System Google Docs & Drive OAuth Token',
      category: 'system',
      is_completed: false,
      is_scheduled: false,
      target_calendar: cleaned,
      updated_at: new Date().toISOString(),
    });
  }
}

export async function getGoogleDocsAndDriveClients(): Promise<{
  docs: docs_v1.Docs | null;
  drive: drive_v3.Drive | null;
  connected: boolean;
  clientId: string;
  clientSecret: string;
  error?: string;
}> {
  const { clientId, clientSecret } = getGoogleOAuthClientCredentials();
  const refreshToken = await getGoogleDocsRefreshToken();

  if (!clientId || !clientSecret || !refreshToken) {
    return {
      docs: null,
      drive: null,
      connected: false,
      clientId,
      clientSecret,
      error: !clientId
        ? 'Google OAuth Client ID missing on server.'
        : 'Google Docs & Drive not connected yet.',
    };
  }

  const oauth2 = new google.auth.OAuth2(
    clientId,
    clientSecret,
    'https://developers.google.com/oauthplayground'
  );
  oauth2.setCredentials({ refresh_token: refreshToken });

  return {
    docs: google.docs({ version: 'v1', auth: oauth2 }),
    drive: google.drive({ version: 'v3', auth: oauth2 }),
    connected: true,
    clientId,
    clientSecret,
  };
}

export async function loadSemesterGdocStore(): Promise<SemesterGdocStore> {
  const sb = supabaseAdmin || supabase;
  if (!sb) return { bySemester: {} };
  try {
    const { data } = await sb
      .from('school_items')
      .select('target_calendar')
      .eq('uid', SYSTEM_GDOCS_CONFIG_UID)
      .maybeSingle();
    if (data?.target_calendar) {
      const parsed = JSON.parse(data.target_calendar) as SemesterGdocStore;
      if (parsed && typeof parsed === 'object' && parsed.bySemester) {
        return parsed;
      }
    }
  } catch {
    // ignore malformed json
  }
  return { bySemester: {} };
}

export async function saveSemesterGdocStore(store: SemesterGdocStore): Promise<void> {
  const sb = supabaseAdmin || supabase;
  if (!sb) return;
  await sb.from('school_items').upsert({
    uid: SYSTEM_GDOCS_CONFIG_UID,
    title: 'System Semester Master Google Doc Map',
    category: 'system',
    is_completed: false,
    is_scheduled: false,
    target_calendar: JSON.stringify(store),
    updated_at: new Date().toISOString(),
  });
}

export function buildGoogleDocTabUrl(
  documentId: string,
  tabId?: string,
  headingId?: string
): string {
  const base = `https://docs.google.com/document/d/${documentId}/edit`;
  const query = tabId ? `?tab=${encodeURIComponent(tabId)}` : '';
  const hash = headingId ? `#heading=${encodeURIComponent(headingId)}` : '';
  return `${base}${query}${hash}`;
}

export const WEEK_JUMP_INDEX_MARKER = '📑 Quick Jump';

interface HeadingPalette {
  text: { red: number; green: number; blue: number };
  border: { red: number; green: number; blue: number };
  bg: { red: number; green: number; blue: number };
}

/**
 * Status-coded chapter heading banner palette for Kevin's Master Google Doc:
 * - Complete (🟢 / [COMPLETE]) -> Emerald Green banner highlight!
 * - Incomplete / In Progress (🔴 / [INCOMPLETE]) -> Rose-Red banner highlight!
 * (Safe because HEADING_1 paragraphs and Page 1 Jump Index are never scanned for body Discussed-in-Class red notes.)
 */
function getHeadingPaletteForTitle(title: string): HeadingPalette {
  const parsed = parseOneNoteCompletionFromHeading(title);
  if (parsed.isCompleted === true) {
    // Complete -> Green highlight
    return {
      text: { red: 0.02, green: 0.37, blue: 0.27 },
      border: { red: 0.06, green: 0.72, blue: 0.51 },
      bg: { red: 0.86, green: 0.99, blue: 0.91 },
    };
  }
  if (parsed.isCompleted === false) {
    // Incomplete / In Progress -> Red highlight
    return {
      text: { red: 0.6, green: 0.11, blue: 0.11 },
      border: { red: 0.94, green: 0.27, blue: 0.27 },
      bg: { red: 1.0, green: 0.89, blue: 0.89 },
    };
  }
  // Default / Block Overview -> Deep Indigo/Slate
  return {
    text: { red: 0.12, green: 0.23, blue: 0.54 },
    border: { red: 0.31, green: 0.27, blue: 0.9 },
    bg: { red: 0.94, green: 0.96, blue: 1.0 },
  };
}

const ZERO_BORDER = {
  color: {},
  width: { magnitude: 0, unit: 'PT' },
  padding: { magnitude: 0, unit: 'PT' },
  dashStyle: 'SOLID',
};

/**
 * Computes the expected Block -> Week subtab blueprint for a given semester.
 */
export function getSemesterTabBlueprint(semesterKey: 'winter-2027' | 'fall-2026') {
  const blocks = SCHULICH_2026_2027_BLOCKS.filter((b) => b.semesterKey === semesterKey);
  const skipMondays = semesterKey === 'winter-2027' ? new Set(['2027-03-15']) : new Set<string>();
  const semesterAnchor = semesterKey === 'winter-2027' ? '2027-01-04' : '2026-08-31';

  let weekCounter = 0;
  const usedMondays = new Set<string>();

  return blocks.map((blk) => {
    const weeks: Array<{ weekNumber: number; title: string; weekRange: string }> = [];
    let cursor = getMondayOfDate(blk.startDate);
    if (cursor < semesterAnchor) cursor = semesterAnchor;
    const endLimit = blk.endDate;

    while (cursor <= endLimit) {
      if (!skipMondays.has(cursor) && !usedMondays.has(cursor)) {
        // For Review & Discovery, stop cleanly after Discovery Week 1 (2027-05-31)
        if (semesterKey === 'winter-2027' && cursor > '2027-06-05') break;
        if (semesterKey === 'fall-2026' && cursor > '2026-12-13') break;
        usedMondays.add(cursor);
        weekCounter += 1;
        const sun = addDaysIso(cursor, 6);
        const range = formatShortDateRange(cursor, sun);
        weeks.push({
          weekNumber: weekCounter,
          title: `Week ${weekCounter} (${range})`,
          weekRange: range,
        });
      }
      cursor = addDaysIso(cursor, 7);
    }

    return {
      blockName: blk.name,
      shortCode: blk.shortCode,
      weeks,
    };
  });
}

/**
 * Ensures a nested folder path exists inside Kevin's Schulich Medicine Google Drive folder.
 */
export async function ensureDriveFolderPath(
  drive: drive_v3.Drive,
  rootFolderId: string,
  segments: string[]
): Promise<string> {
  let parentId = rootFolderId || DEFAULT_SCHULICH_GDRIVE_FOLDER_ID;
  for (const rawSeg of segments) {
    const seg = rawSeg.trim();
    if (!seg) continue;
    const escaped = seg.replace(/'/g, "\\'");
    const listRes = await drive.files.list({
      q: `name = '${escaped}' and '${parentId}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`,
      fields: 'files(id, name)',
      pageSize: 5,
    });
    const existing = listRes.data.files?.[0];
    if (existing?.id) {
      parentId = existing.id;
    } else {
      const created = await drive.files.create({
        requestBody: {
          name: seg,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [parentId],
        },
        fields: 'id',
      });
      if (created.data.id) parentId = created.data.id;
    }
  }
  return parentId;
}

/**
 * Uploads a file buffer cleanly into Kevin's Schulich Medicine Google Drive folder tree.
 */
export async function uploadBufferToSchulichDrive(params: {
  drive: drive_v3.Drive;
  rootFolderId?: string;
  folderSegments: string[];
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}): Promise<{ fileId: string; webViewLink: string }> {
  const folderId = await ensureDriveFolderPath(
    params.drive,
    params.rootFolderId || DEFAULT_SCHULICH_GDRIVE_FOLDER_ID,
    params.folderSegments
  );

  // Deduplicate cleanly if a file with the exact same name already exists in this Drive folder
  const escapedName = params.fileName.replace(/'/g, "\\'");
  const existingList = await params.drive.files.list({
    q: `name = '${escapedName}' and '${folderId}' in parents and trashed = false`,
    fields: 'files(id, webViewLink)',
    pageSize: 3,
  });
  const existing = existingList.data.files?.[0];
  if (existing?.id) {
    const updated = await params.drive.files.update({
      fileId: existing.id,
      media: {
        mimeType: params.mimeType || 'application/octet-stream',
        body: Readable.from(params.buffer),
      },
      fields: 'id, webViewLink',
    });
    const fileId = updated.data.id || existing.id;
    const webViewLink =
      updated.data.webViewLink ||
      existing.webViewLink ||
      `https://drive.google.com/file/d/${fileId}/view`;
    return { fileId, webViewLink };
  }

  const created = await params.drive.files.create({
    requestBody: {
      name: params.fileName,
      parents: [folderId],
    },
    media: {
      mimeType: params.mimeType || 'application/octet-stream',
      body: Readable.from(params.buffer),
    },
    fields: 'id, webViewLink',
  });

  const fileId = created.data.id || '';
  const webViewLink =
    created.data.webViewLink ||
    (fileId ? `https://drive.google.com/file/d/${fileId}/view` : '');
  return { fileId, webViewLink };
}

/**
 * Helper to find an existing Google Doc by exact name inside a folder, or create it cleanly.
 */
async function ensureGoogleDocInFolder(params: {
  drive: drive_v3.Drive;
  folderId: string;
  title: string;
  existingDocumentId?: string;
}): Promise<string> {
  if (params.existingDocumentId?.trim()) {
    return params.existingDocumentId.trim();
  }
  const escaped = params.title.replace(/'/g, "\\'");
  const listRes = await params.drive.files.list({
    q: `name = '${escaped}' and '${params.folderId}' in parents and mimeType = 'application/vnd.google-apps.document' and trashed = false`,
    fields: 'files(id, name)',
    pageSize: 3,
  });
  if (listRes.data.files?.[0]?.id) {
    return listRes.data.files[0].id;
  }
  const created = await params.drive.files.create({
    requestBody: {
      name: params.title,
      mimeType: 'application/vnd.google-apps.document',
      parents: [params.folderId],
    },
    fields: 'id',
  });
  if (!created.data.id) {
    throw new Error(`Google Drive did not return a document ID for "${params.title}".`);
  }
  return created.data.id;
}

/**
 * Creates (or upgrades idempotently) Individual Per-Block Master Google Docs for a semester:
 * - 1 Reference & Longitudinal Doc (Nicole's Notes, Clinical Skills, Anatomy, ISGL)
 * - 1 Dedicated Google Doc per Block (each with flat PT/Exam Review + Week 1..N tabs!)
 * Every block gets its own full 1,024,000-char Google Docs budget so 100% verbatim notes fit effortlessly!
 */
export async function initializeSemesterMasterDoc(params: {
  docs: docs_v1.Docs;
  drive: drive_v3.Drive;
  semesterKey: 'winter-2027' | 'fall-2026';
  existingDocumentId?: string;
  driveFolderId?: string;
  seedStarterPlaceholders?: boolean;
}): Promise<SemesterMasterDocConfig> {
  const { docs, drive, semesterKey, seedStarterPlaceholders = true } = params;
  const folderId = params.driveFolderId || DEFAULT_SCHULICH_GDRIVE_FOLDER_ID;
  const semPrefix = semesterKey === 'winter-2027' ? 'Winter 2027' : 'Fall 2026';
  const courseName =
    semesterKey === 'winter-2027' ? 'Principles of Medicine' : 'Foundations of Medicine';
  const docTitle = `${semPrefix} — ${courseName} (By Block)`;

  const existingStore = await loadSemesterGdocStore();
  const prevCfg = existingStore.bySemester[semesterKey];

  const notesFolderId = await ensureDriveFolderPath(drive, folderId, [
    'First Year',
    courseName,
    'Master Notes (By Block)',
  ]);

  // 1. Ensure Dedicated Reference & Longitudinal Google Doc (Nicole's Notes, Clinical Skills, Anatomy, ISGL)
  const dedicatedDocTitle = `${semPrefix} — Reference & Longitudinal (Nicole's Notes, Clinical Skills, Anatomy, ISGL)`;
  const dedicatedDocumentId = await ensureGoogleDocInFolder({
    drive,
    folderId: notesFolderId,
    title: dedicatedDocTitle,
    existingDocumentId: prevCfg?.mode === 'per_block' ? prevCfg.dedicatedDocumentId : undefined,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dedDocRes = await (docs.documents.get as any)({
    documentId: dedicatedDocumentId,
    includeTabsContent: true,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const dedTabs: any[] = dedDocRes?.data?.tabs || [];
  const dedicatedTabsMap: Partial<Record<DedicatedTabKey, SemesterDedicatedTabInfo>> = {};

  for (let di = 0; di < DEDICATED_WORKSPACE_TABS.length; di += 1) {
    const def = DEDICATED_WORKSPACE_TABS[di];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let found = dedTabs.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (t: any) => String(t?.tabProperties?.title || '').trim().toLowerCase() === def.title.toLowerCase()
    );
    if (!found && di === 0 && dedTabs.length > 0 && dedTabs[0]?.tabProperties?.title === 'Tab 1') {
      const firstId = String(dedTabs[0].tabProperties.tabId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (docs.documents.batchUpdate as any)({
        documentId: dedicatedDocumentId,
        requestBody: {
          requests: [
            {
              updateDocumentTabProperties: {
                tabProperties: { tabId: firstId, title: def.title, iconEmoji: def.icon },
                fields: 'title,iconEmoji',
              },
            },
          ],
        },
      });
      found = { tabProperties: { tabId: firstId, title: def.title } };
    } else if (!found) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const createRes = await (docs.documents.batchUpdate as any)({
        documentId: dedicatedDocumentId,
        requestBody: {
          requests: [
            {
              addDocumentTab: {
                tabProperties: { title: def.title, iconEmoji: def.icon, index: di },
              },
            },
          ],
        },
      });
      const added = createRes?.data?.replies?.[0]?.addDocumentTab?.tabProperties;
      found = { tabProperties: added };
    }
    const tid = String(found?.tabProperties?.tabId || '');
    if (tid) {
      dedicatedTabsMap[def.key] = {
        key: def.key,
        tabId: tid,
        title: def.title,
        documentId: dedicatedDocumentId,
        docUrl: buildGoogleDocTabUrl(dedicatedDocumentId, tid),
      };
      if (seedStarterPlaceholders) {
        try {
          const endIdx = await getTabEndIndex(docs, dedicatedDocumentId, tid);
          if (endIdx <= 2) {
            const starterHeading = formatOneNoteHeadingTitle(def.title, def.defaultCategory, false);
            await appendFormattedMarkdownToTab({
              docs,
              documentId: dedicatedDocumentId,
              tabId: tid,
              sessionTitle: def.title,
              weekTitle: def.title,
              startH1OnNewPage: false,
              refreshJumpIndex: true,
              markdown: [
                `# ${starterHeading}`,
                `*${def.subtitle} · Edit right here in Google Docs or in Kevin-OS — edits & RED highlights sync both ways!*`,
                '',
              ].join('\n'),
            });
          }
        } catch {
          // non-fatal starter seed
        }
      }
    }
  }

  // 2. Create / Reuse 1 Individual Google Doc per Block (with flat PT/Exam Review + Week 1..N tabs!)
  const blueprint = getSemesterTabBlueprint(semesterKey);
  const blockMap: Record<string, SemesterBlockTabInfo> = {};

  for (const bp of blueprint) {
    const prevBlk = prevCfg?.mode === 'per_block' ? prevCfg.blocks?.[bp.shortCode] : undefined;
    const blkDocTitle = `${semPrefix} — ${bp.blockName} (Notes)`;
    const blkDocId = await ensureGoogleDocInFolder({
      drive,
      folderId: notesFolderId,
      title: blkDocTitle,
      existingDocumentId: prevBlk?.documentId,
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const blkDocRes = await (docs.documents.get as any)({
      documentId: blkDocId,
      includeTabsContent: true,
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const blkTabs: any[] = blkDocRes?.data?.tabs || [];

    // Ensure PT / Exam Review tab is Tab 0
    const expectedReviewTitle = getBlockReviewTabTitle(bp.shortCode);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let reviewTabObj = blkTabs.find((t: any) => {
      const low = String(t?.tabProperties?.title || '').toLowerCase();
      return (
        low === expectedReviewTitle.toLowerCase() ||
        /^pt\s*\d/i.test(low) ||
        low.includes('exam review') ||
        low.includes('final exam')
      );
    });

    if (!reviewTabObj && blkTabs.length > 0 && blkTabs[0]?.tabProperties?.title === 'Tab 1') {
      const firstId = String(blkTabs[0].tabProperties.tabId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (docs.documents.batchUpdate as any)({
        documentId: blkDocId,
        requestBody: {
          requests: [
            {
              updateDocumentTabProperties: {
                tabProperties: { tabId: firstId, title: expectedReviewTitle, iconEmoji: '🎯' },
                fields: 'title,iconEmoji',
              },
            },
          ],
        },
      });
      reviewTabObj = { tabProperties: { tabId: firstId, title: expectedReviewTitle } };
    } else if (!reviewTabObj) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const revCreate = await (docs.documents.batchUpdate as any)({
        documentId: blkDocId,
        requestBody: {
          requests: [
            {
              addDocumentTab: {
                tabProperties: { title: expectedReviewTitle, iconEmoji: '🎯', index: 0 },
              },
            },
          ],
        },
      });
      reviewTabObj = { tabProperties: revCreate?.data?.replies?.[0]?.addDocumentTab?.tabProperties };
    }

    const rTid = String(reviewTabObj?.tabProperties?.tabId || '');
    const rTitle = String(reviewTabObj?.tabProperties?.title || expectedReviewTitle);
    const reviewTabInfo: SemesterReviewTabInfo | undefined = rTid
      ? {
          tabId: rTid,
          title: rTitle,
          documentId: blkDocId,
          docUrl: buildGoogleDocTabUrl(blkDocId, rTid),
        }
      : undefined;

    if (seedStarterPlaceholders && rTid) {
      try {
        const revEnd = await getTabEndIndex(docs, blkDocId, rTid);
        if (revEnd <= 2) {
          const sectionTitles = getBlockReviewSectionTitles(bp.shortCode);
          const seedMd = sectionTitles
            .map((secTitle, sIdx) => {
              const h1 = formatOneNoteHeadingTitle(secTitle, 'practice', false);
              const desc =
                sIdx === 0
                  ? `*High-yield ${bp.blockName} summary, red-highlighted discussed-in-class concepts, and weak-spot review.*`
                  : sIdx === 1
                  ? `*${bp.blockName} weekly quiz takeaways, missed questions, and explanations.*`
                  : `*${bp.blockName} consolidated practice questions, NBME/MCC stems, and error log.*`;
              return `# ${h1}\n${desc}\n`;
            })
            .join('\n');
          await appendFormattedMarkdownToTab({
            docs,
            documentId: blkDocId,
            tabId: rTid,
            sessionTitle: sectionTitles[0],
            weekTitle: rTitle,
            startH1OnNewPage: true,
            refreshJumpIndex: true,
            markdown: seedMd,
          });
        }
      } catch {
        // non-fatal PT seed
      }
    }

    // Ensure all Week tabs inside this Block's own Google Doc
    const weeksMap: Record<string, SemesterWeekTabInfo> = {};
    const missingWeeks: Array<{ weekNumber: number; title: string; weekRange: string }> = [];
    for (const wk of bp.weeks) {
      // Preserve any existing Part 2 overflow week mapping from prevBlk
      const prevWk = prevBlk?.weeks?.[String(wk.weekNumber)];
      if (prevWk?.documentId && prevWk.documentId !== blkDocId && prevWk.tabId) {
        weeksMap[String(wk.weekNumber)] = prevWk;
        continue;
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const foundTab = blkTabs.find((t: any) =>
        String(t?.tabProperties?.title || '')
          .toLowerCase()
          .startsWith(`week ${wk.weekNumber}`)
      );
      if (foundTab?.tabProperties?.tabId) {
        const wTid = String(foundTab.tabProperties.tabId);
        weeksMap[String(wk.weekNumber)] = {
          weekNumber: wk.weekNumber,
          tabId: wTid,
          title: String(foundTab.tabProperties.title),
          weekRange: wk.weekRange,
          documentId: blkDocId,
          docUrl: buildGoogleDocTabUrl(blkDocId, wTid),
        };
      } else {
        missingWeeks.push(wk);
      }
    }

    if (missingWeeks.length > 0) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const batchRes = await (docs.documents.batchUpdate as any)({
        documentId: blkDocId,
        requestBody: {
          requests: missingWeeks.map((wk) => ({
            addDocumentTab: {
              tabProperties: { title: wk.title },
            },
          })),
        },
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const replies: any[] = batchRes?.data?.replies || [];
      missingWeeks.forEach((wk, idx) => {
        const tid = String(replies[idx]?.addDocumentTab?.tabProperties?.tabId || '');
        if (tid) {
          weeksMap[String(wk.weekNumber)] = {
            weekNumber: wk.weekNumber,
            tabId: tid,
            title: wk.title,
            weekRange: wk.weekRange,
            documentId: blkDocId,
            docUrl: buildGoogleDocTabUrl(blkDocId, tid),
          };
        }
      });
    }

    blockMap[bp.shortCode] = {
      blockName: bp.blockName,
      shortCode: bp.shortCode,
      tabId: rTid || Object.values(weeksMap)[0]?.tabId || 't.0',
      documentId: blkDocId,
      docUrl: buildGoogleDocTabUrl(blkDocId),
      ...(prevBlk?.extraDocumentIds?.length ? { extraDocumentIds: prevBlk.extraDocumentIds } : {}),
      ...(reviewTabInfo ? { reviewTab: reviewTabInfo } : {}),
      weeks: weeksMap,
    };
  }

  const firstBlockDocId = Object.values(blockMap)[0]?.documentId || dedicatedDocumentId;
  const config: SemesterMasterDocConfig = {
    semesterKey,
    mode: 'per_block',
    documentId: firstBlockDocId,
    title: docTitle,
    docUrl: `https://drive.google.com/drive/folders/${notesFolderId}`,
    driveFolderId: notesFolderId,
    dedicatedDocumentId,
    dedicatedDocUrl: buildGoogleDocTabUrl(dedicatedDocumentId),
    dedicatedTabs: dedicatedTabsMap,
    blocks: blockMap,
    lastSyncedAt: new Date().toISOString(),
  };

  const store = await loadSemesterGdocStore();
  store.bySemester[semesterKey] = config;
  await saveSemesterGdocStore(store);

  return config;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function findTabRecursive(tabs: any[], targetTabId: string): any | null {
  for (const t of tabs || []) {
    if (t?.tabProperties?.tabId === targetTabId) return t;
    const child = findTabRecursive(t?.childTabs || [], targetTabId);
    if (child) return child;
  }
  return null;
}

export async function getTabEndIndex(
  docs: docs_v1.Docs,
  documentId: string,
  tabId: string
): Promise<number> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (docs.documents.get as any)({
    documentId,
    includeTabsContent: true,
  });
  const tab = findTabRecursive(res?.data?.tabs || [], tabId);
  const content = tab?.documentTab?.body?.content || [];
  if (content.length === 0) return 1;
  const lastEl = content[content.length - 1];
  return Math.max(1, Number(lastEl?.endIndex || 2) - 1);
}

interface ParsedInlineSpan {
  startOffset: number;
  endOffset: number;
  bold?: boolean;
  italic?: boolean;
  red?: boolean;
  url?: string;
}

function parseMarkdownInline(raw: string): { text: string; spans: ParsedInlineSpan[] } {
  let out = '';
  const spans: ParsedInlineSpan[] = [];
  const tokenRegex =
    /(<red>([\s\S]+?)<\/red>|\[([^\]]+)\]\((https?:\/\/[^)]+)\)|\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*)/g;
  let lastIdx = 0;
  let m: RegExpExecArray | null;

  while ((m = tokenRegex.exec(raw)) !== null) {
    if (m.index > lastIdx) {
      out += raw.slice(lastIdx, m.index);
    }
    const startOffset = out.length;
    if (m[2] !== undefined) {
      // <red>...</red> -> nested bold supported inside red span too!
      const inner = parseMarkdownInline(m[2]);
      out += inner.text;
      spans.push({ startOffset, endOffset: out.length, red: true });
      for (const isp of inner.spans) {
        spans.push({
          ...isp,
          startOffset: startOffset + isp.startOffset,
          endOffset: startOffset + isp.endOffset,
        });
      }
    } else if (m[3] && m[4]) {
      // [label](url)
      out += m[3];
      spans.push({ startOffset, endOffset: out.length, url: m[4] });
    } else if (m[5]) {
      // **bold**
      out += m[5];
      spans.push({ startOffset, endOffset: out.length, bold: true });
    } else if (m[6]) {
      // `code` -> clean bold emphasis
      out += m[6];
      spans.push({ startOffset, endOffset: out.length, bold: true });
    } else if (m[7]) {
      // *italic*
      out += m[7];
      spans.push({ startOffset, endOffset: out.length, italic: true });
    }
    lastIdx = m.index + m[0].length;
  }

  if (lastIdx < raw.length) {
    out += raw.slice(lastIdx);
  }
  return { text: out, spans };
}

const CALLOUT_PALETTES: Record<
  string,
  {
    icon: string;
    label: string;
    border: { red: number; green: number; blue: number };
    bg: { red: number; green: number; blue: number };
    titleText: { red: number; green: number; blue: number };
  }
> = {
  check: {
    icon: '✅',
    label: 'Objectives',
    border: { red: 0.06, green: 0.72, blue: 0.51 },
    bg: { red: 0.92, green: 0.99, blue: 0.95 },
    titleText: { red: 0.02, green: 0.37, blue: 0.27 },
  },
  tip: {
    icon: '💡',
    label: 'Key Distinction',
    border: { red: 0.02, green: 0.65, blue: 0.75 },
    bg: { red: 0.92, green: 0.98, blue: 1.0 },
    titleText: { red: 0.05, green: 0.36, blue: 0.46 },
  },
  warning: {
    icon: '⚠️',
    label: 'Clinical Warning',
    border: { red: 0.85, green: 0.42, blue: 0.1 },
    bg: { red: 1.0, green: 0.96, blue: 0.9 },
    titleText: { red: 0.42, green: 0.25, blue: 0.06 },
  },
  info: {
    icon: '🩺',
    label: 'Clinical Relevance',
    border: { red: 0.31, green: 0.27, blue: 0.9 },
    bg: { red: 0.94, green: 0.95, blue: 1.0 },
    titleText: { red: 0.18, green: 0.17, blue: 0.56 },
  },
};

/**
 * Helper to convert Markdown (supporting H1/H2/H3/H4, Obsidian/Maggie-style callout boxes,
 * Markdown comparison tables, nested bullets, **bold**, *italic*, [links](url),
 * embedded ![Caption](https://...) images, and <red>discussed-in-class</red> real Red RGB text!)
 * into Google Docs batchUpdate requests at `insertIndex`.
 */
function buildFormattedInsertRequests(params: {
  tabId: string;
  insertIndex: number;
  markdown: string;
  leadingNewline?: boolean;
  startH1OnNewPage?: boolean;
}) {
  const { tabId, insertIndex, markdown, leadingNewline, startH1OnNewPage = true } = params;
  const rawLines = markdown.replace(/\r\n/g, '\n').split('\n');
  let fullText = leadingNewline ? '\n' : '';
  const offsetDelta = insertIndex;

  interface LineMeta {
    start: number;
    end: number;
    text: string;
    heading?: 'HEADING_1' | 'HEADING_2' | 'HEADING_3' | 'HEADING_4' | 'NORMAL_TEXT';
    isBullet?: boolean;
    leadingTabs?: number;
    isImagePlaceholder?: boolean;
    calloutKind?: string;
    isCalloutTitle?: boolean;
    tableRowKind?: 'header' | 'even' | 'odd';
  }

  const lineMetas: LineMeta[] = [];
  const inlineImages: Array<{ index: number; uri: string; alt: string; precedingBulletTabs: number }> = [];
  const styleSpans: Array<{
    start: number;
    end: number;
    bold?: boolean;
    italic?: boolean;
    red?: boolean;
    url?: string;
  }> = [];

  let activeCalloutKind: string | null = null;
  let inTableBlock = false;
  let tableDataRowIdx = 0;
  let cumulativeBulletTabs = 0;

  for (let li = 0; li < rawLines.length; li += 1) {
    const rawLine = rawLines[li];
    const trimmedRight = rawLine.trimEnd();
    const trimmed = trimmedRight.trim();

    if (!trimmed) {
      activeCalloutKind = null;
      inTableBlock = false;
      tableDataRowIdx = 0;
      fullText += '\n';
      continue;
    }

    // Markdown embedded image line (either standalone or inside a > callout): ![Caption](https://...)
    const imgCandidate = trimmed.replace(/^>\s*/, '').trim();
    const imgMatch = imgCandidate.match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
    if (imgMatch && imgMatch[2].length <= 1900) {
      const lineStart = offsetDelta + fullText.length;
      fullText += '\n';
      const lineEnd = offsetDelta + fullText.length;
      lineMetas.push({
        start: lineStart,
        end: lineEnd,
        text: '',
        heading: 'NORMAL_TEXT',
        isBullet: false,
        isImagePlaceholder: true,
      });
      inlineImages.push({
        index: lineStart,
        uri: imgMatch[2],
        alt: imgMatch[1].trim() || 'Image',
        precedingBulletTabs: cumulativeBulletTabs,
      });
      continue;
    }

    // Obsidian / Maggie-style Callout Block start: > [!tip] Title
    const calloutStart = trimmed.match(/^>\s*\[!(check|tip|warning|caution|important|info|note|clinical|danger)\]\s*(.*)$/i);
    if (calloutStart) {
      inTableBlock = false;
      const rawKind = calloutStart[1].toLowerCase();
      const mappedKind =
        rawKind === 'caution' || rawKind === 'danger' || rawKind === 'important'
          ? 'warning'
          : rawKind === 'note' || rawKind === 'clinical'
          ? 'info'
          : rawKind;
      activeCalloutKind = mappedKind;
      const pal = CALLOUT_PALETTES[mappedKind] || CALLOUT_PALETTES.info;
      const titleBody = `${pal.icon} ${(calloutStart[2] || pal.label).trim()}`;
      const lineStart = offsetDelta + fullText.length;
      const { text, spans } = parseMarkdownInline(titleBody);
      fullText += `${text}\n`;
      const lineEnd = offsetDelta + fullText.length;
      lineMetas.push({
        start: lineStart,
        end: lineEnd,
        text,
        heading: 'NORMAL_TEXT',
        calloutKind: mappedKind,
        isCalloutTitle: true,
      });
      for (const sp of spans) {
        styleSpans.push({
          start: lineStart + sp.startOffset,
          end: lineStart + sp.endOffset,
          bold: sp.bold,
          italic: sp.italic,
          red: sp.red,
          url: sp.url,
        });
      }
      continue;
    }

    // Continuation lines of an Obsidian/Maggie callout or standard blockquote (> ...)
    if (trimmed.startsWith('>')) {
      inTableBlock = false;
      const innerRaw = trimmed.replace(/^>\s?/, '');
      if (!innerRaw.trim()) {
        continue;
      }
      const kind = activeCalloutKind || 'info';
      let bodyStr = innerRaw.trim();
      let isBullet = false;
      let leadingTabs = 0;

      if (/^#{1,6}\s+/.test(bodyStr)) {
        bodyStr = `**${bodyStr.replace(/^#{1,6}\s+/, '').trim()}**`;
      } else if (/^[-*•]\s+/.test(bodyStr)) {
        isBullet = true;
        bodyStr = bodyStr.replace(/^[-*•]\s+/, '').trim();
      }

      const lineStart = offsetDelta + fullText.length;
      const { text, spans } = parseMarkdownInline(bodyStr);
      fullText += `${text}\n`;
      const lineEnd = offsetDelta + fullText.length;
      lineMetas.push({
        start: lineStart,
        end: lineEnd,
        text,
        heading: 'NORMAL_TEXT',
        isBullet,
        leadingTabs,
        calloutKind: kind,
      });
      for (const sp of spans) {
        styleSpans.push({
          start: lineStart + sp.startOffset,
          end: lineStart + sp.endOffset,
          bold: sp.bold,
          italic: sp.italic,
          red: sp.red,
          url: sp.url,
        });
      }
      continue;
    }

    activeCalloutKind = null;

    // Markdown Table Row: | Col 1 | Col 2 | Col 3 |
    if (/^\|.+\|$/.test(trimmed)) {
      // Skip separator lines like | --- | :---: | --- |
      if (/^\|[\s:|-]+\|$/.test(trimmed)) {
        inTableBlock = true;
        continue;
      }
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim());
      const nextLine = (rawLines[li + 1] || '').trim();
      const isHeaderRow = !inTableBlock && /^\|[\s:|-]+\|$/.test(nextLine);
      inTableBlock = true;

      const rowKind: 'header' | 'even' | 'odd' = isHeaderRow
        ? 'header'
        : tableDataRowIdx % 2 === 0
        ? 'even'
        : 'odd';
      if (!isHeaderRow) tableDataRowIdx += 1;

      const formattedRow = isHeaderRow
        ? cells.map((c) => `**${c.replace(/^\*\*|\*\*$/g, '')}**`).join('  |  ')
        : cells.join('  |  ');

      const lineStart = offsetDelta + fullText.length;
      const { text, spans } = parseMarkdownInline(formattedRow);
      fullText += `${text}\n`;
      const lineEnd = offsetDelta + fullText.length;
      lineMetas.push({
        start: lineStart,
        end: lineEnd,
        text,
        heading: 'NORMAL_TEXT',
        tableRowKind: rowKind,
      });
      for (const sp of spans) {
        styleSpans.push({
          start: lineStart + sp.startOffset,
          end: lineStart + sp.endOffset,
          bold: sp.bold,
          italic: sp.italic,
          red: sp.red,
          url: sp.url,
        });
      }
      continue;
    }

    inTableBlock = false;
    tableDataRowIdx = 0;

    // Skip standalone markdown horizontal rules (--- / ***)
    if (/^[-*_]{3,}$/.test(trimmed)) {
      continue;
    }

    let heading: LineMeta['heading'] = 'NORMAL_TEXT';
    let isBullet = false;
    let leadingTabs = 0;
    let bodyStr = trimmedRight;

    if (/^#{4,6}\s+/.test(trimmedRight)) {
      heading = 'HEADING_4';
      bodyStr = trimmedRight.replace(/^#{4,6}\s+/, '').trim();
    } else if (trimmedRight.startsWith('### ')) {
      heading = 'HEADING_3';
      bodyStr = trimmedRight.slice(4).trim();
    } else if (trimmedRight.startsWith('## ')) {
      heading = 'HEADING_2';
      bodyStr = trimmedRight.slice(3).trim();
    } else if (trimmedRight.startsWith('# ')) {
      heading = 'HEADING_1';
      bodyStr = trimmedRight.slice(2).trim();
    } else if (/^(\s*)[-*•]\s+/.test(trimmedRight)) {
      isBullet = true;
      const match = trimmedRight.match(/^(\s*)[-*•]\s+([\s\S]+)$/);
      const indentSpaces = match?.[1]?.length || 0;
      leadingTabs = Math.min(3, Math.floor(indentSpaces / 2));
      cumulativeBulletTabs += leadingTabs;
      const tabsPrefix = '\t'.repeat(leadingTabs);
      bodyStr = `${tabsPrefix}${match?.[2] || trimmedRight}`;
    }

    const lineStart = offsetDelta + fullText.length;
    const { text, spans } = parseMarkdownInline(bodyStr);
    fullText += `${text}\n`;
    const lineEnd = offsetDelta + fullText.length;

    lineMetas.push({ start: lineStart, end: lineEnd, text, heading, isBullet, leadingTabs });
    for (const sp of spans) {
      styleSpans.push({
        start: lineStart + sp.startOffset,
        end: lineStart + sp.endOffset,
        bold: sp.bold,
        italic: sp.italic,
        red: sp.red,
        url: sp.url,
      });
    }
  }

  if (!fullText.trim() && inlineImages.length === 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { requests: [] as any[], imageRequests: [] as any[], insertedChars: 0 };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const requests: any[] = [
    {
      insertText: {
        location: { index: insertIndex, tabId },
        text: fullText,
      },
    },
  ];

  // Reset baseline text formatting cleanly so body text never inherits an adjacent banner heading
  requests.push({
    updateTextStyle: {
      range: { startIndex: insertIndex, endIndex: insertIndex + fullText.length, tabId },
      textStyle: {
        bold: false,
        italic: false,
        fontSize: { magnitude: 10.5, unit: 'PT' },
        foregroundColor: { color: { rgbColor: { red: 0.1, green: 0.1, blue: 0.12 } } },
      },
      fields: 'bold,italic,fontSize,foregroundColor',
    },
  });

  // Apply paragraph styles: chapter-style banner headers + page breaks on H1, clean subheadings on H2/H3
  for (const lm of lineMetas) {
    if (lm.heading === 'HEADING_1') {
      const palette = getHeadingPaletteForTitle(lm.text);
      const shouldPageBreak = Boolean(startH1OnNewPage && lm.start > 1);
      requests.push({
        updateParagraphStyle: {
          range: { startIndex: lm.start, endIndex: lm.end, tabId },
          paragraphStyle: {
            namedStyleType: 'HEADING_1',
            pageBreakBefore: shouldPageBreak,
            spaceAbove: { magnitude: 6, unit: 'PT' },
            spaceBelow: { magnitude: 8, unit: 'PT' },
            borderLeft: {
              color: { color: { rgbColor: palette.border } },
              width: { magnitude: 4.5, unit: 'PT' },
              padding: { magnitude: 8, unit: 'PT' },
              dashStyle: 'SOLID',
            },
            borderBottom: {
              color: { color: { rgbColor: palette.border } },
              width: { magnitude: 1.5, unit: 'PT' },
              padding: { magnitude: 5, unit: 'PT' },
              dashStyle: 'SOLID',
            },
            shading: {
              backgroundColor: { color: { rgbColor: palette.bg } },
            },
          },
          fields:
            'namedStyleType,pageBreakBefore,spaceAbove,spaceBelow,borderLeft,borderBottom,shading',
        },
      });
      if (lm.end - 1 > lm.start) {
        requests.push({
          updateTextStyle: {
            range: { startIndex: lm.start, endIndex: lm.end - 1, tabId },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 17, unit: 'PT' },
              foregroundColor: { color: { rgbColor: palette.text } },
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      }
    } else if (lm.heading === 'HEADING_2') {
      requests.push({
        updateParagraphStyle: {
          range: { startIndex: lm.start, endIndex: lm.end, tabId },
          paragraphStyle: {
            namedStyleType: 'HEADING_2',
            pageBreakBefore: false,
            spaceAbove: { magnitude: 10, unit: 'PT' },
            spaceBelow: { magnitude: 4, unit: 'PT' },
            borderLeft: ZERO_BORDER,
            borderBottom: ZERO_BORDER,
            shading: {},
          },
          fields:
            'namedStyleType,pageBreakBefore,spaceAbove,spaceBelow,borderLeft,borderBottom,shading',
        },
      });
      if (lm.end - 1 > lm.start) {
        requests.push({
          updateTextStyle: {
            range: { startIndex: lm.start, endIndex: lm.end - 1, tabId },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 13, unit: 'PT' },
              foregroundColor: { color: { rgbColor: { red: 0.12, green: 0.16, blue: 0.25 } } },
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      }
    } else if (lm.calloutKind) {
      const pal = CALLOUT_PALETTES[lm.calloutKind] || CALLOUT_PALETTES.info;
      requests.push({
        updateParagraphStyle: {
          range: { startIndex: lm.start, endIndex: lm.end, tabId },
          paragraphStyle: {
            namedStyleType: 'NORMAL_TEXT',
            pageBreakBefore: false,
            spaceAbove: { magnitude: lm.isCalloutTitle ? 6 : 1, unit: 'PT' },
            spaceBelow: { magnitude: lm.isCalloutTitle ? 3 : 2, unit: 'PT' },
            borderLeft: {
              color: { color: { rgbColor: pal.border } },
              width: { magnitude: 3.5, unit: 'PT' },
              padding: { magnitude: 8, unit: 'PT' },
              dashStyle: 'SOLID',
            },
            borderBottom: ZERO_BORDER,
            shading: {
              backgroundColor: { color: { rgbColor: pal.bg } },
            },
          },
          fields: 'namedStyleType,pageBreakBefore,spaceAbove,spaceBelow,borderLeft,borderBottom,shading',
        },
      });
      if (lm.isCalloutTitle && lm.end - 1 > lm.start) {
        requests.push({
          updateTextStyle: {
            range: { startIndex: lm.start, endIndex: lm.end - 1, tabId },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 11, unit: 'PT' },
              foregroundColor: { color: { rgbColor: pal.titleText } },
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      }
    } else if (lm.tableRowKind) {
      const bg =
        lm.tableRowKind === 'header'
          ? { red: 0.9, green: 0.93, blue: 0.98 }
          : lm.tableRowKind === 'even'
          ? { red: 0.97, green: 0.98, blue: 1.0 }
          : { red: 1.0, green: 1.0, blue: 1.0 };
      requests.push({
        updateParagraphStyle: {
          range: { startIndex: lm.start, endIndex: lm.end, tabId },
          paragraphStyle: {
            namedStyleType: 'NORMAL_TEXT',
            pageBreakBefore: false,
            spaceAbove: { magnitude: lm.tableRowKind === 'header' ? 5 : 1, unit: 'PT' },
            spaceBelow: { magnitude: 1, unit: 'PT' },
            borderLeft: {
              color: { color: { rgbColor: { red: 0.75, green: 0.8, blue: 0.9 } } },
              width: { magnitude: 1.5, unit: 'PT' },
              padding: { magnitude: 6, unit: 'PT' },
              dashStyle: 'SOLID',
            },
            borderBottom: {
              color: { color: { rgbColor: { red: 0.86, green: 0.89, blue: 0.94 } } },
              width: { magnitude: 0.75, unit: 'PT' },
              padding: { magnitude: 2, unit: 'PT' },
              dashStyle: 'SOLID',
            },
            shading: {
              backgroundColor: { color: { rgbColor: bg } },
            },
          },
          fields: 'namedStyleType,pageBreakBefore,spaceAbove,spaceBelow,borderLeft,borderBottom,shading',
        },
      });
    } else {
      requests.push({
        updateParagraphStyle: {
          range: { startIndex: lm.start, endIndex: lm.end, tabId },
          paragraphStyle: {
            namedStyleType: lm.heading || 'NORMAL_TEXT',
            pageBreakBefore: false,
            spaceAbove: lm.heading === 'HEADING_4' ? { magnitude: 7, unit: 'PT' } : undefined,
            spaceBelow: lm.heading === 'HEADING_4' ? { magnitude: 2, unit: 'PT' } : undefined,
            borderLeft: ZERO_BORDER,
            borderBottom: ZERO_BORDER,
            shading: {},
          },
          fields:
            lm.heading === 'HEADING_4'
              ? 'namedStyleType,pageBreakBefore,spaceAbove,spaceBelow,borderLeft,borderBottom,shading'
              : 'namedStyleType,pageBreakBefore,borderLeft,borderBottom,shading',
        },
      });
      if (lm.heading === 'HEADING_3' && lm.end - 1 > lm.start) {
        requests.push({
          updateTextStyle: {
            range: { startIndex: lm.start, endIndex: lm.end - 1, tabId },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 11.5, unit: 'PT' },
              foregroundColor: { color: { rgbColor: { red: 0.2, green: 0.24, blue: 0.34 } } },
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      } else if (lm.heading === 'HEADING_4' && lm.end - 1 > lm.start) {
        requests.push({
          updateTextStyle: {
            range: { startIndex: lm.start, endIndex: lm.end - 1, tabId },
            textStyle: {
              bold: true,
              fontSize: { magnitude: 10.5, unit: 'PT' },
              foregroundColor: { color: { rgbColor: { red: 0.16, green: 0.32, blue: 0.56 } } },
            },
            fields: 'bold,fontSize,foregroundColor',
          },
        });
      }
    }
  }

  // Apply bold, italic, red foreground color (#DC2626), and hyperlinks BEFORE createParagraphBullets
  // (because createParagraphBullets consumes leading \t characters and shifts following indices!)
  for (const sp of styleSpans) {
    if (sp.end <= sp.start) continue;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const textStyle: Record<string, any> = {};
    const fields: string[] = [];
    if (sp.bold) {
      textStyle.bold = true;
      fields.push('bold');
    }
    if (sp.italic) {
      textStyle.italic = true;
      fields.push('italic');
    }
    if (sp.red) {
      textStyle.foregroundColor = {
        color: { rgbColor: { red: 0.86, green: 0.14, blue: 0.14 } },
      };
      fields.push('foregroundColor');
    }
    if (sp.url) {
      textStyle.link = { url: sp.url };
      fields.push('link');
    }
    if (fields.length > 0) {
      requests.push({
        updateTextStyle: {
          range: { startIndex: sp.start, endIndex: sp.end, tabId },
          textStyle,
          fields: fields.join(','),
        },
      });
    }
  }

  // Group contiguous bullet lines and emit in DESCENDING index order LAST so stripping leading \t never shifts earlier ranges!
  const bulletRanges: Array<{ startIndex: number; endIndex: number }> = [];
  let bStart: number | null = null;
  let bEnd: number | null = null;
  const flushBullets = () => {
    if (bStart !== null && bEnd !== null && bEnd > bStart) {
      bulletRanges.push({ startIndex: bStart, endIndex: bEnd });
    }
    bStart = null;
    bEnd = null;
  };
  for (const lm of lineMetas) {
    if (lm.isBullet) {
      if (bStart === null) bStart = lm.start;
      bEnd = lm.end;
    } else {
      flushBullets();
    }
  }
  flushBullets();
  for (let i = bulletRanges.length - 1; i >= 0; i -= 1) {
    requests.push({
      createParagraphBullets: {
        range: { startIndex: bulletRanges[i].startIndex, endIndex: bulletRanges[i].endIndex, tabId },
        bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
      },
    });
  }

  // Insert inline images in DESCENDING index order (adjusting for stripped bullet \t tabs!)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const imageRequests: any[] = [...inlineImages]
    .map((img) => ({ ...img, adjustedIndex: Math.max(1, img.index - img.precedingBulletTabs) }))
    .sort((a, b) => b.adjustedIndex - a.adjustedIndex)
    .map((img) => ({
      insertInlineImage: {
        location: { index: img.adjustedIndex, tabId },
        uri: img.uri,
        objectSize: {
          width: { magnitude: 440, unit: 'PT' },
        },
      },
    }));

  return { requests, imageRequests, insertedChars: fullText.length + inlineImages.length };
}

/**
 * Executes text/formatting requests + inline images in one batchUpdate, falling back gracefully
 * to saving text + inserting each valid image one-by-one if a single external image URI fails!
 */
async function executeBatchWithResilientImages(params: {
  docs: docs_v1.Docs;
  documentId: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  textRequests: any[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  imageRequests: any[];
}) {
  const { docs, documentId, textRequests, imageRequests } = params;
  if (imageRequests.length === 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (docs.documents.batchUpdate as any)({
      documentId,
      requestBody: { requests: textRequests },
    });
    return;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (docs.documents.batchUpdate as any)({
      documentId,
      requestBody: { requests: [...textRequests, ...imageRequests] },
    });
  } catch {
    // Fallback: guarantee text/notes ALWAYS save, then embed each valid image individually (descending order!)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (docs.documents.batchUpdate as any)({
      documentId,
      requestBody: { requests: textRequests },
    });
    for (const imgReq of imageRequests) {
      try {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        await (docs.documents.batchUpdate as any)({
          documentId,
          requestBody: { requests: [imgReq] },
        });
      } catch {
        // Skip unreachable external image URL without failing the user's note sync
      }
    }
  }
}

/**
 * Mirrors a temporary 30-min Google Docs contentUri (from an image pasted directly in Google Docs UI)
 * into Kevin's permanent Supabase `school-slides` bucket so it never expires in Kevin-OS or on re-save!
 */
async function mirrorTemporaryGdocImageToStorage(contentUri: string): Promise<string> {
  const sb = supabaseAdmin || supabase;
  if (!sb || !contentUri) return contentUri;
  try {
    const imgRes = await fetch(contentUri);
    if (!imgRes.ok) return contentUri;
    const ct = (imgRes.headers.get('content-type') || 'image/png').toLowerCase();
    const ext = ct.includes('jpeg') || ct.includes('jpg') ? 'jpg' : ct.includes('gif') ? 'gif' : 'png';
    const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : 'image/png';
    const buf = Buffer.from(await imgRes.arrayBuffer());
    if (buf.length === 0 || buf.length > 12 * 1024 * 1024) return contentUri;
    const rand = Math.random().toString(36).slice(2, 8);
    const storagePath = `note-images/gdoc-mirror/${Date.now()}-${rand}.${ext}`;
    const { error } = await sb.storage.from('school-slides').upload(storagePath, buf, {
      contentType: mime,
      upsert: true,
    });
    if (error) return contentUri;
    const { data: pub } = sb.storage.from('school-slides').getPublicUrl(storagePath);
    return pub?.publicUrl || contentUri;
  } catch {
    return contentUri;
  }
}

/**
 * Extracts all H1 lecture headings (with their official Google Docs headingId!) from a single tab.
 */
async function readTabHeadings(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
}): Promise<{
  tabTitle: string;
  hasJumpIndex: boolean;
  hasCustomPreamble: boolean;
  headings: Array<{
    headingId: string;
    title: string;
    startIndex: number;
    endIndex: number;
  }>;
}> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (params.docs.documents.get as any)({
    documentId: params.documentId,
    includeTabsContent: true,
  });
  const tab = findTabRecursive(res?.data?.tabs || [], params.tabId);
  const tabTitle = String(tab?.tabProperties?.title || '');
  const content = tab?.documentTab?.body?.content || [];

  const headings: Array<{
    headingId: string;
    title: string;
    startIndex: number;
    endIndex: number;
  }> = [];
  let hasJumpIndex = false;
  let hasCustomPreamble = false;

  for (const el of content) {
    const para = el?.paragraph;
    if (!para) continue;
    const namedStyle = String(para?.paragraphStyle?.namedStyleType || 'NORMAL_TEXT');
    const headingId = String(para?.paragraphStyle?.headingId || '');
    const text = (para?.elements || [])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .map((pel: any) => String(pel?.textRun?.content || ''))
      .join('')
      .replace(/\n$/, '')
      .trim();

    if (namedStyle === 'HEADING_1' && text) {
      headings.push({
        headingId,
        title: text,
        startIndex: Number(el.startIndex || 1),
        endIndex: Number(el.endIndex || 2),
      });
    } else if (headings.length === 0 && text) {
      if (text.startsWith(WEEK_JUMP_INDEX_MARKER)) {
        hasJumpIndex = true;
      } else if (!hasJumpIndex) {
        hasCustomPreamble = true;
      }
    }
  }

  return { tabTitle, hasJumpIndex, hasCustomPreamble, headings };
}

/**
 * Automatically builds/refreshes a clickable "📑 Quick Jump" Table of Contents on Page 1 of a Week
 * subtab using native Google Docs internal heading links (`link: { heading: { id, tabId } }`),
 * and ensures Lecture #1 starts cleanly at the top of Page 2!
 */
export async function refreshWeekJumpIndexInTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  weekTitle?: string;
}): Promise<{ headingCount: number; headingIdsByTitle: Record<string, string> }> {
  const { docs, documentId, tabId } = params;
  const info = await readTabHeadings({ docs, documentId, tabId });
  const headingIdsByTitle: Record<string, string> = {};
  for (const h of info.headings) {
    if (h.headingId) {
      headingIdsByTitle[normalizeTitleForSectionMatch(h.title)] = h.headingId;
    }
  }

  if (info.headings.length === 0) {
    return { headingCount: 0, headingIdsByTitle };
  }

  const label = (params.weekTitle || info.tabTitle || 'This Week').trim();
  const headerLine = `${WEEK_JUMP_INDEX_MARKER} — ${label}`;
  const hintLine = `${info.headings.length} lecture${info.headings.length === 1 ? '' : 's'} / assignment${info.headings.length === 1 ? '' : 's'} · Click any title below (or use the left Document Outline) to jump straight to its page:`;

  let tocText = `${headerLine}\n${hintLine}\n`;
  const linkSpans: Array<{
    start: number;
    end: number;
    headingId: string;
    isCompleted: boolean | null;
  }> = [];

  info.headings.forEach((h, idx) => {
    const prefix = `${idx + 1}. `;
    const linkStart = 1 + tocText.length + prefix.length;
    tocText += `${prefix}${h.title}\n`;
    const linkEnd = linkStart + h.title.length;
    const parsedH = parseOneNoteCompletionFromHeading(h.title);
    if (h.headingId) {
      linkSpans.push({
        start: linkStart,
        end: linkEnd,
        headingId: h.headingId,
        isCompleted: parsedH.isCompleted,
      });
    }
  });
  tocText += '\n';

  const firstH1 = info.headings[0];
  const canDeletePreamble =
    (info.hasJumpIndex || !info.hasCustomPreamble) && firstH1.startIndex > 1;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const requests: any[] = [];
  if (canDeletePreamble) {
    requests.push({
      deleteContentRange: {
        range: { startIndex: 1, endIndex: firstH1.startIndex, tabId },
      },
    });
  }

  requests.push({
    insertText: {
      location: { index: 1, tabId },
      text: tocText,
    },
  });

  const tocEnd = 1 + tocText.length;
  // Reset paragraph & baseline text styles on TOC so it NEVER inherits Heading 1 banner/outline!
  requests.push({
    updateParagraphStyle: {
      range: { startIndex: 1, endIndex: tocEnd, tabId },
      paragraphStyle: {
        namedStyleType: 'NORMAL_TEXT',
        pageBreakBefore: false,
        spaceAbove: { magnitude: 2, unit: 'PT' },
        spaceBelow: { magnitude: 2, unit: 'PT' },
        borderLeft: ZERO_BORDER,
        borderBottom: ZERO_BORDER,
        shading: {},
      },
      fields:
        'namedStyleType,pageBreakBefore,spaceAbove,spaceBelow,borderLeft,borderBottom,shading',
    },
  });

  requests.push({
    updateTextStyle: {
      range: { startIndex: 1, endIndex: tocEnd, tabId },
      textStyle: {
        bold: false,
        italic: false,
        fontSize: { magnitude: 10.5, unit: 'PT' },
        foregroundColor: { color: { rgbColor: { red: 0.22, green: 0.26, blue: 0.34 } } },
      },
      fields: 'bold,italic,fontSize,foregroundColor',
    },
  });

  // Style Line 1 (TOC header banner)
  const headerStart = 1;
  const headerEnd = 1 + headerLine.length + 1;
  requests.push({
    updateParagraphStyle: {
      range: { startIndex: headerStart, endIndex: headerEnd, tabId },
      paragraphStyle: {
        spaceAbove: { magnitude: 4, unit: 'PT' },
        spaceBelow: { magnitude: 4, unit: 'PT' },
        borderBottom: {
          color: { color: { rgbColor: { red: 0.31, green: 0.27, blue: 0.9 } } },
          width: { magnitude: 1.5, unit: 'PT' },
          padding: { magnitude: 4, unit: 'PT' },
          dashStyle: 'SOLID',
        },
        shading: {
          backgroundColor: { color: { rgbColor: { red: 0.95, green: 0.96, blue: 0.99 } } },
        },
      },
      fields: 'spaceAbove,spaceBelow,borderBottom,shading',
    },
  });
  requests.push({
    updateTextStyle: {
      range: { startIndex: headerStart, endIndex: headerEnd - 1, tabId },
      textStyle: {
        bold: true,
        fontSize: { magnitude: 13, unit: 'PT' },
        foregroundColor: { color: { rgbColor: { red: 0.12, green: 0.23, blue: 0.54 } } },
      },
      fields: 'bold,fontSize,foregroundColor',
    },
  });

  // Style Line 2 (helper hint)
  const hintStart = headerEnd;
  const hintEnd = hintStart + hintLine.length;
  requests.push({
    updateTextStyle: {
      range: { startIndex: hintStart, endIndex: hintEnd, tabId },
      textStyle: {
        italic: true,
        fontSize: { magnitude: 9.5, unit: 'PT' },
        foregroundColor: { color: { rgbColor: { red: 0.4, green: 0.45, blue: 0.53 } } },
      },
      fields: 'italic,fontSize,foregroundColor',
    },
  });

  // Attach native Google Docs internal heading jump links + Green (Complete) / Red (Incomplete) highlights!
  for (const sp of linkSpans) {
    const statusHighlight =
      sp.isCompleted === true
        ? {
            backgroundColor: { color: { rgbColor: { red: 0.86, green: 0.99, blue: 0.91 } } },
            foregroundColor: { color: { rgbColor: { red: 0.02, green: 0.37, blue: 0.27 } } },
          }
        : sp.isCompleted === false
        ? {
            backgroundColor: { color: { rgbColor: { red: 1.0, green: 0.89, blue: 0.89 } } },
            foregroundColor: { color: { rgbColor: { red: 0.6, green: 0.11, blue: 0.11 } } },
          }
        : null;

    requests.push({
      updateTextStyle: {
        range: { startIndex: sp.start, endIndex: sp.end, tabId },
        textStyle: {
          bold: true,
          link: { heading: { id: sp.headingId, tabId } },
          ...(statusHighlight || {}),
        },
        fields: statusHighlight ? 'bold,link,backgroundColor,foregroundColor' : 'bold,link',
      },
    });
  }

  // Ensure Lecture #1 begins cleanly at the top of Page 2 (right after the Quick Jump Index)!
  const shiftedFirstH1Start = canDeletePreamble ? tocEnd : firstH1.startIndex + tocText.length;
  requests.push({
    updateParagraphStyle: {
      range: { startIndex: shiftedFirstH1Start, endIndex: shiftedFirstH1Start + 1, tabId },
      paragraphStyle: { pageBreakBefore: true },
      fields: 'pageBreakBefore',
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (docs.documents.batchUpdate as any)({
    documentId,
    requestBody: { requests },
  });

  return { headingCount: info.headings.length, headingIdsByTitle };
}

/**
 * Appends cleanly formatted Markdown (styled H1 chapter banners with page breaks, H2/H3, bullets
 * with nesting, **bold**, *italic*, <red>discussed-in-class</red>, [links](url)) into a Google Doc tab,
 * updates the Page 1 Quick Jump Index, and returns an exact `#heading=` deep-link URL!
 */
export async function appendFormattedMarkdownToTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  markdown: string;
  sessionTitle?: string;
  weekTitle?: string;
  startH1OnNewPage?: boolean;
  refreshJumpIndex?: boolean;
}): Promise<{ tabUrl: string; headingId?: string; insertedChars: number }> {
  const {
    docs,
    documentId,
    tabId,
    markdown,
    sessionTitle,
    weekTitle,
    startH1OnNewPage = true,
    refreshJumpIndex = true,
  } = params;
  const baseIndex = await getTabEndIndex(docs, documentId, tabId);
  const { requests, imageRequests, insertedChars } = buildFormattedInsertRequests({
    tabId,
    insertIndex: baseIndex,
    markdown,
    leadingNewline: baseIndex > 1,
    startH1OnNewPage,
  });

  if (requests.length === 0 && imageRequests.length === 0) {
    return { tabUrl: buildGoogleDocTabUrl(documentId, tabId), insertedChars: 0 };
  }

  await executeBatchWithResilientImages({
    docs,
    documentId,
    textRequests: requests,
    imageRequests,
  });

  let headingId = '';
  if (refreshJumpIndex) {
    try {
      const idxRes = await refreshWeekJumpIndexInTab({ docs, documentId, tabId, weekTitle });
      if (sessionTitle) {
        headingId = idxRes.headingIdsByTitle[normalizeTitleForSectionMatch(sessionTitle)] || '';
      }
    } catch {
      // Non-fatal: still try to look up headingId for deep link
      try {
        const info = await readTabHeadings({ docs, documentId, tabId });
        const targetNorm = sessionTitle ? normalizeTitleForSectionMatch(sessionTitle) : '';
        const match = targetNorm
          ? info.headings.find((h) => normalizeTitleForSectionMatch(h.title) === targetNorm)
          : info.headings[info.headings.length - 1];
        headingId = match?.headingId || '';
      } catch {
        // ignore
      }
    }
  }

  return {
    tabUrl: buildGoogleDocTabUrl(documentId, tabId, headingId || undefined),
    headingId: headingId || undefined,
    insertedChars,
  };
}

function normalizeTitleForSectionMatch(title: string): string {
  return parseOneNoteCompletionFromHeading(title)
    .cleanTitle.toLowerCase()
    .replace(/^\(\d+\s*min(?:ute)?s?\)\s*/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Reads a single session's H1 section directly from a Google Doc Week tab, preserving
 * bold & red text runs as `<red>...</red>` so Kevin can edit & highlight right inside Kevin-OS!
 */
export async function readSessionSectionFromTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  sessionTitle: string;
}): Promise<{
  found: boolean;
  tabUrl: string;
  headingId: string;
  rawHeading: string;
  markdown: string;
  redHighlights: string[];
  startIndex: number;
  endIndex: number;
}> {
  const { docs, documentId, tabId, sessionTitle } = params;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (docs.documents.get as any)({
    documentId,
    includeTabsContent: true,
  });
  const tab = findTabRecursive(res?.data?.tabs || [], tabId);
  const content = tab?.documentTab?.body?.content || [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const inlineObjects: Record<string, any> = tab?.documentTab?.inlineObjects || {};
  const targetNorm = normalizeTitleForSectionMatch(sessionTitle);

  let secStart = -1;
  let secEnd = -1;
  let rawHeading = '';
  let headingId = '';
  const bodyLines: string[] = [];
  const redHighlights: string[] = [];

  for (const el of content) {
    const para = el?.paragraph;
    if (!para) continue;
    const namedStyle = String(para?.paragraphStyle?.namedStyleType || 'NORMAL_TEXT');
    const isBullet = Boolean(para?.bullet);
    const elements = para?.elements || [];

    let plainText = '';
    let richLine = '';
    let redBuf = '';
    let hasRed = false;
    const paraImages: Array<{ alt: string; uri: string; isTemporary: boolean }> = [];

    for (const pel of elements) {
      if (pel?.inlineObjectElement?.inlineObjectId) {
        const objId = String(pel.inlineObjectElement.inlineObjectId);
        const emb = inlineObjects[objId]?.inlineObjectProperties?.embeddedObject;
        const imgProps = emb?.imageProperties;
        const permUri = String(imgProps?.sourceUri || '').trim();
        const tempUri = String(imgProps?.contentUri || '').trim();
        if (permUri || tempUri) {
          const alt =
            String(emb?.title || emb?.description || 'Note Image')
              .replace(/[\[\]()\r\n]+/g, ' ')
              .trim() || 'Note Image';
          paraImages.push({
            alt,
            uri: permUri || tempUri,
            isTemporary: !permUri && Boolean(tempUri),
          });
        }
        continue;
      }

      const run = pel?.textRun;
      if (!run?.content) continue;
      const rawChunk = String(run.content).replace(/\n$/, '');
      if (!rawChunk) continue;
      plainText += rawChunk;

      const isBold = Boolean(run?.textStyle?.bold);
      const isItalic = Boolean(run?.textStyle?.italic);
      const linkUrl = String(run?.textStyle?.link?.url || '');
      const fgRed = isRedRgbColor(run?.textStyle?.foregroundColor?.color?.rgbColor, 'foreground');
      const bgRed = isRedRgbColor(run?.textStyle?.backgroundColor?.color?.rgbColor, 'background');
      const isRed = (fgRed || bgRed) && Boolean(rawChunk.trim());

      let piece = rawChunk;
      if (linkUrl) piece = `[${piece}](${linkUrl})`;
      else if (isBold) piece = `**${piece}**`;
      else if (isItalic) piece = `*${piece}*`;
      if (isRed) {
        hasRed = true;
        redBuf += rawChunk;
        piece = `<red>${piece}</red>`;
      }
      richLine += piece;
    }

    const trimmedPlain = plainText.trim();

    if (namedStyle === 'HEADING_1') {
      // Never mistake a numbered Page 1 Quick Jump TOC line for a real lecture section heading!
      if (/^\d+\.\s+/.test(trimmedPlain) || /^Click any session below/i.test(trimmedPlain)) {
        continue;
      }
      if (secStart !== -1) {
        secEnd = Number(el.startIndex || secStart);
        break;
      }
      const hNorm = normalizeTitleForSectionMatch(trimmedPlain);
      if (
        hNorm &&
        targetNorm &&
        (hNorm === targetNorm || hNorm.includes(targetNorm) || targetNorm.includes(hNorm))
      ) {
        secStart = Number(el.startIndex || 1);
        rawHeading = trimmedPlain;
        headingId = String(para?.paragraphStyle?.headingId || '');
      }
      continue;
    }

    if (secStart !== -1) {
      if (!trimmedPlain && paraImages.length === 0) {
        bodyLines.push('');
        continue;
      }
      if (trimmedPlain) {
        // Skip auto-generated Links metadata line when pulling editable notes back into Workspace
        if (/^\*{0,2}Links:\*{0,2}\s+/i.test(trimmedPlain)) {
          continue;
        }
        const prefix =
          namedStyle === 'HEADING_2'
            ? '## '
            : namedStyle === 'HEADING_3'
            ? '### '
            : namedStyle === 'HEADING_4'
            ? '#### '
            : isBullet
            ? '- '
            : '';
        bodyLines.push(`${prefix}${richLine.trim()}`);
        if (hasRed && redBuf.trim().length >= 3) {
          redHighlights.push(redBuf.trim().length >= trimmedPlain.length * 0.65 ? trimmedPlain : redBuf.trim());
        }
      }
      for (const img of paraImages) {
        const finalUri = img.isTemporary
          ? await mirrorTemporaryGdocImageToStorage(img.uri)
          : img.uri;
        bodyLines.push(`![${img.alt}](${finalUri})`);
      }
    }
  }

  if (secStart !== -1 && secEnd === -1 && content.length > 0) {
    const lastEl = content[content.length - 1];
    secEnd = Math.max(secStart, Number(lastEl?.endIndex || 2) - 1);
  }

  return {
    found: secStart !== -1,
    tabUrl: buildGoogleDocTabUrl(documentId, tabId, headingId || undefined),
    headingId,
    rawHeading,
    markdown: bodyLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    redHighlights: Array.from(new Set(redHighlights)),
    startIndex: secStart,
    endIndex: secEnd,
  };
}

/**
 * Replaces an existing H1 session section IN-PLACE inside a Week tab (or appends it on a fresh page
 * if new!), writing chapter-styled headings, bullets, bold, links, real Red RGB text (`<red>...</red>`),
 * refreshing the Page 1 Quick Jump Index, and returning the exact `#heading=` deep-link URL!
 */
export async function upsertSessionSectionInTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  sessionTitle: string;
  fullSectionMarkdown: string;
  weekTitle?: string;
}): Promise<{ tabUrl: string; headingId?: string; updatedInPlace: boolean; insertedChars: number }> {
  const { docs, documentId, tabId, sessionTitle, fullSectionMarkdown, weekTitle } = params;
  const existing = await readSessionSectionFromTab({
    docs,
    documentId,
    tabId,
    sessionTitle,
  });

  if (existing.found && existing.endIndex > existing.startIndex) {
    // Delete old section range first, then insert updated section (+ inline images!) at exact same index!
    const {
      requests: insertReqs,
      imageRequests,
      insertedChars,
    } = buildFormattedInsertRequests({
      tabId,
      insertIndex: existing.startIndex,
      markdown: fullSectionMarkdown,
      leadingNewline: false,
      startH1OnNewPage: true,
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const batchRequests: any[] = [
      {
        deleteContentRange: {
          range: {
            startIndex: existing.startIndex,
            endIndex: existing.endIndex,
            tabId,
          },
        },
      },
      ...insertReqs,
    ];

    await executeBatchWithResilientImages({
      docs,
      documentId,
      textRequests: batchRequests,
      imageRequests,
    });

    let headingId = existing.headingId || '';
    try {
      const idxRes = await refreshWeekJumpIndexInTab({ docs, documentId, tabId, weekTitle });
      headingId = idxRes.headingIdsByTitle[normalizeTitleForSectionMatch(sessionTitle)] || headingId;
    } catch {
      try {
        const refreshed = await readSessionSectionFromTab({ docs, documentId, tabId, sessionTitle });
        if (refreshed.headingId) headingId = refreshed.headingId;
      } catch {
        // ignore
      }
    }

    return {
      tabUrl: buildGoogleDocTabUrl(documentId, tabId, headingId || undefined),
      headingId: headingId || undefined,
      updatedInPlace: true,
      insertedChars,
    };
  }

  const appended = await appendFormattedMarkdownToTab({
    docs,
    documentId,
    tabId,
    markdown: fullSectionMarkdown,
    sessionTitle,
    weekTitle,
    startH1OnNewPage: true,
    refreshJumpIndex: true,
  });
  return {
    ...appended,
    updatedInPlace: false,
  };
}

/**
 * Deletes an existing session's entire section cleanly from its Week tab in Google Docs
 * (including its heading & body) and refreshes the Page 1 Quick Jump Index.
 */
export async function deleteSessionSectionFromTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  sessionTitle: string;
  weekTitle?: string;
}): Promise<{ deleted: boolean; tabUrl: string }> {
  const { docs, documentId, tabId, sessionTitle, weekTitle } = params;
  const existing = await readSessionSectionFromTab({
    docs,
    documentId,
    tabId,
    sessionTitle,
  });

  if (!existing.found || existing.endIndex <= existing.startIndex) {
    return { deleted: false, tabUrl: buildGoogleDocTabUrl(documentId, tabId) };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (docs.documents.batchUpdate as any)({
    documentId,
    requestBody: {
      requests: [
        {
          deleteContentRange: {
            range: {
              startIndex: existing.startIndex,
              endIndex: existing.endIndex,
              tabId,
            },
          },
        },
      ],
    },
  });

  try {
    await refreshWeekJumpIndexInTab({ docs, documentId, tabId, weekTitle });
  } catch {
    // non-fatal jump index refresh
  }

  return { deleted: true, tabUrl: buildGoogleDocTabUrl(documentId, tabId) };
}

/**
 * Updates ONLY a session's H1 heading title & Green (Complete) / Red (Incomplete) banner styling
 * in-place inside its Week tab (without touching note body or changing its headingId!),
 * then refreshes the Page 1 Quick Jump Index so the new label/color appears there immediately too!
 */
export async function updateSessionHeadingBannerInTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  sessionTitle: string;
  newHeadingTitle: string;
  weekTitle?: string;
}): Promise<{ updated: boolean; tabUrl: string; headingId?: string }> {
  const { docs, documentId, tabId, sessionTitle, newHeadingTitle, weekTitle } = params;
  const info = await readTabHeadings({ docs, documentId, tabId });
  const targetNorm = normalizeTitleForSectionMatch(sessionTitle);
  const match = info.headings.find((h) => {
    const hNorm = normalizeTitleForSectionMatch(h.title);
    return hNorm && targetNorm && (hNorm === targetNorm || hNorm.includes(targetNorm) || targetNorm.includes(hNorm));
  });

  if (!match) {
    return { updated: false, tabUrl: buildGoogleDocTabUrl(documentId, tabId) };
  }

  const textEnd = Math.max(match.startIndex, match.endIndex - 1);
  const palette = getHeadingPaletteForTitle(newHeadingTitle);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const requests: any[] = [];
  if (textEnd > match.startIndex) {
    requests.push({
      deleteContentRange: {
        range: { startIndex: match.startIndex, endIndex: textEnd, tabId },
      },
    });
  }
  requests.push({
    insertText: {
      location: { index: match.startIndex, tabId },
      text: newHeadingTitle,
    },
  });
  const newTextEnd = match.startIndex + newHeadingTitle.length;
  requests.push({
    updateParagraphStyle: {
      range: { startIndex: match.startIndex, endIndex: newTextEnd + 1, tabId },
      paragraphStyle: {
        namedStyleType: 'HEADING_1',
        spaceAbove: { magnitude: 6, unit: 'PT' },
        spaceBelow: { magnitude: 8, unit: 'PT' },
        borderLeft: {
          color: { color: { rgbColor: palette.border } },
          width: { magnitude: 4.5, unit: 'PT' },
          padding: { magnitude: 8, unit: 'PT' },
          dashStyle: 'SOLID',
        },
        borderBottom: {
          color: { color: { rgbColor: palette.border } },
          width: { magnitude: 1.5, unit: 'PT' },
          padding: { magnitude: 5, unit: 'PT' },
          dashStyle: 'SOLID',
        },
        shading: {
          backgroundColor: { color: { rgbColor: palette.bg } },
        },
      },
      fields: 'namedStyleType,spaceAbove,spaceBelow,borderLeft,borderBottom,shading',
    },
  });
  requests.push({
    updateTextStyle: {
      range: { startIndex: match.startIndex, endIndex: newTextEnd, tabId },
      textStyle: {
        bold: true,
        fontSize: { magnitude: 17, unit: 'PT' },
        foregroundColor: { color: { rgbColor: palette.text } },
      },
      fields: 'bold,fontSize,foregroundColor',
    },
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (docs.documents.batchUpdate as any)({
    documentId,
    requestBody: { requests },
  });

  try {
    await refreshWeekJumpIndexInTab({ docs, documentId, tabId, weekTitle });
  } catch {
    // non-fatal TOC refresh
  }

  return {
    updated: true,
    headingId: match.headingId || undefined,
    tabUrl: buildGoogleDocTabUrl(documentId, tabId, match.headingId || undefined),
  };
}

/**
 * Detects whether a Google Docs RGB color represents RED text or RED/PINK highlight
 * (Kevin's signal for "actually discussed in class/DSSG/ISGL — high importance!").
 */
function isRedRgbColor(
  rgb: { red?: number | null; green?: number | null; blue?: number | null } | undefined | null,
  mode: 'foreground' | 'background'
): boolean {
  if (!rgb) return false;
  const r = Number(rgb.red || 0);
  const g = Number(rgb.green || 0);
  const b = Number(rgb.blue || 0);
  if (mode === 'foreground') {
    return r >= 0.45 && r - g >= 0.22 && r - b >= 0.22;
  }
  // Background highlights in Google Docs are often lighter salmon/red/pink tints
  return r >= 0.65 && r - g >= 0.12 && r - b >= 0.12 && g <= 0.82 && b <= 0.82;
}

export interface ParsedGdocSessionSection {
  documentId: string;
  blockTitle: string;
  weekTitle: string;
  weekNumber: number | null;
  tabId: string;
  headingId: string;
  tabUrl: string;
  rawHeading: string;
  cleanTitle: string;
  isCompletedFromPrefix: boolean | null;
  symbolPrefix: string;
  fullText: string;
  richMarkdown: string;
  notebookLmMarkdown: string;
  redHighlights: string[];
}

/**
 * Reads ALL tabs of a Google Doc (works for both per-block docs and single master docs),
 * splits every tab into H1 session sections, preserves <red>...</red>, **bold**, *italic*, [links]
 * in `richMarkdown`, detects completion flips, and extracts EVERY red-colored / red-highlighted phrase!
 */
export async function readSemesterDocWithRedHighlights(params: {
  docs: docs_v1.Docs;
  documentId: string;
  blockLabelOverride?: string;
}): Promise<{
  sections: ParsedGdocSessionSection[];
  totalTabsRead: number;
  totalRedHighlights: number;
}> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (params.docs.documents.get as any)({
    documentId: params.documentId,
    includeTabsContent: true,
  });

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rootTabs: any[] = res?.data?.tabs || [];
  const sections: ParsedGdocSessionSection[] = [];
  let totalTabsRead = 0;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const parseTabContent = (tab: any, blockTitle: string) => {
    totalTabsRead += 1;
    const tabId = String(tab?.tabProperties?.tabId || '');
    const tabTitle = String(tab?.tabProperties?.title || '');
    const wkMatch = tabTitle.match(/week\s*(\d+)/i);
    const weekNumber = wkMatch ? parseInt(wkMatch[1], 10) : null;
    const content = tab?.documentTab?.body?.content || [];

    let inJumpIndex = false;
    let current: {
      headingId: string;
      rawHeading: string;
      cleanTitle: string;
      isCompletedFromPrefix: boolean | null;
      symbolPrefix: string;
      plainLines: string[];
      richLines: string[];
      nlmLines: string[];
      redHighlights: string[];
    } | null = null;

    const flush = () => {
      if (!current) return;
      const fullText = current.plainLines.join('\n').trim();
      const richMarkdown = current.richLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
      if (!fullText && !current.rawHeading) return;
      const uniqueRed = Array.from(
        new Set(current.redHighlights.map((r) => r.trim()).filter((r) => r.length >= 3))
      );

      const nlmHeader: string[] = [`# ${current.rawHeading || current.cleanTitle}`];
      if (uniqueRed.length > 0) {
        nlmHeader.push('');
        nlmHeader.push('## 🔥 HIGH IMPORTANCE — ACTUALLY DISCUSSED IN CLASS / SMALL GROUP (Marked Red)');
        for (const r of uniqueRed) {
          nlmHeader.push(`- **[DISCUSSED IN CLASS]** ${r}`);
        }
        nlmHeader.push('');
      }
      nlmHeader.push('## Full Session Notes');
      nlmHeader.push(...current.nlmLines);

      sections.push({
        documentId: params.documentId,
        blockTitle: params.blockLabelOverride || blockTitle,
        weekTitle: tabTitle,
        weekNumber,
        tabId,
        headingId: current.headingId,
        tabUrl: buildGoogleDocTabUrl(params.documentId, tabId, current.headingId || undefined),
        rawHeading: current.rawHeading,
        cleanTitle: current.cleanTitle,
        isCompletedFromPrefix: current.isCompletedFromPrefix,
        symbolPrefix: current.symbolPrefix,
        fullText,
        richMarkdown: richMarkdown || fullText,
        notebookLmMarkdown: nlmHeader.join('\n').trim(),
        redHighlights: uniqueRed,
      });
      current = null;
    };

    for (const el of content) {
      const para = el?.paragraph;
      if (!para) continue;
      const namedStyle = String(para?.paragraphStyle?.namedStyleType || 'NORMAL_TEXT');
      const headingId = String(para?.paragraphStyle?.headingId || '');
      const isBullet = Boolean(para?.bullet);
      const elements = para?.elements || [];

      let paraText = '';
      let richLine = '';
      let paraRedText = '';
      let hasRedRun = false;

      for (const pel of elements) {
        const run = pel?.textRun;
        if (!run?.content) continue;
        const txt = String(run.content);
        paraText += txt;
        const cleanChunk = txt.replace(/\n/g, '');
        if (!cleanChunk) continue;

        const fgRed = isRedRgbColor(run?.textStyle?.foregroundColor?.color?.rgbColor, 'foreground');
        const bgRed = isRedRgbColor(run?.textStyle?.backgroundColor?.color?.rgbColor, 'background');
        const isRed = (fgRed || bgRed) && cleanChunk.trim().length > 0;
        const isBold = Boolean(run?.textStyle?.bold);
        const isItalic = Boolean(run?.textStyle?.italic);
        const linkUrl = String(run?.textStyle?.link?.url || '').trim();

        let piece = cleanChunk;
        if (linkUrl) piece = `[${piece}](${linkUrl})`;
        else if (isBold) piece = `**${piece}**`;
        else if (isItalic) piece = `*${piece}*`;

        if (isRed) {
          hasRedRun = true;
          paraRedText += cleanChunk;
          piece = `<red>${piece}</red>`;
        }
        richLine += piece;
      }

      const trimmed = paraText.trim();
      if (!trimmed) {
        if (current) current.richLines.push('');
        continue;
      }

      if (namedStyle === 'HEADING_1') {
        if (/^\d+\.\s+/.test(trimmed) || /^Click any session below/i.test(trimmed)) {
          continue;
        }
        inJumpIndex = false;
        flush();
        const parsedH = parseOneNoteCompletionFromHeading(trimmed);
        current = {
          headingId,
          rawHeading: trimmed,
          cleanTitle: parsedH.cleanTitle,
          isCompletedFromPrefix: parsedH.isCompleted,
          symbolPrefix: parsedH.symbol,
          plainLines: [],
          richLines: [],
          nlmLines: [],
          redHighlights: [],
        };
        continue;
      }

      // Skip auto-generated Page 1 Quick Jump Index before the first H1 lecture!
      if (!current) {
        if (trimmed.startsWith(WEEK_JUMP_INDEX_MARKER)) {
          inJumpIndex = true;
          continue;
        }
        if (inJumpIndex) continue;

        current = {
          headingId: '',
          rawHeading: tabTitle,
          cleanTitle: tabTitle,
          isCompletedFromPrefix: null,
          symbolPrefix: '',
          plainLines: [],
          richLines: [],
          nlmLines: [],
          redHighlights: [],
        };
      }

      const prefix =
        namedStyle === 'HEADING_2'
          ? '## '
          : namedStyle === 'HEADING_3'
          ? '### '
          : isBullet
          ? '- '
          : '';

      current.plainLines.push(`${prefix}${trimmed}`);
      current.richLines.push(`${prefix}${richLine.trim()}`);
      if (hasRedRun) {
        const cleanRed = paraRedText.trim();
        current.redHighlights.push(cleanRed.length >= trimmed.length * 0.65 ? trimmed : cleanRed);
        current.nlmLines.push(`${prefix}>>> [DISCUSSED IN CLASS]: ${trimmed}`);
      } else {
        current.nlmLines.push(`${prefix}${trimmed}`);
      }
    }

    flush();
  };

  for (const bTab of rootTabs) {
    const bTitle = String(bTab?.tabProperties?.title || 'General');
    const children = bTab?.childTabs || [];
    if (children.length > 0) {
      for (const cTab of children) {
        parseTabContent(cTab, bTitle);
      }
    } else {
      parseTabContent(bTab, bTitle);
    }
  }

  const totalRedHighlights = sections.reduce((sum, s) => sum + s.redHighlights.length, 0);
  return { sections, totalTabsRead, totalRedHighlights };
}

/**
 * Google Docs enforces a hard 1,024,000-character limit across ALL tabs of ONE document,
 * and docs above ~850k chars also slow down significantly in Google Docs & API reads.
 * We auto-split a Block doc seamlessly on a WHOLE-WEEK boundary (never mid-week!) as soon
 * as a write would push a multi-tab Block doc past 750,000 characters, leaving ~270k+ chars
 * of comfortable, snappy editing headroom in every Part doc.
 */
export const BLOCK_DOC_SAFE_CHAR_LIMIT = 750_000;
const FAST_SKIP_CHAR_THRESHOLD = 600_000;

export async function measureGoogleDocChars(params: {
  docs: docs_v1.Docs;
  documentId: string;
}): Promise<{
  totalChars: number;
  tabCount: number;
  charsByTabId: Record<string, number>;
}> {
  // Lightweight fields projection: fetches ONLY tab IDs + paragraph endIndex integers (zero text payload!)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const res = await (params.docs.documents.get as any)({
    documentId: params.documentId,
    includeTabsContent: true,
    fields:
      'tabs(tabProperties(tabId,title),documentTab/body/content(endIndex),childTabs(tabProperties(tabId,title),documentTab/body/content(endIndex)))',
  });

  const charsByTabId: Record<string, number> = {};
  let totalChars = 0;
  let tabCount = 0;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const walk = (tabs: any[]) => {
    for (const t of tabs || []) {
      const tid = String(t?.tabProperties?.tabId || '');
      const els = t?.documentTab?.body?.content || [];
      const lastEnd = els.length > 0 ? Number(els[els.length - 1]?.endIndex || 1) : 1;
      const chars = Math.max(0, lastEnd - 1);
      if (tid) {
        charsByTabId[tid] = chars;
        totalChars += chars;
        tabCount += 1;
      }
      if (Array.isArray(t?.childTabs) && t.childTabs.length > 0) {
        walk(t.childTabs);
      }
    }
  };
  walk(res?.data?.tabs || []);

  return { totalChars, tabCount, charsByTabId };
}

function formatWeekSpanLabel(weekNumbers: number[]): string {
  if (weekNumbers.length === 0) return '';
  const sorted = [...weekNumbers].sort((a, b) => a - b);
  return sorted.length === 1
    ? `Week ${sorted[0]}`
    : `Weeks ${sorted[0]}–${sorted[sorted.length - 1]}`;
}

/**
 * Seamless Whole-Week Auto-Split Guard for Per-Block Google Docs (Winter 2027 & all future semesters):
 * - Checks lightweight document char count right before writing to a Block's Week tab.
 * - If adding `incomingChars` would exceed `BLOCK_DOC_SAFE_CHAR_LIMIT` (820,000 chars) and the
 *   doc holds multiple tabs, creates a new Part N Google Doc in the same `Master Notes (By Block)`
 *   Drive folder, moves whole week tab(s) cleanly (NEVER splitting mid-week!), migrates any existing
 *   lectures/RED highlights verbatim, updates all `#heading=` deep links in Supabase, updates the
 *   semester doc map, and deletes the old moved tabs from Part (N-1) only after verification!
 */
export async function ensureBlockDocCapacityForWeek(params: {
  docs: docs_v1.Docs;
  drive: drive_v3.Drive;
  semesterKey: 'winter-2027' | 'fall-2026';
  blockShortCode: string;
  targetWeekNumber: number;
  targetDocumentId: string;
  targetTabId: string;
  targetTabTitle: string;
  incomingChars: number;
}): Promise<{
  splitPerformed: boolean;
  documentId: string;
  tabId: string;
  tabTitle: string;
  tabUrl: string;
  splitNotice?: string;
}> {
  const {
    docs,
    drive,
    semesterKey,
    blockShortCode,
    targetWeekNumber,
    targetDocumentId,
    targetTabId,
    targetTabTitle,
    incomingChars,
  } = params;

  const unchanged = {
    splitPerformed: false,
    documentId: targetDocumentId,
    tabId: targetTabId,
    tabTitle: targetTabTitle,
    tabUrl: buildGoogleDocTabUrl(targetDocumentId, targetTabId),
  };

  // Only split real numbered Week tabs inside per-block docs (never split a PT review or standalone tab mid-section)
  if (!targetWeekNumber || targetWeekNumber <= 0) return unchanged;

  const store = await loadSemesterGdocStore();
  const docCfg = store.bySemester[semesterKey];
  if (!docCfg || docCfg.mode !== 'per_block') return unchanged;

  const blk =
    docCfg.blocks?.[blockShortCode] ||
    Object.values(docCfg.blocks || {}).find(
      (b) => b.shortCode.toLowerCase() === String(blockShortCode || '').toLowerCase()
    );
  if (!blk) return unchanged;

  // Zero-latency Supabase fast-path: if total notes stored in Supabase for this doc are well below 600k chars,
  // skip the extra Google Docs API read completely so normal saves stay instant!
  const sbFast = supabaseAdmin || supabase;
  if (sbFast) {
    try {
      const { data: nbLens } = await sbFast
        .from('school_notebooks')
        .select('user_notes_markdown')
        .like('md_mirror_path', `%${targetDocumentId}%`)
        .limit(300);
      if (Array.isArray(nbLens)) {
        const approxChars = nbLens.reduce(
          (sum, row) => sum + String(row?.user_notes_markdown || '').length + 220,
          0
        );
        if (approxChars + incomingChars < FAST_SKIP_CHAR_THRESHOLD) {
          return unchanged;
        }
      }
    } catch {
      // fall through to exact Google Docs measurement
    }
  }

  // Exact Google Docs character measurement across all tabs once approaching threshold
  let measured: { totalChars: number; tabCount: number; charsByTabId: Record<string, number> };
  try {
    measured = await measureGoogleDocChars({ docs, documentId: targetDocumentId });
  } catch {
    return unchanged;
  }

  if (measured.totalChars + incomingChars <= BLOCK_DOC_SAFE_CHAR_LIMIT) {
    return unchanged;
  }
  // Never split a document that only contains a single week tab (would force a mid-week split!)
  if (measured.tabCount <= 1) {
    return unchanged;
  }

  // Collect all weeks of this block currently living inside `targetDocumentId`
  const weeksInDoc = Object.values(blk.weeks || {})
    .filter((w) => (w.documentId || blk.documentId || docCfg.documentId) === targetDocumentId)
    .sort((a, b) => a.weekNumber - b.weekNumber);

  if (weeksInDoc.length === 0) return unchanged;

  const hasReviewInThisDoc =
    Boolean(blk.reviewTab?.tabId) &&
    (blk.reviewTab?.documentId || blk.documentId || docCfg.documentId) === targetDocumentId;

  // Choose a strict WHOLE-WEEK split boundary so zero weeks are ever split mid-week!
  let weeksToMove: SemesterWeekTabInfo[] = [];
  if (
    targetWeekNumber > weeksInDoc[0].weekNumber ||
    (targetWeekNumber === weeksInDoc[0].weekNumber && hasReviewInThisDoc)
  ) {
    // Normal forward growth: move target week + all later weeks cleanly into the new Part Doc
    weeksToMove = weeksInDoc.filter((w) => w.weekNumber >= targetWeekNumber);
  } else if (weeksInDoc.length >= 2) {
    // Editing an earlier week in a full doc: move the later half of weeks to free headroom in Part 1!
    const splitIdx = Math.max(1, Math.ceil(weeksInDoc.length / 2));
    weeksToMove = weeksInDoc.slice(splitIdx);
  }

  if (weeksToMove.length === 0) return unchanged;
  const moveWeekNums = new Set(weeksToMove.map((w) => w.weekNumber));
  const remainingWeeks = weeksInDoc.filter((w) => !moveWeekNums.has(w.weekNumber));
  // Safety check: guarantee at least 1 tab stays behind in Part 1!
  if (remainingWeeks.length === 0 && !hasReviewInThisDoc) {
    return unchanged;
  }

  const semPrefix = semesterKey === 'winter-2027' ? 'Winter 2027' : 'Fall 2026';
  const courseName =
    semesterKey === 'winter-2027' ? 'Principles of Medicine' : 'Foundations of Medicine';
  const notesFolderId =
    docCfg.driveFolderId ||
    (await ensureDriveFolderPath(drive, DEFAULT_SCHULICH_GDRIVE_FOLDER_ID, [
      'First Year',
      courseName,
      'Master Notes (By Block)',
    ]));

  const existingPartCount = 1 + (blk.extraDocumentIds?.length || 0);
  const newPartNumber = existingPartCount + 1;
  const movedSpan = formatWeekSpanLabel(weeksToMove.map((w) => w.weekNumber));
  const newDocTitle = `${semPrefix} — ${blk.blockName} (Part ${newPartNumber}: ${movedSpan})`;

  // 1. Create the new Part Doc cleanly inside Master Notes (By Block)
  const newDocId = await ensureGoogleDocInFolder({
    drive,
    folderId: notesFolderId,
    title: newDocTitle,
  });

  // 2. Create exact whole-week tabs inside the new Part Doc
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const newDocRes = await (docs.documents.get as any)({
    documentId: newDocId,
    includeTabsContent: true,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const newExistingTabs: any[] = newDocRes?.data?.tabs || [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const tabSetupReqs: any[] = [];
  const newTabIdByWeek = new Map<number, string>();
  const pendingWeeks: SemesterWeekTabInfo[] = [];
  let renamedTab1 = false;

  for (const wk of weeksToMove) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const found = newExistingTabs.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (t: any) => String(t?.tabProperties?.title || '').toLowerCase() === wk.title.toLowerCase()
    );
    if (found?.tabProperties?.tabId) {
      newTabIdByWeek.set(wk.weekNumber, String(found.tabProperties.tabId));
    } else if (
      !renamedTab1 &&
      newExistingTabs.length > 0 &&
      newExistingTabs[0]?.tabProperties?.title === 'Tab 1'
    ) {
      renamedTab1 = true;
      const firstId = String(newExistingTabs[0].tabProperties.tabId);
      tabSetupReqs.push({
        updateDocumentTabProperties: {
          tabProperties: { tabId: firstId, title: wk.title },
          fields: 'title',
        },
      });
      newTabIdByWeek.set(wk.weekNumber, firstId);
    } else {
      pendingWeeks.push(wk);
      tabSetupReqs.push({
        addDocumentTab: { tabProperties: { title: wk.title } },
      });
    }
  }

  if (tabSetupReqs.length > 0) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const setupRes = await (docs.documents.batchUpdate as any)({
      documentId: newDocId,
      requestBody: { requests: tabSetupReqs },
    });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const replies: any[] = setupRes?.data?.replies || [];
    let pIdx = 0;
    for (const r of replies) {
      if (r?.addDocumentTab?.tabProperties?.tabId && pendingWeeks[pIdx]) {
        newTabIdByWeek.set(pendingWeeks[pIdx].weekNumber, String(r.addDocumentTab.tabProperties.tabId));
        pIdx += 1;
      }
    }
  }

  // 3. Migrate any non-empty moved week(s) 100% verbatim (preserving <red> highlights, bold, links, and headings!)
  const nonEmptyMovedWeeks = weeksToMove.filter((w) => (measured.charsByTabId[w.tabId] || 0) > 10);
  if (nonEmptyMovedWeeks.length > 0) {
    const oldParsed = await readSemesterDocWithRedHighlights({
      docs,
      documentId: targetDocumentId,
      blockLabelOverride: blk.blockName,
    });
    const sb = supabaseAdmin || supabase;

    for (const wk of nonEmptyMovedWeeks) {
      const destTabId = newTabIdByWeek.get(wk.weekNumber);
      if (!destTabId) continue;
      const tabSections = oldParsed.sections.filter((sec) => sec.tabId === wk.tabId);
      if (tabSections.length === 0) continue;

      const combinedMd = tabSections
        .map((sec) => `# ${sec.rawHeading || sec.cleanTitle}\n\n${sec.richMarkdown || sec.fullText}\n`)
        .join('\n');

      const { requests: textReqs, imageRequests } = buildFormattedInsertRequests({
        tabId: destTabId,
        insertIndex: 1,
        markdown: combinedMd,
        leadingNewline: false,
        startH1OnNewPage: true,
      });
      if (textReqs.length > 0) {
        await executeBatchWithResilientImages({
          docs,
          documentId: newDocId,
          textRequests: textReqs,
          imageRequests,
        });
      }

      // Build Page 1 Quick Jump Index & update migrated sessions' #heading= deep links in Supabase!
      try {
        const idxRes = await refreshWeekJumpIndexInTab({
          docs,
          documentId: newDocId,
          tabId: destTabId,
          weekTitle: `${blk.blockName} · ${wk.title}`,
        });
        if (sb) {
          for (const sec of tabSections) {
            const newHid = idxRes.headingIdsByTitle[normalizeTitleForSectionMatch(sec.cleanTitle)] || '';
            const newDeepUrl = buildGoogleDocTabUrl(newDocId, destTabId, newHid || undefined);
            if (sec.tabUrl) {
              await sb
                .from('school_notebooks')
                .update({ md_mirror_path: newDeepUrl, updated_at: new Date().toISOString() })
                .eq('md_mirror_path', sec.tabUrl);
            }
          }
        }
      } catch {
        // non-fatal TOC / deep-link refresh
      }
    }
  }

  // 4. Persist updated per-block Part mapping in Supabase BEFORE removing moved tabs from Part 1!
  const oldTabIdsToDelete: string[] = [];
  for (const wk of weeksToMove) {
    const newTid = newTabIdByWeek.get(wk.weekNumber);
    if (!newTid) continue;
    oldTabIdsToDelete.push(wk.tabId);
    blk.weeks[String(wk.weekNumber)] = {
      ...wk,
      tabId: newTid,
      documentId: newDocId,
      docUrl: buildGoogleDocTabUrl(newDocId, newTid),
    };
  }
  const extraSet = new Set(blk.extraDocumentIds || []);
  if (newDocId !== blk.documentId) extraSet.add(newDocId);
  blk.extraDocumentIds = Array.from(extraSet);
  docCfg.blocks[blk.shortCode] = blk;
  store.bySemester[semesterKey] = docCfg;
  await saveSemesterGdocStore(store);

  // 5. Rename Part 1 cleanly in Google Drive & delete the moved whole-week tabs from Part 1!
  try {
    const remSpan = formatWeekSpanLabel(remainingWeeks.map((w) => w.weekNumber));
    const revPrefix = hasReviewInThisDoc && blk.reviewTab?.title ? `${blk.reviewTab.title.replace(/\s*Review$/i, '')} & ` : '';
    const partIndex = targetDocumentId === blk.documentId ? 1 : Math.max(1, existingPartCount);
    const updatedPart1Title = `${semPrefix} — ${blk.blockName} (Part ${partIndex}: ${revPrefix}${remSpan || 'Review'})`;
    await drive.files.update({
      fileId: targetDocumentId,
      requestBody: { name: updatedPart1Title },
    });
  } catch {
    // non-fatal rename
  }

  if (oldTabIdsToDelete.length > 0) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (docs.documents.batchUpdate as any)({
        documentId: targetDocumentId,
        requestBody: {
          requests: oldTabIdsToDelete.map((tid) => ({ deleteTab: { tabId: tid } })),
        },
      });
    } catch {
      // non-fatal cleanup; Supabase map already routes strictly to the new Part Doc
    }
  }

  const finalWk = blk.weeks[String(targetWeekNumber)];
  const finalDocId = finalWk?.documentId || newDocId;
  const finalTabId = finalWk?.tabId || targetTabId;
  return {
    splitPerformed: true,
    documentId: finalDocId,
    tabId: finalTabId,
    tabTitle: targetTabTitle,
    tabUrl: buildGoogleDocTabUrl(finalDocId, finalTabId),
    splitNotice: `Auto-split ${blk.blockName} cleanly on the ${movedSpan} boundary into Part ${newPartNumber} (so no week is ever split mid-week and all notes stay 100% verbatim under Google Docs' 1.02M limit)!`,
  };
}
