const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('skillDesktop', {
  chooseDirectory: (path, lang) => ipcRenderer.invoke('skills:choose-directory', path, lang),
  setLanguage: (lang) => ipcRenderer.invoke('skills:language', lang),
  update: (action) => ipcRenderer.invoke('skills:update', action),
  onUpdate: (callback) => { ipcRenderer.on('skills:update-state', (_event, state) => callback(state)); },
});
