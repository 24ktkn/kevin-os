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

export const SCHULICH_PARTITION = 'persist:schulich';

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
    return session.fromPartition(SCHULICH_PARTITION);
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
          this.log('Western SSO authenticated on Elentra! Persisting session...');
          // Briefly warm Panopto SSO on the same partition? Wait for user or let dashboard settle.
          setTimeout(() => {
            if (!win.isDestroyed()) win.close();
            finish('connected');
          }, 1500);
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
   * Loads an Elentra event or linked module page in a hidden persistent-session window
   * and returns all downloadable document URLs (.pdf, .pptx, .docx, file-event.php)
   * plus any embedded/linked Panopto recording URLs.
   */
  async inspectPageInHiddenWindow(targetUrl, followModuleDepth = 1) {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      webPreferences: {
        partition: SCHULICH_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    try {
      await win.loadURL(targetUrl);
      // Allow client-side widgets/module cards to render
      await new Promise((r) => setTimeout(r, 1400));

      const finalUrl = win.webContents.getURL();
      if (/login\.microsoftonline|idp\.uwo|shibboleth/i.test(finalUrl)) {
        return { ssoExpired: true, files: [], panoptoUrls: [], moduleLinks: [] };
      }

      const extracted = await win.webContents.executeJavaScript(`
        (async () => {
          // Click/expand any Elentra Event Resources / Files / Links tabs so lazy panels mount
          const tabBtns = Array.from(document.querySelectorAll('a, button, li[role="tab"], .nav-tabs a, .accordion-toggle'));
          for (const el of tabBtns) {
            const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
            if (/^(event resources|resources|files|links|learning resources|podcasts|recordings)$/.test(txt)) {
              try { el.click(); } catch {}
            }
          }
          await new Promise((r) => setTimeout(r, 500));

          const files = [];
          const panoptoUrls = [];
          const moduleLinks = [];
          const seen = new Set();

          const addUrl = (arr, item) => {
            if (!item.url || seen.has(item.url)) return;
            seen.add(item.url);
            arr.push(item);
          };

          for (const a of Array.from(document.querySelectorAll('a[href]'))) {
            const href = a.href || '';
            const text = (a.innerText || a.textContent || a.getAttribute('title') || '').trim();
            const combined = (href + ' ' + text).toLowerCase();
            if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href.startsWith('#')) continue;

            if (/panopto\\.com/i.test(href) && /(viewer|embed|sessions|pages|podcast)/i.test(href)) {
              addUrl(panoptoUrls, { url: href, label: text || 'Panopto Recording' });
            } else if (
              /file-event\\.php|download|attachment|\\.pdf(\\?|#|$)|\\.pptx?(\\?|#|$)|\\.docx?(\\?|#|$)|\\.xlsx?(\\?|#|$)|action=download|getfile/i.test(href)
            ) {
              addUrl(files, { url: href, label: text || 'Attachment' });
            } else if (
              (/click here to begin|begin the module|launch module|open module|view module|module/i.test(text) ||
                (/elentra\\.schulich\\.uwo\\.ca|owl\\.uwo\\.ca|brightspace|rise\\.articulate|schulich/i.test(href) &&
                  /(module|learning|course|resource|curriculum|isgl|dssg|unit|lesson)/i.test(combined))) &&
              href !== window.location.href &&
              !/logout|profile|calendar|dashboard|notifications/i.test(href)
            ) {
              addUrl(moduleLinks, { url: href, label: text || 'Module' });
            }
          }

          for (const iframe of Array.from(document.querySelectorAll('iframe[src]'))) {
            const src = iframe.src || '';
            if (/panopto\\.com/i.test(src)) {
              addUrl(panoptoUrls, { url: src, label: iframe.title || 'Embedded Panopto' });
            } else if (/elentra|module|rise|articulate|storyline|owl\\.uwo/i.test(src)) {
              addUrl(moduleLinks, { url: src, label: iframe.title || 'Embedded Module' });
            }
          }

          return { pageTitle: document.title || '', files, panoptoUrls, moduleLinks };
        })();
      `);

      const allFiles = [...(extracted.files || [])];
      const allPanopto = [...(extracted.panoptoUrls || [])];

      // Follow up to 4 linked module pages inside an Elentra learning event page
      if (followModuleDepth > 0 && Array.isArray(extracted.moduleLinks)) {
        for (const mod of extracted.moduleLinks.slice(0, 4)) {
          const sub = await this.inspectPageInHiddenWindow(mod.url, followModuleDepth - 1);
          if (sub.ssoExpired) return sub;
          for (const f of sub.files) {
            if (!allFiles.some((x) => x.url === f.url)) allFiles.push(f);
          }
          for (const p of sub.panoptoUrls) {
            if (!allPanopto.some((x) => x.url === p.url)) allPanopto.push(p);
          }
        }
      }

      return {
        ssoExpired: false,
        pageTitle: extracted.pageTitle || '',
        files: allFiles,
        panoptoUrls: allPanopto,
        moduleLinks: extracted.moduleLinks || [],
      };
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  }

  async downloadAuthenticatedFile(fileUrl, destDir, preferredName) {
    const ses = this.getSchulichSession();
    const res = await ses.fetch(fileUrl, { method: 'GET', redirect: 'follow' });
    if (!res.ok) throw new Error(`Download HTTP ${res.status}`);

    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) {
      throw new Error('Link returned HTML login or redirect page rather than document binary');
    }

    // Resolve filename from Content-Disposition or preferredName
    const cd = String(res.headers.get('content-disposition') || '');
    const cdMatch = cd.match(/filename\*?=(?:UTF-8'')?["']?([^"';\r\n]+)/i);
    let rawName = cdMatch ? decodeURIComponent(cdMatch[1]) : preferredName || path.basename(new URL(fileUrl).pathname);

    // Rename cryptic file-event.php downloads using preferred session/link name
    if (/^file-event\.php/i.test(rawName) && preferredName) {
      rawName = preferredName;
    }

    let ext = path.extname(rawName).toLowerCase();
    if (!ext) {
      if (contentType.includes('pdf')) ext = '.pdf';
      else if (contentType.includes('presentationml') || contentType.includes('powerpoint')) ext = '.pptx';
      else if (contentType.includes('wordprocessingml') || contentType.includes('msword')) ext = '.docx';
      else ext = '.pdf';
      rawName = `${rawName}${ext}`;
    }

    const safeName = sanitizeFileName(rawName);
    fs.mkdirSync(destDir, { recursive: true });
    const fullPath = path.join(destDir, safeName);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(fullPath, buf);
    return { fileName: safeName, localPath: fullPath };
  }

  async fetchPanoptoCaptions(panoptoUrl, destDir, sessionTitle) {
    const deliveryId = extractPanoptoDeliveryId(panoptoUrl);
    if (!deliveryId) return null;
    const origin = extractPanoptoOrigin(panoptoUrl);
    const srtUrl = `${origin}/Panopto/Pages/Transcription/GenerateSRT.ashx?id=${encodeURIComponent(deliveryId)}&language=0`;

    const ses = this.getSchulichSession();
    const res = await ses.fetch(srtUrl, { method: 'GET', redirect: 'follow' });
    if (!res.ok) return null;
    const srtText = await res.text();
    if (!srtText || !srtText.includes('-->')) return null;

    const safeName = sanitizeFileName(`${sessionTitle}_panopto.srt`, `${deliveryId}.srt`);
    const transcriptDir = path.join(destDir, 'Transcripts');
    fs.mkdirSync(transcriptDir, { recursive: true });
    const fullPath = path.join(transcriptDir, safeName);
    fs.writeFileSync(fullPath, srtText, 'utf8');

    return {
      deliveryId,
      localPath: fullPath,
      srtText,
      panoptoUrl,
    };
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
      const foundPanopto = directPanopto ? [{ url: directPanopto, label: t.title }] : [];
      const downloadedForSession = [];
      let captionsForSession = 0;

      emit({
        index: idx + 1,
        total: targets.length,
        sessionId: t.id || undefined,
        sessionTitle: t.title,
        stage: 'opening',
        detail: eventUrl
          ? `Opening Elentra event & linked modules...`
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
          const inspected = await this.inspectPageInHiddenWindow(eventUrl, 2);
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

      // Save newly discovered Panopto URL back onto the session card in Kevin-OS
      if (t.id && foundPanopto[0]?.url) {
        await fetch(`${KEVIN_OS_URL}/api/school/sessions`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id: t.id,
            elentra_url: eventUrl,
            panopto_url: foundPanopto[0].url,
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
          const sub = mapCategorySubfolder(t.title, f.label);
          const destDir = path.join(eventRoot, sub);
          const preferred = f.label && !/^download|file|attachment/i.test(f.label)
            ? `${t.title} - ${f.label}`
            : t.title;
          const dl = await this.downloadAuthenticatedFile(f.url, destDir, preferred);
          const ing = await ingestLocalStudyFile(dl.localPath, {
            sessionId: t.id || null,
            blockId: t.block_id || null,
            sessionTitle: t.title,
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
