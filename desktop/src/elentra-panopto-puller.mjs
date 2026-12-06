import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, session } from 'electron';
import {
  ELENTRA_BASE_URL,
  KEVIN_OS_URL,
  ONEDRIVE_SCHULICH_ROOT,
  PANOPTO_HOST_HINT,
} from './config.mjs';
import { ingestLocalStudyFile } from './doc-processor.mjs';
import { markManagedFilePath } from './folder-watcher.mjs';
import {
  classifyModuleAttachment,
  downloadFileWithSchulichSession,
  extractDeepPageResources,
  openAndScrapePanoptoCaptions,
  toPanoptoViewerUrl,
  walkRiseModuleAndCapture,
} from './module-extractors.mjs';

export const SCHULICH_PARTITION = 'persist:schulich';

let schulichSessionConfigured = false;

/**
 * Configures the persistent Schulich Chromium partition with a standard desktop Chrome User-Agent
 * (removing `Electron/...` branding so Microsoft Entra ID "Stay signed in" and Duo "Trust this browser"
 * persistent cookies are accepted and retained across restarts).
 */
export function configureSchulichSession(ses = session.fromPartition(SCHULICH_PARTITION)) {
  if (!ses || schulichSessionConfigured) return ses;
  schulichSessionConfigured = true;
  try {
    const rawUa = ses.getUserAgent() || '';
    const cleanChromeUa = rawUa
      .replace(/\s*Electron\/[^\s]+/gi, '')
      .replace(/\s*kevin-os-desktop\/[^\s]+/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (cleanChromeUa) {
      ses.setUserAgent(cleanChromeUa);
    }
  } catch {
    // non-fatal
  }
  return ses;
}

/**
 * Flushes persistent cookies & storage for `persist:schulich` cleanly to disk so SSO sessions survive restarts.
 */
export async function flushSchulichSessionCookies() {
  try {
    const ses = session.fromPartition(SCHULICH_PARTITION);
    await ses.cookies.flushStore();
    ses.flushStorageData();
  } catch {
    // non-fatal
  }
}

function sanitizeFileName(name, fallback = 'document.pdf') {
  const clean = String(name || fallback)
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  return clean || fallback;
}

function mapCategorySubfolder(title = '', fileName = '') {
  const combined = `${title} ${fileName}`.toLowerCase();
  if (/\bdssg\b|case of the week|\bcotw\b|\bcow\b/.test(combined)) return 'DSSG';
  if (/\bisgl\b/.test(combined)) return 'ISGL';
  if (/\banatomy\b|cadaver|dissection|lab\s*\d/.test(combined)) return 'Anatomy';
  if (/clinical skills|\bcs1\b|\bcs2\b|tosce|osce|interview/.test(combined)) return 'Clinical Skills';
  if (/quiz|practice|qbank|jeopardy|summative/.test(combined)) return 'Practice';
  if (/reading|pre-?read/.test(combined)) return 'Readings';
  return 'Lecture Slides';
}

function extractElentraEventUrl(description = '') {
  const m = String(description).match(/https?:\/\/elentra\.schulich\.uwo\.ca[^\s<>"')]+/i);
  return m ? m[0] : '';
}

function extractPanoptoDeliveryId(url = '') {
  const m =
    String(url).match(/[?&]id=([0-9a-f-]{20,})/i) ||
    String(url).match(/deliveryId=([0-9a-f-]{20,})/i);
  return m ? m[1] : '';
}

function extractPanoptoOrigin(url = '') {
  try {
    const u = new URL(url);
    return u.origin;
  } catch {
    return `https://${PANOPTO_HOST_HINT}`;
  }
}

export class ElentraPanoptoPuller {
  constructor(pdfRendererFn = null, onStatusChange = () => {}) {
    this.pdfRendererFn = pdfRendererFn;
    this.onStatusChange = onStatusChange;
    this.ssoStatus = 'disconnected'; // connected | expired | disconnected
    this.loginWindow = null;
  }

  log(msg) {
    const ts = new Date().toLocaleTimeString('en-US', { hour12: false });
    console.log(`[${ts}] [ElentraPuller] ${msg}`);
  }

  getSchulichSession() {
    return configureSchulichSession(session.fromPartition(SCHULICH_PARTITION));
  }

  /**
   * Silently inspects the persistent Electron Chromium session to see whether Western SSO
   * is currently authenticated on Elentra (never prompts or stores passwords).
   */
  async checkSsoStatus() {
    try {
      const ses = this.getSchulichSession();
      const cookies = await ses.cookies.get({ domain: 'elentra.schulich.uwo.ca' });
      if (!cookies || cookies.length === 0) {
        this.ssoStatus = 'disconnected';
        this.onStatusChange(this.ssoStatus);
        return this.ssoStatus;
      }

      const res = await ses.fetch(`${ELENTRA_BASE_URL}/dashboard`, {
        method: 'GET',
        redirect: 'follow',
      });
      const finalUrl = String(res.url || '');
      const html = await res.text();
      const looksLoggedOut =
        /login\.microsoftonline|shibboleth|idp\.uwo|sign in|name="password"|elentra.*login/i.test(
          `${finalUrl}\n${html.slice(0, 4000)}`
        );

      this.ssoStatus = looksLoggedOut ? 'expired' : 'connected';
      this.onStatusChange(this.ssoStatus);
      return this.ssoStatus;
    } catch {
      return this.ssoStatus;
    }
  }

  /**
   * Opens a visible persistent Chromium login window to Elentra so Kevin signs in via
   * Western/Duo SSO once. Session cookies persist across restarts in `persist:schulich`.
   */
  async openElentraLoginWindow() {
    if (this.loginWindow && !this.loginWindow.isDestroyed()) {
      this.loginWindow.focus();
      return { ok: true, status: this.ssoStatus };
    }

    return new Promise((resolve) => {
      const win = new BrowserWindow({
        width: 1120,
        height: 780,
        title: 'Sign in to Schulich Elentra & Panopto (Western SSO)',
        autoHideMenuBar: true,
        webPreferences: {
          partition: SCHULICH_PARTITION,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      this.loginWindow = win;

      let resolved = false;
      const finish = (status) => {
        if (resolved) return;
        resolved = true;
        this.ssoStatus = status;
        this.onStatusChange(status);
        resolve({ ok: status === 'connected', status });
      };

      win.webContents.on('did-navigate', (_e, url) => {
        if (
          url.startsWith(ELENTRA_BASE_URL) &&
          !/login|shibboleth|auth|saml/i.test(url)
        ) {
          this.log('Western SSO authenticated on Elentra! Flushing persistent cookies to disk...');
          setTimeout(async () => {
            await flushSchulichSessionCookies();
            if (!win.isDestroyed()) win.close();
            finish('connected');
          }, 2200);
        }
      });

      win.on('closed', async () => {
        this.loginWindow = null;
        if (!resolved) {
          const st = await this.checkSsoStatus();
          finish(st);
        }
      });

      void win.loadURL(`${ELENTRA_BASE_URL}/dashboard`);
    });
  }

  /**
   * Loads an Elentra event or linked module page in a hidden persistent-session window,
   * inspects ALL nested iframes (`framesInSubtree`), follows REAL event resource links
   * (`link-event.php`, `/object/.../index.html`, Rise 360 modules, community syllabus files —
   * NEVER global Elentra nav pages like Curriculum Search!), walks Articulate Rise sidebar lessons
   * & accordions, and captures embedded PDFs/DOCXs/PPTXs, Panopto iframes, and genuine web-only module text!
   */
  async inspectPageInHiddenWindow(
    targetUrl,
    followModuleDepth = 1,
    captureOptions = null,
    visitedUrls = new Set()
  ) {
    const normTarget = String(targetUrl || '').trim();
    if (!normTarget || visitedUrls.has(normTarget)) {
      return { ssoExpired: false, files: [], panoptoUrls: [], moduleLinks: [], capturedLocalPaths: [] };
    }
    visitedUrls.add(normTarget);

    // Block global Elentra chrome pages upfront so we NEVER waste time crawling Curriculum Search / Courses!
    const isElentraChromePage = (u) =>
      /elentra\.schulich\.uwo\.ca\/(curriculum|courses|dashboard|calendar|assessments|evaluations|gradebook|clerkship|admin|notices|polls|people|profile|search|help|support|my-)/i.test(
        u
      ) && !/\/object\/|file-event\.php|link-event\.php|resource_files\?section=(view-file|download)/i.test(u);

    if (isElentraChromePage(normTarget)) {
      return { ssoExpired: false, files: [], panoptoUrls: [], moduleLinks: [], capturedLocalPaths: [] };
    }

    const win = new BrowserWindow({
      show: false,
      width: 1320,
      height: 860,
      webPreferences: {
        partition: SCHULICH_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    try {
      await win.loadURL(normTarget).catch(() => {});
      // Wait for Elentra widgets / Articulate Rise / React module frames or link-event.php redirects to settle
      await new Promise((r) => setTimeout(r, 2000));

      const finalUrl = String(win.webContents.getURL() || normTarget);
      visitedUrls.add(finalUrl);

      if (/login\.microsoftonline|idp\.uwo|shibboleth/i.test(finalUrl)) {
        return {
          ssoExpired: true,
          files: [],
          panoptoUrls: [],
          moduleLinks: [],
          capturedLocalPaths: [],
        };
      }

      if (isElentraChromePage(finalUrl)) {
        return { ssoExpired: false, files: [], panoptoUrls: [], moduleLinks: [], capturedLocalPaths: [] };
      }

      // Fast path: if link-event.php redirected straight to Panopto, record full Viewer.aspx URL & skip module walk!
      if (/panopto\.com/i.test(finalUrl)) {
        return {
          ssoExpired: false,
          pageTitle: 'Panopto Recording',
          files: [],
          panoptoUrls: [{ url: toPanoptoViewerUrl(finalUrl), rawUrl: finalUrl, label: 'Panopto Recording' }],
          moduleLinks: [],
          capturedLocalPaths: [],
        };
      }

      // Fast path: if link-event.php redirected straight to a PDF/PPTX/DOCX file
      if (/\.(pdf|pptx?|docx?|xlsx?|srt|vtt)(\?|#|$)|file-event\.php|section=download/i.test(finalUrl)) {
        return {
          ssoExpired: false,
          pageTitle: '',
          files: [{ url: finalUrl, label: captureOptions?.sessionTitle || 'Document', refererUrl: normTarget }],
          panoptoUrls: [],
          moduleLinks: [],
          capturedLocalPaths: [],
        };
      }

      const deep = await extractDeepPageResources(win.webContents);
      const allFiles = [...(deep.files || [])];
      const allPanopto = [...(deep.panoptoUrls || [])];
      const capturedLocalPaths = [];

      // Check if THIS page (or a nested iframe) is ACTUALLY an embedded Articulate Rise / HTML module
      // (NEVER walk a raw Elentra /events?id=... summary page or Elentra community file wrapper!)
      const isElentraEventSummary = /elentra\.schulich\.uwo\.ca\/events\?id=/i.test(finalUrl);
      const isCommunityWrapper = /elentra\.schulich\.uwo\.ca\/community\//i.test(finalUrl);
      const isGenuineRiseOrModule =
        /\/object\/|rise\.articulate|story\.html|scorm|owl\.uwo\.ca|brightspace|pressbooks|mediacommons/i.test(finalUrl) ||
        deep.textBlocks.some((b) => b.hasRiseSidebar) ||
        (!isElentraEventSummary && !isCommunityWrapper && !/elentra\.schulich\.uwo\.ca/i.test(finalUrl));

      if (isGenuineRiseOrModule && captureOptions?.destDir) {
        try {
          const walked = await walkRiseModuleAndCapture(
            win.webContents,
            path.join(captureOptions.destDir, 'Module Content'),
            captureOptions.sessionTitle || 'Schulich Module',
            { generateVisualPdf: true }
          );
          for (const f of walked.discoveredFiles) {
            if (!allFiles.some((x) => x.url === f.url)) allFiles.push(f);
          }
          for (const p of walked.discoveredPanopto) {
            if (!allPanopto.some((x) => x.url === p.url)) allPanopto.push(p);
          }
          // Guard against capturing Elentra Curriculum Search help boilerplate
          if (walked.textFilePath && walked.extractedChars >= 120) {
            const snippet = fs.readFileSync(walked.textFilePath, 'utf8').slice(0, 300);
            if (!/# Curriculum Search/i.test(snippet)) {
              capturedLocalPaths.push({
                path: walked.textFilePath,
                kind: 'module_text',
                chars: walked.extractedChars,
              });
            }
          }
          if (walked.pdfFilePath && allFiles.length === 0) {
            capturedLocalPaths.push({ path: walked.pdfFilePath, kind: 'module_pdf' });
          }
        } catch (err) {
          this.log(`Module walk warning (${finalUrl}): ${err.message}`);
        }
      }

      // Follow up to 6 REAL linked event resources (e.g. link-event.php, /object/.../index.html, community syllabus files)
      if (followModuleDepth > 0 && Array.isArray(deep.moduleLinks)) {
        for (const mod of deep.moduleLinks.slice(0, 6)) {
          if (!mod.url || visitedUrls.has(mod.url) || isElentraChromePage(mod.url)) continue;
          const sub = await this.inspectPageInHiddenWindow(
            mod.url,
            followModuleDepth - 1,
            captureOptions,
            visitedUrls
          );
          if (sub.ssoExpired) return sub;
          for (const f of sub.files) {
            if (!allFiles.some((x) => x.url === f.url)) allFiles.push(f);
          }
          for (const p of sub.panoptoUrls) {
            if (!allPanopto.some((x) => x.url === p.url)) allPanopto.push(p);
          }
          for (const cp of sub.capturedLocalPaths || []) {
            const existingIdx = capturedLocalPaths.findIndex((x) => x.kind === cp.kind);
            if (existingIdx === -1) {
              capturedLocalPaths.push(cp);
            } else if ((cp.chars || 0) > (capturedLocalPaths[existingIdx].chars || 0)) {
              capturedLocalPaths[existingIdx] = cp;
            }
          }
        }
      }

      return {
        ssoExpired: false,
        pageTitle: deep.textBlocks?.[0]?.title || '',
        files: allFiles,
        panoptoUrls: allPanopto,
        moduleLinks: deep.moduleLinks || [],
        capturedLocalPaths,
      };
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  }

  async downloadAuthenticatedFile(fileUrl, destDir, preferredName, refererUrl = '') {
    return downloadFileWithSchulichSession(SCHULICH_PARTITION, fileUrl, destDir, preferredName, refererUrl);
  }

  async fetchPanoptoCaptions(panoptoUrl, destDir, sessionTitle) {
    const fullViewerUrl = toPanoptoViewerUrl(panoptoUrl);
    const deliveryId = extractPanoptoDeliveryId(fullViewerUrl);
    const transcriptDir = path.join(destDir, 'Transcripts');

    // Path 1: Try GenerateSRT.ashx directly (fast path if video allows caption download)
    if (deliveryId) {
      try {
        const origin = extractPanoptoOrigin(fullViewerUrl);
        const srtUrl = `${origin}/Panopto/Pages/Transcription/GenerateSRT.ashx?id=${encodeURIComponent(deliveryId)}&language=0`;
        const ses = this.getSchulichSession();
        const res = await ses.fetch(srtUrl, { method: 'GET', redirect: 'follow' });
        if (res.ok) {
          const srtText = await res.text();
          if (srtText && srtText.includes('-->')) {
            const safeName = sanitizeFileName(`${sessionTitle}_panopto.srt`, `${deliveryId}.srt`);
            fs.mkdirSync(transcriptDir, { recursive: true });
            const fullPath = path.join(transcriptDir, safeName);
            markManagedFilePath(fullPath);
            fs.writeFileSync(fullPath, srtText, 'utf8');
            return { deliveryId, localPath: fullPath, srtText, panoptoUrl: fullViewerUrl };
          }
        }
      } catch {
        // Fallback to full Viewer.aspx DeliveryInfo API + Captions sidebar DOM scraper below
      }
    }

    // Path 2: Open FULL Panopto Viewer.aspx?id=... (never stripped Embed.aspx!) and scrape DeliveryInfo JSON + Captions DOM
    try {
      const domCap = await openAndScrapePanoptoCaptions(
        SCHULICH_PARTITION,
        fullViewerUrl,
        transcriptDir,
        sessionTitle
      );
      if (domCap?.localPath) {
        return {
          deliveryId: deliveryId || 'dom-captions',
          localPath: domCap.localPath,
          panoptoUrl: domCap.panoptoUrl || fullViewerUrl,
        };
      }
    } catch (err) {
      this.log(`Panopto DOM caption scrape warning (${sessionTitle}): ${err.message}`);
    }

    return null;
  }

  /**
   * Pulls selected Elentra learning events (slides, module files, DSSG/ISGL docs, and Panopto captions)
   * for a date range, saves them cleanly into Kevin's UWO OneDrive Schulich folder, and ingests them
   * immediately into Kevin-OS.
   */
  async pullWeekMaterials(
    { startDate, endDate, sessionUids = [], sessions = [], blockSubpath = 'First Year/Active Block' } = {},
    reportProgress = null
  ) {
    const emit = (payload) => {
      if (typeof reportProgress === 'function') {
        try {
          reportProgress(payload);
        } catch {
          // ignore
        }
      }
    };

    const sso = await this.checkSsoStatus();
    if (sso !== 'connected') {
      return {
        ok: false,
        ssoExpired: true,
        pulledFiles: [],
        pulledCaptions: [],
        missingRecordings: [],
        sessionResults: [],
        error: 'Western SSO session is not active yet. Click "Sign in Elentra SSO" once in the top bar to authenticate.',
      };
    }

    const [feedRes, sessRes] = await Promise.all([
      fetch(`${KEVIN_OS_URL}/api/school/fetch`),
      fetch(`${KEVIN_OS_URL}/api/school/sessions?semester=all`).catch(() => null),
    ]);
    const feedData = await feedRes.json();
    const allEvents = Array.isArray(feedData?.events) ? feedData.events : [];
    const sessJson = sessRes ? await sessRes.json().catch(() => ({})) : {};
    const dbSessions = Array.isArray(sessJson?.sessions) ? sessJson.sessions : [];

    const eventByUid = new Map();
    for (const ev of allEvents) {
      if (ev.uid) eventByUid.set(ev.uid, ev);
    }
    const sessionByUid = new Map();
    for (const s of dbSessions) {
      if (s.elentra_uid) sessionByUid.set(s.elentra_uid, s);
    }

    // Build unified queue from explicit sessions (Lectures & Files "Compile Week") OR date range
    let targets = [];
    if (Array.isArray(sessions) && sessions.length > 0) {
      targets = sessions.map((s) => {
        const matchedEv = s.elentra_uid ? eventByUid.get(s.elentra_uid) : null;
        return {
          id: s.id,
          title: s.title,
          uid: s.elentra_uid || null,
          storedElentraUrl: s.elentra_url || '',
          elentraUrl: s.elentra_url || matchedEv?.url || extractElentraEventUrl(matchedEv?.description || ''),
          description: matchedEv?.description || '',
          block_id: s.block_id || null,
          block_name: s.block_name || 'Active Block',
          week_number: s.week_number || null,
          semester_key: s.semester_key || 'winter-2027',
          category: s.category || matchedEv?.category || 'lecture',
        };
      });
    } else {
      const selectedEvents = allEvents.filter((ev) => {
        if (Array.isArray(sessionUids) && sessionUids.length > 0) {
          return sessionUids.includes(ev.uid);
        }
        const dStr = String(ev.dateObj || '').slice(0, 10);
        if (startDate && dStr < startDate) return false;
        if (endDate && dStr > endDate) return false;
        return true;
      });
      targets = selectedEvents.map((ev) => {
        const matchedSess = sessionByUid.get(ev.uid) || null;
        return {
          id: matchedSess?.id || null,
          title: matchedSess?.title || ev.summary,
          uid: ev.uid,
          elentraUrl: matchedSess?.elentra_url || ev.url || extractElentraEventUrl(ev.description || ''),
          description: ev.description || '',
          block_id: matchedSess?.block_id || null,
          block_name: matchedSess?.block_name || 'Active Block',
          week_number: matchedSess?.week_number || null,
          semester_key: matchedSess?.semester_key || 'winter-2027',
          category: matchedSess?.category || ev.category || 'lecture',
        };
      });
    }

    const pulledFiles = [];
    const pulledCaptions = [];
    const missingRecordings = [];
    const sessionResults = [];

    for (let idx = 0; idx < targets.length; idx += 1) {
      const t = targets[idx];
      const termDir =
        t.semester_key === 'fall-2026'
          ? 'Foundations of Medicine'
          : 'Principles of Medicine';
      const blkDir = (t.block_name || 'Active Block').replace(/[<>:"/\\|?*]+/g, '').trim();
      const wkDir = t.week_number ? `Week ${t.week_number}` : '';
      const eventRoot = t.week_number
        ? path.join(ONEDRIVE_SCHULICH_ROOT, 'First Year', termDir, blkDir, wkDir)
        : path.join(ONEDRIVE_SCHULICH_ROOT, blockSubpath);

      const eventUrl = t.elentraUrl || '';
      const directPanopto = (t.description || '').match(/https?:\/\/[^\s<>"']*panopto\.com[^\s<>"')]+/i)?.[0] || '';

      const foundFiles = [];
      const foundPanopto = directPanopto ? [{ url: toPanoptoViewerUrl(directPanopto), label: t.title }] : [];
      const capturedModuleFiles = [];
      const downloadedForSession = [];
      let captionsForSession = 0;

      emit({
        index: idx + 1,
        total: targets.length,
        sessionId: t.id || undefined,
        sessionTitle: t.title,
        stage: 'opening',
        detail: eventUrl
          ? `Opening Elentra event, nested iframes & linked modules...`
          : 'No Elentra URL linked to this item',
      });

      if (!eventUrl && foundPanopto.length === 0) {
        sessionResults.push({
          sessionId: t.id || undefined,
          sessionTitle: t.title,
          elentraUrl: '',
          filesFound: 0,
          filesDownloaded: [],
          captionsDownloaded: 0,
          panoptoUrls: [],
          status: 'no_url',
          note: 'Sync Full Elentra Calendar once so every card gets its Elentra URL.',
        });
        continue;
      }

      if (eventUrl) {
        try {
          const inspected = await this.inspectPageInHiddenWindow(eventUrl, 1, {
            destDir: eventRoot,
            sessionTitle: t.title,
          });
          if (inspected.ssoExpired) {
            this.ssoStatus = 'expired';
            this.onStatusChange('expired');
            return {
              ok: false,
              ssoExpired: true,
              pulledFiles,
              pulledCaptions,
              missingRecordings,
              sessionResults,
              error: 'Western SSO expired mid-compile. Sign in once and retry.',
            };
          }
          foundFiles.push(...inspected.files);
          for (const p of inspected.panoptoUrls) {
            if (!foundPanopto.some((x) => x.url === p.url)) foundPanopto.push(p);
          }
          if (Array.isArray(inspected.capturedLocalPaths)) {
            capturedModuleFiles.push(...inspected.capturedLocalPaths);
          }
        } catch (err) {
          this.log(`Could not inspect ${t.title}: ${err.message}`);
          sessionResults.push({
            sessionId: t.id || undefined,
            sessionTitle: t.title,
            elentraUrl: eventUrl,
            filesFound: 0,
            filesDownloaded: [],
            captionsDownloaded: 0,
            panoptoUrls: [],
            status: 'error',
            note: err.message,
          });
          emit({
            index: idx + 1,
            total: targets.length,
            sessionId: t.id || undefined,
            sessionTitle: t.title,
            stage: 'error',
            detail: err.message,
          });
          continue;
        }
      }

      // Persist resolved Elentra URL (if card didn't have one yet) + any discovered Panopto Viewer URL onto the card!
      if (t.id && (foundPanopto[0]?.url || (eventUrl && !t.storedElentraUrl))) {
        await fetch(`${KEVIN_OS_URL}/api/school/sessions`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: t.id,
            ...(!t.storedElentraUrl && eventUrl ? { elentra_url: eventUrl } : {}),
            ...(foundPanopto[0]?.url ? { panopto_url: foundPanopto[0].url } : {}),
          }),
        }).catch(() => {});
      }

      // Download discovered documents into OneDrive Schulich Block/Week subfolder & ingest onto card!
      if (foundFiles.length > 0) {
        emit({
          index: idx + 1,
          total: targets.length,
          sessionId: t.id || undefined,
          sessionTitle: t.title,
          stage: 'downloading',
          detail: `Found ${foundFiles.length} resource link(s) — downloading & extracting slides...`,
        });
      }

      for (const f of foundFiles) {
        try {
          const cleanLabel = String(f.label || '').trim();
          const isGeneric = /^(download|file|attachment|module attachment|embedded pdf|pdf|slides?)$/i.test(cleanLabel);
          const preferred = !isGeneric && cleanLabel.length >= 3 ? cleanLabel : t.title;
          const preCls = classifyModuleAttachment(preferred, f.lessonLabel || '', t.category || 'lecture');
          const sub = preCls.subfolder || mapCategorySubfolder(t.title, cleanLabel);
          const destDir = path.join(eventRoot, sub);
          const dl = await this.downloadAuthenticatedFile(f.url, destDir, preferred, f.refererUrl || '');
          const finalCls = classifyModuleAttachment(dl.fileName, f.lessonLabel || '', t.category || 'lecture');
          const ing = await ingestLocalStudyFile(dl.localPath, {
            sessionId: t.id || null,
            blockId: t.block_id || null,
            sessionTitle: t.title,
            fileType: finalCls.fileType,
            category: finalCls.category,
            pdfRendererFn: this.pdfRendererFn,
            panoptoUrl: foundPanopto[0]?.url || undefined,
            runVisionOcrOnDiagrams: false,
          }).catch((e) => {
            this.log(`Ingest warn (${dl.fileName}): ${e.message}`);
            return null;
          });

          const fileEntry = {
            fileName: ing?.cleanFileName || dl.fileName,
            localPath: dl.localPath,
            category: sub,
            sessionTitle: t.title,
            sessionId: t.id || undefined,
            materialId: ing?.materialId,
            slideCount: ing?.slideCount || 0,
          };
          pulledFiles.push(fileEntry);
          downloadedForSession.push({
            fileName: fileEntry.fileName,
            localPath: dl.localPath,
            slideCount: fileEntry.slideCount,
          });
        } catch (err) {
          this.log(`Skip link (${f.label}): ${err.message}`);
        }
      }

      // Ingest captured web-only module text & visual PDF snapshot (especially when no downloadable slides existed!)
      for (const capItem of capturedModuleFiles) {
        // Always keep module text; attach visual PDF snapshot only if no real slide/doc file was downloaded
        if (capItem.kind === 'module_pdf' && downloadedForSession.some((x) => /\.(pdf|pptx?|docx?)$/i.test(x.fileName))) {
          continue;
        }
        try {
          const ing = await ingestLocalStudyFile(capItem.path, {
            sessionId: t.id || null,
            blockId: t.block_id || null,
            sessionTitle: t.title,
            fileType: capItem.kind === 'module_text' ? 'module_txt' : 'slides_pdf',
            category: t.category || 'module',
            pdfRendererFn: capItem.kind === 'module_pdf' ? this.pdfRendererFn : null,
            panoptoUrl: foundPanopto[0]?.url || undefined,
            runVisionOcrOnDiagrams: false,
          }).catch(() => null);
          const fName = ing?.cleanFileName || path.basename(capItem.path);
          pulledFiles.push({
            fileName: fName,
            localPath: capItem.path,
            category: 'Module Content',
            sessionTitle: t.title,
            sessionId: t.id || undefined,
            materialId: ing?.materialId,
            slideCount: ing?.slideCount || 0,
          });
          downloadedForSession.push({
            fileName: fName,
            localPath: capItem.path,
            slideCount: ing?.slideCount || 0,
          });
        } catch {
          // non-fatal
        }
      }

      // Fetch Panopto captions if recording link exists
      if (foundPanopto.length > 0) {
        emit({
          index: idx + 1,
          total: targets.length,
          sessionId: t.id || undefined,
          sessionTitle: t.title,
          stage: 'captions',
          detail: `Pulling Panopto transcript (${foundPanopto.length} video link)...`,
        });
        let gotCaptions = false;
        for (const p of foundPanopto) {
          try {
            const cap = await this.fetchPanoptoCaptions(p.url, eventRoot, t.title);
            if (cap) {
              gotCaptions = true;
              captionsForSession += 1;
              const ingested = await ingestLocalStudyFile(cap.localPath, {
                sessionId: t.id || null,
                blockId: t.block_id || null,
                sessionTitle: t.title,
                fileType: 'transcript_srt',
                panoptoUrl: cap.panoptoUrl,
                panoptoDeliveryId: cap.deliveryId,
              }).catch(() => null);
              pulledCaptions.push({
                sessionTitle: t.title,
                sessionId: t.id || undefined,
                deliveryId: cap.deliveryId,
                localPath: cap.localPath,
                segmentCount: ingested?.indexedChunks || 0,
              });
            }
          } catch (err) {
            this.log(`Caption fetch warn (${t.title}): ${err.message}`);
          }
        }
        if (!gotCaptions) missingRecordings.push(t.title);
      } else if (t.category === 'class' || t.category === 'module' || t.category === 'lecture') {
        missingRecordings.push(t.title);
      }

      const hasAny = downloadedForSession.length > 0 || captionsForSession > 0;
      sessionResults.push({
        sessionId: t.id || undefined,
        sessionTitle: t.title,
        elentraUrl: eventUrl,
        filesFound: foundFiles.length,
        filesDownloaded: downloadedForSession,
        captionsDownloaded: captionsForSession,
        panoptoUrls: foundPanopto.map((p) => p.url),
        status: hasAny ? 'downloaded' : 'no_files_posted',
        note: hasAny
          ? `${downloadedForSession.length} file(s)${captionsForSession > 0 ? ` + ${captionsForSession} caption(s)` : ''} attached`
          : 'No downloadable PDF/PPTX/DOCX posted on Elentra event page yet',
      });

      emit({
        index: idx + 1,
        total: targets.length,
        sessionId: t.id || undefined,
        sessionTitle: t.title,
        stage: hasAny ? 'done' : 'empty',
        detail: hasAny
          ? `Downloaded ${downloadedForSession.length} file(s)${captionsForSession > 0 ? ` + ${captionsForSession} transcript` : ''}`
          : 'No files posted on Elentra yet',
      });
    }

    return {
      ok: true,
      pulledFiles,
      pulledCaptions,
      missingRecordings,
      sessionResults,
    };
  }
}
