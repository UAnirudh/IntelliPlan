'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('planiSetup', {
  status: () => ipcRenderer.invoke('plani-setup:status'),
  setStartup: enabled => ipcRenderer.invoke('plani-setup:startup', enabled),
  scheduledPreference: () => ipcRenderer.invoke('plani-setup:scheduled-preference'),
  setScheduledPreference: mode => ipcRenderer.invoke('plani-setup:set-scheduled-preference', mode),
  prepareShared: enabled => ipcRenderer.invoke('plani-setup:prepare-shared', enabled),
  prepareCanvas: enabled => ipcRenderer.invoke('plani-setup:prepare-canvas', enabled),
  proactivePreference: () => ipcRenderer.invoke('plani-setup:proactive-preference'),
  setProactivePreference: mode => ipcRenderer.invoke('plani-setup:set-proactive-preference', mode),
  open: destination => ipcRenderer.invoke('plani-setup:open', destination),
  finish: () => ipcRenderer.invoke('plani-setup:finish'),
});
