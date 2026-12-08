const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('forma', {
  invoke: (method, args = {}) => ipcRenderer.invoke('forma:invoke', method, args),
  events: callback => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('forma:event', listener);
    return () => ipcRenderer.off('forma:event', listener);
  }
});
