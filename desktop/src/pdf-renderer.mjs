import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { BrowserWindow } from 'electron';

const require = createRequire(import.meta.url);

/**
 * Renders PDF slides into crisp auto-cropped JPEGs inside a hidden Electron Chromium
 * window using pdfjs-dist + native HTML5 <canvas>, and computes a yellow-highlight
 * score per slide (detecting lecturer yellow annotations/highlights).
 *
 * Gracefully returns [] if pdfjs-dist is not installed yet.
 */
export async function renderPdfSlidesToJpegs(filePath, maxPages = 60) {
  let pdfjsMjsPath;
  let pdfWorkerMjsPath;
  try {
    const pkgDir = path.dirname(require.resolve('pdfjs-dist/package.json'));
    pdfjsMjsPath = path.join(pkgDir, 'build', 'pdf.mjs');
    pdfWorkerMjsPath = path.join(pkgDir, 'build', 'pdf.worker.mjs');
    if (!fs.existsSync(pdfjsMjsPath)) {
      return [];
    }
  } catch {
    return [];
  }

  const pdfBase64 = fs.readFileSync(filePath).toString('base64');
  const pdfjsUrl = pathToFileURL(pdfjsMjsPath).href;
  const workerUrl = pathToFileURL(pdfWorkerMjsPath).href;

  const win = new BrowserWindow({
    show: false,
    width: 1400,
    height: 900,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false,
      webSecurity: false,
    },
  });

  try {
    const html = `<!doctype html><html><body><canvas id="c"></canvas></body></html>`;
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);

    const results = await win.webContents.executeJavaScript(`
      (async () => {
        const pdfjsLib = await import(${JSON.stringify(pdfjsUrl)});
        pdfjsLib.GlobalWorkerOptions.workerSrc = ${JSON.stringify(workerUrl)};

        const binStr = atob(${JSON.stringify(pdfBase64)});
        const bytes = new Uint8Array(binStr.length);
        for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);

        const pdf = await pdfjsLib.getDocument({ data: bytes, useSystemFonts: true }).promise;
        const total = Math.min(pdf.numPages, ${Math.max(1, Math.min(80, Number(maxPages) || 60))});
        const out = [];
        const srcCanvas = document.getElementById('c');
        const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });

        for (let pageNum = 1; pageNum <= total; pageNum++) {
          const page = await pdf.getPage(pageNum);
          const baseVp = page.getViewport({ scale: 1 });
          const targetWidth = 1200;
          const scale = Math.min(2.0, Math.max(0.8, targetWidth / Math.max(1, baseVp.width)));
          const vp = page.getViewport({ scale });

          srcCanvas.width = Math.round(vp.width);
          srcCanvas.height = Math.round(vp.height);
          srcCtx.fillStyle = '#ffffff';
          srcCtx.fillRect(0, 0, srcCanvas.width, srcCanvas.height);

          await page.render({ canvasContext: srcCtx, viewport: vp }).promise;

          const { width, height } = srcCanvas;
          const imgData = srcCtx.getImageData(0, 0, width, height).data;

          // Auto-crop outer pure-white borders & estimate yellow-highlight density
          let minX = width, minY = height, maxX = 0, maxY = 0;
          let yellowPixels = 0;
          const step = 3;
          for (let y = 0; y < height; y += step) {
            for (let x = 0; x < width; x += step) {
              const idx = (y * width + x) * 4;
              const r = imgData[idx];
              const g = imgData[idx + 1];
              const b = imgData[idx + 2];
              if (r < 246 || g < 246 || b < 246) {
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
              }
              // Lecturer yellow highlight heuristic
              if (r > 215 && g > 195 && b < 135 && (r - b) > 85) {
                yellowPixels++;
              }
            }
          }

          let finalCanvas = srcCanvas;
          if (maxX > minX + 80 && maxY > minY + 80) {
            const pad = 16;
            const cx = Math.max(0, minX - pad);
            const cy = Math.max(0, minY - pad);
            const cw = Math.min(width - cx, (maxX - minX) + pad * 2);
            const ch = Math.min(height - cy, (maxY - minY) + pad * 2);
            const cropped = document.createElement('canvas');
            cropped.width = cw;
            cropped.height = ch;
            const cctx = cropped.getContext('2d');
            cctx.drawImage(srcCanvas, cx, cy, cw, ch, 0, 0, cw, ch);
            finalCanvas = cropped;
          }

          const dataUrl = finalCanvas.toDataURL('image/jpeg', 0.80);
          const sampledTotal = Math.max(1, (width / step) * (height / step));
          const highlightScore = Math.min(100, Math.round((yellowPixels / sampledTotal) * 4000));

          out.push({
            slideNumber: pageNum,
            imageBase64: dataUrl.replace(/^data:image\\/jpeg;base64,/, ''),
            highlightScore,
          });
        }
        return out;
      })();
    `);

    return Array.isArray(results) ? results : [];
  } catch (err) {
    console.warn('[PdfRenderer] Slide JPEG render failed:', err.message);
    return [];
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
