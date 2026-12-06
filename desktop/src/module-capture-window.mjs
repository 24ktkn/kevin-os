import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseWindow, WebContentsView, ipcMain, session } from 'electron';
import { ELENTRA_BASE_URL, KEVIN_OS_URL, ONEDRIVE_SCHULICH_ROOT } from './config.mjs';
import { ingestLocalStudyFile } from './doc-processor.mjs';
import { markManagedFilePath } from './folder-watcher.mjs';
import {
  classifyModuleAttachment,
  downloadFileWithSchulichSession,
  extractDeepPageResources,
  extractPanoptoDeliveryId,
  generateVisualModulePdf,
  openAndScrapePanoptoCaptions,
  sanitizeFileName,
  scrapePanoptoCaptionsFromWebContents,
  toPanoptoViewerUrl,
  triggerEmbeddedAttachmentClicks,
  walkRiseModuleAndCapture,
} from './module-extractors.mjs';
import {
  configureSchulichSession,
  flushSchulichSessionCookies,
  SCHULICH_PARTITION,
} from './elentra-panopto-puller.mjs';

const TOOLBAR_HEIGHT = 60;

/**
 * Interactive Module Capture Window:
 * Opens any Elentra event / Rise 360 HTML module / Panopto recording inside a visible,
 * persistent-SSO Chromium window with a permanently pinned Kevin-OS Capture Bar on top:
 *  - Auto-routes ANY clicked file download (.pdf/.pptx/.docx) straight into OneDrive Block/Week + Kevin-OS card
 *  - 1-Click "Download Slides & Capture Module" (walks Rise lessons, downloads REAL embedded PDFs/PPTXs/DOCXs,
 *    extracts module text, and ONLY takes a printToPDF visual snapshot if the module truly has NO downloadable files!)
 *  - 1-Click "Grab Panopto Captions" (finds embedded Embed.aspx iframes, converts them to FULL Viewer.aspx?id=...,
 *    and pulls timestamped captions via DeliveryInfo API + Captions sidebar DOM without needing an external browser!)
 */
export class InteractiveModuleCaptureManager {
  constructor(pdfRendererFn = null, onCaptureEvent = null) {
    this.pdfRendererFn = pdfRendererFn;
    this.onCaptureEvent = onCaptureEvent || (() => {});
    this.activeWindow = null;
    this.toolbarView = null;
    this.contentView = null;
    this.activeContext = null;
    this.discoveredPanoptoUrls = [];
    this.sessionDownloadCount = 0;
    this.autoJumpedForSessionId = null;
    this.downloadHooked = false;
    this.ipcRegistered = false;
  }

  /**
   * Resolves a direct `https://elentra.schulich.uwo.ca/events?id=...` URL from the live Elentra iCal feed
   * whenever a card's `elentra_url` wasn't passed in `ctx`, so Capture Window NEVER falls back to /dashboard!
   */
  async resolveDirectElentraUrl(ctx) {
    if (ctx?.elentraUrl && /^https?:\/\//i.test(ctx.elentraUrl)) {
      return ctx.elentraUrl;
    }
    try {
      const res = await fetch(`${KEVIN_OS_URL}/api/school/fetch`);
      const data = await res.json();
      const events = Array.isArray(data?.events) ? data.events : [];
      const normTitle = String(ctx?.sessionTitle || '').trim().toLowerCase();
      const matched =
        (ctx?.elentraUid ? events.find((e) => e.uid === ctx.elentraUid && e.url) : null) ||
        events.find((e) => String(e.summary || '').trim().toLowerCase() === normTitle && e.url) ||
        events.find((e) => String(e.summary || '').toLowerCase().includes(normTitle.slice(0, 32)) && e.url);

      if (matched?.url) {
        if (ctx?.sessionId) {
          void fetch(`${KEVIN_OS_URL}/api/school/sessions`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: ctx.sessionId, elentra_url: matched.url }),
          }).catch(() => {});
        }
        return matched.url;
      }
    } catch {
      // non-fatal
    }
    return ctx?.panoptoUrl || `${ELENTRA_BASE_URL}/dashboard`;
  }

  /**
   * When landing on an Elentra event page (`/events?id=...`), automatically jumps straight into the
   * embedded Rise 360 / Schulich module link (`Click HERE to Begin`, `/object/...`, `link-event.php`)
   * so Kevin doesn't have to hunt or click through intermediate pages! (Back `←` still returns to the event.)
   */
  async maybeAutoJumpIntoModule(wc) {
    const ctx = this.activeContext;
    if (!ctx || !wc || wc.isDestroyed()) return;
    if (this.autoJumpedForSessionId === ctx.sessionId) return;

    const currentUrl = String(wc.getURL() || '');
    if (!/elentra\.schulich\.uwo\.ca\/events\?id=\d+/i.test(currentUrl)) return;

    try {
      await new Promise((r) => setTimeout(r, 700));
      if (wc.isDestroyed() || this.activeContext?.sessionId !== ctx.sessionId) return;
      const deep = await extractDeepPageResources(wc);
      const links = Array.isArray(deep?.moduleLinks) ? deep.moduleLinks : [];
      if (links.length === 0) return;

      // Pick the primary module launch link (Rise /object/, "Click HERE to Begin", or link-event.php on module sessions)
      const primary =
        links.find((l) => /\/object\/|rise\.articulate|click here to begin|begin (the )?module|launch module|open module/i.test(`${l.url} ${l.label}`)) ||
        (ctx.category === 'module' ? links.find((l) => /link-event\.php|link-course\.php/i.test(l.url)) : null);

      if (!primary?.url) return;

      this.autoJumpedForSessionId = ctx.sessionId;
      this.sendToolbarStatus(`🚀 Auto-opening module: ${primary.label || 'Module'}... (click ← anytime for Event page)`, 'info');
      void wc.loadURL(primary.url);
    } catch {
      // non-fatal
    }
  }

  getDestDir(ctx) {
    const termDir =
      ctx?.semesterKey === 'fall-2026' ? 'Foundations of Medicine' : 'Principles of Medicine';
    const blkDir = sanitizeFileName(ctx?.blockName || 'Active Block', 'Active Block');
    const wkDir = ctx?.weekNumber ? `Week ${ctx.weekNumber}` : 'General';
    return path.join(ONEDRIVE_SCHULICH_ROOT, 'First Year', termDir, blkDir, wkDir);
  }

  sendToolbarStatus(message, tone = 'info') {
    if (this.toolbarView && !this.toolbarView.webContents.isDestroyed()) {
      const js = `window.__setCaptureStatus && window.__setCaptureStatus(${JSON.stringify(message)}, ${JSON.stringify(tone)});`;
      void this.toolbarView.webContents.executeJavaScript(js).catch(() => {});
    }
  }

  sendToolbarUrl(url) {
    if (this.toolbarView && !this.toolbarView.webContents.isDestroyed()) {
      const js = `window.__setCaptureUrl && window.__setCaptureUrl(${JSON.stringify(url || '')});`;
      void this.toolbarView.webContents.executeJavaScript(js).catch(() => {});
    }
  }

  rememberPanoptoUrls(items = []) {
    for (const item of items) {
      const raw = typeof item === 'string' ? item : item?.url;
      const viewerUrl = toPanoptoViewerUrl(raw);
      if (!viewerUrl || !/panopto\.com/i.test(viewerUrl)) continue;
      if (!this.discoveredPanoptoUrls.includes(viewerUrl)) {
        this.discoveredPanoptoUrls.push(viewerUrl);
      }
    }
  }

  ensureDownloadInterceptor() {
    if (this.downloadHooked) return;
    this.downloadHooked = true;

    const ses = session.fromPartition(SCHULICH_PARTITION);
    ses.on('will-download', (_event, item) => {
      if (!this.activeContext || !this.activeWindow || this.activeWindow.isDestroyed()) return;
      const ctx = { ...this.activeContext };
      const destDir = path.join(this.getDestDir(ctx), 'Downloads');
      fs.mkdirSync(destDir, { recursive: true });

      const rawName = item.getFilename() || `${ctx.sessionTitle}.pdf`;
      const safeName = sanitizeFileName(
        /^file-event\.php/i.test(rawName) ? `${ctx.sessionTitle}.pdf` : rawName,
        'download.pdf'
      );
      const savePath = path.join(destDir, safeName);
      markManagedFilePath(savePath);
      item.setSavePath(savePath);
      this.sendToolbarStatus(`Downloading "${safeName}" → Drive & Kevin-OS card...`, 'info');

      item.once('done', async (_ev, state) => {
        if (state !== 'completed') {
          this.sendToolbarStatus(`Download ${state}: ${safeName}`, 'error');
          return;
        }
        this.sessionDownloadCount += 1;
        try {
          const cls = classifyModuleAttachment(safeName, '', ctx.category || 'lecture');
          const ing = await ingestLocalStudyFile(savePath, {
            sessionId: ctx.sessionId,
            blockId: ctx.blockId || null,
            sessionTitle: ctx.sessionTitle,
            fileType: cls.fileType,
            category: cls.category,
            pdfRendererFn: this.pdfRendererFn,
            panoptoUrl: this.discoveredPanoptoUrls[0] || ctx.panoptoUrl || undefined,
            runVisionOcrOnDiagrams: false,
          });
          const msg = `Attached "${ing?.cleanFileName || safeName}"${ing?.slideCount ? ` (${ing.slideCount} slides)` : ''} to card!`;
          this.sendToolbarStatus(`✅ ${msg}`, 'success');
          this.onCaptureEvent({
            sessionId: ctx.sessionId,
            kind: 'download',
            fileName: ing?.cleanFileName || safeName,
            detail: msg,
          });
        } catch (err) {
          this.sendToolbarStatus(`Saved to Drive, ingest warning: ${err.message}`, 'error');
        }
      });
    });
  }

  ensureIpc() {
    if (this.ipcRegistered) return;
    this.ipcRegistered = true;

    ipcMain.handle('capture-bar:nav', (_e, action) => {
      const wc = this.contentView?.webContents;
      if (!wc || wc.isDestroyed()) return { ok: false };
      if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
      else if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
      else if (action === 'reload') wc.reload();
      return { ok: true };
    });

    ipcMain.handle('capture-bar:snap-module', async () => {
      const wc = this.contentView?.webContents;
      const ctx = this.activeContext;
      if (!wc || wc.isDestroyed() || !ctx) return { ok: false, error: 'No active capture session' };

      try {
        this.sendToolbarStatus('Scanning lessons & expanding accordions for embedded slides & text...', 'info');
        const baseDir = this.getDestDir(ctx);
        const moduleDir = path.join(baseDir, 'Module Content');
        const downloadsDir = path.join(baseDir, 'Downloads');

        // 1. Walk Rise 360 lessons & discover ALL embedded file links, Panopto iframes & structured text
        //    (Do NOT print visual PDF yet — only do that if ZERO real files exist!)
        const result = await walkRiseModuleAndCapture(wc, moduleDir, ctx.sessionTitle, {
          generateVisualPdf: false,
        });

        // Cache any Panopto URLs discovered across lessons (normalized to FULL Viewer.aspx?id=...)
        if (result.discoveredPanopto?.length > 0) {
          this.rememberPanoptoUrls(result.discoveredPanopto);
          if (ctx.sessionId) {
            await fetch(`${KEVIN_OS_URL}/api/school/sessions`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                id: ctx.sessionId,
                panopto_url: this.discoveredPanoptoUrls[0],
              }),
            }).catch(() => {});
          }
        }

        // 2. Actually DOWNLOAD every real embedded PDF/PPTX/DOCX/XLSX/SRT/VTT file found across ALL lessons!
        const downloadedItems = [];
        const failedCount = { count: 0 };
        const discoveredFiles = result.discoveredFiles || [];
        if (discoveredFiles.length > 0) {
          this.sendToolbarStatus(
            `Found ${discoveredFiles.length} embedded file(s) across ${result.lessonsWalked} lesson(s) — downloading & classifying...`,
            'info'
          );
          for (const f of discoveredFiles) {
            try {
              const cleanLabel = String(f.label || '').trim();
              const isGenericLabel = /^(download|file|attachment|module attachment|embedded pdf|pdf|slides?)$/i.test(cleanLabel);
              const preferredName = !isGenericLabel && cleanLabel.length >= 3
                ? cleanLabel
                : ctx.sessionTitle;

              // Pre-classify by Rise tab (e.g., "Slides" vs "Case Reports") to pick the cleanest OneDrive subfolder
              const preCls = classifyModuleAttachment(preferredName, f.lessonLabel || '', ctx.category || 'lecture');
              const targetDir = path.join(baseDir, preCls.subfolder || 'Downloads');

              const dl = await downloadFileWithSchulichSession(
                SCHULICH_PARTITION,
                f.url,
                targetDir,
                preferredName,
                f.refererUrl || ''
              );
              const finalCls = classifyModuleAttachment(dl.fileName, f.lessonLabel || '', ctx.category || 'lecture');
              const ing = await ingestLocalStudyFile(dl.localPath, {
                sessionId: ctx.sessionId,
                blockId: ctx.blockId || null,
                sessionTitle: ctx.sessionTitle,
                fileType: finalCls.fileType,
                category: finalCls.category,
                pdfRendererFn: this.pdfRendererFn,
                panoptoUrl: this.discoveredPanoptoUrls[0] || ctx.panoptoUrl || undefined,
                runVisionOcrOnDiagrams: false,
              });
              downloadedItems.push({
                name: ing?.cleanFileName || dl.fileName,
                fileType: finalCls.fileType,
                lessonLabel: f.lessonLabel || '',
              });
            } catch (dlErr) {
              failedCount.count += 1;
              console.warn(`[CaptureWindow] Skipped link (${f.label || f.url}):`, dlErr?.message || dlErr);
            }
          }
        }

        // 3. Fallback for JS-button / blob: attachment downloads: click Rise attachment buttons & watch will-download
        let clickTriggeredDownloads = 0;
        if (downloadedItems.length === 0) {
          const beforeCount = this.sessionDownloadCount;
          const clicked = await triggerEmbeddedAttachmentClicks(wc);
          if (clicked > 0) {
            this.sendToolbarStatus(`Triggered ${clicked} embedded attachment button(s) — waiting for download...`, 'info');
            await new Promise((r) => setTimeout(r, 2800));
            clickTriggeredDownloads = Math.max(0, this.sessionDownloadCount - beforeCount);
          }
        }

        const totalRealFiles = downloadedItems.length + clickTriggeredDownloads;
        let attachedCount = totalRealFiles;

        // 4. Always attach extracted module web text explicitly as `module_txt` (NEVER transcript_txt!)
        if (result.textFilePath && result.extractedChars >= 120) {
          await ingestLocalStudyFile(result.textFilePath, {
            sessionId: ctx.sessionId,
            blockId: ctx.blockId || null,
            sessionTitle: ctx.sessionTitle,
            fileType: 'module_txt',
            category: ctx.category || 'module',
            runVisionOcrOnDiagrams: false,
          });
          attachedCount += 1;
        }

        // 5. Smart Visual Snapshot rule: ONLY take printToPDF() when ZERO real files were downloadable (web-only module!)
        let visualPdfPath = null;
        if (totalRealFiles === 0) {
          this.sendToolbarStatus('Web-only module (no downloadable slides) — saving Visual PDF snapshot...', 'info');
          visualPdfPath = await generateVisualModulePdf(wc, moduleDir, ctx.sessionTitle);
          if (visualPdfPath) {
            await ingestLocalStudyFile(visualPdfPath, {
              sessionId: ctx.sessionId,
              blockId: ctx.blockId || null,
              sessionTitle: ctx.sessionTitle,
              fileType: 'slides_pdf',
              category: ctx.category || 'module',
              pdfRendererFn: this.pdfRendererFn,
              runVisionOcrOnDiagrams: false,
            });
            attachedCount += 1;
          }
        }

        const panoptoHint = this.discoveredPanoptoUrls.length > 0
          ? ` · 🎥 ${this.discoveredPanoptoUrls.length} Panopto video(s) ready`
          : '';

        let msg = '';
        if (totalRealFiles > 0) {
          const slidesCount = downloadedItems.filter((x) => x.fileType === 'slides_pdf' || x.fileType === 'pptx').length;
          const notesCount = downloadedItems.filter((x) => x.fileType === 'handout' || x.fileType === 'docx').length;
          const readingsCount = downloadedItems.filter((x) => x.fileType === 'reading').length;
          const breakdown = [
            slidesCount > 0 ? `${slidesCount} slide deck${slidesCount > 1 ? 's' : ''}` : '',
            notesCount > 0 ? `${notesCount} notes/doc${notesCount > 1 ? 's' : ''}` : '',
            readingsCount > 0 ? `${readingsCount} reading${readingsCount > 1 ? 's' : ''}` : '',
          ]
            .filter(Boolean)
            .join(', ');
          msg = `Attached ${totalRealFiles} file(s)${breakdown ? ` (${breakdown})` : ''}${result.textFilePath ? ` + module text (${result.lessonsWalked} lessons)` : ''}!${panoptoHint}`;
        } else {
          msg = `Web-only module: captured ${result.lessonsWalked} lesson(s) (${result.extractedChars.toLocaleString()} chars)${visualPdfPath ? ' + Visual PDF' : ''} → attached to card!${panoptoHint}`;
        }

        this.sendToolbarStatus(`✅ ${msg}`, 'success');
        this.onCaptureEvent({
          sessionId: ctx.sessionId,
          kind: totalRealFiles > 0 ? 'download' : 'module_snapshot',
          fileName: downloadedItems[0]?.name || path.basename(visualPdfPath || result.textFilePath || 'Module Content'),
          detail: msg,
        });
        return {
          ok: true,
          attachedCount,
          realFilesDownloaded: totalRealFiles,
          panoptoCount: this.discoveredPanoptoUrls.length,
          detail: msg,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Capture failed';
        this.sendToolbarStatus(`❌ ${msg}`, 'error');
        return { ok: false, error: msg };
      }
    });

    ipcMain.handle('capture-bar:grab-panopto', async () => {
      const wc = this.contentView?.webContents;
      const ctx = this.activeContext;
      if (!wc || wc.isDestroyed() || !ctx) return { ok: false, error: 'No active capture session' };

      try {
        this.sendToolbarStatus('Finding embedded Panopto videos & opening full Panopto Viewer for captions...', 'info');
        const transcriptDir = path.join(this.getDestDir(ctx), 'Transcripts');
        fs.mkdirSync(transcriptDir, { recursive: true });

        // 1. Discover ALL Panopto URLs (current page + nested iframes + cached Rise lessons + card URL)
        const currentUrl = String(wc.getURL() || '');
        if (/panopto\.com/i.test(currentUrl)) {
          this.rememberPanoptoUrls([currentUrl]);
        }
        const deep = await extractDeepPageResources(wc);
        this.rememberPanoptoUrls(deep.panoptoUrls || []);
        if (ctx.panoptoUrl) {
          this.rememberPanoptoUrls([ctx.panoptoUrl]);
        }

        // If nothing found on the current lesson yet and this looks like a multi-lesson Rise module, walk lessons to locate embedded Panopto videos!
        if (this.discoveredPanoptoUrls.length === 0 && deep.textBlocks?.some((b) => b.hasRiseSidebar)) {
          this.sendToolbarStatus('Scanning other module lessons for embedded Panopto videos...', 'info');
          const walked = await walkRiseModuleAndCapture(
            wc,
            path.join(this.getDestDir(ctx), 'Module Content'),
            ctx.sessionTitle,
            { generateVisualPdf: false }
          );
          this.rememberPanoptoUrls(walked.discoveredPanopto || []);
        }

        const candidateViewerUrls = [...this.discoveredPanoptoUrls];
        const grabbedDeliveryIds = new Set();
        let totalCues = 0;
        let totalVideosGrabbed = 0;
        let lastSavedFile = '';
        let authRequiredUrl = '';

        // 2. First try scraping directly from any currently loaded Panopto frame (fast path if already on Viewer.aspx or DeliveryInfo works from Embed.aspx!)
        const directScraped = await scrapePanoptoCaptionsFromWebContents(wc);
        if (directScraped?.srtText) {
          const directId = extractPanoptoDeliveryId(directScraped.panoptoUrl);
          if (directId) grabbedDeliveryIds.add(directId);
          this.rememberPanoptoUrls([directScraped.panoptoUrl]);

          const safeName = sanitizeFileName(`${ctx.sessionTitle}_panopto.srt`, 'panopto_captions.srt');
          const fullPath = path.join(transcriptDir, safeName);
          markManagedFilePath(fullPath);
          fs.writeFileSync(fullPath, directScraped.srtText, 'utf8');

          await ingestLocalStudyFile(fullPath, {
            sessionId: ctx.sessionId,
            blockId: ctx.blockId || null,
            sessionTitle: ctx.sessionTitle,
            fileType: 'transcript_srt',
            panoptoUrl: directScraped.panoptoUrl || candidateViewerUrls[0] || undefined,
            panoptoDeliveryId: directId || undefined,
          });
          totalVideosGrabbed += 1;
          totalCues += directScraped.cues.length;
          lastSavedFile = safeName;
        }

        // 3. For every remaining discovered Panopto video (converting Embed.aspx -> FULL Viewer.aspx?id=...),
        //    open the FULL Panopto Web Viewer in the authenticated persist:schulich session behind the scenes!
        const remainingUrls = candidateViewerUrls.filter((u) => {
          const id = extractPanoptoDeliveryId(u);
          return !id || !grabbedDeliveryIds.has(id);
        });

        for (let i = 0; i < Math.min(remainingUrls.length, 6); i += 1) {
          const viewerUrl = remainingUrls[i];
          const vidId = extractPanoptoDeliveryId(viewerUrl);
          this.sendToolbarStatus(
            `Opening full Panopto Viewer (${i + 1}/${Math.min(remainingUrls.length, 6)}) in background to extract captions...`,
            'info'
          );

          const suffixTitle =
            candidateViewerUrls.length > 1
              ? `${ctx.sessionTitle} - Video ${totalVideosGrabbed + 1}`
              : ctx.sessionTitle;

          const res = await openAndScrapePanoptoCaptions(
            SCHULICH_PARTITION,
            viewerUrl,
            transcriptDir,
            suffixTitle
          );

          if (res?.localPath) {
            if (vidId) grabbedDeliveryIds.add(vidId);
            await ingestLocalStudyFile(res.localPath, {
              sessionId: ctx.sessionId,
              blockId: ctx.blockId || null,
              sessionTitle: ctx.sessionTitle,
              fileType: 'transcript_srt',
              panoptoUrl: res.panoptoUrl || viewerUrl,
              panoptoDeliveryId: vidId || undefined,
            });
            totalVideosGrabbed += 1;
            totalCues += res.cueCount || 0;
            lastSavedFile = res.fileName;
          } else if (res?.needsAuth && !authRequiredUrl) {
            authRequiredUrl = res.panoptoUrl || viewerUrl;
          }
        }

        // Persist the full Viewer.aspx URL onto the Kevin-OS session card
        const primaryViewerUrl = this.discoveredPanoptoUrls[0] || candidateViewerUrls[0] || '';
        if (primaryViewerUrl && ctx.sessionId) {
          await fetch(`${KEVIN_OS_URL}/api/school/sessions`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: ctx.sessionId, panopto_url: primaryViewerUrl }),
          }).catch(() => {});
        }

        if (totalVideosGrabbed > 0) {
          const msg = `Grabbed ${totalCues} timestamped captions from ${totalVideosGrabbed} Panopto video(s) → attached to card!`;
          this.sendToolbarStatus(`✅ ${msg}`, 'success');
          this.onCaptureEvent({
            sessionId: ctx.sessionId,
            kind: 'panopto_captions',
            fileName: lastSavedFile || `${ctx.sessionTitle}_panopto.srt`,
            detail: msg,
          });
          return { ok: true, cueCount: totalCues, videoCount: totalVideosGrabbed, detail: msg };
        }

        // If Panopto needed a quick Western SSO/Duo tap OR still showed no captions in background,
        // open the FULL Viewer.aspx?id=... directly inside this Capture Window so Kevin can see the Captions tab!
        if (authRequiredUrl) {
          void wc.loadURL(authRequiredUrl);
          const msg = 'Opened full Panopto Viewer below — sign in with Western SSO once, then click "Grab Panopto Captions" again!';
          this.sendToolbarStatus(`🔐 ${msg}`, 'error');
          return { ok: false, needsAuth: true, error: msg };
        }

        if (primaryViewerUrl) {
          if (!currentUrl.includes('/Panopto/Pages/Viewer.aspx')) {
            void wc.loadURL(primaryViewerUrl);
          }
          const msg = 'Opened full Panopto Viewer below — check the Captions tab (click Grab Panopto Captions again once loaded, or copy-paste into Kevin-OS).';
          this.sendToolbarStatus(`⚠️ ${msg}`, 'error');
          return { ok: false, error: msg };
        }

        const msg = 'No embedded Panopto video found on this page yet. Navigate to the video lesson first, then click Grab Panopto Captions.';
        this.sendToolbarStatus(`⚠️ ${msg}`, 'error');
        return { ok: false, error: msg };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Panopto caption grab failed';
        this.sendToolbarStatus(`❌ ${msg}`, 'error');
        return { ok: false, error: msg };
      }
    });
  }

  buildToolbarHtml(ctx) {
    const titleEsc = String(ctx.sessionTitle || 'Schulich Module')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
  * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
  body { margin: 0; height: ${TOOLBAR_HEIGHT}px; background: #0f111a; color: #f4f4f5; border-bottom: 1px solid #27272a; display: flex; align-items: center; justify-content: space-between; padding: 0 12px; gap: 10px; overflow: hidden; }
  .left { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1; }
  .nav-btn { background: #18181b; color: #d4d4d8; border: 1px solid #3f3f46; border-radius: 7px; padding: 5px 8px; font-size: 12px; cursor: pointer; }
  .nav-btn:hover { background: #27272a; color: #fff; }
  .meta { min-width: 0; flex: 1; }
  .title { font-size: 12px; font-weight: 600; color: #fff; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .status { font-size: 11px; color: #a1a1aa; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 1px; }
  .status.success { color: #6ee7b7; }
  .status.error { color: #fda4af; }
  .actions { display: flex; align-items: center; gap: 7px; flex-shrink: 0; }
  .btn { border-radius: 8px; padding: 7px 11px; font-size: 11.5px; font-weight: 600; cursor: pointer; border: 1px solid transparent; display: inline-flex; align-items: center; gap: 5px; }
  .btn-snap { background: linear-gradient(90deg, #06b6d4, #6366f1); color: #fff; }
  .btn-snap:hover { opacity: 0.92; }
  .btn-panopto { background: rgba(139,92,246,0.2); color: #ddd6fe; border-color: rgba(139,92,246,0.45); }
  .btn-panopto:hover { background: rgba(139,92,246,0.32); }
  .pill { font-size: 10px; color: #6ee7b7; background: rgba(16,185,129,0.14); border: 1px solid rgba(16,185,129,0.35); border-radius: 999px; padding: 3px 8px; white-space: nowrap; }
</style>
</head>
<body>
  <div class="left">
    <button class="nav-btn" onclick="window.captureBar.nav('back')" title="Back">←</button>
    <button class="nav-btn" onclick="window.captureBar.nav('forward')" title="Forward">→</button>
    <button class="nav-btn" onclick="window.captureBar.nav('reload')" title="Reload">↻</button>
    <div class="meta">
      <div class="title">Kevin-OS Capture · ${titleEsc}</div>
      <div id="status" class="status">Auto-Download ON: click any slide PDF/PPTX/DOCX, or use the 1-click capture buttons →</div>
    </div>
  </div>
  <div class="actions">
    <span class="pill">💾 Auto-Capture ON</span>
    <button class="btn btn-snap" onclick="window.captureBar.snapModule()">📥 Download Slides &amp; Capture Module</button>
    <button class="btn btn-panopto" onclick="window.captureBar.grabPanopto()">🎥 Grab Panopto Captions</button>
  </div>
  <script>
    window.__setCaptureStatus = (msg, tone) => {
      const el = document.getElementById('status');
      if (!el) return;
      el.textContent = msg;
      el.className = 'status ' + (tone || '');
    };
    window.__setCaptureUrl = (url) => {
      const el = document.getElementById('status');
      if (!el || el.className.includes('success') || el.className.includes('error')) return;
      el.textContent = url || 'Loaded';
    };
  </script>
</body>
</html>`;
  }

  async openForSession(ctx) {
    configureSchulichSession();
    this.ensureIpc();
    this.ensureDownloadInterceptor();
    this.activeContext = ctx;
    this.discoveredPanoptoUrls = [];
    this.sessionDownloadCount = 0;
    this.autoJumpedForSessionId = null;
    if (ctx.panoptoUrl) this.rememberPanoptoUrls([ctx.panoptoUrl]);

    const startUrl = await this.resolveDirectElentraUrl(ctx);

    // Reuse existing Capture Window if already open (preserves position/size & feels instant!)
    if (
      this.activeWindow &&
      !this.activeWindow.isDestroyed() &&
      this.toolbarView &&
      !this.toolbarView.webContents.isDestroyed() &&
      this.contentView &&
      !this.contentView.webContents.isDestroyed()
    ) {
      this.activeWindow.setTitle(`Kevin-OS Capture · ${ctx.sessionTitle}`);
      this.activeWindow.show();
      this.activeWindow.focus();
      await this.toolbarView.webContents.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(this.buildToolbarHtml(ctx))}`
      );
      this.sendToolbarStatus(`Opening ${startUrl}...`, 'info');
      await this.contentView.webContents.loadURL(startUrl);
      return { ok: true };
    }

    const win = new BaseWindow({
      width: 1360,
      height: 900,
      minWidth: 960,
      minHeight: 640,
      backgroundColor: '#0A0A0D',
      title: `Kevin-OS Capture · ${ctx.sessionTitle}`,
    });

    const toolbarPreload = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      'capture-toolbar-preload.cjs'
    );

    const toolbarView = new WebContentsView({
      webPreferences: {
        preload: toolbarPreload,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    const contentView = new WebContentsView({
      webPreferences: {
        partition: SCHULICH_PARTITION,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });

    win.contentView.addChildView(toolbarView);
    win.contentView.addChildView(contentView);

    const layout = () => {
      if (win.isDestroyed()) return;
      const [w, h] = win.getContentSize();
      toolbarView.setBounds({ x: 0, y: 0, width: w, height: TOOLBAR_HEIGHT });
      contentView.setBounds({ x: 0, y: TOOLBAR_HEIGHT, width: w, height: Math.max(100, h - TOOLBAR_HEIGHT) });
    };

    layout();
    win.on('resize', layout);

    const isDirectFileUrl = (u = '') =>
      /(\.(pdf|pptx?|docx?|xlsx?|srt|vtt)(\?|#|$)|file-event\.php|action=download)/i.test(String(u)) &&
      !String(u).includes('#/lessons');

    // Keep external popups inside this Capture Window — and trigger direct downloads for PDF/PPTX/DOCX popups
    // so clicking an embedded slide link downloads & attaches it WITHOUT leaving the Rise module!
    contentView.webContents.setWindowOpenHandler(({ url }) => {
      if (url && /^https?:\/\//i.test(url)) {
        if (isDirectFileUrl(url)) {
          contentView.webContents.downloadURL(url);
        } else if (/panopto\.com/i.test(url)) {
          void contentView.webContents.loadURL(toPanoptoViewerUrl(url));
        } else {
          void contentView.webContents.loadURL(url);
        }
      }
      return { action: 'deny' };
    });

    // Also intercept same-tab clicks on inline-served .pdf/.pptx/.docx files so Chromium doesn't hijack them in a PDF viewer
    contentView.webContents.on('will-navigate', (event, url) => {
      if (url && /^https?:\/\//i.test(url) && isDirectFileUrl(url)) {
        event.preventDefault();
        contentView.webContents.downloadURL(url);
      }
    });

    contentView.webContents.on('did-navigate', (_e, url) => this.sendToolbarUrl(url));
    contentView.webContents.on('did-navigate-in-page', (_e, url) => this.sendToolbarUrl(url));

    // Persist Western/Elentra SSO cookies immediately after landing on Elentra/Panopto AND auto-jump straight into the module!
    contentView.webContents.on('did-finish-load', () => {
      const url = String(contentView.webContents.getURL() || '');
      if (
        /(elentra\.schulich\.uwo\.ca|panopto\.com)/i.test(url) &&
        !/login|shibboleth|idp\.uwo|microsoftonline|duosecurity/i.test(url)
      ) {
        void flushSchulichSessionCookies();
        if (/elentra\.schulich\.uwo\.ca\/events\?id=\d+/i.test(url)) {
          void this.maybeAutoJumpIntoModule(contentView.webContents);
        }
      } else if (/login\.microsoftonline|idp\.uwo|duosecurity/i.test(url)) {
        this.sendToolbarStatus('Sign in once with Western SSO (check "Stay signed in" / "Trust browser") — Capture Window will auto-jump straight to the module!', 'info');
      }
    });

    win.on('closed', () => {
      void flushSchulichSessionCookies();
      this.activeWindow = null;
      this.toolbarView = null;
      this.contentView = null;
    });

    this.activeWindow = win;
    this.toolbarView = toolbarView;
    this.contentView = contentView;

    await toolbarView.webContents.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(this.buildToolbarHtml(ctx))}`
    );
    await contentView.webContents.loadURL(startUrl);
    return { ok: true };
  }
}
