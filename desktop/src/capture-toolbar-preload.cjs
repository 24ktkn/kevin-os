const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('captureBar', {
  nav: (action) => ipcRenderer.invoke('capture-bar:nav', action),
  snapModule: () => ipcRenderer.invoke('capture-bar:snap-module'),
  grabPanopto: () => ipcRenderer.invoke('capture-bar:grab-panopto'),
});
