const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('floatingTimerBridge', {
  onState: (callback) => {
    const handler = (_event, payload) => {
      try {
        callback(payload);
      } catch {
        // ignore render listener errors
      }
    };
    ipcRenderer.on('study:floating-state', handler);
    return () => ipcRenderer.removeListener('study:floating-state', handler);
  },
  sendAction: (action) => ipcRenderer.send('study:floating-action', action),
  close: () => ipcRenderer.send('study:floating-close'),
  focusMain: () => ipcRenderer.send('study:floating-focus-main'),
});
