import path from 'node:path';
import { app, BrowserWindow, ipcMain, Menu, nativeImage, screen, shell, Tray } from 'electron';
import { fileURLToPath } from 'node:url';
import {
  BRIDGE_VERSION,
  KEVIN_OS_URL,
  ONEDRIVE_SCHULICH_ROOT,
  USE_DEV_LOCAL,
} from './config.mjs';
import { AnkiDesktopWorker } from './anki-worker.mjs';
import { OneDriveFolderWatcher } from './folder-watcher.mjs';
import {
  configureSchulichSession,
  ElentraPanoptoPuller,
  flushSchulichSessionCookies,
} from './elentra-panopto-puller.mjs';
import { renderPdfSlidesToJpegs } from './pdf-renderer.mjs';
import { InteractiveModuleCaptureManager } from './module-capture-window.mjs';
import { LocalCoPilotBridge } from './copilot-bridge.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let mainWindow = null;
let floatingTimerWindow = null;
let lastFloatingTimerState = null;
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

const captureManager = new InteractiveModuleCaptureManager(renderPdfSlidesToJpegs, (ev) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('elentra:capture-update', ev);
  }
});

const copilotBridge = new LocalCoPilotBridge({
  pdfRendererFn: renderPdfSlidesToJpegs,
  getStatusFn: () => ({
    ankiConnected: ankiWorker.connected,
    watcherActive: folderWatcher.active,
  }),
  onActivity: () => {
    refreshTrayMenu();
  },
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
  const trayPath = path.join(__dirname, 'tray-icon.png');
  const img = nativeImage.createFromPath(trayPath);
  if (!img.isEmpty()) return img;
  return nativeImage.createFromPath(path.join(__dirname, 'icon.png')).resize({ width: 32, height: 32 });
}

function getAppIconPath() {
  return path.join(__dirname, 'icon.png');
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: `Kevin-OS Desktop (${BRIDGE_VERSION})`, enabled: false },
    { type: 'separator' },
    { label: `AnkiConnect: ${ankiWorker.connected ? 'Connected ✓' : 'Waiting for Anki...'}`, enabled: false },
    { label: `Elentra SSO: ${elentraPuller.ssoStatus}`, enabled: false },
    { label: `OneDrive Watcher: ${folderWatcher.active ? 'Live ✓' : 'Paused'}`, enabled: false },
    { label: `Vivaldi Co-Pilot Bridge: ${copilotBridge.listening ? 'Live (127.0.0.1:43127) ✓' : 'Starting...'}`, enabled: false },
    { type: 'separator' },
    {
      label: 'Open Med School Command Center',
      click: () => {
        showMainWindow('/school');
      },
    },
    {
      label: 'Float Study Timer on Desktop',
      click: () => {
        openFloatingTimerWindow(lastFloatingTimerState);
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
    icon: getAppIconPath(),
    title: 'Kevin-OS · Schulich Med School Command Center',
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.webContents.on('did-finish-load', () => {
    console.log(`[Desktop] Window loaded: ${mainWindow?.webContents.getURL()}`);
  });

  mainWindow.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error(`[Desktop] Failed to load ${url} (${code}): ${desc}`);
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

function openFloatingTimerWindow(initialState = null) {
  if (initialState) lastFloatingTimerState = initialState;

  if (floatingTimerWindow && !floatingTimerWindow.isDestroyed()) {
    floatingTimerWindow.show();
    floatingTimerWindow.focus();
    if (lastFloatingTimerState) {
      floatingTimerWindow.webContents.send('study:floating-state', lastFloatingTimerState);
    }
    return { ok: true };
  }

  const display = screen.getPrimaryDisplay();
  const workArea = display?.workArea || { x: 0, y: 0, width: 1280, height: 720 };
  const width = 338;
  const height = 132;
  const x = Math.max(workArea.x + 12, workArea.x + workArea.width - width - 24);
  const y = Math.max(workArea.y + 12, workArea.y + workArea.height - height - 24);

  floatingTimerWindow = new BrowserWindow({
    width,
    height,
    x,
    y,
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    alwaysOnTop: true,
    skipTaskbar: false,
    backgroundColor: '#0b0c12',
    icon: getAppIconPath(),
    title: 'Study Timer · Kevin-OS',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'floating-timer-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  floatingTimerWindow.setAlwaysOnTop(true, 'screen-saver');
  floatingTimerWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  floatingTimerWindow.once('ready-to-show', () => {
    floatingTimerWindow?.show();
    if (lastFloatingTimerState) {
      floatingTimerWindow?.webContents.send('study:floating-state', lastFloatingTimerState);
    }
  });

  floatingTimerWindow.on('closed', () => {
    floatingTimerWindow = null;
  });

  void floatingTimerWindow.loadFile(path.join(__dirname, 'floating-timer.html'));
  return { ok: true };
}

function closeFloatingTimerWindow() {
  if (floatingTimerWindow && !floatingTimerWindow.isDestroyed()) {
    floatingTimerWindow.close();
  }
  floatingTimerWindow = null;
  return { ok: true };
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
    const reportProgress = (payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('elentra:compile-progress', payload);
      }
    };
    return elentraPuller.pullWeekMaterials(opts || {}, reportProgress);
  });

  ipcMain.handle('elentra:open-capture-window', async (_e, opts) => {
    return captureManager.openForSession(opts || {});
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

  ipcMain.handle('study:open-floating-timer', async (_e, initialState) => {
    return openFloatingTimerWindow(initialState || null);
  });

  ipcMain.handle('study:close-floating-timer', async () => {
    return closeFloatingTimerWindow();
  });

  ipcMain.on('study:sync-floating-timer', (_e, payload) => {
    if (!payload) return;
    lastFloatingTimerState = payload;
    if (floatingTimerWindow && !floatingTimerWindow.isDestroyed()) {
      floatingTimerWindow.webContents.send('study:floating-state', payload);
    }
  });

  ipcMain.on('study:floating-action', (_e, action) => {
    if (!action) return;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('study:floating-action', action);
    }
  });

  ipcMain.on('study:floating-close', () => {
    closeFloatingTimerWindow();
  });

  ipcMain.on('study:floating-focus-main', () => {
    showMainWindow('/school?tab=study');
  });
}

// Single instance lock so clicking Desktop shortcut restores tray window cleanly
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindow('/school'));

  app.whenReady().then(async () => {
    if (process.platform === 'win32') {
      app.setAppUserModelId('com.kevinnguyen.kevinos.desktop');
    }
    registerIpcHandlers();
    const trayImg = createTrayIcon();
    console.log(`[Desktop] Tray icon loaded: ${trayImg.isEmpty() ? 'EMPTY' : 'OK'} (${trayImg.getSize().width}x${trayImg.getSize().height})`);
    tray = new Tray(trayImg);
    tray.on('click', () => showMainWindow('/school'));
    tray.on('double-click', () => showMainWindow('/school'));
    refreshTrayMenu();

    configureSchulichSession();
    createMainWindow();
    ankiWorker.start();
    folderWatcher.start();
    copilotBridge.start();
    await elentraPuller.checkSsoStatus();
    void reportDesktopHeartbeat();

    // Periodic heartbeat every 5 minutes
    setInterval(() => {
      void reportDesktopHeartbeat();
    }, 5 * 60_000);

    // Gentle 10-minute Elentra keep-alive ping while Desktop is running so PHP session doesn't idle out
    setInterval(() => {
      if (elentraPuller.ssoStatus === 'connected') {
        void elentraPuller.checkSsoStatus();
      }
    }, 10 * 60_000);
  });

  app.on('before-quit', () => {
    isQuitting = true;
    closeFloatingTimerWindow();
    copilotBridge.stop();
    ankiWorker.stop();
    folderWatcher.stop();
    void flushSchulichSessionCookies();
  });
}
