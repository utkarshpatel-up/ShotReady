const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('shotready', {
  call: (method, ...args) => ipcRenderer.invoke('shotready:call', method, args),
  // The path of a file dropped on the window (Stills to Log).
  pathFor: (file) => { try { return webUtils.getPathForFile(file) || null; } catch { return null; } },
  on: (event, fn) => {
    const handler = (_e, payload) => fn(payload);
    ipcRenderer.on(`shotready:${event}`, handler);
    return () => ipcRenderer.removeListener(`shotready:${event}`, handler);
  },
});
