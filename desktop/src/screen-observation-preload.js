'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const invoke = (name, value) => ipcRenderer.invoke('screen-observation:' + name, value);
contextBridge.exposeInMainWorld('screenObservation', {
  sources: () => invoke('sources'),
  choose: token => invoke('choose', token),
  pause: () => invoke('pause'),
  refreshPermission: () => invoke('refresh-permission'),
  stop: () => invoke('stop'),
  onEnded: callback => ipcRenderer.on('screen-observation:ended', (_event, message) => callback(message)),
});
