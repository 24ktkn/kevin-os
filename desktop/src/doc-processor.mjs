import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import mammoth from 'mammoth';
import { KEVIN_OS_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL } from './config.mjs';
import { createDirectSupabaseClient } from './supabase-direct.mjs';

const directSb = createDirectSupabaseClient({
  supabaseUrl: SUPABASE_URL,
  serviceRoleKey: SUPABASE_SERVICE_ROLE_KEY,
});

const SUPPORTED_EXTS = new Set(['.pdf', '.pptx', '.docx', '.srt', '.vtt', '.txt']);

export function isSupportedStudyFile(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return SUPPORTED_EXTS.has(ext);
}

export function inferCategoryFromPath(filePath) {
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/dssg/') || /\bdssg\b|\bcotw\b|\bcow\b|case_of_the_week/.test(norm)) return 'dssg';
  if (norm.includes('/isgl/') || /\bisgl\b/.test(norm)) return 'isgl';
  if (norm.includes('/anatomy/') || /cadaver|lab_\d|gross_body/.test(norm)) return 'anatomy';
  if (norm.includes('/clinical skills/') || /\bcs1\b|\bcs2\b|interview|tosce/.test(norm)) return 'clinical_skills';
  if (norm.includes('/practice/') || /qbank|summative|quiz|jeopardy/.test(norm)) return 'practice';
  if (norm.includes('/readings/')) return 'reading';
  return 'lecture';
}

export function inferFileType(filePath, category) {
  const norm = filePath.replace(/\\/g, '/').toLowerCase();
  const base = path.basename(norm);
  const ext = path.extname(base).toLowerCase();

  if (ext === '.srt' || ext === '.vtt') return 'transcript_srt';
  if (ext === '.txt') {
    if (norm.includes('/module content/') || /module[\s_-]*(content|text|notes)/i.test(base)) {
      return 'module_txt';
    }
    return 'transcript_txt';
  }
  if (ext === '.pptx') return 'pptx';
  if (ext === '.docx') {
    if (category === 'dssg') return 'dssg_guide';
    if (/\bcase\s*report|\breading|\barticle|\bfollow[\s-]*up/i.test(base)) return 'reading';
    if (/\bnotes?|\bhandout|\bsummary|\bstudy\s*guide/i.test(base)) return 'handout';
    return 'docx';
  }
  if (category === 'practice') return 'practice_qs';
  if (category === 'isgl') return 'isgl_module';
  if (category === 'anatomy') return 'anatomy_lab';
  if (
    category === 'reading' ||
    norm.includes('/readings/') ||
    (/\bcase\s*reports?\b|\bcase\s*presentations?\b|\breadings?\b|\barticles?\b|\bfollow[\s-]*up\b/i.test(base) &&
      !/\bslides?\b/i.test(base))
  ) {
    return 'reading';
  }
  if (/\bhandout\b|\bnotes?\b|\bsummary\b|\bstudy\s*guide\b/i.test(base) && !/\bslides?\b/i.test(base)) {
    return 'handout';
  }
  return 'slides_pdf';
}

export function computeFileSha256(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

async function extractPptxSlides(filePath) {
  const buf = fs.readFileSync(filePath);
  const zip = await JSZip.loadAsync(buf);
  const slideEntries = Object.keys(zip.files)
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/i.test(k))
    .sort((a, b) => {
      const na = parseInt(a.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
      const nb = parseInt(b.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
      return na - nb;
    });

  const slides = [];
  for (let i = 0; i < slideEntries.length; i += 1) {
    const xml = await zip.files[slideEntries[i]].async('string');
    const texts = [];
    const regex = /<a:t[^>]*>([\s\S]*?)<\/a:t>/g;
    let m;
    while ((m = regex.exec(xml)) !== null) {
      const t = m[1]
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .trim();
      if (t) texts.push(t);
    }
    slides.push({
      slideNumber: i + 1,
      text: texts.join(' '),
      isDiagram: texts.join(' ').length < 90,
    });
  }
  return slides;
}

async function extractDocxText(filePath) {
  const res = await mammoth.extractRawText({ path: filePath });
  return String(res.value || '').trim();
}

async function extractPdfTextAndSlides(filePath, pdfRendererFn = null) {
  const buf = fs.readFileSync(filePath);
  const slides = [];
  let fullText = '';

  try {
    // Dynamic import to avoid pdf-parse's test file side-effect in ESM
    const pdfParseMod = await import('pdf-parse/lib/pdf-parse.js');
    const pdfParse = pdfParseMod.default || pdfParseMod;
    const pages = [];
    const parsed = await pdfParse(buf, {
      pagerender: async (pageData) => {
        const textContent = await pageData.getTextContent();
        const pageStr = textContent.items.map((it) => it.str).join(' ').replace(/\s+/g, ' ').trim();
        pages.push(pageStr);
        return pageStr;
      },
    });
    fullText = String(parsed.text || '').trim();
    for (let i = 0; i < pages.length; i += 1) {
      slides.push({
        slideNumber: i + 1,
        text: pages[i],
        isDiagram: pages[i].length < 110,
      });
    }
  } catch (err) {
    console.warn(`[DocProcessor] PDF text parse warning for ${path.basename(filePath)}:`, err.message);
  }

  // Optional Electron hidden Chromium PDF -> cropped JPEG slide rendering + yellow-highlight score
  if (typeof pdfRendererFn === 'function') {
    try {
      const rendered = await pdfRendererFn(filePath, Math.min(slides.length || 60, 80));
      if (Array.isArray(rendered) && rendered.length > 0) {
        for (const r of rendered) {
          const existing = slides.find((s) => s.slideNumber === r.slideNumber);
          if (existing) {
            existing.imageBase64 = r.imageBase64;
            existing.highlightScore = r.highlightScore || 0;
          } else {
            slides.push({
              slideNumber: r.slideNumber,
              text: '',
              imageBase64: r.imageBase64,
              highlightScore: r.highlightScore || 0,
              isDiagram: true,
            });
          }
        }
      }
    } catch (err) {
      console.warn(`[DocProcessor] Slide JPEG render skipped for ${path.basename(filePath)}:`, err.message);
    }
  }

  return { fullText, slides };
}

/**
 * Cleanly derives a human-readable filename when Elentra downloads cryptic `file-event.php (2).pdf` files.
 */
function suggestCleanFileName(originalName, extractedText) {
  if (!/^file-event\.php/i.test(originalName)) return originalName;
  const firstLine = (extractedText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length >= 6 && l.length <= 90 && !/^page\s*\d+/i.test(l));
  if (!firstLine) return originalName;
  const slug = firstLine
    .replace(/[<>:"/\\|?*]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 70);
  const ext = path.extname(originalName) || '.pdf';
  return slug ? `${slug}${ext}` : originalName;
}

export async function ingestLocalStudyFile(filePath, options = {}) {
  if (!fs.existsSync(filePath) || !isSupportedStudyFile(filePath)) {
    return { skipped: true, reason: 'Unsupported or missing file' };
  }

  const reportStage = (stage) => {
    try {
      if (typeof options.onProgress === 'function') options.onProgress(stage);
    } catch {
      // ignore progress callback error
    }
  };

  const originalName = path.basename(filePath);
  // Ignore temporary Office lock files (`~$...`) and hidden files
  if (originalName.startsWith('~$') || originalName.startsWith('.')) {
    return { skipped: true, reason: 'Temp/hidden file' };
  }

  reportStage('Hashing & reading file...');
  const sha256 = computeFileSha256(filePath);
  const category = options.category || inferCategoryFromPath(filePath);
  const fileType = options.fileType || inferFileType(filePath, category);
  const ext = path.extname(filePath).toLowerCase();

  let extractedText = '';
  let rawSrt = '';
  let slides = [];

  if (ext === '.srt' || ext === '.vtt') {
    rawSrt = fs.readFileSync(filePath, 'utf8');
  } else if (ext === '.txt') {
    extractedText = fs.readFileSync(filePath, 'utf8');
  } else if (ext === '.docx') {
    reportStage('Extracting Word document text...');
    extractedText = await extractDocxText(filePath);
  } else if (ext === '.pptx') {
    reportStage('Extracting PowerPoint slides...');
    slides = await extractPptxSlides(filePath);
    extractedText = slides.map((s) => `=== Slide ${s.slideNumber} ===\n${s.text}`).join('\n\n');
  } else if (ext === '.pdf') {
    reportStage('Extracting PDF text & rendering slide images...');
    const res = await extractPdfTextAndSlides(filePath, options.pdfRendererFn);
    extractedText = res.fullText;
    slides = res.slides;
  }

  const cleanFileName = suggestCleanFileName(originalName, extractedText);
  const sessionTitle =
    options.sessionTitle ||
    cleanFileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();

  // Offload rendered slide JPEGs in parallel batches of 6 directly to Supabase Storage (6x faster!)
  const trimmedSlides = slides.slice(0, 80);
  const slidesWithImages = trimmedSlides.filter((s) => Boolean(s.imageBase64));
  if (directSb && slidesWithImages.length > 0) {
    const prefix = `${options.blockId || 'general'}/${sha256.slice(0, 12)}`;
    const BATCH = 6;
    let uploadedCount = 0;
    for (let start = 0; start < trimmedSlides.length; start += BATCH) {
      const slice = trimmedSlides.slice(start, start + BATCH);
      await Promise.all(
        slice.map(async (sl, idx) => {
          if (!sl.imageBase64) return;
          const slideNum = sl.slideNumber || start + idx + 1;
          const storagePath = `${prefix}/slide-${String(slideNum).padStart(3, '0')}.jpg`;
          try {
            const publicUrl = await directSb.uploadSlideJpegDirect(storagePath, sl.imageBase64);
            if (publicUrl) {
              sl.imageUrl = publicUrl;
              delete sl.imageBase64;
            }
          } catch {
            // fallback: keep base64 if direct storage upload fails
          } finally {
            uploadedCount += 1;
          }
        })
      );
      reportStage(`Uploading slide previews (${Math.min(uploadedCount, slidesWithImages.length)}/${slidesWithImages.length})...`);
    }
  }

  // Always mirror original PDF / PPTX / DOCX files to Kevin's Google Drive so they are viewable on both PC & iPhone!
  let gdriveFileId = '';
  if (['.pdf', '.pptx', '.docx'].includes(ext)) {
    const sizeMb = (fs.statSync(filePath).size / (1024 * 1024)).toFixed(1);
    reportStage(`Mirroring ${sizeMb} MB file to Google Drive...`);
    try {
      const signRes = await fetch(
        `${KEVIN_OS_URL}/api/school/materials/upload?action=signed_url&sessionId=${encodeURIComponent(
          options.sessionId || 'general'
        )}&fileName=${encodeURIComponent(cleanFileName)}`
      );
      const signJson = await signRes.json();
      if (signJson?.success && signJson.signedUrl && signJson.storagePath) {
        const rawBytes = fs.readFileSync(filePath);
        const putRes = await fetch(signJson.signedUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: rawBytes,
        });
        if (putRes.ok) {
          const mirRes = await fetch(`${KEVIN_OS_URL}/api/school/materials/upload`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              mirrorOnly: true,
              storagePath: signJson.storagePath,
              publicUrl: signJson.publicUrl || '',
              fileName: cleanFileName,
              sessionId: options.sessionId || null,
              blockId: options.blockId || null,
              category,
            }),
          });
          const mirJson = await mirRes.json();
          if (mirJson?.gdriveLink) gdriveFileId = mirJson.gdriveLink;
        }
      }
    } catch {
      // non-fatal Drive mirror warning
    }
  }

  reportStage('Attaching to Kevin-OS card & indexing Clerkship Vault...');
  const res = await fetch(`${KEVIN_OS_URL}/api/school/materials`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      session_id: options.sessionId || null,
      block_id: options.blockId || null,
      session_title: sessionTitle,
      file_name: cleanFileName,
      original_file_name: originalName,
      file_type: fileType,
      category,
      sha256_hash: sha256,
      local_path: filePath,
      gdrive_file_id: gdriveFileId || undefined,
      extracted_text: extractedText.slice(0, 120_000),
      raw_srt: rawSrt || undefined,
      panopto_url: options.panoptoUrl || undefined,
      panopto_delivery_id: options.panoptoDeliveryId || undefined,
      slides: trimmedSlides,
      runVisionOcrOnDiagrams: Boolean(options.runVisionOcrOnDiagrams),
      indexToVault: true,
    }),
  });

  const data = await res.json();
  if (!res.ok || !data.success) {
    throw new Error(data.error || `Ingest HTTP ${res.status}`);
  }

  return {
    ok: true,
    cleanFileName,
    originalName,
    materialId: data.material?.id,
    sessionId: data.sessionId,
    slideCount: data.slideCount,
    indexedChunks: data.indexedChunks,
  };
}
