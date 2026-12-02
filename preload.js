const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('api', {
  openFile: () => ipcRenderer.invoke('open-file'),
  saveFile: (data, defaultName) => ipcRenderer.invoke('save-file', { data, defaultName }),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, action) => cb(action)),
})
