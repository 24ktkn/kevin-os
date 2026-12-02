import path from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
import { fileURLToPath } from 'node:url';
import {
  BRIDGE_VERSION,
  KEVIN_OS_URL,
  ONEDRIVE_SCHULICH_ROOT,
  USE_DEV_LOCAL,
} from './config.mjs';
import { AnkiDesktopWorker } from './anki-worker.mjs';
import { OneDriveFolderWatcher } from './folder-watcher.mjs';
import { ElentraPanoptoPuller } from './elentra-panopto-puller.mjs';
import { renderPdfSlidesToJpegs } from './pdf-renderer.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow = null;
let tray = null;
let isQuitting = false;

const ankiWorker = new AnkiDesktopWorker(() => {
  refreshTrayMenu();
  void reportDesktopHeartbeat();
});

const elentraPuller = new ElentraPanoptoPuller(renderPdfSlidesToJpegs, () => {
  refreshTrayMenu();
  void reportDesktopHeartbeat();
});

const folderWatcher = new OneDriveFolderWatcher(renderPdfSlidesToJpegs, () => {
  refreshTrayMenu();
});

async function reportDesktopHeartbeat() {
  try {
    await fetch(`${KEVIN_OS_URL}/api/school/profile`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        desktop_last_seen_at: new Date().toISOString(),
        elentra_sso_status: elentraPuller.ssoStatus,
      }),
    });
  } catch {
    // non-fatal when offline
  }
}

function createTrayIcon() {
  // Crisp minimal 16x16 cyan/indigo icon SVG encoded as data URL so zero missing asset issues
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#06b6d4"/>
          <stop offset="100%" stop-color="#6366f1"/>
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="8" fill="url(#g)"/>
      <text x="16" y="22" font-family="Segoe UI, Arial" font-weight="bold" font-size="16" text-anchor="middle" fill="#ffffff">K</text>
    </svg>
  `.trim();
  const dataUrl = `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
  return nativeImage.createFromDataURL(dataUrl);
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: `Kevin-OS Desktop (${BRIDGE_VERSION})`, enabled: false },
    { type: 'separator' },
    { label: `AnkiConnect: ${ankiWorker.connected ? 'Connected ✓' : 'Waiting for Anki...'}`, enabled: false },
    { label: `Elentra SSO: ${elentraPuller.ssoStatus}`, enabled: false },
    { label: `OneDrive Watcher: ${folderWatcher.active ? 'Live ✓' : 'Paused'}`, enabled: false },
    { type: 'separator' },
    {
      label: 'Open Med School Command Center',
      click: () => {
        showMainWindow('/school');
      },
    },
    {
      label: 'Sign in / Refresh Elentra SSO',
      click: () => {
        void elentraPuller.openElentraLoginWindow();
      },
    },
    {
      label: 'Force Anki Sync Now',
      click: () => {
        void ankiWorker.runSyncCycle(true);
      },
    },
    {
      label: 'Open Schulich OneDrive Folder',
      click: () => {
        void shell.openPath(ONEDRIVE_SCHULICH_ROOT);
      },
    },
    { type: 'separator' },
    {
      label: 'Start with Windows',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
      },
    },
    {
      label: 'Quit Kevin-OS Desktop',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`Kevin-OS Desktop · Anki: ${ankiWorker.connected ? 'Live' : 'Offline'} · SSO: ${elentraPuller.ssoStatus}`);
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 700,
    backgroundColor: '#0A0A0D',
    title: 'Kevin-OS · Schulich Med School Command Center',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });

  const targetUrl = `${KEVIN_OS_URL}/school`;
  console.log(`[Desktop] Loading ${targetUrl}${USE_DEV_LOCAL ? ' (dev local)' : ''}`);
  void mainWindow.loadURL(targetUrl);
}

function showMainWindow(route = '/school') {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
  }
  if (route && mainWindow) {
    const desired = `${KEVIN_OS_URL}${route}`;
    if (!mainWindow.webContents.getURL().startsWith(desired)) {
      void mainWindow.loadURL(desired);
    }
  }
  mainWindow?.show();
  mainWindow?.focus();
}

function registerIpcHandlers() {
  ipcMain.handle('desktop:get-status', async () => {
    const sso = await elentraPuller.checkSsoStatus();
    return {
      ankiConnected: ankiWorker.connected,
      elentraSsoStatus: sso,
      watcherActive: folderWatcher.active,
      oneDriveRoot: ONEDRIVE_SCHULICH_ROOT,
      appVersion: BRIDGE_VERSION,
    };
  });

  ipcMain.handle('elentra:open-login', async () => {
    return elentraPuller.openElentraLoginWindow();
  });

  ipcMain.handle('elentra:pull-week', async (_e, opts) => {
    return elentraPuller.pullWeekMaterials(opts || {});
  });

  ipcMain.handle('watcher:scan-folder', async (_e, opts) => {
    return folderWatcher.scanFolder(opts || {});
  });

  ipcMain.handle('notes:mirror-markdown', async (_e, opts) => {
    return folderWatcher.mirrorMarkdownNote(opts || {});
  });

  ipcMain.handle('desktop:open-path', async (_e, targetPath) => {
    if (targetPath) await shell.openPath(String(targetPath));
    return { ok: true };
  });

  ipcMain.handle('anki:trigger-sync', async () => {
    await ankiWorker.runSyncCycle(true);
    return { ok: true };
  });
}

// Single instance lock so clicking Desktop shortcut restores tray window cleanly
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow('/school'));

  app.whenReady().then(async () => {
    registerIpcHandlers();
    tray = new Tray(createTrayIcon());
    tray.on('double-click', () => showMainWindow('/school'));
    refreshTrayMenu();

    createMainWindow();
    ankiWorker.start();
    folderWatcher.start();
    await elentraPuller.checkSsoStatus();
    void reportDesktopHeartbeat();

    // Periodic heartbeat every 5 minutes
    setInterval(() => {
      void reportDesktopHeartbeat();
    }, 5 * 60_000);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    ankiWorker.stop();
    folderWatcher.stop();
  });
}
