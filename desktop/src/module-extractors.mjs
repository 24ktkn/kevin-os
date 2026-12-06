import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow, session } from 'electron';
import { markManagedFilePath } from './folder-watcher.mjs';

export function sanitizeFileName(name, fallback = 'document.pdf') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  return cleaned || fallback;
}

/**
 * Extracts a Panopto Delivery UUID (`id=...`) from Embed.aspx, Viewer.aspx, or Podcast URLs.
 */
export function extractPanoptoDeliveryId(rawUrl = '') {
  const s = String(rawUrl || '');
  const idParam = s.match(/[?&](?:id|deliveryId|sessionId)=([a-f0-9-]{20,})/i);
  if (idParam) return idParam[1];
  const pathUuid = s.match(/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i);
  return pathUuid ? pathUuid[1] : null;
}

/**
 * Converts ANY Panopto Embed/iframe URL (`Embed.aspx?id=...`) into the FULL Panopto Web Viewer URL
 * (`https://<host>/Panopto/Pages/Viewer.aspx?id=<UUID>`), which exposes the full Captions sidebar
 * and DeliveryInfo captions endpoint!
 */
export function toPanoptoViewerUrl(rawUrl = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  const deliveryId = extractPanoptoDeliveryId(s);
  if (!deliveryId) return s;
  try {
    const u = new URL(s);
    return `${u.origin}/Panopto/Pages/Viewer.aspx?id=${encodeURIComponent(deliveryId)}`;
  } catch {
    return `https://uwo.ca.panopto.com/Panopto/Pages/Viewer.aspx?id=${encodeURIComponent(deliveryId)}`;
  }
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

function safeDecodeURIComponent(str) {
  try {
    return decodeURIComponent(str);
  } catch {
    return str;
  }
}

function detectExtensionFromBuffer(buf, contentType = '') {
  if (!buf || buf.length < 4) return '';
  const headAscii = buf.slice(0, 256).toString('utf8');
  if (/^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(headAscii)) {
    return 'HTML';
  }
  if (buf.slice(0, 5).toString('ascii') === '%PDF-') return '.pdf';
  // Office Open XML (ZIP container: .pptx, .docx, .xlsx) — scan BOTH start and ZIP central directory at end!
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const headSample = buf.slice(0, Math.min(buf.length, 65536)).toString('latin1');
    const tailSample = buf.length > 65536 ? buf.slice(Math.max(0, buf.length - 65536)).toString('latin1') : '';
    const sample = `${headSample}\n${tailSample}`;
    if (sample.includes('ppt/') || sample.includes('presentation.xml')) return '.pptx';
    if (sample.includes('word/') || sample.includes('document.xml')) return '.docx';
    if (sample.includes('xl/') || sample.includes('workbook.xml')) return '.xlsx';
  }
  if (/^WEBVTT/i.test(headAscii.trim())) return '.vtt';
  if (/^\d+\r?\n\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s+-->/.test(headAscii.trim())) return '.srt';

  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('pdf')) return '.pdf';
  if (ct.includes('presentationml') || ct.includes('powerpoint')) return '.pptx';
  if (ct.includes('wordprocessingml') || ct.includes('msword')) return '.docx';
  if (ct.includes('spreadsheet') || ct.includes('excel')) return '.xlsx';
  if (ct.includes('text/vtt')) return '.vtt';
  if (ct.includes('subrip') || ct.includes('x-subrip')) return '.srt';
  return '';
}

/**
 * Smartly classifies an embedded module attachment using BOTH the Rise 360 sidebar tab/lesson name
 * (e.g., "Slides" vs "Case Reports" vs "Readings") AND the filename + extension.
 */
export function classifyModuleAttachment(fileName = '', lessonLabel = '', sessionCategory = 'lecture') {
  const ext = path.extname(String(fileName || '')).toLowerCase();
  const fn = String(fileName || '').toLowerCase();
  const tab = String(lessonLabel || '').toLowerCase();
  const combined = `${tab} ${fn}`;

  if (ext === '.srt' || ext === '.vtt') {
    return { fileType: 'transcript_srt', category: sessionCategory || 'lecture', subfolder: 'Transcripts' };
  }
  if (ext === '.txt') {
    if (/module\s*(content|text|notes)/i.test(combined)) {
      return { fileType: 'module_txt', category: sessionCategory || 'module', subfolder: 'Module Content' };
    }
    return { fileType: 'transcript_txt', category: sessionCategory || 'lecture', subfolder: 'Transcripts' };
  }

  const isReadingLike =
    /\bcase\s*reports?\b|\bcase\s*presentations?\b|\bcase\s*stud(y|ies)\b|\breadings?\b|\bfollow[\s-]*up\b|\barticles?\b|\bpapers?\b|\bjournals?\b|\bsupplement(al|ary)?\b|\bfurther\s*reading\b|\boptional\b|\breferences?\b|\bappendix\b/i.test(
      combined
    );
  const isSlidesLike =
    /\bslides?\b|\blecture\b|\bdeck\b|\bpresentation\b|\bpowerpoint\b|\bppt\b/i.test(combined);
  const isHandoutNotesLike =
    /\bnotes?\b|\bhandouts?\b|\bsummar(y|ies)\b|\bstudy\s*guide\b|\bworksheets?\b|\bcheat\s*sheet\b/i.test(
      fn
    );

  if (ext === '.pptx' || ext === '.ppt') {
    return { fileType: 'pptx', category: sessionCategory || 'lecture', subfolder: 'Lecture Slides' };
  }

  if (ext === '.docx' || ext === '.doc') {
    if (sessionCategory === 'dssg' || /\bdssg\b|\bcotw\b|\bcow\b/.test(combined)) {
      return { fileType: 'dssg_guide', category: 'dssg', subfolder: 'DSSG' };
    }
    if (isReadingLike) {
      return { fileType: 'reading', category: 'reading', subfolder: 'Readings' };
    }
    if (isHandoutNotesLike) {
      return { fileType: 'handout', category: sessionCategory || 'lecture', subfolder: 'Lecture Slides' };
    }
    return { fileType: 'docx', category: sessionCategory || 'lecture', subfolder: 'Lecture Slides' };
  }

  // PDF (or other document)
  if (isReadingLike && !/\bslides?\b/i.test(fn)) {
    return { fileType: 'reading', category: 'reading', subfolder: 'Readings' };
  }
  if (isSlidesLike && !isHandoutNotesLike) {
    return { fileType: 'slides_pdf', category: sessionCategory || 'lecture', subfolder: 'Lecture Slides' };
  }
  if (isHandoutNotesLike) {
    return { fileType: 'handout', category: sessionCategory || 'lecture', subfolder: 'Lecture Slides' };
  }
  if (sessionCategory === 'dssg') {
    return { fileType: 'dssg_guide', category: 'dssg', subfolder: 'DSSG' };
  }
  if (sessionCategory === 'isgl') {
    return { fileType: 'isgl_module', category: 'isgl', subfolder: 'ISGL' };
  }
  if (sessionCategory === 'anatomy') {
    return { fileType: 'anatomy_lab', category: 'anatomy', subfolder: 'Anatomy' };
  }
  if (sessionCategory === 'practice') {
    return { fileType: 'practice_qs', category: 'practice', subfolder: 'Practice' };
  }
  return { fileType: 'slides_pdf', category: sessionCategory || 'lecture', subfolder: 'Lecture Slides' };
}

/**
 * Downloads a real binary document (.pdf, .pptx, .docx, .xlsx, .srt, .vtt) using Kevin's
 * authenticated Electron partition (`persist:schulich`), validating magic bytes & rejecting HTML pages.
 */
export async function downloadFileWithSchulichSession(
  partition,
  fileUrl,
  destDir,
  preferredName = '',
  refererUrl = ''
) {
  const ses = session.fromPartition(partition);
  const headers = {};
  if (refererUrl && /^https?:\/\//i.test(refererUrl)) {
    headers.Referer = refererUrl;
  }
  const res = await ses.fetch(fileUrl, { method: 'GET', redirect: 'follow', headers });
  if (!res.ok) throw new Error(`Download HTTP ${res.status}`);

  const contentType = String(res.headers.get('content-type') || '').toLowerCase();
  if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
    throw new Error('URL returned an HTML page rather than a downloadable file binary');
  }

  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length < 180) {
    throw new Error('Downloaded file was unexpectedly empty');
  }

  const sniffedExt = detectExtensionFromBuffer(buf, contentType);
  if (sniffedExt === 'HTML') {
    throw new Error('Response body is an HTML page (login or viewer wrapper), not a document binary');
  }

  const cd = String(res.headers.get('content-disposition') || '');
  const cdMatch =
    cd.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i) ||
    cd.match(/filename\s*=\s*"([^"\r\n]+)"/i) ||
    cd.match(/filename\s*=\s*([^;\r\n]+)/i);

  let urlBase = '';
  try {
    urlBase = safeDecodeURIComponent(path.basename(new URL(res.url || fileUrl).pathname));
  } catch {
    urlBase = '';
  }

  let rawName =
    (cdMatch ? safeDecodeURIComponent(cdMatch[1].trim().replace(/^["']|["']$/g, '')) : '') ||
    preferredName ||
    urlBase ||
    'document';

  if (/^(file-event\.php|download|viewfile|getfile)/i.test(rawName) && preferredName) {
    rawName = preferredName;
  }

  // Strip Rise file-size suffixes like "Fever Slides.pdf 2.4 MB" or "Handout (840 KB)"
  rawName = rawName
    .replace(/\s*\(?\d+(?:\.\d+)?\s*(?:kb|mb|gb|bytes?)\)?\s*$/gi, '')
    .replace(/\s+\d+(?:\.\d+)?\s*(?:kb|mb|gb|bytes?)\b/gi, '')
    .trim();

  const validExts = ['.pdf', '.pptx', '.ppt', '.docx', '.doc', '.xlsx', '.xls', '.srt', '.vtt', '.txt'];
  let ext = path.extname(rawName).toLowerCase();

  if (!validExts.includes(ext)) {
    if (sniffedExt) {
      ext = sniffedExt;
      rawName = `${rawName}${ext}`;
    } else if (contentType.includes('text/plain')) {
      ext = '.txt';
      rawName = `${rawName}.txt`;
    } else {
      throw new Error(`Unsupported binary content-type: ${contentType || 'unknown'}`);
    }
  } else if (sniffedExt && ['.pdf', '.pptx', '.docx', '.xlsx'].includes(sniffedExt) && ext !== sniffedExt) {
    // Fix mismatched extension (e.g., preferredName lacked real extension or ended in .php)
    rawName = `${rawName.slice(0, -ext.length)}${sniffedExt}`;
    ext = sniffedExt;
  }

  const safeName = sanitizeFileName(rawName, `document${ext || '.pdf'}`);
  fs.mkdirSync(destDir, { recursive: true });
  const fullPath = path.join(destDir, safeName);
  markManagedFilePath(fullPath);
  fs.writeFileSync(fullPath, buf);
  return { fileName: safeName, localPath: fullPath, size: buf.length, ext };
}

/**
 * Generates a visual PDF snapshot of the current page (used ONLY for web-only modules with no real downloadable slides).
 */
export async function generateVisualModulePdf(webContents, destDir, sessionTitle) {
  try {
    const pdfBuf = await webContents.printToPDF({
      printBackground: true,
      pageSize: 'Letter',
      margins: { top: 0.4, bottom: 0.4, left: 0.4, right: 0.4 },
    });
    if (pdfBuf && pdfBuf.length > 4000) {
      fs.mkdirSync(destDir, { recursive: true });
      const pdfName = sanitizeFileName(
        `${sessionTitle} - Module Visual Snapshot.pdf`,
        'module_snapshot.pdf'
      );
      const pdfFilePath = path.join(destDir, pdfName);
      markManagedFilePath(pdfFilePath);
      fs.writeFileSync(pdfFilePath, pdfBuf);
      return pdfFilePath;
    }
  } catch {
    // non-fatal
  }
  return null;
}

/**
 * Fallback for JS-driven Rise/SCORM attachment buttons (e.g. `<button>` or `blob:` downloads with no direct href):
 * clicks attachment triggers across all frames so Electron's `will-download` listener captures them.
 */
export async function triggerEmbeddedAttachmentClicks(webContents) {
  const frames = getAllFramesSafe(webContents);
  let clickedCount = 0;

  for (const frame of frames) {
    try {
      const count = await frame.executeJavaScript(`
        (() => {
          const selectors = [
            '.block-attachment a',
            '.block-attachment button',
            '[class*="attachment"] a',
            '[class*="attachment"] button',
            'a[download]',
          ];
          const seen = new Set();
          let n = 0;
          for (const sel of selectors) {
            for (const el of Array.from(document.querySelectorAll(sel)).slice(0, 12)) {
              if (seen.has(el)) continue;
              seen.add(el);
              const txt = (el.innerText || el.textContent || el.getAttribute('aria-label') || '').toLowerCase();
              if (/logout|close|cancel|delete/.test(txt)) continue;
              try {
                el.click();
                n += 1;
              } catch {}
            }
          }
          return n;
        })();
      `);
      clickedCount += Number(count || 0);
    } catch {
      // skip cross-origin or destroyed frames
    }
  }

  return clickedCount;
}

/**
 * Inspects EVERY frame in `webContents.mainFrame.framesInSubtree` (main page + all nested iframes!).
 * Expands Elentra resource tabs, Rise 360 accordions/tabs/flip-cards, collects downloadable PDFs/PPTXs/DOCXs
 * (including Articulate Rise hashed `assets/...` attachment blocks!), Panopto video links/iframes
 * (auto-normalized to FULL `Viewer.aspx?id=...`!), module launch hyperlinks, and clean structured text.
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

    // If the frame itself IS a Panopto Embed or Viewer, normalize immediately to FULL Viewer.aspx!
    if (/panopto\.com/i.test(frameUrl) && /(viewer|embed|sessions|pages|podcast|id=[a-f0-9-]{20,})/i.test(frameUrl)) {
      pushUnique(panoptoUrls, {
        url: toPanoptoViewerUrl(frameUrl),
        rawUrl: frameUrl,
        label: 'Embedded Panopto Video',
      });
    }
    // If the frame itself IS a PDF viewer/file
    if (/\.pdf(\?|#|$)|file-event\.php/i.test(frameUrl)) {
      pushUnique(files, { url: frameUrl, label: 'Embedded PDF' });
    }

    try {
      const res = await frame.executeJavaScript(`
        (async () => {
          // 1. Click Elentra resource tabs & expand Rise 360 / HTML accordions, tabs, flip-cards, <details>
          //    (STRICTLY ignore global site header/nav/sidebar links so we never trigger Elentra site navigation!)
          const isInElentraChrome = (el) => {
            if (!/elentra\\.schulich\\.uwo\\.ca/i.test(window.location.hostname) || /\\/object\\//i.test(window.location.pathname)) {
              return false;
            }
            return Boolean(
              el.closest('header, footer, nav:not(.nav-tabs), .navbar, #navigation, #header, #footer, .elentra-nav, .breadcrumb, .breadcrumbs, .user-menu, #sidebar-nav, .main-nav')
            );
          };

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
              if (clicked.has(el) || isInElentraChrome(el)) continue;
              const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
              if (/logout|sign out|cancel|close|delete|submit|quiz|search|curriculum|courses|dashboard|calendar/.test(txt)) continue;
              if (sel === '.nav-tabs a' || sel === 'li[role="tab"]') {
                const hrefAttr = el.getAttribute('href') || '';
                // Only click in-page tab switches (#tab-...) or event resource tabs, never external page navigations!
                if (hrefAttr && !hrefAttr.startsWith('#') && !/section=resources/i.test(hrefAttr)) continue;
                if (txt.length > 0 && txt.length < 60) {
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

          const isElentraGlobalNavUrl = (u) => {
            if (!/elentra\\.schulich\\.uwo\\.ca/i.test(u)) return false;
            if (/file-event\\.php|file-course\\.php|link-event\\.php|link-course\\.php|\\/object\\/|resource_files\\?section=(view-file|download)/i.test(u)) {
              return false;
            }
            return /elentra\\.schulich\\.uwo\\.ca\\/(curriculum|courses|dashboard|calendar|events\\/?($|\\?|#)|assessments|evaluations|gradebook|clerkship|community\\/?$|admin|notices|polls|people|profile|logout|login|search|help|support|my-)/i.test(u) && !/\\/events\\?id=\\d+/i.test(u);
          };

          // 2. Scan hyperlinks INSIDE content (skipping Elentra header/nav/footer chrome!)
          for (const a of Array.from(document.querySelectorAll('a[href]'))) {
            if (isInElentraChrome(a)) continue;
            const href = a.href || '';
            const downloadAttr = (a.getAttribute('download') || '').trim();
            const text = (a.innerText || a.textContent || a.getAttribute('title') || a.getAttribute('aria-label') || '').trim();
            const container = a.closest('[class*="attachment"], [class*="file"], [class*="resource"], [class*="download"], .block-attachment');
            const containerText = (container?.innerText || '').trim();
            const isAttachmentBlock = Boolean(container && !container.closest('#event-details-container, body > .container'));
            const combined = (href + ' ' + text + ' ' + downloadAttr + ' ' + containerText).toLowerCase();

            if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href === window.location.href) continue;
            if (isElentraGlobalNavUrl(href)) continue;

            if (/panopto\\.com/i.test(href) && /(viewer|embed|sessions|pages|podcast|id=[a-f0-9-]{20,})/i.test(href)) {
              add(panoptoUrls, { url: href, label: text || 'Panopto Recording' });
            } else if (
              a.hasAttribute('download') ||
              /file-event\\.php|file-course\\.php|action=download|section=download|getfile|download=|viewfile|\\.pdf(\\?|#|$)|\\.pptx?(\\?|#|$)|\\.docx?(\\?|#|$)|\\.xlsx?(\\?|#|$)|\\.srt(\\?|#|$)|\\.vtt(\\?|#|$)/i.test(href) ||
              (container?.matches?.('.block-attachment, [class*="block-attachment"], [class*="attachment"]') && /^https?:/i.test(href) && !href.includes('#/lessons')) ||
              (/\\.(pdf|pptx?|docx?|xlsx?)\\b/i.test(downloadAttr + ' ' + text) && !href.includes('#/lessons')) ||
              (/\\bdownload\\s+(slides?|pdf|file|handout|ppt|pptx|doc|docx|notes|transcript|powerpoint|deck|worksheet|case)/i.test(text) && !href.includes('#/lessons'))
            ) {
              const firstLine = (containerText.split('\\n').map((s) => s.trim()).filter(Boolean)[0] || '').trim();
              const titleEl = container?.querySelector('[class*="filename"], [class*="title"], [class*="name"]');
              const titleElText = (titleEl?.innerText || titleEl?.textContent || '').replace(/\\s+/g, ' ').trim();
              const label =
                downloadAttr ||
                titleElText ||
                text.replace(/\\s+/g, ' ').trim() ||
                firstLine ||
                'Module Attachment';
              add(files, { url: href, label, refererUrl: window.location.href });
            } else if (
              /link-event\\.php|link-course\\.php|\\/object\\/|resource_files\\?section=view-file|rise\\.articulate|story\\.html|scorm|pressbooks|mediacommons|owl\\.uwo\\.ca|brightspace/i.test(href) ||
              /click here to begin|begin (the )?module|launch module|open module|start module|view module|go to module|access module|digital module|e-?module|watch (video|recording|lecture)|lecture recording|panopto/i.test(text)
            ) {
              const priority =
                /\\/object\\/|link-event\\.php|click here to begin|begin (the )?module|launch module|open module/i.test(href + ' ' + text)
                  ? 1
                  : 2;
              add(moduleLinks, { url: href, label: text || 'Module Link', priority });
            }
          }

          moduleLinks.sort((a, b) => (a.priority || 9) - (b.priority || 9));

          // 3. Scan <embed>, <object>, <iframe> (including lazy data-src!) for PDFs, Panopto, and nested modules
          for (const el of Array.from(document.querySelectorAll('embed[src], object[data], iframe[src], iframe[data-src]'))) {
            const src = el.src || el.data || el.getAttribute('data-src') || '';
            if (!src || src === 'about:blank') continue;
            if (/\\.pdf(\\?|#|$)|file-event\\.php/i.test(src)) {
              add(files, { url: src, label: el.title || 'Embedded PDF' });
            } else if (/panopto\\.com/i.test(src)) {
              add(panoptoUrls, { url: src, label: el.title || 'Embedded Panopto' });
            } else if (/elentra|module|rise|articulate|storyline|owl\\.uwo|scorm|schulich/i.test(src)) {
              add(moduleLinks, { url: src, label: el.title || 'Embedded Module' });
            }
          }

          // 3b. Catch Panopto URLs embedded inside Rise JSON/data attributes or inline HTML strings
          try {
            const html = (document.body?.innerHTML || '').slice(0, 400000);
            const rx = /https?:\\/\\/[^"'\\s<>\\\\]*panopto\\.com[^"'\\s<>\\\\]*(?:Embed\\.aspx|Viewer\\.aspx)[^"'\\s<>\\\\]*/gi;
            const matches = html.match(rx) || [];
            for (const rawMatch of matches.slice(0, 12)) {
              const decoded = rawMatch.replace(/&amp;/g, '&');
              if (/[?&]id=[a-f0-9-]{20,}/i.test(decoded)) {
                add(panoptoUrls, { url: decoded, label: 'Embedded Panopto Video' });
              }
            }
          } catch {}

          // 4. Extract clean structured visible text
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
      for (const p of res.panoptoUrls || []) {
        pushUnique(panoptoUrls, {
          url: toPanoptoViewerUrl(p.url),
          rawUrl: p.url,
          label: p.label,
        });
      }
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
      // Cross-origin destroyed frame or PDF plugin frame — safely skip
    }
  }

  return { files, panoptoUrls, moduleLinks, textBlocks };
}

/**
 * Walks an Articulate Rise 360 / Schulich HTML multi-lesson sidebar module (across main frame or iframe!),
 * collecting ONLY real lesson routes (`#/lessons/...` — never the `#/` course title overview link that caused
 * Lesson 1 "Slides" to be skipped!), clicking each lesson cleanly, expanding accordions/tabs, tagging EVERY
 * discovered attachment with its exact Rise sidebar `lessonLabel` (e.g. "Slides" vs "Case Reports"),
 * discovering ALL embedded Panopto videos, and capturing structured text (plus visual PDF ONLY for web-only modules!).
 */
export async function walkRiseModuleAndCapture(
  webContents,
  destDir,
  sessionTitle,
  options = { generateVisualPdf: true }
) {
  const frames = getAllFramesSafe(webContents);
  const discoveredFiles = [];
  const discoveredPanopto = [];
  const lessonSections = [];
  const seenFileUrls = new Set();
  const seenPanoptoUrls = new Set();
  const seenLessonHashes = new Set();

  let moduleFrame = null;
  let lessonList = [];
  let originalHash = '';

  for (const f of frames) {
    try {
      const info = await f.executeJavaScript(`
        (async () => {
          // 1. Expand any collapsed sidebar section toggles (e.g. RESOURCES / CONTENT) WITHOUT clicking #/ overview!
          const toggles = Array.from(
            document.querySelectorAll('.nav-sidebar button[aria-expanded="false"], [class*="sidebar"] button[aria-expanded="false"], .overview-sidebar button[aria-expanded="false"]')
          );
          for (const btn of toggles.slice(0, 12)) {
            try { btn.click(); } catch {}
          }
          if (toggles.length > 0) {
            await new Promise((r) => setTimeout(r, 250));
          }

          // 2. Strictly collect ONLY genuine Rise lesson links (#/lessons/...), deduped by exact hash!
          const anchors = Array.from(document.querySelectorAll('a[href*="#/lessons"]'));
          const lessons = [];
          const seen = new Set();
          for (const a of anchors) {
            const rawHref = a.getAttribute('href') || a.href || '';
            const hashIdx = rawHref.indexOf('#/lessons');
            if (hashIdx === -1) continue;
            const hash = rawHref.slice(hashIdx).split('?')[0];
            if (!hash || seen.has(hash)) continue;
            const rawText = (a.innerText || a.textContent || a.getAttribute('aria-label') || '')
              .replace(/\\s+/g, ' ')
              .trim();
            // Skip "Start Course" / "Resume Course" CTA buttons on overview page
            if (/^(start|resume|continue)(\\s+(course|module|lesson))?$/i.test(rawText)) continue;
            seen.add(hash);
            lessons.push({
              hash,
              label: rawText || ('Lesson ' + (lessons.length + 1)),
            });
          }

          return {
            lessons,
            originalHash: window.location.hash || '',
            hasOverviewLink: Boolean(document.querySelector('a[href="#/"], a[href="#"]')),
          };
        })();
      `);

      if (Array.isArray(info?.lessons) && info.lessons.length >= 1) {
        moduleFrame = f;
        lessonList = info.lessons.slice(0, 24);
        originalHash = String(info.originalHash || '');
        break;
      }
    } catch {
      // continue checking frames
    }
  }

  const recordDeepResults = (deep, lessonLabel, sectionKey) => {
    for (const fl of deep.files) {
      if (!seenFileUrls.has(fl.url)) {
        seenFileUrls.add(fl.url);
        discoveredFiles.push({
          ...fl,
          lessonLabel: lessonLabel || '',
        });
      }
    }
    for (const p of deep.panoptoUrls) {
      if (!seenPanoptoUrls.has(p.url)) {
        seenPanoptoUrls.add(p.url);
        discoveredPanopto.push(p);
      }
    }
    if (!seenLessonHashes.has(sectionKey)) {
      seenLessonHashes.add(sectionKey);
      const combinedLessonText = deep.textBlocks.map((b) => b.text).join('\n\n').trim();
      if (combinedLessonText.length > 40) {
        lessonSections.push(lessonLabel ? `=== ${lessonLabel} ===\n${combinedLessonText}` : combinedLessonText);
      }
    }
  };

  if (moduleFrame && lessonList.length >= 1) {
    // Capture current page first ONLY if it's the Course Overview (#/) containing learning objectives & author!
    if (!originalHash || originalHash === '#/' || originalHash === '#') {
      const overviewDeep = await extractDeepPageResources(webContents);
      recordDeepResults(overviewDeep, 'Module Overview & Objectives', '__overview__');
    }

    // Visit EVERY single Rise lesson by exact `#/lessons/...` hash (never skipping Lesson 1 "Slides"!)
    for (let i = 0; i < lessonList.length; i += 1) {
      const { hash, label } = lessonList[i];
      try {
        await moduleFrame.executeJavaScript(`
          (async () => {
            const targetHash = ${JSON.stringify(hash)};
            // Try clicking the exact sidebar anchor for this hash first (triggers Rise's React router cleanly)
            const matchingAnchors = Array.from(document.querySelectorAll('a[href*="#/lessons"]')).filter((a) => {
              const h = a.getAttribute('href') || a.href || '';
              return h.includes(targetHash);
            });
            const sidebarAnchor = matchingAnchors.find((a) => a.closest('[class*="sidebar"], nav')) || matchingAnchors[0];
            if (sidebarAnchor) {
              try { sidebarAnchor.click(); } catch {}
            }
            if (!window.location.hash.includes(targetHash)) {
              window.location.hash = targetHash;
            }

            // Wait up to 2.2s for hash + React lesson view to settle
            for (let t = 0; t < 11; t += 1) {
              if (window.location.hash.includes(targetHash)) break;
              await new Promise((r) => setTimeout(r, 200));
            }
            await new Promise((r) => setTimeout(r, 850));

            // Light scroll sweep so any lazy-rendered Rise blocks mount cleanly
            const scroller = document.querySelector('.page__content, .lesson-main, main') || document.scrollingElement;
            if (scroller && scroller.scrollHeight > scroller.clientHeight + 80) {
              scroller.scrollTop = Math.floor(scroller.scrollHeight * 0.5);
              await new Promise((r) => setTimeout(r, 180));
              scroller.scrollTop = scroller.scrollHeight;
              await new Promise((r) => setTimeout(r, 180));
              scroller.scrollTop = 0;
            }
          })();
        `);

        const deep = await extractDeepPageResources(webContents);
        recordDeepResults(deep, label, hash);
      } catch {
        // continue to next lesson
      }
    }

    // Also grab Module Overview objectives if we didn't start on #/
    if (!seenLessonHashes.has('__overview__')) {
      try {
        await moduleFrame.executeJavaScript(`
          (async () => {
            window.location.hash = '#/';
            await new Promise((r) => setTimeout(r, 750));
          })();
        `);
        const overviewDeep = await extractDeepPageResources(webContents);
        const overviewText = overviewDeep.textBlocks.map((b) => b.text).join('\n\n').trim();
        if (overviewText.length > 40) {
          // Prepend overview objectives right at the top of Module Content.txt!
          lessonSections.unshift(`=== Module Overview & Objectives ===\n${overviewText}`);
        }
      } catch {
        // non-fatal
      }
    }

    // Restore Kevin back to the exact lesson he was viewing!
    if (originalHash && originalHash.includes('#/lessons')) {
      try {
        await moduleFrame.executeJavaScript(`window.location.hash = ${JSON.stringify(originalHash)};`);
      } catch {
        // ignore
      }
    }
  } else {
    const deep = await extractDeepPageResources(webContents);
    recordDeepResults(deep, '', '__single__');
  }

  fs.mkdirSync(destDir, { recursive: true });
  let textFilePath = null;
  let pdfFilePath = null;

  const fullText = lessonSections.join('\n\n---\n\n').trim();
  if (fullText.length >= 120) {
    const txtName = sanitizeFileName(`${sessionTitle} - Module Content.txt`, 'module_content.txt');
    textFilePath = path.join(destDir, txtName);
    markManagedFilePath(textFilePath);
    fs.writeFileSync(textFilePath, fullText, 'utf8');
  }

  // Only generate visual printToPDF snapshot when explicitly requested AND no real downloadable files were found
  if (options?.generateVisualPdf && discoveredFiles.length === 0) {
    pdfFilePath = await generateVisualModulePdf(webContents, destDir, sessionTitle);
  }

  return {
    discoveredFiles,
    discoveredPanopto,
    textFilePath,
    pdfFilePath,
    lessonsWalked: Math.max(1, lessonList.length || lessonSections.length),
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

function parseSrtTextToCues(srtText = '') {
  const blocks = String(srtText || '').trim().split(/\r?\n\r?\n+/);
  const cues = [];
  for (const blk of blocks) {
    const lines = blk.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const arrowIdx = lines.findIndex((l) => l.includes('-->'));
    if (arrowIdx === -1) continue;
    const startMatch = lines[arrowIdx].match(/^(\d{1,2}:\d{2}:\d{2})/);
    const text = lines.slice(arrowIdx + 1).join(' ').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    cues.push({
      startSecs: startMatch ? (parseTimeStrToSecs(startMatch[1]) ?? 0) : 0,
      text,
    });
  }
  return cues;
}

/**
 * Scrapes Panopto's captions from any Panopto frame (best on FULL `Viewer.aspx?id=<UUID>`):
 *   Strategy A1: Panopto's authenticated `/Panopto/Pages/Viewer/DeliveryInfo.aspx` JSON API (auto-detecting language!)
 *   Strategy A2: Authenticated `/Panopto/Pages/Transcription/GenerateSRT.ashx` from inside the Panopto origin
 *   Strategy B:  Click Captions/Transcript sidebar tab in Panopto Full Viewer DOM & collect rows across virtual scroll!
 */
export async function scrapePanoptoCaptionsFromWebContents(webContents) {
  const frames = getAllFramesSafe(webContents);

  for (const frame of frames) {
    const url = String(frame.url || '');
    if (!/panopto/i.test(url)) continue;

    try {
      const deliveryId = extractPanoptoDeliveryId(url);

      // Strategy A1 & A2: Query Panopto's own authenticated Viewer endpoints from INSIDE the Panopto origin
      if (deliveryId) {
        const apiResult = await frame.executeJavaScript(`
          (async () => {
            const deliveryId = ${JSON.stringify(deliveryId)};

            const extractArr = (data) => {
              const arr = Array.isArray(data) ? data : (data?.Captions || data?.captions || null);
              if (!Array.isArray(arr) || arr.length === 0) return null;
              const cleaned = arr
                .map((c) => ({
                  startSecs: typeof c.Time === 'number' ? c.Time : (typeof c.time === 'number' ? c.time : 0),
                  text: String(c.Caption || c.caption || c.Text || c.text || '').replace(/\\s+/g, ' ').trim(),
                }))
                .filter((c) => c.text.length > 0);
              return cleaned.length >= 2 ? cleaned : null;
            };

            const postDeliveryInfo = async (params) => {
              const form = new URLSearchParams(params);
              const res = await fetch('/Panopto/Pages/Viewer/DeliveryInfo.aspx', {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
                body: form.toString(),
              });
              if (!res.ok) return null;
              try {
                return await res.json();
              } catch {
                return null;
              }
            };

            try {
              // 1. Try default caption language (omitting language param)
              let cues = extractArr(await postDeliveryInfo({ deliveryId, getCaptions: 'true', responseType: 'json' }));
              if (cues) return { kind: 'cues', cues };

              // 2. Try explicit language=0 (US English) and language=1 (UK/CA/ASR)
              for (const lang of ['0', '1', '2']) {
                cues = extractArr(await postDeliveryInfo({ deliveryId, getCaptions: 'true', language: lang, responseType: 'json' }));
                if (cues) return { kind: 'cues', cues };
              }

              // 3. Ask DeliveryInfo for AvailableLanguages and try each listed language
              const meta = await postDeliveryInfo({ deliveryId, responseType: 'json' });
              const langs = meta?.Delivery?.AvailableLanguages || meta?.AvailableLanguages || [];
              if (Array.isArray(langs)) {
                for (const l of langs.slice(0, 5)) {
                  const langId = typeof l === 'object' ? (l.Id ?? l.Language ?? l.id) : l;
                  if (langId === undefined || langId === null) continue;
                  cues = extractArr(await postDeliveryInfo({
                    deliveryId,
                    getCaptions: 'true',
                    language: String(langId),
                    responseType: 'json',
                  }));
                  if (cues) return { kind: 'cues', cues };
                }
              }

              // 4. Try same-origin GenerateSRT.ashx with browser cookies/referer
              for (const qs of ['?id=' + encodeURIComponent(deliveryId), '?id=' + encodeURIComponent(deliveryId) + '&language=0']) {
                const srtRes = await fetch('/Panopto/Pages/Transcription/GenerateSRT.ashx' + qs, {
                  method: 'GET',
                  credentials: 'include',
                });
                if (srtRes.ok) {
                  const txt = await srtRes.text();
                  if (txt && txt.includes('-->')) return { kind: 'srt', srtText: txt };
                }
              }
            } catch {}
            return null;
          })();
        `);

        if (apiResult?.kind === 'cues' && Array.isArray(apiResult.cues) && apiResult.cues.length >= 2) {
          return {
            panoptoUrl: toPanoptoViewerUrl(url),
            cues: apiResult.cues,
            srtText: cuesToSrtString(apiResult.cues),
          };
        }
        if (apiResult?.kind === 'srt' && apiResult.srtText) {
          const parsed = parseSrtTextToCues(apiResult.srtText);
          if (parsed.length >= 2) {
            return {
              panoptoUrl: toPanoptoViewerUrl(url),
              cues: parsed,
              srtText: apiResult.srtText,
            };
          }
        }
      }

      // Strategy B: Click the Captions sidebar tab in Panopto Full Viewer DOM & collect rows across virtual scroll!
      const rawCues = await frame.executeJavaScript(`
        (async () => {
          const tabCandidates = [
            document.querySelector('#transcriptTabHeader'),
            document.querySelector('#captionsTabHeader'),
            document.querySelector('[data-tab="captions"]'),
            document.querySelector('button[aria-label*="Caption" i]'),
            document.querySelector('[title*="Caption" i]'),
            ...Array.from(document.querySelectorAll('[role="tab"], .event-tab-header, button')).filter((el) =>
              /^(captions|transcript)$/i.test((el.innerText || el.textContent || '').trim())
            ),
          ].filter(Boolean);

          for (const btn of tabCandidates.slice(0, 3)) {
            try { btn.click(); } catch {}
          }

          const rowSelectors = [
            '#transcriptTabPane .index-event-row',
            '#transcriptTabPane li',
            'ul.event-tab-list li',
            '.index-event-row',
            '[class*="transcript-row" i]',
            '[class*="caption-row" i]',
          ];

          // Wait up to 3.5 seconds for Captions DOM rows to hydrate
          for (let attempt = 0; attempt < 10; attempt += 1) {
            const hasRows = rowSelectors.some((sel) => document.querySelectorAll(sel).length >= 2);
            if (hasRows) break;
            await new Promise((r) => setTimeout(r, 350));
          }

          const cues = [];
          const seen = new Set();

          const harvestVisibleRows = () => {
            for (const sel of rowSelectors) {
              const rows = Array.from(document.querySelectorAll(sel));
              if (rows.length === 0) continue;
              let foundInSel = 0;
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
                  foundInSel += 1;
                  const key = tm + '|' + txt;
                  if (!seen.has(key)) {
                    seen.add(key);
                    cues.push({ timeStr: tm, text: txt });
                  }
                }
              }
              if (foundInSel >= 2) break;
            }
          };

          harvestVisibleRows();

          // Scroll through virtualized caption pane collecting cues at EVERY step!
          const scroller =
            document.querySelector('#transcriptTabPane .event-tab-scroll-pane, #transcriptTabPane, .event-tab-list, [class*="transcript" i], [class*="caption" i]');
          if (scroller && scroller.scrollHeight > scroller.clientHeight + 20) {
            const step = Math.max(240, Math.floor(scroller.clientHeight * 0.75));
            for (let y = 0; y <= scroller.scrollHeight + step; y += step) {
              scroller.scrollTop = y;
              await new Promise((r) => setTimeout(r, 110));
              harvestVisibleRows();
            }
            scroller.scrollTop = 0;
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
            panoptoUrl: toPanoptoViewerUrl(url),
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
 * ALWAYS converts an embedded `Embed.aspx?id=...` URL into the FULL Panopto `Viewer.aspx?id=...` URL,
 * opens it in a hidden authenticated `persist:schulich` Chromium window, waits for any SAML/OIDC SSO
 * bounce to settle, and extracts ALL timestamped captions!
 */
export async function openAndScrapePanoptoCaptions(partition, panoptoUrl, destDir, sessionTitle) {
  const fullViewerUrl = toPanoptoViewerUrl(panoptoUrl);
  if (!fullViewerUrl) return null;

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
    await win.loadURL(fullViewerUrl).catch(() => {});

    // Wait up to 12 seconds for any Western/Microsoft SAML SSO bounce to land back on Panopto Viewer
    let landedOnPanopto = false;
    let looksLikeInteractiveLogin = false;
    for (let i = 0; i < 20; i += 1) {
      if (win.isDestroyed()) return null;
      const curUrl = String(win.webContents.getURL() || '');
      const isLoginHost = /login\.microsoftonline|idp\.uwo|shibboleth|duosecurity|\/Panopto\/Pages\/Auth\/Login/i.test(curUrl);
      if (/panopto\.com/i.test(curUrl) && !isLoginHost) {
        landedOnPanopto = true;
        break;
      }
      if (isLoginHost && i >= 8) {
        looksLikeInteractiveLogin = true;
      }
      await new Promise((r) => setTimeout(r, 600));
    }

    if (!landedOnPanopto) {
      return {
        needsAuth: true,
        panoptoUrl: fullViewerUrl,
        reason: looksLikeInteractiveLogin
          ? 'Panopto requires a quick Western SSO sign-in'
          : 'Panopto Viewer did not finish authenticating in time',
      };
    }

    // Allow Panopto Viewer React/jQuery captions widget to finish loading
    await new Promise((r) => setTimeout(r, 2200));

    let scraped = await scrapePanoptoCaptionsFromWebContents(win.webContents);
    if (!scraped || !scraped.srtText) {
      await new Promise((r) => setTimeout(r, 2500));
      scraped = await scrapePanoptoCaptionsFromWebContents(win.webContents);
    }

    if (!scraped || !scraped.srtText) {
      return {
        needsAuth: false,
        noCaptionsFound: true,
        panoptoUrl: fullViewerUrl,
      };
    }

    fs.mkdirSync(destDir, { recursive: true });
    const safeName = sanitizeFileName(`${sessionTitle}_panopto.srt`, 'panopto_captions.srt');
    const fullPath = path.join(destDir, safeName);
    markManagedFilePath(fullPath);
    fs.writeFileSync(fullPath, scraped.srtText, 'utf8');

    return {
      localPath: fullPath,
      fileName: safeName,
      cueCount: scraped.cues.length,
      panoptoUrl: fullViewerUrl,
    };
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
}
