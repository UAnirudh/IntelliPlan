/*
 * Preload bridge.
 *
 * The renderer runs sandboxed with contextIsolation on and no Node access.
 * This file is the entire surface it can reach, and it is deliberately tiny:
 * three functions, each of which validates its input in the main process
 * before doing anything. Nothing here exposes a filesystem path, a shell, or
 * a generic IPC channel — a bridge that forwards arbitrary channel names is
 * the usual way an Electron app ends up with remote code execution.
 *
 * The web app feature-detects `window.intelliplan`. In a browser it is
 * undefined and the app behaves exactly as it always has; in the desktop
 * build it can hand notifications to the OS instead of the Notification API,
 * which is what makes reminders arrive when the window is closed.
 */

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('intelliplan', {
  /** True whenever the page is running inside the desktop app. */
  isDesktop: true,

  /** Whether the dedicated reminder window is handling feed polling. */
  backgroundReminders() {
    return ipcRenderer.invoke('app:reminder-worker-active');
  },

  /**
   * Show a native OS notification.
   * Returns false when the platform cannot show one, so the caller can fall
   * back to an in-page toast rather than silently dropping the message.
   */
  notify(payload) {
    const { title, body, url, id } = payload || {};
    return ipcRenderer.invoke('notify', {
      title: typeof title === 'string' ? title : '',
      body: typeof body === 'string' ? body : '',
      // Only same-app paths. A full URL here would let page script ask the
      // main process to navigate the window anywhere.
      url: typeof url === 'string' && url.startsWith('/') ? url : null,
      id: Number.isSafeInteger(id) && id > 0 ? id : null,
    });
  },

  /** Platform and version, for the "about" line and for bug reports. */
  info() {
    return ipcRenderer.invoke('app:info');
  },

  /** Read or update the student's opt-in for launching into the tray at sign-in. */
  loginStartup() {
    return ipcRenderer.invoke('app:login-startup');
  },
  setLoginStartup(enabled) {
    return ipcRenderer.invoke('app:set-login-startup', enabled === true);
  },

  /** Used by the offline page's retry button. */
  retry() {
    return ipcRenderer.invoke('app:retry');
  },

  /**
   * Raise the operating system's output volume, 0..1.
   *
   * Exists for one caller: the Active-study focus alarm, which the
   * student opted into precisely so it could not be missed — and which a
   * browser tab cannot make louder than the machine is already set to.
   * Resolves false rather than rejecting when the platform has no mixer
   * we can drive, so the caller falls back to in-page gain.
   */
  setSystemVolume(level) {
    const n = Number(level);
    return ipcRenderer.invoke('system:setVolume', Number.isFinite(n) ? n : 1);
  },
});

/* ip-enforce.js looks for window.IPDesktop. Exposed as a second, smaller
   surface rather than teaching that module the whole `intelliplan` bridge:
   it needs one capability, and this is the only one it can reach. */
contextBridge.exposeInMainWorld('IPDesktop', {
  isDesktop: true,
  setSystemVolume(level) {
    const n = Number(level);
    return ipcRenderer.invoke('system:setVolume', Number.isFinite(n) ? n : 1);
  },
});
