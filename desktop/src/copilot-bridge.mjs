import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { shell } from 'electron';
import { BRIDGE_VERSION, ONEDRIVE_SCHULICH_ROOT } from './config.mjs';
import { ingestLocalStudyFile, isSupportedStudyFile } from './doc-processor.mjs';
import { markManagedFilePath } from './folder-watcher.mjs';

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

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Body too large'));
      }
    });
    req.on('end', () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch (err) {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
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

          fs.mkdirSync(targetFolderPath, { recursive: true });
          const baseName = path.basename(sourcePath);
          const destPath =
            path.resolve(path.dirname(sourcePath)).toLowerCase() === path.resolve(targetFolderPath).toLowerCase()
              ? sourcePath
              : resolveUniqueDestPath(targetFolderPath, baseName);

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
                category: body.folderCategory || undefined,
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
            ingested,
            gdriveLinked,
            slideCount,
            sessionId,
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
