// Zero-AI, Deterministic Schulich Elentra / Rise 360 / Panopto Grabber for Vivaldi
// Uses Kevin's real authenticated Vivaldi cookies across ALL frames (including cross-origin iframes)
// with 0 Gemini API calls (0 Google AI Studio quota!).

const KEVIN_OS_API = 'https://kevin-os-xr4m.vercel.app';
const DESKTOP_BRIDGE_URL = 'http://127.0.0.1:43127';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function withTimeout(promise, ms, label = 'Operation') {
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

function formatBytesShort(bytes = 0) {
  const n = Number(bytes || 0);
  if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}

export function extractPanoptoDeliveryId(rawUrl = '') {
  const s = String(rawUrl || '');
  const idParam = s.match(/[?&](?:id|deliveryId|sessionId)=([a-f0-9-]{20,})/i);
  if (idParam) return idParam[1];
  const pathUuid = s.match(/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i);
  return pathUuid ? pathUuid[1] : null;
}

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

export function sanitizeFileName(name, fallback = 'document.pdf') {
  const cleaned = String(name || '')
    .replace(/[<>:"/\\|?*\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 110);
  return cleaned || fallback;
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

function cuesToSrtString(cues) {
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

function normalizeTitleTokens(str = '') {
  return String(str || '')
    .toLowerCase()
    .replace(/\(\s*\d+\s*(?:min|mins|minutes?)\s*\)/gi, ' ')
    .replace(/\b(elentra|schulich|western|uwo|articulate|rise|module|online|lecture|overview|slides|panopto)\b/gi, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
}

export function findBestSessionMatch(sessions = [], url = '', candidateTitles = []) {
  if (!Array.isArray(sessions) || sessions.length === 0) return null;

  // 1. Exact Elentra Event ID match (?id=71479)
  const evMatch = String(url || '').match(/events\?[^#]*\bid=(\d+)/i);
  if (evMatch) {
    const idNeedle = `id=${evMatch[1]}`;
    const exact = sessions.find((s) => String(s.elentra_url || '').includes(idNeedle));
    if (exact) return exact;
  }

  // 2. Token overlap across candidate page/H1/course titles
  const combinedText = candidateTitles.filter(Boolean).join(' ');
  const queryTokens = Array.from(new Set(normalizeTitleTokens(combinedText)));
  if (queryTokens.length === 0) return null;

  let best = null;
  let bestScore = 0;

  for (const s of sessions) {
    const sTokens = Array.from(new Set(normalizeTitleTokens(s.title || '')));
    if (sTokens.length === 0) continue;
    let hits = 0;
    for (const t of sTokens) {
      if (queryTokens.includes(t)) hits += 1;
    }
    const recall = hits / sTokens.length;
    const precision = hits / Math.max(1, queryTokens.length);
    const score = recall * 0.72 + precision * 0.28;
    if (hits >= 2 && score > bestScore) {
      bestScore = score;
      best = s;
    } else if (sTokens.length === 1 && hits === 1 && recall === 1 && score > bestScore) {
      bestScore = score;
      best = s;
    }
  }

  return bestScore >= 0.45 ? best : null;
}

async function checkBridgeOnline() {
  try {
    const res = await fetch(`${DESKTOP_BRIDGE_URL}/health`, { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    return Boolean(res.ok && data?.ok);
  } catch {
    return false;
  }
}

async function waitForTabComplete(tabId, timeoutMs = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete') {
        await sleep(500);
        return tab;
      }
    } catch {
      return null;
    }
    await sleep(300);
  }
  try {
    return await chrome.tabs.get(tabId);
  } catch {
    return null;
  }
}

// ============================================================================
// SELF-CONTAINED INJECTED FRAME FUNCTIONS (NO OUTER CLOSURES!)
// ============================================================================

/**
 * Injected into EVERY frame (`allFrames: true`):
 * Expands accordions/tabs, collects downloadable file links (PDF/PPTX/DOCX/Rise assets/file-event.php),
 * Panopto URLs (iframe/anchor/inline HTML/JSON/Resource Timing), module launch links, and clean text.
 */
async function injectedScanFrameResources() {
  const url = window.location.href || '';
  if (!url || url === 'about:blank' || url.startsWith('data:') || url.startsWith('chrome')) {
    return null;
  }

  const isInElentraChrome = (el) => {
    if (!/elentra\.schulich\.uwo\.ca/i.test(window.location.hostname) || /\/object\//i.test(window.location.pathname)) {
      return false;
    }
    return Boolean(
      el.closest(
        'header, footer, nav:not(.nav-tabs), .navbar, #navigation, #header, #footer, .elentra-nav, .breadcrumb, .breadcrumbs, .user-menu, #sidebar-nav, .main-nav'
      )
    );
  };

  // 1. Expand Elentra tabs & Rise 360 accordions/tabs/flip-cards/<details>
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
      if (el.closest('[class*="sidebar"], .overview-sidebar, .nav-sidebar')) continue;
      const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
      if (/logout|sign out|cancel|close|delete|submit|quiz|search|curriculum|courses|dashboard|calendar/.test(txt)) continue;
      if (sel === '.nav-tabs a' || sel === 'li[role="tab"]') {
        const hrefAttr = el.getAttribute('href') || '';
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
    await new Promise((r) => setTimeout(r, 400));
  }

  const files = [];
  const panoptoUrls = [];
  const moduleLinks = [];
  const seen = new Set();

  const add = (arr, item) => {
    if (!item?.url || seen.has(item.url)) return;
    seen.add(item.url);
    arr.push(item);
  };

  // Frame itself may be Panopto or PDF
  if (/panopto\.com/i.test(url) && /(viewer|embed|sessions|pages|podcast|id=[a-f0-9-]{20,})/i.test(url)) {
    add(panoptoUrls, { url, label: document.title || 'Embedded Panopto Video' });
  }
  if (/\.pdf(\?|#|$)|file-event\.php/i.test(url)) {
    add(files, { url, label: document.title || 'Embedded PDF', refererUrl: url });
  }

  const isElentraGlobalNavUrl = (u) => {
    if (!/elentra\.schulich\.uwo\.ca/i.test(u)) return false;
    if (/file-event\.php|file-course\.php|link-event\.php|link-course\.php|\/object\/|resource_files\?section=(view-file|download)/i.test(u)) {
      return false;
    }
    return (
      /elentra\.schulich\.uwo\.ca\/(curriculum|courses|dashboard|calendar|events\/?($|\?|#)|assessments|evaluations|gradebook|clerkship|community\/?$|admin|notices|polls|people|profile|logout|login|search|help|support|my-)/i.test(
        u
      ) && !/\/events\?id=\d+/i.test(u)
    );
  };

  // 2. Scan hyperlinks inside page content
  for (const a of Array.from(document.querySelectorAll('a[href]'))) {
    if (isInElentraChrome(a)) continue;
    const href = a.href || '';
    const downloadAttr = (a.getAttribute('download') || '').trim();
    const text = (a.innerText || a.textContent || a.getAttribute('title') || a.getAttribute('aria-label') || '').trim();
    const container = a.closest(
      '[class*="attachment"], [class*="file"], [class*="resource"], [class*="download"], .block-attachment'
    );
    const containerText = (container?.innerText || '').trim();

    if (!href || href.startsWith('javascript:') || href.startsWith('mailto:') || href === url) continue;
    if (isElentraGlobalNavUrl(href)) continue;

    if (/panopto\.com/i.test(href) && /(viewer|embed|sessions|pages|podcast|id=[a-f0-9-]{20,})/i.test(href)) {
      add(panoptoUrls, { url: href, label: text || 'Panopto Recording' });
    } else if (
      a.hasAttribute('download') ||
      /file-event\.php|file-course\.php|action=download|section=download|getfile|download=|viewfile|\.pdf(\?|#|$)|\.pptx?(\?|#|$)|\.docx?(\?|#|$)|\.xlsx?(\?|#|$)|\.srt(\?|#|$)|\.vtt(\?|#|$)/i.test(
        href
      ) ||
      (container?.matches?.('.block-attachment, [class*="block-attachment"], [class*="attachment"]') &&
        /^https?:/i.test(href) &&
        !href.includes('#/lessons')) ||
      (/\.(pdf|pptx?|docx?|xlsx?)\b/i.test(`${downloadAttr} ${text}`) && !href.includes('#/lessons')) ||
      (/\bdownload\s+(slides?|pdf|file|handout|ppt|pptx|doc|docx|notes|transcript|powerpoint|deck|worksheet|case)/i.test(
        text
      ) &&
        !href.includes('#/lessons'))
    ) {
      const firstLine = (
        containerText
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean)[0] || ''
      ).trim();
      const titleEl = container?.querySelector('[class*="filename"], [class*="title"], [class*="name"]');
      const titleElText = (titleEl?.innerText || titleEl?.textContent || '').replace(/\s+/g, ' ').trim();
      const label =
        downloadAttr ||
        titleElText ||
        text.replace(/\s+/g, ' ').trim() ||
        firstLine ||
        'Module Attachment';
      add(files, { url: href, label, refererUrl: url });
    } else if (
      /link-event\.php|link-course\.php|\/object\/|resource_files\?section=view-file|rise\.articulate|story\.html|scorm|pressbooks|mediacommons|owl\.uwo\.ca|brightspace/i.test(
        href
      ) ||
      /click here to begin|begin (the )?module|launch module|open module|start module|view module|go to module|access module|digital module|e-?module|watch (video|recording|lecture)|lecture recording|panopto/i.test(
        text
      )
    ) {
      const priority =
        /\/object\/|link-event\.php|click here to begin|begin (the )?module|launch module|open module/i.test(
          `${href} ${text}`
        )
          ? 1
          : 2;
      add(moduleLinks, { url: href, label: text || 'Module Link', priority });
    }
  }

  moduleLinks.sort((a, b) => (a.priority || 9) - (b.priority || 9));

  // 3. Scan <embed>, <object>, <iframe> (including lazy data-src!)
  for (const el of Array.from(document.querySelectorAll('embed[src], object[data], iframe[src], iframe[data-src]'))) {
    const src = el.src || el.data || el.getAttribute('data-src') || '';
    if (!src || src === 'about:blank') continue;
    if (/\.pdf(\?|#|$)|file-event\.php/i.test(src)) {
      add(files, { url: src, label: el.title || 'Embedded PDF', refererUrl: url });
    } else if (/panopto\.com/i.test(src)) {
      add(panoptoUrls, { url: src, label: el.title || 'Embedded Panopto' });
    } else if (/elentra|module|rise|articulate|storyline|owl\.uwo|scorm|schulich/i.test(src)) {
      add(moduleLinks, { url: src, label: el.title || 'Embedded Module', priority: 2 });
    }
  }

  // 4. Catch Panopto URLs embedded inside Rise JSON / data attributes / inline HTML (including escaped \/)
  try {
    const html = (document.body?.innerHTML || '').slice(0, 600000).replace(/\\\//g, '/');
    const rx = /https?:\/\/[^"'\s<>\\]*panopto\.com[^"'\s<>\\]*(?:Embed\.aspx|Viewer\.aspx)[^"'\s<>\\]*/gi;
    const matches = html.match(rx) || [];
    for (const rawMatch of matches.slice(0, 20)) {
      const decoded = rawMatch.replace(/&amp;/g, '&');
      if (/[?&]id=[a-f0-9-]{20,}/i.test(decoded)) {
        add(panoptoUrls, { url: decoded, label: 'Embedded Panopto Video' });
      }
    }
  } catch {}

  // 5. Catch any Panopto URLs loaded via Performance Resource Timing
  try {
    const entries = performance.getEntriesByType('resource') || [];
    for (const e of entries) {
      const name = String(e?.name || '');
      if (/panopto\.com/i.test(name) && /[?&]id=[a-f0-9-]{20,}/i.test(name)) {
        add(panoptoUrls, { url: name, label: 'Loaded Panopto Video' });
      }
    }
  } catch {}

  // 6. Count JS-only attachment buttons (if any exist without href)
  let jsAttachmentButtons = 0;
  try {
    const btns = document.querySelectorAll('.block-attachment button, [class*="attachment"] button');
    jsAttachmentButtons = btns.length;
  } catch {}

  // 7. Extract clean structured visible text & heading title
  const h1Text = (document.querySelector('h1, .course-title, .overview__title, .nav-sidebar-header__title')?.innerText || '')
    .replace(/\s+/g, ' ')
    .trim();

  const mainRoot =
    document.querySelector(
      'main, article, .lesson-main, .page__content, .blocks-lesson, #content, .event-content, .content'
    ) || document.body;

  const lines = [];
  if (mainRoot) {
    const clone = mainRoot.cloneNode(true);
    for (const rm of clone.querySelectorAll(
      'script, style, noscript, svg, nav, header, footer, .nav-sidebar, .overview-sidebar, #__kevin_os_copilot_hud, #__kevin_os_som_layer'
    )) {
      rm.remove();
    }
    const blocks = clone.querySelectorAll('h1, h2, h3, h4, p, li, tr, blockquote, figcaption');
    if (blocks.length > 0) {
      for (const b of Array.from(blocks).slice(0, 700)) {
        const t = (b.innerText || b.textContent || '').replace(/\s+/g, ' ').trim();
        if (!t || t.length < 2) continue;
        const tag = b.tagName.toLowerCase();
        if (tag === 'h1') lines.push(`# ${t}`);
        else if (tag === 'h2') lines.push(`## ${t}`);
        else if (tag === 'h3' || tag === 'h4') lines.push(`### ${t}`);
        else if (tag === 'li') lines.push(`- ${t}`);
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

  return {
    title: document.title || '',
    h1Title: h1Text,
    url,
    files,
    panoptoUrls,
    moduleLinks,
    jsAttachmentButtons,
    text: deduped.join('\n'),
  };
}

/**
 * Injected across frames to locate the Articulate Rise 360 sidebar & list all `#/lessons/...` items!
 */
async function injectedDiscoverRiseLessons() {
  const toggles = Array.from(
    document.querySelectorAll(
      '.nav-sidebar button[aria-expanded="false"], [class*="sidebar"] button[aria-expanded="false"], .overview-sidebar button[aria-expanded="false"]'
    )
  );
  for (const btn of toggles.slice(0, 15)) {
    try { btn.click(); } catch {}
  }
  if (toggles.length > 0) {
    await new Promise((r) => setTimeout(r, 260));
  }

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
      .replace(/\s+/g, ' ')
      .trim();
    if (/^(start|resume|continue)(\s+(course|module|lesson))?$/i.test(rawText)) continue;
    seen.add(hash);
    lessons.push({
      hash,
      label: rawText || `Lesson ${lessons.length + 1}`,
    });
  }

  const courseTitle = (
    document.querySelector('.nav-sidebar-header__title, .overview__title, .course-title, h1')?.innerText ||
    document.title ||
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();

  return {
    lessons,
    originalHash: window.location.hash || '',
    courseTitle,
    url: window.location.href || '',
  };
}

/**
 * Injected into the specific Rise 360 frame to switch cleanly to a lesson hash & settle lazy blocks/iframes.
 */
async function injectedNavigateRiseHash(targetHash) {
  const matchingAnchors = Array.from(document.querySelectorAll('a[href*="#/lessons"]')).filter((a) => {
    const h = a.getAttribute('href') || a.href || '';
    return h.includes(targetHash);
  });
  const sidebarAnchor = matchingAnchors.find((a) => a.closest('[class*="sidebar"], nav')) || matchingAnchors[0];
  if (sidebarAnchor) {
    try { sidebarAnchor.click(); } catch {}
  }
  if (targetHash === '#/' || !window.location.hash.includes(targetHash)) {
    window.location.hash = targetHash;
  }

  for (let t = 0; t < 12; t += 1) {
    if (targetHash === '#/' ? (!window.location.hash || window.location.hash === '#/') : window.location.hash.includes(targetHash)) {
      break;
    }
    await new Promise((r) => setTimeout(r, 180));
  }
  await new Promise((r) => setTimeout(r, 950));

  // Scroll through lesson so lazy iframes (Panopto embeds) & attachment blocks mount cleanly!
  const scroller = document.querySelector('.page__content, .lesson-main, main') || document.scrollingElement;
  if (scroller && scroller.scrollHeight > scroller.clientHeight + 80) {
    scroller.scrollTop = Math.floor(scroller.scrollHeight * 0.45);
    await new Promise((r) => setTimeout(r, 240));
    scroller.scrollTop = scroller.scrollHeight;
    await new Promise((r) => setTimeout(r, 240));
    scroller.scrollTop = 0;
  }
  await new Promise((r) => setTimeout(r, 350));
  return window.location.hash || '';
}

/**
 * Injected into the exact authenticated frame where a file link lives:
 * Fetches the file binary using Vivaldi's real cookies & returns base64 + real filename!
 */
async function injectedFetchFileAsBase64(fileUrl, preferredName) {
  try {
    const res = await fetch(fileUrl, { method: 'GET', credentials: 'include', redirect: 'follow' });
    if (!res.ok) {
      return { ok: false, error: `HTTP ${res.status}` };
    }
    const contentType = String(res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html') || contentType.includes('application/xhtml')) {
      return { ok: false, error: 'HTML page (not a downloadable binary)', isHtml: true };
    }

    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 150) {
      return { ok: false, error: 'Downloaded file was empty' };
    }
    if (buf.byteLength > 45 * 1024 * 1024) {
      return { ok: false, error: 'File larger than 45 MB (fallback to browser download)', tooLarge: true };
    }

    const bytes = new Uint8Array(buf);
    const headStr = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 256));
    if (/^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(headStr)) {
      return { ok: false, error: 'HTML response body (login wall or viewer wrapper)', isHtml: true };
    }

    // Parse Content-Disposition filename if present
    const cd = String(res.headers.get('content-disposition') || '');
    const cdMatch =
      cd.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i) ||
      cd.match(/filename\s*=\s*"([^"\r\n]+)"/i) ||
      cd.match(/filename\s*=\s*([^;\r\n]+)/i);

    let urlBase = '';
    try {
      const p = new URL(res.url || fileUrl).pathname;
      urlBase = decodeURIComponent(p.split('/').pop() || '');
    } catch {}

    let fileName = '';
    if (cdMatch) {
      try {
        fileName = decodeURIComponent(cdMatch[1].trim().replace(/^["']|["']$/g, ''));
      } catch {
        fileName = cdMatch[1].trim().replace(/^["']|["']$/g, '');
      }
    }
    if (!fileName || /^(file-event\.php|download|viewfile|getfile)/i.test(fileName)) {
      fileName = preferredName || urlBase || 'document';
    }

    // Chunked Uint8Array -> base64 (safe up to 45MB without call stack overflow!)
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode.apply(null, sub);
    }
    const base64Data = btoa(binary);

    return {
      ok: true,
      base64Data,
      fileName,
      contentType,
      size: bytes.length,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Frame fetch failed' };
  }
}

/**
 * Injected into a Panopto frame/tab to pull timestamped captions via:
 *   1) POST /Panopto/Pages/Viewer/DeliveryInfo.aspx (auto-detecting language!)
 *   2) GET /Panopto/Pages/Transcription/GenerateSRT.ashx
 *   3) DOM click Captions sidebar tab + virtualized scroll scrape
 */
async function injectedScrapePanoptoCaptions(deliveryIdHint) {
  const url = window.location.href || '';
  if (!/panopto/i.test(url)) return null;

  const extractId = (u) => {
    const m = String(u || '').match(/[?&](?:id|deliveryId|sessionId)=([a-f0-9-]{20,})/i);
    if (m) return m[1];
    const u2 = String(u || '').match(/([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})/i);
    return u2 ? u2[1] : null;
  };

  const deliveryId = deliveryIdHint || extractId(url);
  const videoTitle = (
    document.querySelector('#deliveryTitle, .delivery-title, h1')?.innerText ||
    document.title ||
    ''
  )
    .replace(/\s*[-|–]\s*Panopto.*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (deliveryId) {
    const extractArr = (data) => {
      const arr = Array.isArray(data) ? data : data?.Captions || data?.captions || null;
      if (!Array.isArray(arr) || arr.length === 0) return null;
      const cleaned = arr
        .map((c) => ({
          startSecs: typeof c.Time === 'number' ? c.Time : typeof c.time === 'number' ? c.time : 0,
          text: String(c.Caption || c.caption || c.Text || c.text || '').replace(/\s+/g, ' ').trim(),
        }))
        .filter((c) => c.text.length > 0);
      return cleaned.length >= 2 ? cleaned : null;
    };

    const postDeliveryInfo = async (params) => {
      try {
        const form = new URLSearchParams(params);
        const res = await fetch('/Panopto/Pages/Viewer/DeliveryInfo.aspx', {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
          body: form.toString(),
        });
        if (!res.ok) return null;
        return await res.json();
      } catch {
        return null;
      }
    };

    // 1. Default language
    let cues = extractArr(await postDeliveryInfo({ deliveryId, getCaptions: 'true', responseType: 'json' }));
    if (cues) return { kind: 'cues', cues, videoTitle, url };

    // 2. Explicit languages 0, 1, 2
    for (const lang of ['0', '1', '2']) {
      cues = extractArr(await postDeliveryInfo({ deliveryId, getCaptions: 'true', language: lang, responseType: 'json' }));
      if (cues) return { kind: 'cues', cues, videoTitle, url };
    }

    // 3. AvailableLanguages discovery
    const meta = await postDeliveryInfo({ deliveryId, responseType: 'json' });
    const metaTitle = String(meta?.Delivery?.SessionName || videoTitle || '').trim();
    const langs = meta?.Delivery?.AvailableLanguages || meta?.AvailableLanguages || [];
    if (Array.isArray(langs)) {
      for (const l of langs.slice(0, 6)) {
        const langId = typeof l === 'object' ? (l.Id ?? l.Language ?? l.id) : l;
        if (langId === undefined || langId === null) continue;
        cues = extractArr(
          await postDeliveryInfo({ deliveryId, getCaptions: 'true', language: String(langId), responseType: 'json' })
        );
        if (cues) return { kind: 'cues', cues, videoTitle: metaTitle, url };
      }
    }

    // 4. GenerateSRT.ashx direct endpoint
    for (const qs of [`?id=${encodeURIComponent(deliveryId)}`, `?id=${encodeURIComponent(deliveryId)}&language=0`]) {
      try {
        const srtRes = await fetch(`/Panopto/Pages/Transcription/GenerateSRT.ashx${qs}`, {
          method: 'GET',
          credentials: 'include',
        });
        if (srtRes.ok) {
          const txt = await srtRes.text();
          if (txt && txt.includes('-->')) {
            return { kind: 'srt', srtText: txt, videoTitle: metaTitle, url };
          }
        }
      } catch {}
    }
  }

  // 5. Fallback: Click Captions tab in Panopto Full Viewer DOM & scroll rows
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

  for (let attempt = 0; attempt < 10; attempt += 1) {
    const hasRows = rowSelectors.some((sel) => document.querySelectorAll(sel).length >= 2);
    if (hasRows) break;
    await new Promise((r) => setTimeout(r, 350));
  }

  const rawCues = [];
  const seen = new Set();

  const harvest = () => {
    for (const sel of rowSelectors) {
      const rows = Array.from(document.querySelectorAll(sel));
      if (rows.length === 0) continue;
      let found = 0;
      for (const row of rows) {
        const textEl =
          row.querySelector('.event-text, [class*="event-text"], [class*="caption-text"], span:first-child') || row;
        const timeEl = row.querySelector('.event-time, [class*="event-time"], [class*="timestamp"], time');
        let txt = (textEl.innerText || textEl.textContent || '').replace(/\s+/g, ' ').trim();
        let tm = (timeEl?.innerText || timeEl?.textContent || '').trim();
        if (!tm) {
          const rowFull = (row.innerText || row.textContent || '').trim();
          const m = rowFull.match(/(\d{1,2}:\d{2}(?::\d{2})?)/);
          if (m) {
            tm = m[1];
            txt = rowFull.replace(m[1], '').replace(/\s+/g, ' ').trim();
          }
        } else {
          txt = txt.replace(tm, '').replace(/\s+/g, ' ').trim();
        }
        if (tm && txt && txt.length >= 2) {
          found += 1;
          const key = `${tm}|${txt}`;
          if (!seen.has(key)) {
            seen.add(key);
            rawCues.push({ timeStr: tm, text: txt });
          }
        }
      }
      if (found >= 2) break;
    }
  };

  harvest();
  const scroller = document.querySelector(
    '#transcriptTabPane .event-tab-scroll-pane, #transcriptTabPane, .event-tab-list, [class*="transcript" i], [class*="caption" i]'
  );
  if (scroller && scroller.scrollHeight > scroller.clientHeight + 20) {
    const step = Math.max(240, Math.floor(scroller.clientHeight * 0.75));
    for (let y = 0; y <= scroller.scrollHeight + step; y += step) {
      scroller.scrollTop = y;
      await new Promise((r) => setTimeout(r, 110));
      harvest();
    }
    scroller.scrollTop = 0;
  }

  if (rawCues.length >= 2) {
    return { kind: 'dom_cues', rawCues, videoTitle, url };
  }
  return null;
}

// ============================================================================
// CLOUD FALLBACK UPLOADERS (When Desktop Bridge is offline, e.g. MacBook!)
// ============================================================================

function base64ToUint8Array(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

async function uploadBinaryToKevinOsCloud({ base64Data, fileName, contentType, sessionId, category }) {
  const bytes = base64ToUint8Array(base64Data);
  const safeName = sanitizeFileName(fileName, 'document.pdf');

  // Files <= 3.4 MB: direct multipart FormData to /api/school/materials/upload
  if (bytes.byteLength <= 3.4 * 1024 * 1024) {
    const form = new FormData();
    form.append('file', new Blob([bytes], { type: contentType || 'application/octet-stream' }), safeName);
    if (sessionId) form.append('sessionId', sessionId);
    if (category) form.append('category', category);
    const res = await fetch(`${KEVIN_OS_API}/api/school/materials/upload`, {
      method: 'POST',
      body: form,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data?.success) {
      throw new Error(data?.error || `Cloud upload HTTP ${res.status}`);
    }
    return {
      ok: true,
      fileName: safeName,
      destPath: data.gdriveLink || data.publicUrl || 'Kevin-OS Cloud',
      folderLabel: 'Kevin-OS Cloud + Google Drive',
      ingested: true,
      gdriveLinked: Boolean(data.gdriveLink),
      slideCount: data.slideCount || 0,
      sessionId: sessionId || null,
    };
  }

  // Files > 3.4 MB: Signed Supabase Storage URL flow (bypasses Vercel 4.5MB limit!)
  const signRes = await fetch(
    `${KEVIN_OS_API}/api/school/materials/upload?action=signed_url&sessionId=${encodeURIComponent(
      sessionId || 'general'
    )}&fileName=${encodeURIComponent(safeName)}`
  );
  const signJson = await signRes.json().catch(() => ({}));
  if (!signRes.ok || !signJson?.success || !signJson.signedUrl) {
    throw new Error(signJson?.error || `Signed URL HTTP ${signRes.status}`);
  }

  const putRes = await fetch(signJson.signedUrl, {
    method: 'PUT',
    headers: { 'Content-Type': contentType || 'application/octet-stream' },
    body: bytes,
  });
  if (!putRes.ok) {
    throw new Error(`Storage PUT HTTP ${putRes.status}`);
  }

  const finRes = await fetch(`${KEVIN_OS_API}/api/school/materials/upload`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      storagePath: signJson.storagePath,
      publicUrl: signJson.publicUrl || '',
      fileName: safeName,
      sessionId: sessionId || null,
      category: category || 'lecture',
    }),
  });
  const finJson = await finRes.json().catch(() => ({}));
  if (!finRes.ok || !finJson?.success) {
    throw new Error(finJson?.error || `Finalize HTTP ${finRes.status}`);
  }
  return {
    ok: true,
    fileName: safeName,
    destPath: finJson.gdriveLink || finJson.publicUrl || 'Kevin-OS Cloud',
    folderLabel: 'Kevin-OS Cloud + Google Drive',
    ingested: true,
    gdriveLinked: Boolean(finJson.gdriveLink),
    slideCount: finJson.slideCount || 0,
    sessionId: sessionId || null,
  };
}

async function uploadTextToKevinOsCloud({
  fileName,
  textContent,
  fileType,
  sessionId,
  sessionTitle,
  category,
  panoptoUrl,
  panoptoDeliveryId,
}) {
  const isSrt = fileType === 'transcript_srt';
  const res = await fetch(`${KEVIN_OS_API}/api/school/materials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: sessionId || null,
      session_title: sessionTitle || undefined,
      file_name: fileName,
      original_file_name: fileName,
      file_type: fileType,
      category: category || 'lecture',
      extracted_text: isSrt ? undefined : textContent.slice(0, 120_000),
      raw_srt: isSrt ? textContent : undefined,
      panopto_url: panoptoUrl || undefined,
      panopto_delivery_id: panoptoDeliveryId || undefined,
      indexToVault: true,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.success) {
    throw new Error(data?.error || `Cloud text ingest HTTP ${res.status}`);
  }
  return {
    ok: true,
    fileName,
    destPath: 'Kevin-OS Cloud Vault',
    folderLabel: isSrt ? 'Kevin-OS Cloud · Transcripts' : 'Kevin-OS Cloud · Module Content',
    ingested: true,
    sessionId: data.sessionId || sessionId || null,
  };
}

// ============================================================================
// CORE ORCHESTRATOR: ZERO-QUOTA FULL MODULE GRAB
// ============================================================================

async function scanAllFramesInTab(tabId) {
  const results = await withTimeout(
    chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: injectedScanFrameResources,
    }),
    15000,
    'Frame scan'
  ).catch(() => []);

  const files = [];
  const panoptoUrls = [];
  const moduleLinks = [];
  const textBlocks = [];
  const titles = [];
  const seenFile = new Set();
  const seenPan = new Set();
  const seenMod = new Set();

  for (const frameRes of results || []) {
    const r = frameRes?.result;
    if (!r) continue;
    const frameId = frameRes.frameId ?? 0;

    if (r.h1Title) titles.push(r.h1Title);
    if (r.title) titles.push(r.title);

    for (const f of r.files || []) {
      if (!f?.url || seenFile.has(f.url)) continue;
      seenFile.add(f.url);
      files.push({ ...f, frameId });
    }
    for (const p of r.panoptoUrls || []) {
      const viewerUrl = toPanoptoViewerUrl(p.url);
      const deliveryId = extractPanoptoDeliveryId(viewerUrl) || viewerUrl;
      if (!deliveryId || seenPan.has(deliveryId)) continue;
      seenPan.add(deliveryId);
      panoptoUrls.push({
        url: viewerUrl,
        rawUrl: p.url,
        deliveryId,
        label: p.label || 'Panopto Video',
        frameId,
      });
    }
    for (const m of r.moduleLinks || []) {
      if (!m?.url || seenMod.has(m.url)) continue;
      seenMod.add(m.url);
      moduleLinks.push({ ...m, frameId });
    }
    if (r.text && r.text.trim().length > 60) {
      textBlocks.push({ text: r.text.trim(), url: r.url, title: r.h1Title || r.title || '' });
    }
  }

  return { files, panoptoUrls, moduleLinks, textBlocks, titles };
}

async function discoverRiseModuleFrame(tabId) {
  const results = await withTimeout(
    chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: injectedDiscoverRiseLessons,
    }),
    12000,
    'Rise lesson discovery'
  ).catch(() => []);

  for (const frameRes of results || []) {
    const r = frameRes?.result;
    if (r && Array.isArray(r.lessons) && r.lessons.length >= 1) {
      return {
        frameId: frameRes.frameId ?? 0,
        lessons: r.lessons.slice(0, 30),
        originalHash: r.originalHash || '',
        courseTitle: r.courseTitle || '',
        url: r.url || '',
      };
    }
  }
  return null;
}

async function fetchFileBytesWithFallback(tabId, fileItem) {
  // 1. Best path: fetch right inside the frame where the link lives (real Vivaldi cookies + referer!)
  try {
    const resArr = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId, frameIds: [fileItem.frameId ?? 0] },
        func: injectedFetchFileAsBase64,
        args: [fileItem.url, fileItem.label || ''],
      }),
      40000,
      `Frame fetch "${(fileItem.label || 'file').slice(0, 30)}"`
    );
    const res = resArr?.[0]?.result;
    if (res?.ok && res.base64Data) {
      return res;
    }
    if (res?.isHtml) {
      return res; // Definitely HTML, don't bother downloading HTML as a PDF
    }
  } catch {
    // frame may have navigated (e.g. Rise switched lesson) or timed out; try service-worker fetch next!
  }

  // 2. Fallback: service-worker fetch with host_permissions (bypasses CORS and includes cookies!)
  try {
    const res = await withTimeout(
      fetch(fileItem.url, { method: 'GET', credentials: 'include', redirect: 'follow' }),
      40000,
      `Direct fetch "${(fileItem.label || 'file').slice(0, 30)}"`
    );
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const ct = String(res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html') || ct.includes('application/xhtml')) {
      return { ok: false, error: 'HTML response', isHtml: true };
    }
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength < 150) return { ok: false, error: 'Empty body' };
    const bytes = new Uint8Array(buf);
    const head = new TextDecoder('utf-8', { fatal: false }).decode(bytes.slice(0, 256));
    if (/^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(head)) {
      return { ok: false, error: 'HTML body', isHtml: true };
    }

    const cd = String(res.headers.get('content-disposition') || '');
    const cdMatch =
      cd.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i) ||
      cd.match(/filename\s*=\s*"([^"\r\n]+)"/i) ||
      cd.match(/filename\s*=\s*([^;\r\n]+)/i);
    let fileName = cdMatch ? cdMatch[1].trim().replace(/^["']|["']$/g, '') : '';
    try {
      if (fileName) fileName = decodeURIComponent(fileName);
    } catch {}
    if (!fileName || /^(file-event\.php|download|viewfile|getfile)/i.test(fileName)) {
      let urlBase = '';
      try {
        urlBase = decodeURIComponent(new URL(res.url || fileItem.url).pathname.split('/').pop() || '');
      } catch {}
      fileName = fileItem.label || urlBase || 'document';
    }

    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
      binary += String.fromCharCode.apply(null, sub);
    }
    return {
      ok: true,
      base64Data: btoa(binary),
      fileName,
      contentType: ct,
      size: bytes.length,
    };
  } catch (err) {
    return { ok: false, error: err?.message || 'Service worker fetch failed' };
  }
}

function normalizeScrapedPanoptoResult(raw) {
  if (!raw) return null;
  if (raw.kind === 'cues' && Array.isArray(raw.cues) && raw.cues.length >= 2) {
    return {
      cues: raw.cues,
      srtText: cuesToSrtString(raw.cues),
      videoTitle: raw.videoTitle || '',
    };
  }
  if (raw.kind === 'srt' && raw.srtText) {
    const cues = parseSrtTextToCues(raw.srtText);
    if (cues.length >= 2) {
      return {
        cues,
        srtText: raw.srtText,
        videoTitle: raw.videoTitle || '',
      };
    }
  }
  if (raw.kind === 'dom_cues' && Array.isArray(raw.rawCues) && raw.rawCues.length >= 2) {
    const cues = raw.rawCues
      .map((c) => ({
        startSecs: parseTimeStrToSecs(c.timeStr) ?? 0,
        text: String(c.text || '').trim(),
      }))
      .filter((c) => c.text.length > 0);
    if (cues.length >= 2) {
      return {
        cues,
        srtText: cuesToSrtString(cues),
        videoTitle: raw.videoTitle || '',
      };
    }
  }
  return null;
}

async function scrapePanoptoVideoWithVivaldiSession(panItem, hostWindowId, sourceTabId, onSubStatus = () => {}) {
  const viewerUrl = toPanoptoViewerUrl(panItem.url);
  const deliveryId = extractPanoptoDeliveryId(viewerUrl);
  if (!viewerUrl || !deliveryId) {
    return { ok: false, reason: 'Invalid Panopto URL' };
  }

  // Fast path: if this Panopto frame is already alive inside sourceTabId, try DeliveryInfo API directly!
  if (sourceTabId && typeof panItem.frameId === 'number' && panItem.frameId > 0) {
    onSubStatus('Trying direct captions API inside embedded Panopto frame...');
    try {
      const fastRes = await withTimeout(
        chrome.scripting.executeScript({
          target: { tabId: sourceTabId, frameIds: [panItem.frameId] },
          func: injectedScrapePanoptoCaptions,
          args: [deliveryId],
        }),
        10000,
        'Embedded Panopto caption check'
      );
      const norm = normalizeScrapedPanoptoResult(fastRes?.[0]?.result);
      if (norm) {
        return { ok: true, ...norm, viewerUrl, deliveryId };
      }
    } catch {
      // Fall through to full Viewer.aspx background tab
    }
  }

  // Full path: Open Panopto FULL Viewer.aspx in an inactive background tab using Kevin's real Vivaldi SSO cookies!
  let tempTab = null;
  let keepTabOpenForLogin = false;
  try {
    onSubStatus('Opening Panopto Full Viewer in background Vivaldi tab...');
    tempTab = await chrome.tabs.create({
      windowId: hostWindowId || undefined,
      url: viewerUrl,
      active: false,
    });
    if (!tempTab?.id) return { ok: false, reason: 'Could not open Panopto Viewer tab' };

    // Wait up to 14 seconds for Western SAML SSO bounce to land back on panopto.com
    let landedOnPanopto = false;
    let needsAuth = false;
    for (let i = 0; i < 24; i += 1) {
      await sleep(600);
      let t;
      try {
        t = await chrome.tabs.get(tempTab.id);
      } catch {
        return { ok: false, reason: 'Panopto tab closed' };
      }
      const curUrl = String(t.url || '');
      const isLoginHost =
        /login\.microsoftonline|idp\.uwo|shibboleth|duosecurity|\/Panopto\/Pages\/Auth\/Login/i.test(curUrl);
      if (i % 3 === 0) {
        onSubStatus(
          isLoginHost
            ? `Waiting for Western SSO redirect (${Math.round(((i + 1) * 600) / 1000)}s)...`
            : `Loading Panopto Viewer (${Math.round(((i + 1) * 600) / 1000)}s)...`
        );
      }
      if (/panopto\.com/i.test(curUrl) && !isLoginHost && t.status === 'complete') {
        landedOnPanopto = true;
        break;
      }
      if (isLoginHost && i >= 7) {
        needsAuth = true;
        break;
      }
    }

    if (!landedOnPanopto) {
      if (needsAuth) {
        keepTabOpenForLogin = true;
        await chrome.tabs.update(tempTab.id, { active: true }).catch(() => {});
        return {
          ok: false,
          needsAuth: true,
          viewerUrl,
          deliveryId,
          reason: 'Panopto requires a one-time Western SSO sign-in in Vivaldi',
        };
      }
      return { ok: false, viewerUrl, deliveryId, reason: 'Panopto Viewer timed out while loading' };
    }

    onSubStatus('Panopto loaded — querying DeliveryInfo captions & transcript pane...');
    await sleep(1800);

    for (let attempt = 0; attempt < 2; attempt += 1) {
      const resArr = await withTimeout(
        chrome.scripting.executeScript({
          target: { tabId: tempTab.id, allFrames: true },
          func: injectedScrapePanoptoCaptions,
          args: [deliveryId],
        }),
        14000,
        'Panopto caption scrape'
      ).catch(() => []);

      for (const fr of resArr || []) {
        const norm = normalizeScrapedPanoptoResult(fr?.result);
        if (norm) {
          return { ok: true, ...norm, viewerUrl, deliveryId };
        }
      }
      if (attempt === 0) {
        onSubStatus('Retrying Panopto captions extraction after hydration...');
        await sleep(2000);
      }
    }

    return { ok: false, noCaptions: true, viewerUrl, deliveryId, reason: 'No captions published on this Panopto video' };
  } finally {
    if (tempTab?.id && !keepTabOpenForLogin) {
      await chrome.tabs.remove(tempTab.id).catch(() => {});
    }
  }
}

/**
 * Main 1-Click Zero-Quota Grabber entry point called from `background.js`!
 */
export async function runZeroQuotaElentraGrab({
  tabId,
  windowId,
  autoFileConfig = {},
  deferBridgePoll = false,
  onProgress = () => {},
  onFileSaved = () => {},
  onFileUpdated = () => {},
  shouldAbort = () => false,
}) {
  const metrics = {
    lessonsDone: 0,
    lessonsTotal: 1,
    filesFound: 0,
    filesSaved: 0,
    filesSynced: 0,
    textChars: 0,
    textSaved: false,
    panoptoFound: 0,
    panoptoSaved: 0,
  };

  const report = ({ phase = 1, totalPhases = 5, phaseLabel = 'Scanning', percent = 5, intent = '', detail = '', log = true }) => {
    onProgress({
      phase,
      totalPhases,
      phaseLabel,
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      intent,
      detail,
      metrics: { ...metrics },
      log,
    });
  };

  let tab = await chrome.tabs.get(tabId);
  const startUrl = String(tab.url || '');
  const startTitle = String(tab.title || '');

  if (!/^https?:\/\//i.test(startUrl)) {
    throw new Error('Open your Elentra event, Rise 360 module, or Panopto video tab first, then click Grab.');
  }

  const bridgeOnline = await checkBridgeOnline();
  report({
    phase: 1,
    phaseLabel: 'Scanning Module',
    percent: 4,
    intent: 'Inspecting active tab & all embedded frames...',
    detail: bridgeOnline
      ? 'Desktop Bridge Live (async fast queue) → OneDrive + Google Drive + Kevin-OS'
      : 'Desktop Bridge Offline → Direct Kevin-OS Cloud + Google Drive',
  });

  const discoveredFiles = [];
  const discoveredPanopto = [];
  const lessonSections = [];
  const candidateTitles = [startTitle];
  const seenFileUrls = new Set();
  const seenPanoptoIds = new Set();
  const seenSectionKeys = new Set();
  const pendingBridgeJobIds = [];

  const mergeScan = (scan, lessonLabel = '', sectionKey = '') => {
    for (const t of scan.titles || []) {
      if (t && !candidateTitles.includes(t)) candidateTitles.push(t);
    }
    for (const f of scan.files || []) {
      if (!f?.url || seenFileUrls.has(f.url)) continue;
      seenFileUrls.add(f.url);
      discoveredFiles.push({ ...f, lessonLabel });
    }
    for (const p of scan.panoptoUrls || []) {
      const id = p.deliveryId || p.url;
      if (!id || seenPanoptoIds.has(id)) continue;
      seenPanoptoIds.add(id);
      discoveredPanopto.push({ ...p, lessonLabel });
    }
    if (sectionKey && !seenSectionKeys.has(sectionKey)) {
      seenSectionKeys.add(sectionKey);
      const joined = (scan.textBlocks || []).map((b) => b.text).join('\n\n').trim();
      if (joined.length > 40) {
        lessonSections.push(lessonLabel ? `=== ${lessonLabel} ===\n${joined}` : joined);
      }
    }
    metrics.filesFound = discoveredFiles.length;
    metrics.panoptoFound = discoveredPanopto.length;
  };

  // Check if current tab is already a standalone Panopto video page or direct file viewer URL
  const isDirectPanopto = /panopto\.com/i.test(startUrl) && Boolean(extractPanoptoDeliveryId(startUrl));
  const isDirectFileUrl =
    /resource_files\?section=(?:view-file|download)|file-event\.php|\.(?:pdf|pptx?|docx?|xlsx?)(\?|#|$)/i.test(
      startUrl
    );
  let activeModuleTabId = tabId;
  let openedTempModuleTabId = null;

  try {
    if (isDirectPanopto) {
      const did = extractPanoptoDeliveryId(startUrl);
      seenPanoptoIds.add(did);
      discoveredPanopto.push({
        url: toPanoptoViewerUrl(startUrl),
        rawUrl: startUrl,
        deliveryId: did,
        label: startTitle || 'Panopto Lecture',
        lessonLabel: '',
        frameId: 0,
      });
      metrics.panoptoFound = 1;
      metrics.lessonsDone = 1;
      metrics.lessonsTotal = 1;
    } else if (isDirectFileUrl) {
      seenFileUrls.add(startUrl);
      discoveredFiles.push({
        url: startUrl,
        label: autoFileConfig.sessionTitle || startTitle || 'Course File',
        lessonLabel: '',
        frameId: 0,
        refererUrl: startUrl,
      });
      metrics.filesFound = 1;
      metrics.lessonsDone = 1;
      metrics.lessonsTotal = 1;
    } else {
      const initialScan = await scanAllFramesInTab(tabId);
      let riseInfo = await discoverRiseModuleFrame(tabId);

      const isElentraEventPage = /elentra\.schulich\.uwo\.ca\/events\?/i.test(startUrl);
      if (!riseInfo && isElentraEventPage && initialScan.moduleLinks.length > 0) {
        mergeScan(initialScan, 'Elentra Event Page', '__elentra_event__');

        const launch = initialScan.moduleLinks[0];
        report({
          phase: 1,
          phaseLabel: 'Opening Module',
          percent: 8,
          intent: `Opening linked module "${(launch.label || 'Module').slice(0, 40)}"...`,
          detail: launch.url,
        });
        const modTab = await chrome.tabs.create({
          windowId: windowId || tab.windowId,
          url: launch.url,
          active: false,
        });
        if (modTab?.id) {
          openedTempModuleTabId = modTab.id;
          activeModuleTabId = modTab.id;
          await waitForTabComplete(modTab.id, 14000);
          await sleep(1600);
          riseInfo = await discoverRiseModuleFrame(modTab.id);
        }
      }

      if (riseInfo && riseInfo.lessons.length >= 1) {
        if (riseInfo.courseTitle && !candidateTitles.includes(riseInfo.courseTitle)) {
          candidateTitles.unshift(riseInfo.courseTitle);
        }

        const total = riseInfo.lessons.length;
        metrics.lessonsTotal = total;

        if (!riseInfo.originalHash || riseInfo.originalHash === '#/' || riseInfo.originalHash === '#') {
          const ovScan = await scanAllFramesInTab(activeModuleTabId);
          mergeScan(ovScan, 'Module Overview & Objectives', '__overview__');
        }

        for (let i = 0; i < total; i += 1) {
          if (shouldAbort()) break;
          const { hash, label } = riseInfo.lessons[i];
          metrics.lessonsDone = i + 1;
          report({
            phase: 1,
            phaseLabel: `Scanning Lessons (${i + 1}/${total})`,
            percent: 10 + (i / Math.max(1, total)) * 22,
            intent: `Lesson ${i + 1}/${total}: ${label.slice(0, 48)}`,
            detail: `Found so far: ${discoveredFiles.length} file(s) · ${discoveredPanopto.length} Panopto video(s)`,
          });

          await withTimeout(
            chrome.scripting.executeScript({
              target: { tabId: activeModuleTabId, frameIds: [riseInfo.frameId] },
              func: injectedNavigateRiseHash,
              args: [hash],
            }),
            12000,
            `Navigate to lesson ${i + 1}`
          ).catch(() => {});

          const lessonScan = await scanAllFramesInTab(activeModuleTabId);
          mergeScan(lessonScan, label, hash);
        }

        if (!seenSectionKeys.has('__overview__') && !shouldAbort()) {
          await withTimeout(
            chrome.scripting.executeScript({
              target: { tabId: activeModuleTabId, frameIds: [riseInfo.frameId] },
              func: injectedNavigateRiseHash,
              args: ['#/'],
            }),
            8000,
            'Navigate to overview'
          ).catch(() => {});
          const ovScan = await scanAllFramesInTab(activeModuleTabId);
          const ovText = (ovScan.textBlocks || []).map((b) => b.text).join('\n\n').trim();
          if (ovText.length > 40) {
            lessonSections.unshift(`=== Module Overview & Objectives ===\n${ovText}`);
          }
        }

        if (!openedTempModuleTabId && riseInfo.originalHash && riseInfo.originalHash.includes('#/lessons')) {
          await chrome.scripting
            .executeScript({
              target: { tabId: activeModuleTabId, frameIds: [riseInfo.frameId] },
              func: (h) => {
                window.location.hash = h;
              },
              args: [riseInfo.originalHash],
            })
            .catch(() => {});
        }
      } else {
        metrics.lessonsDone = 1;
        metrics.lessonsTotal = 1;
        const finalScan = activeModuleTabId === tabId ? initialScan : await scanAllFramesInTab(activeModuleTabId);
        mergeScan(finalScan, '', '__single_page__');
      }
    }

    if (shouldAbort()) return { aborted: true };

    // Resolve target Kevin-OS session card
    let sessionId = String(autoFileConfig.sessionId || '').trim();
    let sessionTitle = String(autoFileConfig.sessionTitle || '').trim();
    let folderCategory = String(autoFileConfig.folderCategory || 'lecture').trim();
    const semesterTerm = String(autoFileConfig.semesterTerm || 'winter-2027').trim();

    if (!sessionId) {
      report({
        phase: 1,
        phaseLabel: 'Matching Card',
        percent: 33,
        intent: 'Auto-matching module to your Kevin-OS card...',
        detail: candidateTitles[0] || startTitle,
        log: false,
      });
      try {
        const sRes = await withTimeout(
          fetch(`${KEVIN_OS_API}/api/school/sessions?semester=${encodeURIComponent(semesterTerm)}`),
          10000,
          'Session lookup'
        );
        const sData = await sRes.json().catch(() => ({}));
        const matched = findBestSessionMatch(sData?.sessions || [], startUrl, candidateTitles);
        if (matched) {
          sessionId = matched.id;
          sessionTitle = matched.title;
          folderCategory = matched.category || folderCategory;
        }
      } catch {
        // continue with title fallback
      }
    }

    if (!sessionTitle) {
      sessionTitle = sanitizeFileName(candidateTitles[0] || 'Schulich Module', 'Schulich Module');
    }

    const summaryStats = {
      sessionId,
      sessionTitle,
      lessonsWalked: Math.max(1, metrics.lessonsTotal),
      filesFound: discoveredFiles.length,
      filesSaved: 0,
      filesFailed: [],
      moduleTextSaved: false,
      moduleTextChars: 0,
      panoptoFound: discoveredPanopto.length,
      panoptoSaved: 0,
      panoptoNeedsAuth: false,
      panoptoWarnings: [],
      bridgeOnline,
      syncedToVaultCount: 0,
    };

    // =========================================================================
    // PHASE 2: DOWNLOAD & SAVE EVERY DISCOVERED BINARY FILE (NON-BLOCKING!)
    // =========================================================================
    for (let i = 0; i < discoveredFiles.length; i += 1) {
      if (shouldAbort()) break;
      const fl = discoveredFiles[i];
      const basePct = 35 + (i / Math.max(1, discoveredFiles.length)) * 22;
      const shortLbl = (fl.label || fl.url).slice(0, 44);
      report({
        phase: 2,
        phaseLabel: `Downloading Files (${i + 1}/${discoveredFiles.length})`,
        percent: basePct,
        intent: `Fetching file ${i + 1}/${discoveredFiles.length}: ${shortLbl}`,
        detail: `Using Vivaldi SSO cookies${fl.lessonLabel ? ` · from "${fl.lessonLabel}"` : ''}`,
      });

      const fetched = await fetchFileBytesWithFallback(activeModuleTabId, fl);
      if (!fetched?.ok || !fetched.base64Data) {
        if (!fetched?.isHtml && /^https?:\/\//i.test(fl.url)) {
          try {
            await chrome.downloads.download({ url: fl.url, conflictAction: 'uniquify' });
            summaryStats.filesSaved += 1;
            metrics.filesSaved = summaryStats.filesSaved;
            onFileSaved({
              fileName: sanitizeFileName(fl.label || 'Attachment', 'attachment.pdf'),
              destPath: 'Vivaldi Downloads (auto-filing...)',
              folderLabel: 'Vivaldi Downloads',
              ingested: false,
              status: 'downloaded',
              syncStage: 'Browser download triggered',
              ts: Date.now(),
            });
            continue;
          } catch {}
        }
        summaryStats.filesFailed.push({
          label: fl.label || fl.url,
          reason: fetched?.error || 'Could not fetch file',
        });
        continue;
      }

      report({
        phase: 2,
        phaseLabel: `Saving Files (${i + 1}/${discoveredFiles.length})`,
        percent: basePct + 8 / Math.max(1, discoveredFiles.length),
        intent: `Saving ${formatBytesShort(fetched.size)}: ${fetched.fileName.slice(0, 42)}`,
        detail: bridgeOnline
          ? 'Writing to OneDrive + queueing Kevin-OS & Drive sync...'
          : 'Uploading directly to Kevin-OS Cloud + Google Drive...',
        log: false,
      });

      try {
        let saveRes;
        if (bridgeOnline) {
          const bRes = await withTimeout(
            fetch(`${DESKTOP_BRIDGE_URL}/save-base64`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fileName: fetched.fileName,
                base64Data: fetched.base64Data,
                targetFolderPath: autoFileConfig.targetFolderPath || '',
                folderCategory,
                semesterTerm,
                sessionId: sessionId || null,
                sessionTitle,
                lessonLabel: fl.lessonLabel || '',
                autoClassifySubfolder: true,
                ingestToKevinOs: true,
                asyncIngest: true, // Return immediately (<300ms!) so MV3 worker never stalls!
              }),
            }),
            25000,
            `Bridge save "${fetched.fileName.slice(0, 28)}"`
          );
          saveRes = await bRes.json().catch(() => ({}));
          if (!bRes.ok || !saveRes?.ok) {
            throw new Error(saveRes?.error || `Bridge HTTP ${bRes.status}`);
          }
          if (saveRes.jobId) pendingBridgeJobIds.push(saveRes.jobId);
        } else {
          saveRes = await uploadBinaryToKevinOsCloud({
            base64Data: fetched.base64Data,
            fileName: fetched.fileName,
            contentType: fetched.contentType,
            sessionId,
            category: folderCategory,
          });
          if (saveRes.ingested) {
            summaryStats.syncedToVaultCount += 1;
            metrics.filesSynced += 1;
          }
        }

        summaryStats.filesSaved += 1;
        metrics.filesSaved = summaryStats.filesSaved;
        onFileSaved({
          jobId: saveRes.jobId || null,
          fileName: saveRes.fileName || fetched.fileName,
          destPath: saveRes.destPath || '',
          folderLabel: saveRes.folderLabel || 'OneDrive',
          sizeLabel: formatBytesShort(fetched.size),
          gdriveLinked: Boolean(saveRes.gdriveLinked),
          ingested: Boolean(saveRes.ingested),
          slideCount: saveRes.slideCount || 0,
          syncStage: saveRes.jobId ? 'Queued for slide rendering & Google Drive sync...' : '',
          status: 'filed',
          error: saveRes.ingestError || undefined,
          ts: Date.now(),
        });
      } catch (err) {
        summaryStats.filesFailed.push({
          label: fetched.fileName || fl.label,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // =========================================================================
    // PHASE 3: SAVE MULTI-LESSON MODULE CONTENT TEXT (.txt)
    // =========================================================================
    const fullModuleText = lessonSections.join('\n\n---\n\n').trim();
    metrics.textChars = fullModuleText.length;
    if (!shouldAbort() && fullModuleText.length >= 120) {
      report({
        phase: 3,
        phaseLabel: 'Saving Module Text',
        percent: 60,
        intent: `Saving Module Text (${fullModuleText.length.toLocaleString()} chars)...`,
        detail: `Captured across ${lessonSections.length} lesson sections → Module Content`,
      });
      const txtFileName = sanitizeFileName(`${sessionTitle} - Module Content.txt`, 'module_content.txt');
      try {
        let txtSave;
        if (bridgeOnline) {
          const bRes = await withTimeout(
            fetch(`${DESKTOP_BRIDGE_URL}/save-text`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fileName: txtFileName,
                textContent: fullModuleText,
                folderCategory,
                semesterTerm,
                sessionId: sessionId || null,
                sessionTitle,
                fileType: 'module_txt',
                ingestToKevinOs: true,
                asyncIngest: true,
              }),
            }),
            15000,
            'Bridge save Module Content.txt'
          );
          txtSave = await bRes.json().catch(() => ({}));
          if (!bRes.ok || !txtSave?.ok) throw new Error(txtSave?.error || `Bridge HTTP ${bRes.status}`);
          if (txtSave.jobId) pendingBridgeJobIds.push(txtSave.jobId);
        } else {
          txtSave = await uploadTextToKevinOsCloud({
            fileName: txtFileName,
            textContent: fullModuleText,
            fileType: 'module_txt',
            sessionId,
            sessionTitle,
            category: folderCategory,
          });
          if (txtSave.ingested) {
            summaryStats.syncedToVaultCount += 1;
            metrics.filesSynced += 1;
          }
        }
        summaryStats.moduleTextSaved = true;
        summaryStats.moduleTextChars = fullModuleText.length;
        metrics.textSaved = true;
        onFileSaved({
          jobId: txtSave.jobId || null,
          fileName: txtSave.fileName || txtFileName,
          destPath: txtSave.destPath || '',
          folderLabel: txtSave.folderLabel || 'Module Content',
          ingested: Boolean(txtSave.ingested),
          syncStage: txtSave.jobId ? 'Queued for Vault indexing...' : '',
          status: 'filed',
          error: txtSave.ingestError || undefined,
          ts: Date.now(),
        });
      } catch (err) {
        summaryStats.filesFailed.push({
          label: txtFileName,
          reason: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // =========================================================================
    // PHASE 4: OPEN & SCRAPE EVERY EMBEDDED PANOPTO VIDEO TRANSCRIPT (.srt)
    // =========================================================================
    let primaryPanoptoUrl = '';
    let primaryPanoptoId = '';

    for (let i = 0; i < discoveredPanopto.length; i += 1) {
      if (shouldAbort()) break;
      const pan = discoveredPanopto[i];
      const videoTag =
        discoveredPanopto.length > 1
          ? pan.lessonLabel
            ? `${pan.lessonLabel}`
            : `Part ${i + 1}`
          : '';
      const panPct = 64 + (i / Math.max(1, discoveredPanopto.length)) * 22;
      const panHeader = `Panopto ${i + 1}/${discoveredPanopto.length}${videoTag ? ` (${videoTag.slice(0, 26)})` : ''}`;

      report({
        phase: 4,
        phaseLabel: `Panopto Captions (${i + 1}/${discoveredPanopto.length})`,
        percent: panPct,
        intent: `Grabbing ${panHeader}...`,
        detail: 'Opening Panopto Full Viewer with your Vivaldi SSO cookies',
      });

      const scraped = await scrapePanoptoVideoWithVivaldiSession(
        pan,
        windowId || tab.windowId,
        activeModuleTabId,
        (subDetail) => {
          report({
            phase: 4,
            phaseLabel: `Panopto Captions (${i + 1}/${discoveredPanopto.length})`,
            percent: panPct,
            intent: `Grabbing ${panHeader}...`,
            detail: subDetail,
            log: false,
          });
        }
      );

      if (!scraped?.ok) {
        if (scraped?.needsAuth) {
          summaryStats.panoptoNeedsAuth = true;
          summaryStats.panoptoWarnings.push(
            `Video ${i + 1}: Sign into Panopto in the opened Vivaldi tab, then click Grab again.`
          );
          break;
        }
        summaryStats.panoptoWarnings.push(
          `Video ${i + 1}${videoTag ? ` (${videoTag})` : ''}: ${scraped?.reason || 'No captions available'}`
        );
        if (!primaryPanoptoUrl && scraped?.viewerUrl) {
          primaryPanoptoUrl = scraped.viewerUrl;
          primaryPanoptoId = scraped.deliveryId || '';
        }
        continue;
      }

      if (!primaryPanoptoUrl) {
        primaryPanoptoUrl = scraped.viewerUrl;
        primaryPanoptoId = scraped.deliveryId;
      }

      const suffix =
        discoveredPanopto.length > 1
          ? ` - ${sanitizeFileName(videoTag || scraped.videoTitle || `Part ${i + 1}`, `Part ${i + 1}`).slice(0, 40)}`
          : '';
      const srtFileName = sanitizeFileName(`${sessionTitle}${suffix}_panopto.srt`, `panopto_${i + 1}.srt`);

      try {
        let srtSave;
        if (bridgeOnline) {
          const bRes = await withTimeout(
            fetch(`${DESKTOP_BRIDGE_URL}/save-text`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                fileName: srtFileName,
                textContent: scraped.srtText,
                folderCategory,
                semesterTerm,
                sessionId: sessionId || null,
                sessionTitle,
                fileType: 'transcript_srt',
                panoptoUrl: scraped.viewerUrl,
                panoptoDeliveryId: scraped.deliveryId,
                ingestToKevinOs: true,
                asyncIngest: true,
              }),
            }),
            15000,
            `Bridge save ${srtFileName}`
          );
          srtSave = await bRes.json().catch(() => ({}));
          if (!bRes.ok || !srtSave?.ok) throw new Error(srtSave?.error || `Bridge HTTP ${bRes.status}`);
          if (srtSave.jobId) pendingBridgeJobIds.push(srtSave.jobId);
        } else {
          srtSave = await uploadTextToKevinOsCloud({
            fileName: srtFileName,
            textContent: scraped.srtText,
            fileType: 'transcript_srt',
            sessionId,
            sessionTitle,
            category: folderCategory,
            panoptoUrl: scraped.viewerUrl,
            panoptoDeliveryId: scraped.deliveryId,
          });
          if (srtSave.ingested) {
            summaryStats.syncedToVaultCount += 1;
            metrics.filesSynced += 1;
          }
        }

        summaryStats.panoptoSaved += 1;
        metrics.panoptoSaved = summaryStats.panoptoSaved;
        onFileSaved({
          jobId: srtSave.jobId || null,
          fileName: srtSave.fileName || srtFileName,
          destPath: srtSave.destPath || '',
          folderLabel: `${srtSave.folderLabel || 'Transcripts'} (${scraped.cues.length} captions)`,
          ingested: Boolean(srtSave.ingested),
          syncStage: srtSave.jobId ? 'Queued for Vault indexing...' : '',
          status: 'filed',
          error: srtSave.ingestError || undefined,
          ts: Date.now(),
        });
      } catch (err) {
        summaryStats.panoptoWarnings.push(
          `Could not save ${srtFileName}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    // Save primary Panopto link onto the Kevin-OS session card
    if (sessionId && primaryPanoptoUrl) {
      await fetch(`${KEVIN_OS_API}/api/school/sessions`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: sessionId,
          panopto_url: primaryPanoptoUrl,
          panopto_delivery_id: primaryPanoptoId || undefined,
        }),
      }).catch(() => {});
    }

    // =========================================================================
    // PHASE 5: LIVE POLL DESKTOP BRIDGE BACKGROUND SYNC (SLIDES + DRIVE + VAULT)
    // =========================================================================
    if (!deferBridgePoll && bridgeOnline && pendingBridgeJobIds.length > 0 && !shouldAbort() && !summaryStats.panoptoNeedsAuth) {
      const synced = await pollBridgeJobsToCompletion({
        jobIds: pendingBridgeJobIds,
        shouldAbort,
        onFileUpdated,
        onPollProgress: ({ doneCount, totalJobs, runningJob }) => {
          metrics.filesSynced = doneCount;
          summaryStats.syncedToVaultCount = doneCount;
          const activeLabel = runningJob
            ? `${runningJob.fileName.slice(0, 34)}: ${runningJob.stage}`
            : `Synced ${doneCount}/${totalJobs} files to Kevin-OS & Google Drive`;
          report({
            phase: 5,
            phaseLabel: `Syncing to Kevin-OS (${doneCount}/${totalJobs})`,
            percent: 87 + (doneCount / Math.max(1, totalJobs)) * 12,
            intent: runningJob
              ? `Syncing (${doneCount}/${totalJobs}): ${runningJob.fileName.slice(0, 36)}`
              : `Finalizing Kevin-OS Vault sync (${doneCount}/${totalJobs})...`,
            detail: activeLabel,
            log: false,
          });
        },
      });
      metrics.filesSynced = synced;
      summaryStats.syncedToVaultCount = synced;
    }

    summaryStats.pendingBridgeJobIds = pendingBridgeJobIds;

    if (!deferBridgePoll) {
      report({
        phase: 5,
        phaseLabel: 'Complete',
        percent: 100,
        intent: 'All files, module text & Panopto transcripts captured!',
        detail: `${summaryStats.filesSaved} files · ${summaryStats.moduleTextSaved ? 'module text' : 'no text'} · ${summaryStats.panoptoSaved} Panopto transcripts · ${summaryStats.syncedToVaultCount} synced to Kevin-OS`,
        log: false,
      });
    }

    return summaryStats;
  } finally {
    if (openedTempModuleTabId) {
      await chrome.tabs.remove(openedTempModuleTabId).catch(() => {});
    }
  }
}

export async function pollBridgeJobsToCompletion({
  jobIds = [],
  maxPollMs = 240_000,
  shouldAbort = () => false,
  onFileUpdated = () => {},
  onPollProgress = () => {},
}) {
  if (!Array.isArray(jobIds) || jobIds.length === 0) return 0;
  const pollStart = Date.now();
  const totalJobs = jobIds.length;
  const doneJobSet = new Set();
  let syncedCount = 0;

  while (Date.now() - pollStart < maxPollMs && !shouldAbort()) {
    try {
      // Query in chunks of 40 IDs so URL query string stays crisp even for 50+ weekly files
      const allJobs = [];
      for (let start = 0; start < jobIds.length; start += 40) {
        const chunk = jobIds.slice(start, start + 40);
        const jRes = await withTimeout(
          fetch(`${DESKTOP_BRIDGE_URL}/job-status?ids=${encodeURIComponent(chunk.join(','))}`, {
            cache: 'no-store',
          }),
          6000,
          'Bridge job status'
        );
        const jData = await jRes.json().catch(() => ({}));
        if (Array.isArray(jData?.jobs)) allJobs.push(...jData.jobs);
      }

      let runningJob = null;
      for (const j of allJobs) {
        onFileUpdated(j.id, {
          ingested: Boolean(j.ingested),
          gdriveLinked: Boolean(j.gdriveLinked),
          slideCount: j.slideCount || 0,
          syncStage: j.status === 'done' ? '' : j.stage || '',
          error: j.status === 'error' ? j.error : undefined,
        });
        if (j.status === 'done' || j.status === 'error') {
          doneJobSet.add(j.id);
        } else if (j.status === 'running' && !runningJob) {
          runningJob = j;
        }
      }

      syncedCount = allJobs.filter((j) => j.status === 'done' && j.ingested).length;
      onPollProgress({ doneCount: doneJobSet.size, syncedCount, totalJobs, runningJob });

      if (doneJobSet.size >= totalJobs) break;
    } catch {
      // transient bridge poll hiccup — keep polling
    }
    await sleep(1200);
  }

  return syncedCount;
}

function isInteractiveSsoLoginUrl(url = '') {
  return /login\.microsoftonline|idp\.uwo|shibboleth|duosecurity|elentra\.schulich\.uwo\.ca\/login|\/Panopto\/Pages\/Auth\/Login/i.test(
    String(url || '')
  );
}

/**
 * Proactive Zero-Quota WHOLE-WEEK Batch Grabber!
 * Opens ONE reusable inactive background tab in Kevin's Vivaldi window, visits every selected
 * session's Elentra URL sequentially, walks every Rise 360 lesson, downloads all PDFs/PPTXs/DOCXs
 * (splitting timed Anatomy slides -> Lecture Slides & Mini-Text PDF Notes -> Anatomy!), captures
 * Module Content .txt + ALL Panopto .srt transcripts, and pipelines every file into Desktop Bridge!
 */
export async function runWeeklyBatchGrab({
  sessions = [],
  startIndex = 0,
  weekLabel = 'Selected Week',
  semesterTerm = 'winter-2027',
  windowId,
  existingPendingJobIds = [],
  onProgress = () => {},
  onBatchQueueUpdate = () => {},
  onFileSaved = () => {},
  onFileUpdated = () => {},
  shouldAbort = () => false,
}) {
  const bridgeOnline = await checkBridgeOnline();
  const totalSessions = sessions.length;
  const allPendingJobIds = [...existingPendingJobIds];

  const queueItems = sessions.map((s, idx) => ({
    id: s.id,
    title: s.title,
    category: s.category || 'lecture',
    elentraUrl: s.elentra_url || '',
    status: idx < startIndex ? 'done' : 'queued', // queued | running | done | empty | auth | error | skipped
    detail: idx < startIndex ? 'Completed earlier' : 'Waiting...',
  }));
  onBatchQueueUpdate(queueItems);

  const totals = {
    weekLabel,
    sessionsTotal: totalSessions,
    sessionsProcessed: startIndex,
    filesSaved: 0,
    moduleTextSaved: 0,
    panoptoSaved: 0,
    syncedToVaultCount: 0,
    warnings: [],
    needsAuth: false,
    authReason: '',
    resumeIndex: startIndex,
    pendingBridgeJobIds: allPendingJobIds,
    bridgeOnline,
  };

  if (totalSessions === 0) {
    return totals;
  }

  let workerTabId = null;
  let keepWorkerOpenForAuth = false;

  const emitProgress = ({ idx, subPhase, subIntent, subDetail, subPct = 0, log = false }) => {
    const overallPct = Math.min(
      88,
      Math.round(((idx + subPct / 100) / Math.max(1, totalSessions)) * 86) + 2
    );
    onProgress({
      phase: Math.min(totalSessions, idx + 1),
      totalPhases: totalSessions,
      phaseLabel: `${weekLabel} · ${idx + 1}/${totalSessions}${subPhase ? ` · ${subPhase}` : ''}`,
      percent: overallPct,
      intent: subIntent,
      detail: subDetail,
      metrics: {
        lessonsDone: totals.sessionsProcessed,
        lessonsTotal: totalSessions,
        filesFound: totals.filesSaved,
        filesSaved: totals.filesSaved,
        filesSynced: totals.syncedToVaultCount,
        textChars: totals.moduleTextSaved,
        textSaved: totals.moduleTextSaved > 0,
        panoptoFound: totals.panoptoSaved,
        panoptoSaved: totals.panoptoSaved,
        isBatch: true,
      },
      log,
    });
  };

  try {
    // Open ONE single reusable background Vivaldi tab so we never spam Kevin's tab bar!
    const firstUrl = sessions[startIndex]?.elentra_url || 'https://elentra.schulich.uwo.ca/';
    const created = await chrome.tabs.create({
      windowId: windowId || undefined,
      url: firstUrl,
      active: false,
    });
    if (!created?.id) throw new Error('Could not open background Vivaldi tab for weekly grab.');
    workerTabId = created.id;

    for (let i = startIndex; i < totalSessions; i += 1) {
      if (shouldAbort()) {
        totals.resumeIndex = i;
        return { ...totals, aborted: true };
      }

      const sess = sessions[i];
      const targetUrl = String(sess.elentra_url || '').trim();
      if (!/^https?:\/\//i.test(targetUrl)) {
        queueItems[i].status = 'skipped';
        queueItems[i].detail = 'No Elentra URL';
        totals.sessionsProcessed = i + 1;
        onBatchQueueUpdate([...queueItems]);
        continue;
      }

      queueItems[i].status = 'running';
      queueItems[i].detail = 'Opening Elentra page...';
      onBatchQueueUpdate([...queueItems]);

      emitProgress({
        idx: i,
        subPhase: 'Loading',
        subIntent: `[${i + 1}/${totalSessions}] ${sess.title.slice(0, 48)}`,
        subDetail: `Opening ${targetUrl.slice(0, 62)}`,
        subPct: 5,
        log: true,
      });

      // Navigate reusable tab (first session already opened to firstUrl)
      if (i > startIndex) {
        await chrome.tabs.update(workerTabId, { url: targetUrl }).catch(() => {});
      }

      // Wait up to 14s for page load + any automatic Western SAML SSO redirect
      let loadedTab = null;
      let hitLoginWall = false;
      for (let tick = 0; tick < 24; tick += 1) {
        if (shouldAbort()) break;
        await sleep(550);
        try {
          loadedTab = await chrome.tabs.get(workerTabId);
        } catch {
          throw new Error('Background Vivaldi grab tab was closed.');
        }
        const curUrl = String(loadedTab.url || '');
        if (isInteractiveSsoLoginUrl(curUrl)) {
          if (tick >= 7) {
            hitLoginWall = true;
            break;
          }
          continue;
        }
        if (loadedTab.status === 'complete' && /^https?:\/\//i.test(curUrl)) {
          await sleep(750);
          break;
        }
      }

      if (shouldAbort()) {
        totals.resumeIndex = i;
        return { ...totals, aborted: true };
      }

      if (hitLoginWall || isInteractiveSsoLoginUrl(loadedTab?.url || '')) {
        keepWorkerOpenForAuth = true;
        await chrome.tabs.update(workerTabId, { active: true }).catch(() => {});
        queueItems[i].status = 'auth';
        queueItems[i].detail = 'Sign into Western SSO, then click Resume';
        onBatchQueueUpdate([...queueItems]);
        totals.needsAuth = true;
        totals.authReason =
          'Elentra needs a quick Western SSO sign-in in the tab we just opened. Sign in once there, then click "▶ Done — Resume" to continue the week automatically!';
        totals.resumeIndex = i;
        return totals;
      }

      try {
        const res = await runZeroQuotaElentraGrab({
          tabId: workerTabId,
          windowId: windowId || loadedTab?.windowId,
          deferBridgePoll: true,
          autoFileConfig: {
            sessionId: sess.id,
            sessionTitle: sess.title,
            folderCategory: sess.category || 'lecture',
            semesterTerm,
            ingestToKevinOs: true,
          },
          shouldAbort,
          onProgress: ({ phaseLabel, percent, intent, detail }) => {
            queueItems[i].detail = intent || detail || phaseLabel || 'Scanning...';
            onBatchQueueUpdate([...queueItems]);
            emitProgress({
              idx: i,
              subPhase: phaseLabel,
              subIntent: `[${i + 1}/${totalSessions}] ${sess.title.slice(0, 36)}`,
              subDetail: `${intent}${detail ? ` · ${detail}` : ''}`,
              subPct: Math.min(95, percent || 20),
              log: false,
            });
          },
          onFileSaved,
          onFileUpdated,
        });

        if (res?.aborted || shouldAbort()) {
          totals.resumeIndex = i;
          return { ...totals, aborted: true };
        }

        if (Array.isArray(res?.pendingBridgeJobIds) && res.pendingBridgeJobIds.length > 0) {
          allPendingJobIds.push(...res.pendingBridgeJobIds);
        }

        totals.filesSaved += res?.filesSaved || 0;
        if (res?.moduleTextSaved) totals.moduleTextSaved += 1;
        totals.panoptoSaved += res?.panoptoSaved || 0;
        if (!bridgeOnline) {
          totals.syncedToVaultCount += res?.syncedToVaultCount || 0;
        }

        if (res?.panoptoNeedsAuth) {
          queueItems[i].status = 'auth';
          queueItems[i].detail = 'Sign into Panopto tab once, then click Resume';
          onBatchQueueUpdate([...queueItems]);
          totals.needsAuth = true;
          totals.authReason =
            'Panopto opened a Western SSO sign-in tab in Vivaldi. Sign in once there, then click "▶ Done — Resume" to finish grabbing this session & the rest of the week!';
          totals.resumeIndex = i;
          return totals;
        }

        const gotAnything =
          (res?.filesSaved || 0) > 0 || Boolean(res?.moduleTextSaved) || (res?.panoptoSaved || 0) > 0;
        const summaryBits = [];
        if (res?.filesSaved) summaryBits.push(`${res.filesSaved} file${res.filesSaved > 1 ? 's' : ''}`);
        if (res?.moduleTextSaved) summaryBits.push('module text');
        if (res?.panoptoSaved) summaryBits.push(`${res.panoptoSaved} Panopto`);

        queueItems[i].status = gotAnything ? 'done' : 'empty';
        queueItems[i].detail = gotAnything ? summaryBits.join(' · ') : 'No files/videos posted yet';
        totals.sessionsProcessed = i + 1;
        onBatchQueueUpdate([...queueItems]);

        emitProgress({
          idx: i,
          subPhase: 'Saved',
          subIntent: `✓ [${i + 1}/${totalSessions}] ${sess.title.slice(0, 44)}`,
          subDetail: queueItems[i].detail,
          subPct: 100,
          log: true,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        queueItems[i].status = 'error';
        queueItems[i].detail = msg.slice(0, 70);
        totals.warnings.push(`${sess.title}: ${msg}`);
        totals.sessionsProcessed = i + 1;
        onBatchQueueUpdate([...queueItems]);
      }

      // Brief polite breathing pause between sessions so Elentra never rate-limits Vivaldi
      await sleep(450);
    }

    // Drain ALL pipelined Desktop Bridge slide-render + Google Drive mirror + Vault jobs at the end!
    if (bridgeOnline && allPendingJobIds.length > 0 && !shouldAbort()) {
      const synced = await pollBridgeJobsToCompletion({
        jobIds: allPendingJobIds,
        maxPollMs: 360_000, // up to 6 minutes for an entire week of slide decks!
        shouldAbort,
        onFileUpdated,
        onPollProgress: ({ doneCount, syncedCount, totalJobs, runningJob }) => {
          totals.syncedToVaultCount = syncedCount;
          onProgress({
            phase: totalSessions,
            totalPhases: totalSessions,
            phaseLabel: `Syncing Week to Kevin-OS (${doneCount}/${totalJobs})`,
            percent: 88 + (doneCount / Math.max(1, totalJobs)) * 11,
            intent: runningJob
              ? `Syncing (${doneCount}/${totalJobs}): ${runningJob.fileName.slice(0, 36)}`
              : `Finalizing ${weekLabel} sync (${doneCount}/${totalJobs})...`,
            detail: runningJob
              ? `${runningJob.fileName.slice(0, 34)}: ${runningJob.stage}`
              : `Synced ${doneCount}/${totalJobs} items to OneDrive + Google Drive + Kevin-OS`,
            metrics: {
              lessonsDone: totals.sessionsProcessed,
              lessonsTotal: totalSessions,
              filesFound: totals.filesSaved,
              filesSaved: totals.filesSaved,
              filesSynced: syncedCount,
              textChars: totals.moduleTextSaved,
              textSaved: totals.moduleTextSaved > 0,
              panoptoFound: totals.panoptoSaved,
              panoptoSaved: totals.panoptoSaved,
              isBatch: true,
            },
            log: false,
          });
        },
      });
      totals.syncedToVaultCount = synced;
    }

    onProgress({
      phase: totalSessions,
      totalPhases: totalSessions,
      phaseLabel: `${weekLabel} Complete`,
      percent: 100,
      intent: `${weekLabel} batch grab complete!`,
      detail: `${totals.sessionsProcessed}/${totalSessions} sessions · ${totals.filesSaved} files · ${totals.moduleTextSaved} module texts · ${totals.panoptoSaved} Panopto transcripts · ${totals.syncedToVaultCount} synced`,
      metrics: {
        lessonsDone: totals.sessionsProcessed,
        lessonsTotal: totalSessions,
        filesFound: totals.filesSaved,
        filesSaved: totals.filesSaved,
        filesSynced: totals.syncedToVaultCount,
        textChars: totals.moduleTextSaved,
        textSaved: totals.moduleTextSaved > 0,
        panoptoFound: totals.panoptoSaved,
        panoptoSaved: totals.panoptoSaved,
        isBatch: true,
      },
      log: false,
    });

    totals.resumeIndex = totalSessions;
    return totals;
  } finally {
    if (workerTabId && !keepWorkerOpenForAuth) {
      await chrome.tabs.remove(workerTabId).catch(() => {});
    }
  }
}
