const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kevinDesktop', {
  isDesktop: true,
  getStatus: () => ipcRenderer.invoke('desktop:get-status'),
  openElentraLogin: () => ipcRenderer.invoke('elentra:open-login'),
  pullElentraWeek: (opts) => ipcRenderer.invoke('elentra:pull-week', opts || {}),
  onCompileProgress: (callback) => {
    const handler = (_event, payload) => {
      try {
        callback(payload);
      } catch {
        // ignore listener errors
      }
    };
    ipcRenderer.on('elentra:compile-progress', handler);
    return () => ipcRenderer.removeListener('elentra:compile-progress', handler);
  },
  openModuleCaptureWindow: (opts) => ipcRenderer.invoke('elentra:open-capture-window', opts || {}),
  onCaptureUpdate: (callback) => {
    const handler = (_event, payload) => {
      try {
        callback(payload);
      } catch {
        // ignore listener errors
      }
    };
    ipcRenderer.on('elentra:capture-update', handler);
    return () => ipcRenderer.removeListener('elentra:capture-update', handler);
  },
  scanLocalFolder: (opts) => ipcRenderer.invoke('watcher:scan-folder', opts || {}),
  mirrorMarkdownNote: (opts) => ipcRenderer.invoke('notes:mirror-markdown', opts || {}),
  openLocalPath: (targetPath) => ipcRenderer.invoke('desktop:open-path', targetPath),
  triggerAnkiSync: () => ipcRenderer.invoke('anki:trigger-sync'),
  openFloatingTimer: (initialState) => ipcRenderer.invoke('study:open-floating-timer', initialState || null),
  closeFloatingTimer: () => ipcRenderer.invoke('study:close-floating-timer'),
  syncFloatingTimer: (payload) => ipcRenderer.send('study:sync-floating-timer', payload),
  onFloatingTimerAction: (callback) => {
    const handler = (_event, action) => {
      try {
        callback(action);
      } catch {
        // ignore listener errors
      }
    };
    ipcRenderer.on('study:floating-action', handler);
    return () => ipcRenderer.removeListener('study:floating-action', handler);
  },
});
