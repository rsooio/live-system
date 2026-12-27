'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('live', {
  chat: (text) => ipcRenderer.invoke('chat:send', String(text ?? '')),
  history: () => ipcRenderer.invoke('chat:history'),
  versions: () => ipcRenderer.invoke('app:versions'),
  rollback: (revision) => ipcRenderer.invoke('app:rollback', revision),
  openApp: (url) => ipcRenderer.invoke('app:open', url),
  openUrl: (url) => ipcRenderer.invoke('app:openExternal', url),
  status: () => ipcRenderer.invoke('runtime:status'),
  onEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('runtime:event', listener);
    return () => ipcRenderer.removeListener('runtime:event', listener);
  },
  onStatus: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('runtime:status', listener);
    return () => ipcRenderer.removeListener('runtime:status', listener);
  },
});
