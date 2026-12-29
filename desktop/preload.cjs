const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('skillDesktop', {
  chooseDirectory: (path, lang) => ipcRenderer.invoke('skills:choose-directory', path, lang),
  setLanguage: (lang) => ipcRenderer.invoke('skills:language', lang),
  setTheme: (theme) => ipcRenderer.invoke('skills:theme', theme),
  mcp: (action) => ipcRenderer.invoke('skills:mcp', action),
  update: (action) => ipcRenderer.invoke('skills:update', action),
  onUpdate: (callback) => { ipcRenderer.on('skills:update-state', (_event, state) => callback(state)); },
});
