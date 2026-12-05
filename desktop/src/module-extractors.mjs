import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow } from 'electron';

export function sanitizeFileName(name, fallback = 'document.pdf') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  return cleaned || fallback;
}

function getAllFramesSafe(webContents) {
  try {
    const main = webContents?.mainFrame;
    if (!main) return [];
    const list = main.framesInSubtree || [main];
    return list.filter((f) => f && !f.isDestroyed?.());
  } catch {
    return [];
  }
}

/**
 * Inspects EVERY frame in `webContents.mainFrame.framesInSubtree` (main page + all nested iframes!).
 * Expands Elentra resource tabs, Rise 360 accordions/tabs/flip-cards, collects downloadable PDFs/PPTXs/DOCXs,
 * Panopto video links/iframes, module launch hyperlinks, sidebar lessons, and clean structured text.
 */
export async function extractDeepPageResources(webContents) {
  const frames = getAllFramesSafe(webContents);
  const files = [];
  const panoptoUrls = [];
  const moduleLinks = [];
  const textBlocks = [];
  const seenUrls = new Set();

  const pushUnique = (arr, item) => {
    if (!item?.url || seenUrls.has(item.url)) return;
    seenUrls.add(item.url);
    arr.push(item);
  };

  for (const frame of frames) {
    const frameUrl = String(frame.url || '');
    if (!frameUrl || frameUrl === 'about:blank' || frameUrl.startsWith('data:')) continue;

    // If the frame itself IS a Panopto viewer/embed, record it immediately!
    if (/panopto\.com/i.test(frameUrl) && /(viewer|embed|sessions|pages|podcast)/i.test(frameUrl)) {
      pushUnique(panoptoUrls, { url: frameUrl, label: 'Embedded Panopto Video' });
    }
    // If the frame itself IS a PDF viewer/file
    if (/\.pdf(\?|#|$)|file-event\.php/i.test(frameUrl)) {
      pushUnique(files, { url: frameUrl, label: 'Embedded PDF' });
    }

    try {
      const res = await frame.executeJavaScript(`
        (async () => {
          // 1. Click Elentra resource tabs & expand Rise 360 / HTML accordions, tabs, flip-cards, <details>
          const clickSelectors = [
            '.nav-tabs a',
            'li[role="tab"]',
            'button[aria-expanded="false"]',
            '.blocks-accordion__header',
            '.accordion-toggle',
            '.block-flashcards__card',
            '.tabs__header button',
            '.block-tabs__header button',
            'details:not([open]) > summary',
          ];
          const clicked = new Set();
          for (const sel of clickSelectors) {
            for (const el of Array.from(document.querySelectorAll(sel)).slice(0, 60)) {
              if (clicked.has(el)) continue;
              const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
              // Avoid clicking logout/nav/cancel buttons
              if (/logout|sign out|cancel|close|delete|submit|quiz/.test(txt)) continue;
              // For nav-tabs/role=tab, click Elentra resource tabs OR content tabs inside modules
              if (sel === '.nav-tabs a' || sel === 'li[role="tab"]') {
                if (txt.length > 0 && txt.length < 60 && !/calendar|dashboard|courses|profile/.test(txt)) {
                  clicked.add(el);
                  try { el.click(); } catch {}
                }
              } else {
                clicked.add(el);
                try { el.click(); } catch {}
              }
            }
          }
          if (clicked.size > 0) {
            await new Promise((r) => setTimeout(r, 450));
          }

          const files = [];
          const panoptoUrls = [];
          const moduleLinks = [];
          const seen = new Set();

          const add = (arr, item) => {
            if (!item.url || seen.has(item.url)) return;
            seen.add(item.url);
            arr.push(item);
          };

          // 2. Scan every hyperlink (including Rise attachment blocks, Elentra file-event.php, SharePoint, OWL)
          for (const a of Array.from(document.querySelectorAll('a[href]'))) {
            const href = a.href || '';
            const text = (a.innerText || a.textContent || a.getAttribute('title') || a.getAttribute('aria-label') || '').trim();
            const isDownloadAttr = a.hasAttribute('download');
            const parentClass = String(a.closest('[class*="attachment"], [class*="file"], [class*="resource"], [class*="download"]')?.className || '');
            const combined = (href + ' ' + text).toLowerCase();

            if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href === window.location.href) continue;

            if (/panopto\\.com/i.test(href) && /(viewer|embed|sessions|pages|podcast)/i.test(href)) {
              add(panoptoUrls, { url: href, label: text || 'Panopto Recording' });
            } else if (
              isDownloadAttr ||
              /file-event\\.php|action=download|getfile|download=|\\.pdf(\\?|#|$)|\\.pptx?(\\?|#|$)|\\.docx?(\\?|#|$)|\\.xlsx?(\\?|#|$)/i.test(href) ||
              (/attachment/i.test(parentClass) && /assets\\/|content\\/|files\\//i.test(href))
            ) {
              add(files, { url: href, label: text || 'Module Attachment' });
            } else if (
              (/click here to begin|begin (the )?module|launch module|open module|start module|view module|go to module|access module|digital module|e-?module/i.test(text) ||
                (/elentra\\.schulich\\.uwo\\.ca|owl\\.uwo\\.ca|brightspace|rise\\.articulate|schulich\\.uwo\\.ca|mediacommons|pressbooks|uwo\\.ca/i.test(href) &&
                  /(module|learning|course|resource|curriculum|isgl|dssg|unit|lesson|scorm|rise|articulate|story\\.html|index\\.html)/i.test(combined))) &&
              !/logout|profile|calendar|dashboard|notifications|help|privacy|accessibility/i.test(href)
            ) {
              add(moduleLinks, { url: href, label: text || 'Module Link' });
            }
          }

          // 3. Scan <embed>, <object>, <iframe> for PDFs, Panopto, and nested modules
          for (const el of Array.from(document.querySelectorAll('embed[src], object[data], iframe[src]'))) {
            const src = el.src || el.data || '';
            if (!src || src === 'about:blank') continue;
            if (/\\.pdf(\\?|#|$)|file-event\\.php/i.test(src)) {
              add(files, { url: src, label: el.title || 'Embedded PDF' });
            } else if (/panopto\\.com/i.test(src)) {
              add(panoptoUrls, { url: src, label: el.title || 'Embedded Panopto' });
            } else if (/elentra|module|rise|articulate|storyline|owl\\.uwo|scorm|schulich/i.test(src)) {
              add(moduleLinks, { url: src, label: el.title || 'Embedded Module' });
            }
          }

          // 4. Extract clean structured visible text (skip nav/footer boilerplate)
          const mainRoot =
            document.querySelector('main, article, .lesson-main, .page__content, .blocks-lesson, #content, .event-content, .content') ||
            document.body;

          const lines = [];
          if (mainRoot) {
            const clone = mainRoot.cloneNode(true);
            for (const rm of clone.querySelectorAll('script, style, noscript, svg, nav, header, footer, .nav-sidebar, .overview-sidebar')) {
              rm.remove();
            }
            const blocks = clone.querySelectorAll('h1, h2, h3, h4, p, li, tr, blockquote, figcaption');
            if (blocks.length > 0) {
              for (const b of Array.from(blocks).slice(0, 600)) {
                const t = (b.innerText || b.textContent || '').replace(/\\s+/g, ' ').trim();
                if (!t || t.length < 2) continue;
                const tag = b.tagName.toLowerCase();
                if (tag === 'h1') lines.push('# ' + t);
                else if (tag === 'h2') lines.push('## ' + t);
                else if (tag === 'h3' || tag === 'h4') lines.push('### ' + t);
                else if (tag === 'li') lines.push('- ' + t);
                else lines.push(t);
              }
            } else {
              const raw = (clone.innerText || '').trim();
              if (raw) lines.push(raw);
            }
          }

          // Deduplicate consecutive identical lines
          const deduped = [];
          for (const l of lines) {
            if (deduped[deduped.length - 1] !== l) deduped.push(l);
          }

          const hasRiseSidebar = Boolean(
            document.querySelector('.overview-sidebar, .lesson-list, .nav-sidebar, [class*="sidebar"] a[href*="#/lessons"], .blocks-lesson')
          );

          return {
            title: document.title || '',
            url: window.location.href,
            files,
            panoptoUrls,
            moduleLinks,
            text: deduped.join('\\n'),
            hasRiseSidebar,
          };
        })();
      `);

      for (const f of res.files || []) pushUnique(files, f);
      for (const p of res.panoptoUrls || []) pushUnique(panoptoUrls, p);
      for (const m of res.moduleLinks || []) pushUnique(moduleLinks, m);
      if (res.text && res.text.trim().length > 80) {
        textBlocks.push({
          title: res.title || '',
          url: res.url || frameUrl,
          text: res.text.trim(),
          hasRiseSidebar: Boolean(res.hasRiseSidebar),
        });
      }
    } catch {
      // Cross-origin destroyed frame or inaccessible PDF plugin frame — safely skip
    }
  }

  return { files, panoptoUrls, moduleLinks, textBlocks };
}

/**
 * Walks an Articulate Rise 360 / Schulich HTML multi-lesson sidebar module (across main frame or iframe!),
 * clicking each lesson, expanding accordions/tabs, discovering any embedded PDFs/Panopto videos hidden inside
 * individual lessons, capturing all lesson text into a clean `.txt` file AND printing a visual PDF snapshot!
 */
export async function walkRiseModuleAndCapture(webContents, destDir, sessionTitle) {
  const frames = getAllFramesSafe(webContents);
  const discoveredFiles = [];
  const discoveredPanopto = [];
  const lessonSections = [];
  const seenFileUrls = new Set();
  const seenPanoptoUrls = new Set();

  // Locate whichever frame hosts the Rise 360 / HTML sidebar navigation
  let moduleFrame = null;
  let lessonCount = 0;

  for (const f of frames) {
    try {
      const count = await f.executeJavaScript(`
        (() => {
          const selectors = [
            '.overview-sidebar a',
            '.lesson-list a',
            '.nav-sidebar a',
            '[class*="sidebar"] a[href*="#/lessons"]',
            '[class*="lesson"] a[href*="#/lessons"]',
            'nav a[href*="#/lessons"]',
          ];
          for (const s of selectors) {
            const items = document.querySelectorAll(s);
            if (items.length >= 2) return items.length;
          }
          return 0;
        })();
      `);
      if (count >= 2) {
        moduleFrame = f;
        lessonCount = Math.min(18, count);
        break;
      }
    } catch {
      // continue
    }
  }

  // If this is a multi-lesson Rise / HTML module, walk each sidebar lesson cleanly!
  if (moduleFrame && lessonCount >= 2) {
    for (let i = 0; i < lessonCount; i += 1) {
      try {
        const lessonLabel = await moduleFrame.executeJavaScript(`
          (() => {
            const selectors = [
              '.overview-sidebar a',
              '.lesson-list a',
              '.nav-sidebar a',
              '[class*="sidebar"] a[href*="#/lessons"]',
              '[class*="lesson"] a[href*="#/lessons"]',
              'nav a[href*="#/lessons"]',
            ];
            for (const s of selectors) {
              const items = Array.from(document.querySelectorAll(s));
              if (items.length >= 2 && items[${i}]) {
                items[${i}].click();
                return (items[${i}].innerText || items[${i}].textContent || 'Lesson ${i + 1}').trim();
              }
            }
            return 'Lesson ${i + 1}';
          })();
        `);

        await new Promise((r) => setTimeout(r, 950));
        const deep = await extractDeepPageResources(webContents);

        for (const fl of deep.files) {
          if (!seenFileUrls.has(fl.url)) {
            seenFileUrls.add(fl.url);
            discoveredFiles.push(fl);
          }
        }
        for (const p of deep.panoptoUrls) {
          if (!seenPanoptoUrls.has(p.url)) {
            seenPanoptoUrls.add(p.url);
            discoveredPanopto.push(p);
          }
        }
        const combinedLessonText = deep.textBlocks.map((b) => b.text).join('\n\n').trim();
        if (combinedLessonText.length > 40) {
          lessonSections.push(`=== ${lessonLabel} ===\n${combinedLessonText}`);
        }
      } catch {
        // continue to next lesson
      }
    }
  } else {
    // Single-page HTML / Elentra module capture
    const deep = await extractDeepPageResources(webContents);
    for (const fl of deep.files) {
      if (!seenFileUrls.has(fl.url)) {
        seenFileUrls.add(fl.url);
        discoveredFiles.push(fl);
      }
    }
    for (const p of deep.panoptoUrls) {
      if (!seenPanoptoUrls.has(p.url)) {
        seenPanoptoUrls.add(p.url);
        discoveredPanopto.push(p);
      }
    }
    const combined = deep.textBlocks.map((b) => b.text).join('\n\n').trim();
    if (combined.length > 60) {
      lessonSections.push(combined);
    }
  }

  fs.mkdirSync(destDir, { recursive: true });
  let textFilePath = null;
  let pdfFilePath = null;

  const fullText = lessonSections.join('\n\n---\n\n').trim();
  if (fullText.length >= 120) {
    const txtName = sanitizeFileName(`${sessionTitle} - Module Content.txt`, 'module_content.txt');
    textFilePath = path.join(destDir, txtName);
    fs.writeFileSync(textFilePath, fullText, 'utf8');
  }

  // Also capture a crisp visual PDF snapshot via Chromium printToPDF() (diagrams, tables, ECGs!)
  try {
    const pdfBuf = await webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });
    if (pdfBuf && pdfBuf.length > 4000) {
      const pdfName = sanitizeFileName(
        `${sessionTitle} - Module Visual Snapshot.pdf`,
        'module_snapshot.pdf'
      );
      pdfFilePath = path.join(destDir, pdfName);
      fs.writeFileSync(pdfFilePath, pdfBuf);
    }
  } catch {
    // non-fatal if printToPDF unavailable
  }

  return {
    discoveredFiles,
    discoveredPanopto,
    textFilePath,
    pdfFilePath,
    lessonsWalked: Math.max(1, lessonSections.length),
    extractedChars: fullText.length,
  };
}

function secondsToSrtTimestamp(totalSecs) {
  const s = Math.max(0, Math.floor(totalSecs));
  const h = String(Math.floor(s / 3600)).padStart(2, '0');
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(s % 60).padStart(2, '0');
  return `${h}:${m}:${sec},000`;
}

function parseTimeStrToSecs(str) {
  const parts = String(str || '').trim().split(':').map((n) => parseInt(n, 10));
  if (parts.some((n) => !Number.isFinite(n))) return null;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return null;
}

export function cuesToSrtString(cues) {
  const lines = [];
  cues.forEach((cue, i) => {
    const start = cue.startSecs ?? 0;
    const end = cues[i + 1]?.startSecs ? Math.max(start + 1, cues[i + 1].startSecs) : start + 4;
    lines.push(String(i + 1));
    lines.push(`${secondsToSrtTimestamp(start)} --> ${secondsToSrtTimestamp(end)}`);
    lines.push(cue.text);
    lines.push('');
  });
  return lines.join('\n');
}

/**
 * Scrapes Panopto's rendered Captions DOM directly from ANY frame in `webContents`
 * (works even when Panopto disables "Download Captions" / GenerateSRT.ashx!).
 */
export async function scrapePanoptoCaptionsFromWebContents(webContents) {
  const frames = getAllFramesSafe(webContents);

  for (const frame of frames) {
    const url = String(frame.url || '');
    if (!/panopto/i.test(url)) continue;

    try {
      const rawCues = await frame.executeJavaScript(`
        (async () => {
          // 1. Click Panopto's "Captions" sidebar tab if not already active
          const tabCandidates = [
            document.querySelector('#transcriptTabHeader'),
            document.querySelector('[data-tab="captions"]'),
            document.querySelector('button[aria-label*="Caption" i]'),
            document.querySelector('[title*="Caption" i]'),
            ...Array.from(document.querySelectorAll('[role="tab"], .event-tab-header, button')).filter((el) =>
              /^(captions|transcript)$/i.test((el.innerText || el.textContent || '').trim())
            ),
          ].filter(Boolean);

          for (const btn of tabCandidates.slice(0, 2)) {
            try { btn.click(); } catch {}
          }
          await new Promise((r) => setTimeout(r, 1100));

          // 2. Scroll the caption list container slightly so lazy rows populate
          const scroller =
            document.querySelector('#transcriptTabPane .event-tab-scroll-pane, #transcriptTabPane, .event-tab-list, [class*="transcript" i], [class*="caption" i]');
          if (scroller && scroller.scrollHeight > scroller.clientHeight) {
            for (let y = 0; y <= scroller.scrollHeight; y += 500) {
              scroller.scrollTop = y;
              await new Promise((r) => setTimeout(r, 80));
            }
            scroller.scrollTop = 0;
          }

          const cues = [];
          const seen = new Set();

          // 3. Primary Panopto DOM selectors (Standard Viewer + Embedded Viewer)
          const rowSelectors = [
            '#transcriptTabPane .index-event-row',
            '#transcriptTabPane li',
            'ul.event-tab-list li',
            '.index-event-row',
            '[class*="transcript-row" i]',
            '[class*="caption-row" i]',
          ];

          for (const sel of rowSelectors) {
            const rows = Array.from(document.querySelectorAll(sel));
            if (rows.length === 0) continue;
            for (const row of rows) {
              const textEl =
                row.querySelector('.event-text, [class*="event-text"], [class*="caption-text"], span:first-child') || row;
              const timeEl =
                row.querySelector('.event-time, [class*="event-time"], [class*="timestamp"], time');
              let txt = (textEl.innerText || textEl.textContent || '').replace(/\\s+/g, ' ').trim();
              let tm = (timeEl?.innerText || timeEl?.textContent || '').trim();

              if (!tm) {
                const rowFull = (row.innerText || row.textContent || '').trim();
                const m = rowFull.match(/(\\d{1,2}:\\d{2}(?::\\d{2})?)/);
                if (m) {
                  tm = m[1];
                  txt = rowFull.replace(m[1], '').replace(/\\s+/g, ' ').trim();
                }
              } else {
                txt = txt.replace(tm, '').replace(/\\s+/g, ' ').trim();
              }

              if (tm && txt && txt.length >= 2) {
                const key = tm + '|' + txt;
                if (!seen.has(key)) {
                  seen.add(key);
                  cues.push({ timeStr: tm, text: txt });
                }
              }
            }
            if (cues.length >= 3) break;
          }

          return cues;
        })();
      `);

      if (Array.isArray(rawCues) && rawCues.length > 0) {
        const normalized = rawCues
          .map((c) => ({
            startSecs: parseTimeStrToSecs(c.timeStr) ?? 0,
            timeStr: c.timeStr,
            text: String(c.text || '').trim(),
          }))
          .filter((c) => c.text.length > 0);
        if (normalized.length > 0) {
          return {
            panoptoUrl: url,
            cues: normalized,
            srtText: cuesToSrtString(normalized),
          };
        }
      }
    } catch {
      // continue checking other frames
    }
  }

  return null;
}

/**
 * Opens a Panopto URL in a hidden authenticated Electron BrowserWindow and scrapes its
 * rendered Captions DOM with timestamps (fallback when GenerateSRT.ashx is disabled!).
 */
export async function openAndScrapePanoptoCaptions(partition, panoptoUrl, destDir, sessionTitle) {
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 860,
    webPreferences: {
      partition,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  try {
    await win.loadURL(panoptoUrl);
    await new Promise((r) => setTimeout(r, 2600));

    const scraped = await scrapePanoptoCaptionsFromWebContents(win.webContents);
    if (!scraped || !scraped.srtText) return null;

    fs.mkdirSync(destDir, { recursive: true });
    const safeName = sanitizeFileName(`${sessionTitle}_panopto.srt`, 'panopto_captions.srt');
    const fullPath = path.join(destDir, safeName);
    fs.writeFileSync(fullPath, scraped.srtText, 'utf8');

    return {
      localPath: fullPath,
      fileName: safeName,
      cueCount: scraped.cues.length,
      panoptoUrl: scraped.panoptoUrl || panoptoUrl,
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
