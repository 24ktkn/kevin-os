import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BaseWindow, WebContentsView, ipcMain, session } from 'electron';
import { ELENTRA_BASE_URL, KEVIN_OS_URL, ONEDRIVE_SCHULICH_ROOT } from './config.mjs';
import { ingestLocalStudyFile } from './doc-processor.mjs';
import {
  sanitizeFileName,
  scrapePanoptoCaptionsFromWebContents,
  walkRiseModuleAndCapture,
} from './module-extractors.mjs';
import { SCHULICH_PARTITION } from './elentra-panopto-puller.mjs';

const TOOLBAR_HEIGHT = 60;

/**
 * Interactive Module Capture Window:
 * Opens any Elentra event / Rise 360 HTML module / Panopto recording inside a visible,
 * persistent-SSO Chromium window with a permanently pinned Kevin-OS Capture Bar on top:
 *  - Auto-routes ANY clicked file download (.pdf/.pptx/.docx) straight into OneDrive Block/Week + Kevin-OS card
 *  - 1-Click "Capture Module Text & PDF" (expands accordions, walks Rise sidebar lessons + printToPDF snapshot)
 *  - 1-Click "Grab Panopto Captions" (reads rendered Panopto Captions sidebar DOM with [mm:ss] timestamps!)
 */
export class InteractiveModuleCaptureManager {
  constructor(pdfRendererFn = null, onCaptureEvent = null) {
    this.pdfRendererFn = pdfRendererFn;
    this.onCaptureEvent = onCaptureEvent || (() => {});
    this.activeWindow = null;
    this.toolbarView = null;
    this.contentView = null;
    this.activeContext = null;
    this.downloadHooked = false;
    this.ipcRegistered = false;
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
      item.setSavePath(savePath);
      this.sendToolbarStatus(`Downloading "${safeName}" → Drive & Kevin-OS card...`, 'info');

      item.once('done', async (_ev, state) => {
        if (state !== 'completed') {
          this.sendToolbarStatus(`Download ${state}: ${safeName}`, 'error');
          return;
        }
        try {
          const ing = await ingestLocalStudyFile(savePath, {
            sessionId: ctx.sessionId,
            blockId: ctx.blockId || null,
            sessionTitle: ctx.sessionTitle,
            pdfRendererFn: this.pdfRendererFn,
            panoptoUrl: ctx.panoptoUrl || undefined,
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
        this.sendToolbarStatus('Expanding accordions, walking lessons & printing visual PDF...', 'info');
        const destDir = path.join(this.getDestDir(ctx), 'Module Content');
        const result = await walkRiseModuleAndCapture(wc, destDir, ctx.sessionTitle);

        let attachedCount = 0;
        if (result.textFilePath) {
          await ingestLocalStudyFile(result.textFilePath, {
            sessionId: ctx.sessionId,
            blockId: ctx.blockId || null,
            sessionTitle: ctx.sessionTitle,
            runVisionOcrOnDiagrams: false,
          });
          attachedCount += 1;
        }
        if (result.pdfFilePath) {
          await ingestLocalStudyFile(result.pdfFilePath, {
            sessionId: ctx.sessionId,
            blockId: ctx.blockId || null,
            sessionTitle: ctx.sessionTitle,
            pdfRendererFn: this.pdfRendererFn,
            runVisionOcrOnDiagrams: false,
          });
          attachedCount += 1;
        }

        // Save Panopto URL if discovered inside module
        if (result.discoveredPanopto?.[0]?.url && ctx.sessionId) {
          await fetch(`${KEVIN_OS_URL}/api/school/sessions`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              id: ctx.sessionId,
              panopto_url: result.discoveredPanopto[0].url,
            }),
          }).catch(() => {});
        }

        const msg = `Captured ${result.lessonsWalked} lesson(s) (${result.extractedChars.toLocaleString()} chars) + Visual PDF → attached to card!`;
        this.sendToolbarStatus(`✅ ${msg}`, 'success');
        this.onCaptureEvent({
          sessionId: ctx.sessionId,
          kind: 'module_snapshot',
          fileName: path.basename(result.pdfFilePath || result.textFilePath || 'Module Snapshot'),
          detail: msg,
        });
        return { ok: true, attachedCount, detail: msg };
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
        this.sendToolbarStatus('Scanning Panopto frames & reading Captions sidebar DOM...', 'info');
        const scraped = await scrapePanoptoCaptionsFromWebContents(wc);
        if (!scraped || !scraped.srtText) {
          const msg = 'No Panopto captions found on this page yet. Open the Panopto video & Captions tab first, or copy-paste into Kevin-OS.';
          this.sendToolbarStatus(`⚠️ ${msg}`, 'error');
          return { ok: false, error: msg };
        }

        const transcriptDir = path.join(this.getDestDir(ctx), 'Transcripts');
        fs.mkdirSync(transcriptDir, { recursive: true });
        const safeName = sanitizeFileName(`${ctx.sessionTitle}_panopto.srt`, 'panopto_captions.srt');
        const fullPath = path.join(transcriptDir, safeName);
        fs.writeFileSync(fullPath, scraped.srtText, 'utf8');

        await ingestLocalStudyFile(fullPath, {
          sessionId: ctx.sessionId,
          blockId: ctx.blockId || null,
          sessionTitle: ctx.sessionTitle,
          fileType: 'transcript_srt',
          panoptoUrl: scraped.panoptoUrl || ctx.panoptoUrl || undefined,
        });

        if (scraped.panoptoUrl && ctx.sessionId) {
          await fetch(`${KEVIN_OS_URL}/api/school/sessions`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ id: ctx.sessionId, panopto_url: scraped.panoptoUrl }),
          }).catch(() => {});
        }

        const msg = `Grabbed ${scraped.cues.length} timestamped Panopto captions → attached to card!`;
        this.sendToolbarStatus(`✅ ${msg}`, 'success');
        this.onCaptureEvent({
          sessionId: ctx.sessionId,
          kind: 'panopto_captions',
          fileName: safeName,
          detail: msg,
        });
        return { ok: true, cueCount: scraped.cues.length, detail: msg };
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
      <div id="status" class="status">Auto-Download Active: click any slide PDF/PPTX/DOCX, or use the capture buttons →</div>
    </div>
  </div>
  <div class="actions">
    <span class="pill">💾 Auto-Capture Downloads ON</span>
    <button class="btn btn-snap" onclick="window.captureBar.snapModule()">📸 Capture Module Text &amp; PDF</button>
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
    this.ensureIpc();
    this.ensureDownloadInterceptor();
    this.activeContext = ctx;

    const startUrl = ctx.elentraUrl || ctx.panoptoUrl || `${ELENTRA_BASE_URL}/dashboard`;

    if (this.activeWindow && !this.activeWindow.isDestroyed()) {
      this.activeWindow.close();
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

    // Keep external popups (e.g. "Click HERE to Begin the Module" target="_blank") INSIDE the same capture view!
    contentView.webContents.setWindowOpenHandler(({ url }) => {
      if (url && /^https?:\/\//i.test(url)) {
        void contentView.webContents.loadURL(url);
      }
      return { action: 'deny' };
    });

    contentView.webContents.on('did-navigate', (_e, url) => this.sendToolbarUrl(url));
    contentView.webContents.on('did-navigate-in-page', (_e, url) => this.sendToolbarUrl(url));

    win.on('closed', () => {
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
