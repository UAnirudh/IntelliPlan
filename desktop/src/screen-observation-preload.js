'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const invoke = (name, value) => ipcRenderer.invoke('screen-observation:' + name, value);
contextBridge.exposeInMainWorld('screenObservation', {
  sources: () => invoke('sources'),
  choose: token => invoke('choose', token),
  compact: value => invoke('compact', value),
  pause: () => invoke('pause'),
  refreshPermission: () => invoke('refresh-permission'),
  stop: () => invoke('stop'),
  style: value => invoke('style', value),
  level: value => invoke('level', value),
  reviews: value => invoke('reviews', value),
  readEquation: image => invoke('read-equation', image),
  cloudStatus: () => invoke('cloud-status'),
  cloudConsent: allowed => invoke('cloud-consent', allowed),
  studyTopic: () => invoke('study-topic'),
  askScreen: (question, image, topic) => invoke('ask-screen', { question, image, topic }),
  onExpand: callback => ipcRenderer.on('screen-observation:expand', () => callback()),
  onEnded: callback => ipcRenderer.on('screen-observation:ended', (_event, message) => callback(message)),
});
