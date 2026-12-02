const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kevinDesktop', {
  isDesktop: true,
  getStatus: () => ipcRenderer.invoke('desktop:get-status'),
  openElentraLogin: () => ipcRenderer.invoke('elentra:open-login'),
  pullElentraWeek: (opts) => ipcRenderer.invoke('elentra:pull-week', opts || {}),
  scanLocalFolder: (opts) => ipcRenderer.invoke('watcher:scan-folder', opts || {}),
  mirrorMarkdownNote: (opts) => ipcRenderer.invoke('notes:mirror-markdown', opts || {}),
  openLocalPath: (targetPath) => ipcRenderer.invoke('desktop:open-path', targetPath),
  triggerAnkiSync: () => ipcRenderer.invoke('anki:trigger-sync'),
});
