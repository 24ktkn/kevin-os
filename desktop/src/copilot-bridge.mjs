import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { shell } from 'electron';
import { BRIDGE_VERSION, ONEDRIVE_SCHULICH_ROOT } from './config.mjs';
import { ingestLocalStudyFile, isSupportedStudyFile } from './doc-processor.mjs';
import { markManagedFilePath } from './folder-watcher.mjs';
import { classifyModuleAttachment, sanitizeFileName } from './module-extractors.mjs';

export const COPILOT_BRIDGE_HOST = '127.0.0.1';
export const COPILOT_BRIDGE_PORT = 43127;

const SCHULICH_CATEGORY_FOLDERS = [
  { name: 'Lecture Slides', category: 'lecture' },
  { name: 'DSSG', category: 'dssg' },
  { name: 'ISGL', category: 'isgl' },
  { name: 'Anatomy', category: 'anatomy' },
  { name: 'Clinical Skills', category: 'clinical_skills' },
  { name: 'Readings', category: 'reading' },
  { name: 'Practice', category: 'practice' },
];

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function sendJson(res, status, payload) {
  setCorsHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function readJsonBody(req, maxBytes = 65_000_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let aborted = false;
    req.on('data', (chunk) => {
      if (aborted) return;
      total += chunk.length;
      if (total > maxBytes) {
        aborted = true;
        reject(new Error('Body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (aborted) return;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function sniffBinaryExtension(buf, fallbackExt = '') {
  if (!buf || buf.length < 4) return fallbackExt;
  const head = buf.slice(0, 256).toString('utf8');
  if (/^\s*(<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>])/i.test(head)) {
    return 'HTML';
  }
  if (buf.slice(0, 5).toString('ascii') === '%PDF-') return '.pdf';
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    const headSample = buf.slice(0, Math.min(buf.length, 65536)).toString('latin1');
    const tailSample = buf.length > 65536 ? buf.slice(Math.max(0, buf.length - 65536)).toString('latin1') : '';
    const sample = `${headSample}\n${tailSample}`;
    if (sample.includes('ppt/') || sample.includes('presentation.xml')) return '.pptx';
    if (sample.includes('word/') || sample.includes('document.xml')) return '.docx';
    if (sample.includes('xl/') || sample.includes('workbook.xml')) return '.xlsx';
  }
  if (/^WEBVTT/i.test(head.trim())) return '.vtt';
  if (/^\d+\r?\n\d{1,2}:\d{2}:\d{2}[,.]\d{3}\s+-->/.test(head.trim())) return '.srt';
  return fallbackExt;
}

function getSemesterTermRoot(semesterTerm = 'winter-2027') {
  const firstYearRoot = path.join(ONEDRIVE_SCHULICH_ROOT, 'First Year');
  return semesterTerm === 'fall-2026'
    ? path.join(firstYearRoot, 'Foundations of Medicine')
    : path.join(firstYearRoot, 'Principles of Medicine');
}

function isMiniTextNotesFile(fileName = '', lessonLabel = '') {
  const normalized = `${String(fileName || '')} ${String(lessonLabel || '')}`
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
  return /\bmini\s*(?:text|pdf)\b|\bminipdf\b|\btext\s*notes?\b/i.test(normalized);
}

function isTimedAnatomyModuleTitle(sessionTitle = '') {
  const s = String(sessionTitle || '');
  return (
    /\(\s*\d{1,3}\s*(?:minutes?|mins?)\s*\)/i.test(s) &&
    /\banatomy\b|cadaver|dissection|bell\s*ringer/i.test(s)
  );
}

function resolveStudyDestination({
  targetFolderPath = '',
  semesterTerm = 'winter-2027',
  folderCategory = 'lecture',
  fileName = 'document.pdf',
  sessionTitle = '',
  lessonLabel = '',
  explicitFileType = '',
  autoClassifySubfolder = false,
}) {
  const timedAnatomy = isTimedAnatomyModuleTitle(sessionTitle);
  const miniText = isMiniTextNotesFile(fileName, lessonLabel);
  const isAnatomyTitle = /\banatomy\b|cadaver|dissection|bell\s*ringer/i.test(`${sessionTitle} ${fileName}`);

  const termRoot = getSemesterTermRoot(semesterTerm);
  const termLabel = semesterTerm === 'fall-2026' ? 'Fall 2026' : 'Winter 2027';

  // Special Schulich rule for timed Anatomy Online Modules (e.g. "(118 minutes) Anatomy of the Heart and Mediastinum"):
  //   - Mini-Text PDF Notes -> Anatomy folder
  //   - Lecture / Slides file -> Lecture Slides folder
  //   - Readings / Case Reports -> Readings folder
  //   - Transcripts (.srt) -> Transcripts, Module Content (.txt) -> Module Content
  if (timedAnatomy) {
    const baseClassified = classifyModuleAttachment(fileName, lessonLabel, 'module');
    const fileType = explicitFileType || baseClassified.fileType;

    if (fileType === 'transcript_srt' || fileType === 'transcript_txt') {
      return {
        destDir: path.join(termRoot, 'Transcripts'),
        folderLabel: `${termLabel} · Transcripts`,
        fileType,
        category: 'module',
      };
    }
    if (fileType === 'module_txt') {
      return {
        destDir: path.join(termRoot, 'Module Content'),
        folderLabel: `${termLabel} · Module Content`,
        fileType,
        category: 'module',
      };
    }
    if (miniText) {
      return {
        destDir: path.join(termRoot, 'Anatomy'),
        folderLabel: `${termLabel} · Anatomy`,
        fileType: explicitFileType || 'handout',
        category: 'anatomy',
      };
    }
    if (baseClassified.subfolder === 'Readings') {
      return {
        destDir: path.join(termRoot, 'Readings'),
        folderLabel: `${termLabel} · Readings`,
        fileType: 'reading',
        category: 'reading',
      };
    }
    return {
      destDir: path.join(termRoot, 'Lecture Slides'),
      folderLabel: `${termLabel} · Lecture Slides`,
      fileType: fileType === 'anatomy_lab' ? 'slides_pdf' : fileType,
      category: 'module',
    };
  }

  // Standalone Mini-Text PDF Notes even when sessionTitle wasn't passed still belong in Anatomy
  if (miniText && autoClassifySubfolder) {
    return {
      destDir: path.join(termRoot, 'Anatomy'),
      folderLabel: `${termLabel} · Anatomy`,
      fileType: explicitFileType || 'handout',
      category: 'anatomy',
    };
  }

  const effectiveCategory =
    folderCategory === 'anatomy' || (isAnatomyTitle && (!folderCategory || folderCategory === 'module' || folderCategory === 'lecture'))
      ? 'anatomy'
      : folderCategory || 'lecture';
  const classified = classifyModuleAttachment(fileName, lessonLabel, effectiveCategory);
  const fileType = explicitFileType || classified.fileType;
  const category = classified.category || effectiveCategory;

  // Always place transcripts and module text cleanly in dedicated subfolders under the semester term
  if (fileType === 'transcript_srt' || fileType === 'transcript_txt') {
    const destDir = path.join(termRoot, 'Transcripts');
    return { destDir, folderLabel: `${termLabel} · Transcripts`, fileType, category };
  }
  if (fileType === 'module_txt') {
    const destDir = path.join(termRoot, 'Module Content');
    return { destDir, folderLabel: `${termLabel} · Module Content`, fileType, category };
  }

  // When auto-classifying inside Schulich Elentra grabber, keep Readings in Readings, Anatomy in Anatomy, etc.
  if (autoClassifySubfolder) {
    let sub = classified.subfolder || 'Lecture Slides';
    if (sub === 'Lecture Slides' && effectiveCategory === 'anatomy') sub = 'Anatomy';
    else if (sub === 'Lecture Slides' && effectiveCategory === 'clinical_skills') sub = 'Clinical Skills';
    else if (sub === 'Lecture Slides' && effectiveCategory === 'dssg') sub = 'DSSG';
    else if (sub === 'Lecture Slides' && effectiveCategory === 'isgl') sub = 'ISGL';
    else if (sub === 'Lecture Slides' && effectiveCategory === 'practice') sub = 'Practice';
    const destDir = path.join(termRoot, sub);
    return { destDir, folderLabel: `${termLabel} · ${sub}`, fileType, category };
  }

  if (targetFolderPath) {
    return {
      destDir: targetFolderPath,
      folderLabel: path.basename(targetFolderPath),
      fileType,
      category,
    };
  }

  const fallbackSub = classified.subfolder || 'Lecture Slides';
  return {
    destDir: path.join(termRoot, fallbackSub),
    folderLabel: `${termLabel} · ${fallbackSub}`,
    fileType,
    category,
  };
}

function buildAvailableFolders() {
  const firstYearRoot = path.join(ONEDRIVE_SCHULICH_ROOT, 'First Year');
  const winterRoot = path.join(firstYearRoot, 'Principles of Medicine');
  const fallRoot = path.join(firstYearRoot, 'Foundations of Medicine');

  const folders = [];

  for (const cat of SCHULICH_CATEGORY_FOLDERS) {
    folders.push({
      label: `Winter 2027 · ${cat.name}`,
      path: path.join(winterRoot, cat.name),
      category: cat.category,
      semester: 'winter-2027',
    });
  }

  for (const cat of SCHULICH_CATEGORY_FOLDERS) {
    folders.push({
      label: `Fall 2026 · ${cat.name}`,
      path: path.join(fallRoot, cat.name),
      category: cat.category,
      semester: 'fall-2026',
    });
  }

  folders.push({
    label: 'Schulich Medicine (Root)',
    path: ONEDRIVE_SCHULICH_ROOT,
    category: 'lecture',
    semester: 'winter-2027',
  });

  folders.push({
    label: 'Desktop',
    path: path.join(os.homedir(), 'Desktop'),
    category: 'lecture',
    semester: 'general',
  });

  folders.push({
    label: 'Downloads (Keep in Downloads)',
    path: path.join(os.homedir(), 'Downloads'),
    category: 'lecture',
    semester: 'general',
  });

  return folders;
}

function resolveUniqueDestPath(targetDir, fileName) {
  const ext = path.extname(fileName);
  const stem = path.basename(fileName, ext);
  let candidate = path.join(targetDir, fileName);
  let counter = 1;
  while (fs.existsSync(candidate) && counter < 100) {
    candidate = path.join(targetDir, `${stem} (${counter})${ext}`);
    counter += 1;
  }
  return candidate;
}

function moveFileSafe(src, dest) {
  if (path.resolve(src).toLowerCase() === path.resolve(dest).toLowerCase()) {
    return dest;
  }
  try {
    fs.renameSync(src, dest);
    return dest;
  } catch (err) {
    // Cross-device (e.g. different drive letter) -> copy then unlink
    if (err && err.code === 'EXDEV') {
      fs.copyFileSync(src, dest);
      try {
        fs.unlinkSync(src);
      } catch {
        // leave source if locked by antivirus/browser briefly
      }
      return dest;
    }
    throw err;
  }
}

export class LocalCoPilotBridge {
  constructor({ pdfRendererFn = null, getStatusFn = () => ({}), onActivity = () => {} } = {}) {
    this.pdfRendererFn = pdfRendererFn;
    this.getStatusFn = getStatusFn;
    this.onActivity = onActivity;
    this.server = null;
    this.listening = false;
    this.ingestJobs = new Map();
    this.ingestQueue = [];
    this.ingestWorkerActive = false;
    this.jobSeq = 0;
  }

  enqueueIngestJob({ destPath, fileName, ext = '', ingestOptions = {} }) {
    this.jobSeq += 1;
    const id = `job_${Date.now()}_${this.jobSeq}`;
    const job = {
      id,
      fileName,
      destPath,
      status: 'queued', // queued | running | done | error
      stage: 'Queued for Kevin-OS & Google Drive sync...',
      ingested: false,
      gdriveLinked: false,
      slideCount: 0,
      sessionId: ingestOptions.sessionId || null,
      materialId: null,
      error: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.ingestJobs.set(id, job);
    // Prune older completed jobs beyond 80 entries
    if (this.ingestJobs.size > 80) {
      const oldestKey = this.ingestJobs.keys().next().value;
      if (oldestKey) this.ingestJobs.delete(oldestKey);
    }
    this.ingestQueue.push({ id, destPath, ext, ingestOptions });
    void this.drainIngestQueue();
    return job;
  }

  async drainIngestQueue() {
    if (this.ingestWorkerActive) return;
    this.ingestWorkerActive = true;
    try {
      while (this.ingestQueue.length > 0) {
        const task = this.ingestQueue.shift();
        const job = this.ingestJobs.get(task.id);
        if (!job) continue;
        job.status = 'running';
        job.stage = 'Starting Kevin-OS Vault ingest...';
        job.updatedAt = Date.now();

        try {
          const ingestRes = await ingestLocalStudyFile(task.destPath, {
            ...task.ingestOptions,
            onProgress: (stageText) => {
              job.stage = String(stageText || 'Processing...');
              job.updatedAt = Date.now();
            },
          });
          if (ingestRes?.ok) {
            job.status = 'done';
            job.ingested = true;
            job.gdriveLinked = ['.pdf', '.pptx', '.docx'].includes(task.ext);
            job.slideCount = ingestRes.slideCount || 0;
            job.sessionId = ingestRes.sessionId || job.sessionId;
            job.materialId = ingestRes.materialId || null;
            job.stage = `Synced to Kevin-OS${job.slideCount ? ` (${job.slideCount} slides)` : ''}${job.gdriveLinked ? ' + Google Drive' : ''}`;
            this.log(`Async ingest complete: "${ingestRes.cleanFileName}" -> session ${job.sessionId || 'auto'} (${job.slideCount} slides)`);
          } else {
            job.status = 'error';
            job.error = ingestRes?.reason || 'Skipped during ingest';
            job.stage = job.error;
          }
        } catch (err) {
          job.status = 'error';
          job.error = err instanceof Error ? err.message : String(err);
          job.stage = `Sync error: ${job.error}`;
          this.log(`Async ingest warning for ${job.fileName}: ${job.error}`);
        }
        job.updatedAt = Date.now();
        this.onActivity({ type: 'filed', fileName: job.fileName, destPath: job.destPath, ingested: job.ingested });
      }
    } finally {
      this.ingestWorkerActive = false;
    }
  }

  log(msg) {
    const ts = new Date().toLocaleTimeString('en-US', { hour12: false });
    console.log(`[${ts}] [CoPilotBridge] ${msg}`);
  }

  start() {
    if (this.server) return;

    this.server = http.createServer(async (req, res) => {
      try {
        if (req.method === 'OPTIONS') {
          setCorsHeaders(res);
          res.writeHead(204);
          res.end();
          return;
        }

        const urlObj = new URL(req.url || '/', `http://${COPILOT_BRIDGE_HOST}:${COPILOT_BRIDGE_PORT}`);
        const pathname = urlObj.pathname;

        if (req.method === 'GET' && pathname === '/health') {
          const st = this.getStatusFn() || {};
          sendJson(res, 200, {
            ok: true,
            bridgeVersion: BRIDGE_VERSION,
            port: COPILOT_BRIDGE_PORT,
            oneDriveRoot: ONEDRIVE_SCHULICH_ROOT,
            ankiConnected: Boolean(st.ankiConnected),
            watcherActive: Boolean(st.watcherActive),
          });
          return;
        }

        if (req.method === 'GET' && pathname === '/folders') {
          sendJson(res, 200, {
            ok: true,
            oneDriveRoot: ONEDRIVE_SCHULICH_ROOT,
            folders: buildAvailableFolders(),
          });
          return;
        }

        if (req.method === 'GET' && pathname === '/job-status') {
          const idsParam = urlObj.searchParams.get('ids') || '';
          const ids = idsParam
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean);
          const jobs =
            ids.length > 0
              ? ids.map((id) => this.ingestJobs.get(id)).filter(Boolean)
              : Array.from(this.ingestJobs.values()).slice(-20);
          sendJson(res, 200, { ok: true, jobs });
          return;
        }

        if (req.method === 'POST' && pathname === '/open-folder') {
          const body = await readJsonBody(req);
          const folderPath = String(body.folderPath || '').trim();
          if (!folderPath) {
            sendJson(res, 400, { ok: false, error: 'folderPath is required' });
            return;
          }
          if (!fs.existsSync(folderPath)) {
            fs.mkdirSync(folderPath, { recursive: true });
          }
          await shell.openPath(folderPath);
          sendJson(res, 200, { ok: true, folderPath });
          return;
        }

        if (req.method === 'POST' && pathname === '/file-download') {
          const body = await readJsonBody(req);
          const sourcePath = String(body.sourcePath || '').trim();
          const targetFolderPath = String(body.targetFolderPath || '').trim();

          if (!sourcePath || !fs.existsSync(sourcePath)) {
            sendJson(res, 404, { ok: false, error: `Downloaded file not found: ${sourcePath}` });
            return;
          }
          if (!targetFolderPath) {
            sendJson(res, 400, { ok: false, error: 'targetFolderPath is required' });
            return;
          }

          const baseName = path.basename(sourcePath);
          let resolvedDestDir = targetFolderPath;
          let resolvedFolderLabel = '';
          let resolvedCategory = body.folderCategory || undefined;
          let resolvedFileType = undefined;

          // Apply smart timed-Anatomy split (Lecture file -> Lecture Slides, Mini-Text PDF Notes -> Anatomy)
          // even for manual/fallback Vivaldi downloads!
          if (body.ingestToKevinOs && (isTimedAnatomyModuleTitle(body.sessionTitle || '') || isMiniTextNotesFile(baseName))) {
            const smartDest = resolveStudyDestination({
              targetFolderPath,
              semesterTerm: body.semesterTerm || 'winter-2027',
              folderCategory: body.folderCategory || 'module',
              fileName: baseName,
              sessionTitle: body.sessionTitle || '',
              autoClassifySubfolder: true,
            });
            resolvedDestDir = smartDest.destDir;
            resolvedFolderLabel = smartDest.folderLabel;
            resolvedCategory = smartDest.category;
            resolvedFileType = smartDest.fileType;
          }

          fs.mkdirSync(resolvedDestDir, { recursive: true });
          const destPath =
            path.resolve(path.dirname(sourcePath)).toLowerCase() === path.resolve(resolvedDestDir).toLowerCase()
              ? sourcePath
              : resolveUniqueDestPath(resolvedDestDir, baseName);

          // Mark path managed BEFORE moving so OneDriveFolderWatcher doesn't double-ingest it!
          markManagedFilePath(destPath, 240_000);
          moveFileSafe(sourcePath, destPath);
          this.log(`Filed "${baseName}" -> ${destPath}`);

          let ingested = false;
          let gdriveLinked = false;
          let slideCount = 0;
          let sessionId = body.sessionId || null;
          let ingestError = '';

          if (body.ingestToKevinOs && isSupportedStudyFile(destPath)) {
            try {
              const ingestRes = await ingestLocalStudyFile(destPath, {
                sessionId: body.sessionId || null,
                sessionTitle: body.sessionTitle || undefined,
                category: resolvedCategory,
                fileType: resolvedFileType,
                pdfRendererFn: this.pdfRendererFn,
                runVisionOcrOnDiagrams: false,
              });
              if (ingestRes?.ok) {
                ingested = true;
                gdriveLinked = ['.pdf', '.pptx', '.docx'].includes(path.extname(destPath).toLowerCase());
                slideCount = ingestRes.slideCount || 0;
                sessionId = ingestRes.sessionId || sessionId;
                this.log(`Ingested & mirrored to Drive/Vault: ${ingestRes.cleanFileName} (${slideCount} slides)`);
              }
            } catch (err) {
              ingestError = err instanceof Error ? err.message : String(err);
              this.log(`Vault ingest warning for ${baseName}: ${ingestError}`);
            }
          }

          this.onActivity({ type: 'filed', fileName: path.basename(destPath), destPath, ingested });

          sendJson(res, 200, {
            ok: true,
            fileName: path.basename(destPath),
            destPath,
            folderLabel: resolvedFolderLabel || undefined,
            ingested,
            gdriveLinked,
            slideCount,
            sessionId,
            ingestError: ingestError || undefined,
          });
          return;
        }

        if (req.method === 'POST' && pathname === '/save-base64') {
          const body = await readJsonBody(req, 65_000_000);
          const rawB64 = String(body.base64Data || '').replace(/^data:[^;]+;base64,/, '').trim();
          if (!rawB64) {
            sendJson(res, 400, { ok: false, error: 'base64Data is required' });
            return;
          }

          const buf = Buffer.from(rawB64, 'base64');
          if (buf.length < 150) {
            sendJson(res, 422, { ok: false, error: 'Decoded file payload is empty or too small' });
            return;
          }

          const sniffed = sniffBinaryExtension(buf, '');
          if (sniffed === 'HTML') {
            sendJson(res, 422, {
              ok: false,
              error: 'Fetched URL returned an HTML page (login wall or viewer wrapper), not a document binary',
            });
            return;
          }

          let rawName = String(body.fileName || 'document.pdf')
            .replace(/\s*\(?\d+(?:\.\d+)?\s*(?:kb|mb|gb|bytes?)\)?\s*$/gi, '')
            .replace(/\s+\d+(?:\.\d+)?\s*(?:kb|mb|gb|bytes?)\b/gi, '')
            .trim();
          const validExts = ['.pdf', '.pptx', '.ppt', '.docx', '.doc', '.xlsx', '.xls', '.srt', '.vtt', '.txt'];
          let ext = path.extname(rawName).toLowerCase();
          if (!validExts.includes(ext)) {
            if (sniffed) {
              ext = sniffed;
              rawName = `${rawName}${ext}`;
            } else {
              sendJson(res, 422, { ok: false, error: `Unsupported file type for "${rawName}"` });
              return;
            }
          } else if (sniffed && ['.pdf', '.pptx', '.docx', '.xlsx'].includes(sniffed) && ext !== sniffed) {
            rawName = `${rawName.slice(0, -ext.length)}${sniffed}`;
            ext = sniffed;
          }

          const safeName = sanitizeFileName(rawName, `document${ext || '.pdf'}`);
          const destInfo = resolveStudyDestination({
            targetFolderPath: String(body.targetFolderPath || '').trim(),
            semesterTerm: body.semesterTerm || 'winter-2027',
            folderCategory: body.folderCategory || 'lecture',
            fileName: safeName,
            sessionTitle: body.sessionTitle || '',
            lessonLabel: body.lessonLabel || '',
            explicitFileType: body.fileType || '',
            autoClassifySubfolder: body.autoClassifySubfolder !== false,
          });

          fs.mkdirSync(destInfo.destDir, { recursive: true });
          const destPath = path.join(destInfo.destDir, safeName);
          // Mark managed BEFORE write so folder-watcher does not double-ingest!
          markManagedFilePath(destPath, 240_000);
          fs.writeFileSync(destPath, buf);
          this.log(`Saved binary "${safeName}" (${(buf.length / 1024).toFixed(0)} KB) -> ${destPath}`);

          let ingested = false;
          let gdriveLinked = false;
          let slideCount = 0;
          let sessionId = body.sessionId || null;
          let materialId = null;
          let ingestError = '';
          let jobId = null;
          let ingestStatus = 'skipped';

          if (body.ingestToKevinOs !== false && isSupportedStudyFile(destPath)) {
            const ingestOpts = {
              sessionId: body.sessionId || null,
              sessionTitle: body.sessionTitle || undefined,
              category: destInfo.category,
              fileType: destInfo.fileType,
              panoptoUrl: body.panoptoUrl || undefined,
              pdfRendererFn: this.pdfRendererFn,
              runVisionOcrOnDiagrams: false,
            };
            if (body.asyncIngest) {
              const job = this.enqueueIngestJob({ destPath, fileName: safeName, ext, ingestOptions: ingestOpts });
              jobId = job.id;
              ingestStatus = job.status;
            } else {
              try {
                const ingestRes = await ingestLocalStudyFile(destPath, ingestOpts);
                if (ingestRes?.ok) {
                  ingested = true;
                  ingestStatus = 'done';
                  gdriveLinked = ['.pdf', '.pptx', '.docx'].includes(ext);
                  slideCount = ingestRes.slideCount || 0;
                  sessionId = ingestRes.sessionId || sessionId;
                  materialId = ingestRes.materialId || null;
                  this.log(`Ingested "${ingestRes.cleanFileName}" -> session ${sessionId || 'auto'} (${slideCount} slides)`);
                }
              } catch (err) {
                ingestStatus = 'error';
                ingestError = err instanceof Error ? err.message : String(err);
                this.log(`Vault ingest warning for ${safeName}: ${ingestError}`);
              }
            }
          }

          if (!body.asyncIngest) {
            this.onActivity({ type: 'filed', fileName: safeName, destPath, ingested });
          }

          sendJson(res, 200, {
            ok: true,
            fileName: safeName,
            destPath,
            folderLabel: destInfo.folderLabel,
            fileType: destInfo.fileType,
            category: destInfo.category,
            size: buf.length,
            ingested,
            ingestStatus,
            jobId,
            gdriveLinked,
            slideCount,
            sessionId,
            materialId,
            ingestError: ingestError || undefined,
          });
          return;
        }

        if (req.method === 'POST' && pathname === '/save-text') {
          const body = await readJsonBody(req, 15_000_000);
          const textContent = String(body.textContent || '').trim();
          if (textContent.length < 20) {
            sendJson(res, 400, { ok: false, error: 'textContent is empty or too short' });
            return;
          }

          const explicitType = String(body.fileType || '').trim();
          const defaultExt = explicitType === 'transcript_srt' ? '.srt' : '.txt';
          let rawName = String(body.fileName || `module_content${defaultExt}`).trim();
          if (!/\.(txt|srt|vtt)$/i.test(rawName)) {
            rawName = `${rawName}${defaultExt}`;
          }
          const safeName = sanitizeFileName(rawName, `module_content${defaultExt}`);

          const destInfo = resolveStudyDestination({
            targetFolderPath: String(body.targetFolderPath || '').trim(),
            semesterTerm: body.semesterTerm || 'winter-2027',
            folderCategory: body.folderCategory || 'lecture',
            fileName: safeName,
            sessionTitle: body.sessionTitle || '',
            lessonLabel: body.lessonLabel || '',
            explicitFileType: explicitType,
            autoClassifySubfolder: true,
          });

          fs.mkdirSync(destInfo.destDir, { recursive: true });
          const destPath = path.join(destInfo.destDir, safeName);
          markManagedFilePath(destPath, 240_000);
          fs.writeFileSync(destPath, textContent, 'utf8');
          this.log(`Saved text "${safeName}" (${textContent.length} chars) -> ${destPath}`);

          let ingested = false;
          let sessionId = body.sessionId || null;
          let materialId = null;
          let ingestError = '';
          let jobId = null;
          let ingestStatus = 'skipped';

          if (body.ingestToKevinOs !== false && isSupportedStudyFile(destPath)) {
            const ingestOpts = {
              sessionId: body.sessionId || null,
              sessionTitle: body.sessionTitle || undefined,
              category: destInfo.category,
              fileType: destInfo.fileType,
              panoptoUrl: body.panoptoUrl || undefined,
              panoptoDeliveryId: body.panoptoDeliveryId || undefined,
              pdfRendererFn: null,
              runVisionOcrOnDiagrams: false,
            };
            if (body.asyncIngest) {
              const job = this.enqueueIngestJob({ destPath, fileName: safeName, ext: path.extname(safeName).toLowerCase(), ingestOptions: ingestOpts });
              jobId = job.id;
              ingestStatus = job.status;
            } else {
              try {
                const ingestRes = await ingestLocalStudyFile(destPath, ingestOpts);
                if (ingestRes?.ok) {
                  ingested = true;
                  ingestStatus = 'done';
                  sessionId = ingestRes.sessionId || sessionId;
                  materialId = ingestRes.materialId || null;
                  this.log(`Ingested text "${ingestRes.cleanFileName}" (${destInfo.fileType}) -> session ${sessionId || 'auto'}`);
                }
              } catch (err) {
                ingestStatus = 'error';
                ingestError = err instanceof Error ? err.message : String(err);
                this.log(`Vault text ingest warning for ${safeName}: ${ingestError}`);
              }
            }
          }

          if (!body.asyncIngest) {
            this.onActivity({ type: 'filed', fileName: safeName, destPath, ingested });
          }

          sendJson(res, 200, {
            ok: true,
            fileName: safeName,
            destPath,
            folderLabel: destInfo.folderLabel,
            fileType: destInfo.fileType,
            charCount: textContent.length,
            ingested,
            ingestStatus,
            jobId,
            sessionId,
            materialId,
            ingestError: ingestError || undefined,
          });
          return;
        }

        sendJson(res, 404, { ok: false, error: 'Not found' });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    });

    this.server.on('error', (err) => {
      this.listening = false;
      this.log(`Bridge server error on ${COPILOT_BRIDGE_HOST}:${COPILOT_BRIDGE_PORT}: ${err.message}`);
    });

    this.server.listen(COPILOT_BRIDGE_PORT, COPILOT_BRIDGE_HOST, () => {
      this.listening = true;
      this.log(`Listening on http://${COPILOT_BRIDGE_HOST}:${COPILOT_BRIDGE_PORT} (localhost-only)`);
      this.onActivity({ type: 'listening', port: COPILOT_BRIDGE_PORT });
    });
  }

  stop() {
    if (this.server) {
      try {
        this.server.close();
      } catch {
        // ignore
      }
      this.server = null;
      this.listening = false;
    }
  }
}
