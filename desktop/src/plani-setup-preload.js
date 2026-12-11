'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('planiSetup', {
  status: () => ipcRenderer.invoke('plani-setup:status'),
  setStartup: enabled => ipcRenderer.invoke('plani-setup:startup', enabled),
  open: destination => ipcRenderer.invoke('plani-setup:open', destination),
  finish: () => ipcRenderer.invoke('plani-setup:finish'),
});
