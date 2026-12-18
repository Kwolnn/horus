const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('overlay', {
  id: (process.argv.find((a) => a.startsWith('--panel=')) || '').slice(8),
  send: (action, value) => ipcRenderer.send('ui:action', action, value),
  record: (on) => ipcRenderer.invoke('keys:record', on),
  setKey: (name, key) => ipcRenderer.invoke('keys:set', name, key),
  resetKeys: () => ipcRenderer.invoke('keys:reset'),
  listApps: () => ipcRenderer.invoke('slot:list'),
  onState: (fn) => ipcRenderer.on('ui:state', (_e, s) => fn(s)),
  onToast: (fn) => ipcRenderer.on('ui:toast', (_e, t) => fn(t)),
  onIsland: (fn) => ipcRenderer.on('ui:island', (_e, d) => fn(d)),
  onDing: (fn) => ipcRenderer.on('ui:ding', () => fn()),
  onAlarm: (fn) => ipcRenderer.on('ui:alarm', () => fn()),
  onMixer: (fn) => ipcRenderer.on('ui:mixer', (_e, m) => fn(m)),
  onRam: (fn) => ipcRenderer.on('ui:ram', (_e, r) => fn(r)),
});
