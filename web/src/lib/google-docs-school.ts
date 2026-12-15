import { google, docs_v1, drive_v3 } from 'googleapis';
import { Readable } from 'node:stream';
import { supabase, supabaseAdmin } from '@/lib/supabase';
import {
  SCHULICH_2026_2027_BLOCKS,
  addDaysIso,
  formatShortDateRange,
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

export interface SemesterBlockTabInfo {
  blockName: string;
  shortCode: string;
  tabId: string;
  weeks: Record<string, SemesterWeekTabInfo>; // keyed by String(weekNumber)
}

export interface SemesterMasterDocConfig {
  semesterKey: 'winter-2027' | 'fall-2026';
  documentId: string;
  title: string;
  docUrl: string;
  driveFolderId: string;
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

export function buildGoogleDocTabUrl(documentId: string, tabId?: string): string {
  const base = `https://docs.google.com/document/d/${documentId}/edit`;
  return tabId ? `${base}?tab=${encodeURIComponent(tabId)}` : base;
}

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

  // Match or create each Block tab, then its Week subtabs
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
      weeks: weeksMap,
    };
  }

  // Write a quick legend on the very first Block tab if it's currently empty
  const firstBlock = Object.values(blockMap)[0];
  if (firstBlock?.tabId) {
    try {
      const legendMd = [
        `# ${docTitle}`,
        `Managed with Kevin-OS · Copy notes right beside slides in OneNote.`,
        `- **Online Modules:** \`**Title\` (incomplete) → \`*Title\` (completed) · Black text = all high-yield`,
        `- **In-Class Lectures:** \`++Title\` (incomplete) → \`+Title\` (completed)`,
        `- **DSSG / Case of the Week:** \`==Title\` (incomplete) → \`=Title\` (completed)`,
        `- **ISGL:** \`^^Title\` (incomplete) → \`^Title\` (completed)`,
        `- **RED TEXT / RED HIGHLIGHT = Actually Discussed in Class / Group (High Importance):** Mark anything explicitly discussed in class/DSSG/ISGL in red. Kevin-OS detects red spans automatically for high-priority Anki cards, Clerkship Vault boosting, and NotebookLM export.`,
      ].join('\n');
      const endIdx = await getTabEndIndex(docs, documentId, firstBlock.tabId);
      if (endIdx <= 2) {
        await appendFormattedMarkdownToTab({
          docs,
          documentId,
          tabId: firstBlock.tabId,
          markdown: legendMd,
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
}) {
  const { tabId, insertIndex, markdown, leadingNewline } = params;
  const rawLines = markdown.replace(/\r\n/g, '\n').split('\n');
  let fullText = leadingNewline ? '\n' : '';
  const offsetDelta = insertIndex;

  interface LineMeta {
    start: number;
    end: number;
    heading?: 'HEADING_1' | 'HEADING_2' | 'HEADING_3' | 'NORMAL_TEXT';
    isBullet?: boolean;
  }

  const lineMetas: LineMeta[] = [];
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

    lineMetas.push({ start: lineStart, end: lineEnd, heading, isBullet });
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

  if (!fullText.trim()) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { requests: [] as any[], insertedChars: 0 };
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

  // Reset paragraph style cleanly first on inserted range, then apply headings
  for (const lm of lineMetas) {
    requests.push({
      updateParagraphStyle: {
        range: { startIndex: lm.start, endIndex: lm.end, tabId },
        paragraphStyle: { namedStyleType: lm.heading || 'NORMAL_TEXT' },
        fields: 'namedStyleType',
      },
    });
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

  return { requests, insertedChars: fullText.length };
}

/**
 * Appends cleanly formatted Markdown (H1/H2/H3, bullets with nesting, **bold**, *italic*,
 * <red>discussed-in-class</red>, [links](url)) into a specific Google Doc tab.
 */
export async function appendFormattedMarkdownToTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  markdown: string;
}): Promise<{ tabUrl: string; insertedChars: number }> {
  const { docs, documentId, tabId, markdown } = params;
  const baseIndex = await getTabEndIndex(docs, documentId, tabId);
  const { requests, insertedChars } = buildFormattedInsertRequests({
    tabId,
    insertIndex: baseIndex,
    markdown,
    leadingNewline: baseIndex > 1,
  });

  if (requests.length === 0) {
    return { tabUrl: buildGoogleDocTabUrl(documentId, tabId), insertedChars: 0 };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await (docs.documents.batchUpdate as any)({
    documentId,
    requestBody: { requests },
  });

  return {
    tabUrl: buildGoogleDocTabUrl(documentId, tabId),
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
  const targetNorm = normalizeTitleForSectionMatch(sessionTitle);

  let secStart = -1;
  let secEnd = -1;
  let rawHeading = '';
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

    for (const pel of elements) {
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
      }
      continue;
    }

    if (secStart !== -1) {
      if (!trimmedPlain) {
        bodyLines.push('');
        continue;
      }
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
  }

  if (secStart !== -1 && secEnd === -1 && content.length > 0) {
    const lastEl = content[content.length - 1];
    secEnd = Math.max(secStart, Number(lastEl?.endIndex || 2) - 1);
  }

  return {
    found: secStart !== -1,
    tabUrl: buildGoogleDocTabUrl(documentId, tabId),
    rawHeading,
    markdown: bodyLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    redHighlights: Array.from(new Set(redHighlights)),
    startIndex: secStart,
    endIndex: secEnd,
  };
}

/**
 * Replaces an existing H1 session section IN-PLACE inside a Week tab (or appends it if new!),
 * writing clean headings, bullets, bold, links, AND real Red RGB text (`<red>...</red>`).
 */
export async function upsertSessionSectionInTab(params: {
  docs: docs_v1.Docs;
  documentId: string;
  tabId: string;
  sessionTitle: string;
  fullSectionMarkdown: string;
}): Promise<{ tabUrl: string; updatedInPlace: boolean; insertedChars: number }> {
  const { docs, documentId, tabId, sessionTitle, fullSectionMarkdown } = params;
  const existing = await readSessionSectionFromTab({
    docs,
    documentId,
    tabId,
    sessionTitle,
  });

  if (existing.found && existing.endIndex > existing.startIndex) {
    // Delete old section range first, then insert updated section at exact same index!
    const { requests: insertReqs, insertedChars } = buildFormattedInsertRequests({
      tabId,
      insertIndex: existing.startIndex,
      markdown: fullSectionMarkdown,
      leadingNewline: false,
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

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (docs.documents.batchUpdate as any)({
      documentId,
      requestBody: { requests: batchRequests },
    });

    return {
      tabUrl: buildGoogleDocTabUrl(documentId, tabId),
      updatedInPlace: true,
      insertedChars,
    };
  }

  const appended = await appendFormattedMarkdownToTab({
    docs,
    documentId,
    tabId,
    markdown: fullSectionMarkdown,
  });
  return {
    ...appended,
    updatedInPlace: false,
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

    let current: {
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
        tabUrl: buildGoogleDocTabUrl(params.documentId, tabId),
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
        flush();
        const parsedH = parseOneNoteCompletionFromHeading(trimmed);
        current = {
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

      if (!current) {
        current = {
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
