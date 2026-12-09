'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('intelliplan', {
  isDesktop: true,
  isReminderWorker: true,
  reminderWorkerReady() {
    return ipcRenderer.invoke('app:reminder-worker-ready');
  },
  notify(payload) {
    const { title, body, url, id } = payload || {};
    return ipcRenderer.invoke('notify', {
      title: typeof title === 'string' ? title : '',
      body: typeof body === 'string' ? body : '',
      url: typeof url === 'string' && url.startsWith('/') ? url : null,
      id: Number.isSafeInteger(id) && id > 0 ? id : null,
    });
  },
});
