import fs from 'node:fs';
import path from 'node:path';
import chokidar from 'chokidar';
import { ONEDRIVE_SCHULICH_ROOT } from './config.mjs';
import { ingestLocalStudyFile, isSupportedStudyFile } from './doc-processor.mjs';

// Tracks file paths currently being written/ingested by Capture Window or Weekly Compiler
// so Chokidar never races against them and steals files onto bogus auto-created sessions!
const managedPaths = new Map();

function normalizePathKey(p) {
  return path.resolve(String(p || '')).toLowerCase();
}

export function markManagedFilePath(filePath, ttlMs = 180_000) {
  if (!filePath) return;
  managedPaths.set(normalizePathKey(filePath), Date.now() + ttlMs);
}

export function isManagedFilePath(filePath) {
  if (!filePath) return false;
  const key = normalizePathKey(filePath);
  const exp = managedPaths.get(key);
  if (!exp) return false;
  if (Date.now() > exp) {
    managedPaths.delete(key);
    return false;
  }
  return true;
}

export class OneDriveFolderWatcher {
  constructor(pdfRendererFn = null, onActivity = () => {}) {
    this.rootDir = ONEDRIVE_SCHULICH_ROOT;
    this.pdfRendererFn = pdfRendererFn;
    this.onActivity = onActivity;
    this.watcher = null;
    this.active = false;
    this.processedCache = new Set();
  }

  log(msg) {
    const ts = new Date().toLocaleTimeString('en-US', { hour12: false });
    console.log(`[${ts}] [OneDriveWatcher] ${msg}`);
  }

  start() {
    if (this.watcher) return;
    if (!fs.existsSync(this.rootDir)) {
      this.log(`OneDrive Schulich folder not found at ${this.rootDir} — watcher paused.`);
      this.active = false;
      return;
    }

    this.watcher = chokidar.watch(this.rootDir, {
      ignoreInitial: true, // Don't flood API on boot; use explicit scanLocalFolder for historical files
      persistent: true,
      awaitWriteFinish: {
        stabilityThreshold: 2000,
        pollInterval: 250,
      },
      ignored: [
        /(^|[\/\\])\../,
        /~\$.*/,
        /[\/\\]Notes[\/\\]/i, // Avoid loops on our own mirrored .md notes
        /[\/\\]Downloads[\/\\]/i, // Exclusively managed with exact sessionId by Capture Window
        /[\/\\]Module Content[\/\\]/i, // Exclusively managed with exact sessionId by Module Extractor
        /[\/\\]Transcripts[\/\\]/i, // Exclusively managed with exact sessionId by Panopto Extractor
        /\.apkg$/i,
        /\.mp4$/i,
        /\.wav$/i,
        /\.xlsx$/i,
      ],
    });

    this.watcher.on('add', (filePath) => {
      void this.handleFileEvent(filePath);
    });
    this.watcher.on('change', (filePath) => {
      void this.handleFileEvent(filePath);
    });
    this.watcher.on('ready', () => {
      this.active = true;
      this.log(`Watching ${this.rootDir}`);
      this.onActivity({ type: 'ready', rootDir: this.rootDir });
    });
    this.watcher.on('error', (err) => {
      this.log(`Watcher error: ${err.message}`);
    });
  }

  async handleFileEvent(filePath) {
    if (!isSupportedStudyFile(filePath)) return;
    if (isManagedFilePath(filePath)) {
      this.log(`Skipping managed download (handled by Capture Window / Compiler): ${path.basename(filePath)}`);
      return;
    }
    try {
      this.log(`Detected study file: ${path.basename(filePath)}`);
      const res = await ingestLocalStudyFile(filePath, {
        pdfRendererFn: this.pdfRendererFn,
        runVisionOcrOnDiagrams: true,
      });
      if (res.ok) {
        this.log(`Ingested ${res.cleanFileName} (${res.slideCount} slides, ${res.indexedChunks} vault chunks)`);
        this.onActivity({ type: 'ingested', file: res.cleanFileName });
      }
    } catch (err) {
      this.log(`Ingest failed for ${path.basename(filePath)}: ${err.message}`);
    }
  }

  /**
   * Manually scans a subfolder (e.g. "First Year/Foundations of Medicine/Lecture Slides")
   * for safe sandbox testing or historical Clerkship Vault backfilling.
   */
  async scanFolder({ subpath = '', maxFiles = 15 } = {}) {
    const targetDir = subpath ? path.join(this.rootDir, subpath) : this.rootDir;
    if (!fs.existsSync(targetDir)) {
      return { ok: false, processed: 0, skipped: 0, errors: [`Folder not found: ${targetDir}`] };
    }

    const candidates = [];
    const walk = (dir) => {
      const entries = fs.readdirSync(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (/^(notes|_to_delete|\.git)$/i.test(entry.name)) continue;
          walk(full);
        } else if (isSupportedStudyFile(full) && !entry.name.startsWith('~$')) {
          candidates.push(full);
        }
      }
    };
    walk(targetDir);

    let processed = 0;
    let skipped = 0;
    const errors = [];
    const slice = candidates.slice(0, Math.max(1, Math.min(maxFiles, 100)));

    for (const file of slice) {
      if (this.processedCache.has(file)) {
        skipped += 1;
        continue;
      }
      try {
        const res = await ingestLocalStudyFile(file, {
          pdfRendererFn: this.pdfRendererFn,
          runVisionOcrOnDiagrams: false, // fast batch scan
        });
        if (res.ok) {
          this.processedCache.add(file);
          processed += 1;
        } else {
          skipped += 1;
        }
      } catch (err) {
        errors.push(`${path.basename(file)}: ${err.message}`);
      }
    }

    return { ok: true, processed, skipped, totalFound: candidates.length, errors };
  }

  /**
   * Writes clean Obsidian-compatible Markdown (.md) mirrors of editable Kevin-OS notes & DSSG/ISGL drafts
   * straight into `OneDrive\Schulich Medicine\Notes\` (auto-synced to OneDrive + Google Drive!).
   */
  mirrorMarkdownNote({ relativePath, content }) {
    try {
      const cleanRel = String(relativePath || `note-${Date.now()}.md`)
        .replace(/^[/\\]+/, '')
        .replace(/\.\./g, '');
      const notesRoot = path.join(this.rootDir, 'Notes');
      const fullPath = path.join(notesRoot, cleanRel.endsWith('.md') ? cleanRel : `${cleanRel}.md`);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, String(content || ''), 'utf8');
      return { ok: true, fullPath };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  stop() {
    if (this.watcher) {
      void this.watcher.close();
      this.watcher = null;
      this.active = false;
    }
  }
}
