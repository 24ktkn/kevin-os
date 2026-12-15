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
}

export interface SemesterReviewTabInfo {
  tabId: string;
  title: string;
}

export interface SemesterDedicatedTabInfo {
  key: DedicatedTabKey;
  tabId: string;
  title: string;
}

export interface SemesterBlockTabInfo {
  blockName: string;
  shortCode: string;
  tabId: string;
  reviewTab?: SemesterReviewTabInfo;
  weeks: Record<string, SemesterWeekTabInfo>; // keyed by String(weekNumber)
}

export interface SemesterMasterDocConfig {
  semesterKey: 'winter-2027' | 'fall-2026';
  documentId: string;
  title: string;
  docUrl: string;
  driveFolderId: string;
  dedicatedTabs?: Partial<Record<DedicatedTabKey, SemesterDedicatedTabInfo>>;
  blocks: Record<string, SemesterBlockTabInfo>; // keyed by block shortCode e.g. 'Cardio'
  lastSyncedAt?: string | null;
  totalRedHighlights?: number;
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
        if (semesterKey === 'fall-2026' && cursor > '2026-12-18') break;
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
 * Creates (or links & builds tabs on) the Cumulative Semester Master Google Doc
 * with Level 0 Block Tabs -> Level 1 Week Subtabs.
 */
export async function initializeSemesterMasterDoc(params: {
  docs: docs_v1.Docs;
  drive: drive_v3.Drive;
  semesterKey: 'winter-2027' | 'fall-2026';
  existingDocumentId?: string;
  driveFolderId?: string;
}): Promise<SemesterMasterDocConfig> {
  const { docs, drive, semesterKey } = params;
  const folderId = params.driveFolderId || DEFAULT_SCHULICH_GDRIVE_FOLDER_ID;
  const docTitle =
    semesterKey === 'winter-2027'
      ? 'Winter 2027 — Principles of Medicine (Master Notes)'
      : 'Fall 2026 — Foundations of Medicine (Master Notes)';

  let documentId = (params.existingDocumentId || '').trim();
  if (!documentId) {
    const targetFolder = await ensureDriveFolderPath(drive, folderId, [
      'First Year',
      semesterKey === 'winter-2027' ? 'Principles of Medicine' : 'Foundations of Medicine',
    ]);
    const fileRes = await drive.files.create({
      requestBody: {
        name: docTitle,
        mimeType: 'application/vnd.google-apps.document',
        parents: [targetFolder],
      },
      fields: 'id',
    });
    if (!fileRes.data.id) {
      throw new Error('Google Drive did not return a document ID.');
    }
    documentId = fileRes.data.id;
  }

  // Fetch current tabs
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const docRes = await (docs.documents.get as any)({
    documentId,
    includeTabsContent: true,
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const existingTabs: any[] = docRes?.data?.tabs || [];

  const blueprint = getSemesterTabBlueprint(semesterKey);
  const blockMap: Record<string, SemesterBlockTabInfo> = {};
  const dedicatedTabsMap: Partial<Record<DedicatedTabKey, SemesterDedicatedTabInfo>> = {};

  // 1. Ensure Kevin's 4 Dedicated Top-Level Tabs exist at the top (Nicole's Notes, Clinical Skills, Anatomy, ISGL)!
  for (let di = 0; di < DEDICATED_WORKSPACE_TABS.length; di += 1) {
    const def = DEDICATED_WORKSPACE_TABS[di];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let found = existingTabs.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (t: any) => String(t?.tabProperties?.title || '').trim().toLowerCase() === def.title.toLowerCase()
    );
    if (!found) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const createRes = await (docs.documents.batchUpdate as any)({
        documentId,
        requestBody: {
          requests: [
            {
              addDocumentTab: {
                tabProperties: {
                  title: def.title,
                  iconEmoji: def.icon,
                  index: di,
                },
              },
            },
          ],
        },
      });
      const added = createRes?.data?.replies?.[0]?.addDocumentTab?.tabProperties;
      found = { tabProperties: added, childTabs: [] };
    }
    const tid = String(found?.tabProperties?.tabId || '');
    if (tid) {
      dedicatedTabsMap[def.key] = {
        key: def.key,
        tabId: tid,
        title: def.title,
      };
      // Seed clean starter heading if the dedicated tab is currently empty
      try {
        const endIdx = await getTabEndIndex(docs, documentId, tid);
        if (endIdx <= 2) {
          const starterHeading = formatOneNoteHeadingTitle(def.title, def.defaultCategory, false);
          await appendFormattedMarkdownToTab({
            docs,
            documentId,
            tabId: tid,
            sessionTitle: def.title,
            weekTitle: def.title,
            startH1OnNewPage: false,
            refreshJumpIndex: true,
            markdown: [
              `# ${starterHeading}`,
              `*${def.subtitle} · Upload PDFs/Word docs in Kevin-OS to view side-by-side, link Drive files, import DOCX/PDF text, or click "Insert Slide" to embed high-yield pages here!*`,
              '',
            ].join('\n'),
          });
        }
      } catch {
        // non-fatal starter seed
      }
    }
  }

  // 2. Match or create each Block tab, its PT / Exam Review subtab (index 0), and its Week subtabs!
  for (let bi = 0; bi < blueprint.length; bi += 1) {
    const bp = blueprint[bi];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let blockTab = existingTabs.find(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (t: any) => String(t?.tabProperties?.title || '').toLowerCase() === bp.blockName.toLowerCase()
    );

    if (!blockTab && bi === 0 && existingTabs.length > 0 && existingTabs[0]?.tabProperties?.title === 'Tab 1') {
      // Rename Google Docs' default initial "Tab 1" to our first Block (e.g. Cardiology)
      const firstId = existingTabs[0].tabProperties.tabId;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (docs.documents.batchUpdate as any)({
        documentId,
        requestBody: {
          requests: [
            {
              updateDocumentTabProperties: {
                tabProperties: { tabId: firstId, title: bp.blockName },
                fields: 'title',
              },
            },
          ],
        },
      });
      blockTab = { tabProperties: { tabId: firstId, title: bp.blockName }, childTabs: existingTabs[0].childTabs || [] };
    } else if (!blockTab) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const createRes = await (docs.documents.batchUpdate as any)({
        documentId,
        requestBody: {
          requests: [
            {
              addDocumentTab: {
                tabProperties: { title: bp.blockName },
              },
            },
          ],
        },
      });
      const added = createRes?.data?.replies?.[0]?.addDocumentTab?.tabProperties;
      blockTab = { tabProperties: added, childTabs: [] };
    }

    const blockTabId = String(blockTab?.tabProperties?.tabId || '');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const existingChildren: any[] = blockTab?.childTabs || [];
    const weeksMap: Record<string, SemesterWeekTabInfo> = {};

    // Ensure Block's dedicated PT / Exam Review subtab sits right at the top (index 0) of the Block!
    const expectedReviewTitle = getBlockReviewTabTitle(bp.shortCode);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let reviewChild = existingChildren.find((ct: any) => {
      const low = String(ct?.tabProperties?.title || '').toLowerCase();
      return (
        low === expectedReviewTitle.toLowerCase() ||
        /^pt\s*\d/i.test(low) ||
        low.includes('exam review') ||
        low.includes('final exam')
      );
    });
    let reviewTabInfo: SemesterReviewTabInfo | undefined;

    if (!reviewChild && blockTabId) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const revCreate = await (docs.documents.batchUpdate as any)({
        documentId,
        requestBody: {
          requests: [
            {
              addDocumentTab: {
                tabProperties: {
                  title: expectedReviewTitle,
                  parentTabId: blockTabId,
                  iconEmoji: '🎯',
                  index: 0,
                },
              },
            },
          ],
        },
      });
      const addedRev = revCreate?.data?.replies?.[0]?.addDocumentTab?.tabProperties;
      if (addedRev?.tabId) {
        reviewChild = { tabProperties: addedRev };
      }
    }

    if (reviewChild?.tabProperties?.tabId) {
      const rTid = String(reviewChild.tabProperties.tabId);
      const rTitle = String(reviewChild.tabProperties.title || expectedReviewTitle);
      reviewTabInfo = { tabId: rTid, title: rTitle };

      // Pre-populate the exact 3 review sections (PT/Exam Review, Weekly Quizzes, Practice Questions — no weekly lecture questions!)
      try {
        const revEnd = await getTabEndIndex(docs, documentId, rTid);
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
            documentId,
            tabId: rTid,
            sessionTitle: sectionTitles[0],
            weekTitle: rTitle,
            startH1OnNewPage: true,
            refreshJumpIndex: true,
            markdown: seedMd,
          });
        }
      } catch {
        // non-fatal PT review seed
      }
    }

    // Create any missing Week subtabs under this Block tab in a single batch call!
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const missingWeeks: Array<{ weekNumber: number; title: string; weekRange: string }> = [];
    for (const wk of bp.weeks) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const foundChild = existingChildren.find((ct: any) =>
        String(ct?.tabProperties?.title || '')
          .toLowerCase()
          .startsWith(`week ${wk.weekNumber}`)
      );
      if (foundChild?.tabProperties?.tabId) {
        weeksMap[String(wk.weekNumber)] = {
          weekNumber: wk.weekNumber,
          tabId: String(foundChild.tabProperties.tabId),
          title: String(foundChild.tabProperties.title),
          weekRange: wk.weekRange,
        };
      } else {
        missingWeeks.push(wk);
      }
    }

    if (missingWeeks.length > 0 && blockTabId) {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const batchRes = await (docs.documents.batchUpdate as any)({
        documentId,
        requestBody: {
          requests: missingWeeks.map((wk) => ({
            addDocumentTab: {
              tabProperties: {
                title: wk.title,
                parentTabId: blockTabId,
              },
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
          };
        }
      });
    }

    blockMap[bp.shortCode] = {
      blockName: bp.blockName,
      shortCode: bp.shortCode,
      tabId: blockTabId,
      ...(reviewTabInfo ? { reviewTab: reviewTabInfo } : {}),
      weeks: weeksMap,
    };
  }

  // Write a quick legend on the very first Block tab if it's currently empty
  const firstBlock = Object.values(blockMap)[0];
  if (firstBlock?.tabId) {
    try {
      const legendMd = [
        `# ${docTitle}`,
        `Managed directly inside Kevin-OS Split-Screen Workspace & Master Google Doc.`,
        `- **Status Banners:** 🟢 **[COMPLETE]** (Green header highlight) vs 🔴 **[INCOMPLETE]** (Red header highlight) — synced automatically with Kevin-OS!`,
        `- **Category Labels:** 💻 Module · 🎓 Lecture · 👥 DSSG · 🔬 ISGL · 🦴 Anatomy · 🩺 Clinical · 📋 Assignment · 📝 Exam / Review · 📖 Reading`,
        `- **RED TEXT INSIDE NOTES = Actually Discussed in Class / Small Group (Priority #1):** Highlight key takeaways discussed in class in red (or press Ctrl+Shift+R in Kevin-OS). Kevin-OS detects red note spans automatically for high-priority Anki cards, Clerkship Vault boosting, and Study Studio.`,
      ].join('\n');
      const endIdx = await getTabEndIndex(docs, documentId, firstBlock.tabId);
      if (endIdx <= 2) {
        await appendFormattedMarkdownToTab({
          docs,
          documentId,
          tabId: firstBlock.tabId,
          markdown: legendMd,
          startH1OnNewPage: false,
          refreshJumpIndex: false,
        });
      }
    } catch {
      // non-fatal legend skip
    }
  }

  const config: SemesterMasterDocConfig = {
    semesterKey,
    documentId,
    title: docTitle,
    docUrl: buildGoogleDocTabUrl(documentId),
    driveFolderId: folderId,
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

/**
 * Helper to convert Markdown (supporting H1/H2/H3, nested bullets, **bold**, *italic*, [links](url),
 * and <red>discussed-in-class</red> real Red RGB text!) into Google Docs batchUpdate requests at `insertIndex`.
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
    heading?: 'HEADING_1' | 'HEADING_2' | 'HEADING_3' | 'NORMAL_TEXT';
    isBullet?: boolean;
    isImagePlaceholder?: boolean;
  }

  const lineMetas: LineMeta[] = [];
  const inlineImages: Array<{ index: number; uri: string; alt: string }> = [];
  const styleSpans: Array<{
    start: number;
    end: number;
    bold?: boolean;
    italic?: boolean;
    red?: boolean;
    url?: string;
  }> = [];

  for (const rawLine of rawLines) {
    const trimmedRight = rawLine.trimEnd();
    if (!trimmedRight.trim()) {
      fullText += '\n';
      continue;
    }

    // Markdown embedded image line: ![Caption](https://...) -> native Google Docs insertInlineImage!
    const imgMatch = trimmedRight.trim().match(/^!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)$/);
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
      });
      continue;
    }

    let heading: LineMeta['heading'] = 'NORMAL_TEXT';
    let isBullet = false;
    let bodyStr = trimmedRight;

    if (trimmedRight.startsWith('### ')) {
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
      const tabsPrefix = '\t'.repeat(Math.min(3, Math.floor(indentSpaces / 2)));
      bodyStr = `${tabsPrefix}${match?.[2] || trimmedRight}`;
    }

    const lineStart = offsetDelta + fullText.length;
    const { text, spans } = parseMarkdownInline(bodyStr);
    fullText += `${text}\n`;
    const lineEnd = offsetDelta + fullText.length;

    lineMetas.push({ start: lineStart, end: lineEnd, text, heading, isBullet });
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
    } else {
      requests.push({
        updateParagraphStyle: {
          range: { startIndex: lm.start, endIndex: lm.end, tabId },
          paragraphStyle: {
            namedStyleType: lm.heading || 'NORMAL_TEXT',
            pageBreakBefore: false,
            borderLeft: ZERO_BORDER,
            borderBottom: ZERO_BORDER,
            shading: {},
          },
          fields: 'namedStyleType,pageBreakBefore,borderLeft,borderBottom,shading',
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
      }
    }
  }

  // Group contiguous bullet lines into bullet lists
  let bStart: number | null = null;
  let bEnd: number | null = null;
  const flushBullets = () => {
    if (bStart !== null && bEnd !== null && bEnd > bStart) {
      requests.push({
        createParagraphBullets: {
          range: { startIndex: bStart, endIndex: bEnd, tabId },
          bulletPreset: 'BULLET_DISC_CIRCLE_SQUARE',
        },
      });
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

  // Apply bold, italic, red foreground color (#DC2626), and hyperlinks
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

  // Insert inline images in DESCENDING index order so earlier image indices never shift!
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const imageRequests: any[] = [...inlineImages]
    .sort((a, b) => b.index - a.index)
    .map((img) => ({
      insertInlineImage: {
        location: { index: img.index, tabId },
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
        const prefix =
          namedStyle === 'HEADING_2'
            ? '## '
            : namedStyle === 'HEADING_3'
            ? '### '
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
  blockTitle: string;
  weekTitle: string;
  weekNumber: number | null;
  tabId: string;
  tabUrl: string;
  rawHeading: string;
  cleanTitle: string;
  isCompletedFromPrefix: boolean | null;
  symbolPrefix: string;
  fullText: string;
  notebookLmMarkdown: string;
  redHighlights: string[];
}

/**
 * Reads ALL tabs (Block -> Week subtabs) of Kevin's Master Semester Google Doc,
 * splits every Week subtab into H1 session sections, detects OneNote prefix flips
 * (`**` -> `*`, `++` -> `+`, `==` -> `=`, `^^` -> `^`), and extracts EVERY red-colored
 * or red-highlighted phrase ("Actually Discussed in Class — High Importance")!
 */
export async function readSemesterDocWithRedHighlights(params: {
  docs: docs_v1.Docs;
  documentId: string;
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
      nlmLines: string[];
      redHighlights: string[];
    } | null = null;

    const flush = () => {
      if (!current) return;
      const fullText = current.plainLines.join('\n').trim();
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
        blockTitle,
        weekTitle: tabTitle,
        weekNumber,
        tabId,
        tabUrl: buildGoogleDocTabUrl(params.documentId, tabId, current.headingId || undefined),
        rawHeading: current.rawHeading,
        cleanTitle: current.cleanTitle,
        isCompletedFromPrefix: current.isCompletedFromPrefix,
        symbolPrefix: current.symbolPrefix,
        fullText,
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
      let paraRedText = '';
      let hasRedRun = false;

      for (const pel of elements) {
        const run = pel?.textRun;
        if (!run?.content) continue;
        const txt = String(run.content);
        paraText += txt;
        const fgRed = isRedRgbColor(run?.textStyle?.foregroundColor?.color?.rgbColor, 'foreground');
        const bgRed = isRedRgbColor(run?.textStyle?.backgroundColor?.color?.rgbColor, 'background');
        if ((fgRed || bgRed) && txt.trim()) {
          hasRedRun = true;
          paraRedText += txt;
        }
      }

      const trimmed = paraText.trim();
      if (!trimmed) continue;

      if (namedStyle === 'HEADING_1') {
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
