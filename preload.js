const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('orbis', {
  ready: () => ipcRenderer.send('ui:ready'),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  newTab: (url) => ipcRenderer.send('tab:new', url),
  closeTab: (id) => ipcRenderer.send('tab:close', id),
  switchTab: (id) => ipcRenderer.send('tab:switch', id),
  go: (id, input) => ipcRenderer.send('tab:go', { id, input }),
  nav: (kind) => ipcRenderer.send('nav', kind),
  zoom: (kind) => ipcRenderer.send('zoom', kind),
  devtools: () => ipcRenderer.send('devtools'),
  setOverlay: (v) => ipcRenderer.send('overlay', !!v),
  onState: (cb) => ipcRenderer.on('state', (_e, s) => cb(s)),
  onSettings: (cb) => ipcRenderer.on('settings', (_e, s) => cb(s)),
  onSnapshot: (cb) => ipcRenderer.on('snapshot', (_e, s) => cb(s)),
  onFocusAddress: (cb) => ipcRenderer.on('focus-address', () => cb()),
});
