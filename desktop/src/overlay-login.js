module.exports = function createLoginWindowPolicy({ origin, retire, delay = 1500 }) {
  let trackedWin = null;
  let timer = null;
  let isCancelled = false;

  const isValid = (win) => {
    if (!win || win.isDestroyed()) return false;
    try {
      const url = new URL(win.webContents.getURL());
      const login = ['/login', '/login/account'].includes(url.pathname);
      return url.origin === origin && !url.hash &&
        (login || (!url.search && ['/command-center', '/dashboard', '/'].includes(url.pathname)));
    } catch {
      return false;
    }
  };

  const cleanup = () => {
    isCancelled = true;
    if (timer) clearTimeout(timer);
    if (trackedWin) {
      trackedWin.removeListener('closed', cleanup);
      if (!trackedWin.isDestroyed()) {
        const contents = trackedWin.webContents;
        contents.removeListener('did-navigate', handleNavigation);
        contents.removeListener('did-navigate-in-page', handleNavigation);
        contents.removeListener('before-input-event', cleanup);
        contents.removeListener('before-mouse-event', cleanup);
      }
      trackedWin = null;
    }
  };

  const handleNavigation = () => {
    if (!isValid(trackedWin)) cleanup();
  };

  const track = (win) => {
    if (trackedWin || isCancelled) return;
    trackedWin = win;
    trackedWin.webContents.on('did-navigate', handleNavigation);
    trackedWin.webContents.on('did-navigate-in-page', handleNavigation);
    trackedWin.on('closed', cleanup);
  };

  const granted = () => {
    if (!trackedWin || isCancelled || timer) return;
    trackedWin.webContents.once('before-input-event', cleanup);
    trackedWin.webContents.once('before-mouse-event', cleanup);
    timer = setTimeout(() => {
      const win = trackedWin;
      cleanup();
      if (isValid(win)) retire(win);
    }, delay);
  };

  return { track, granted, cancel: cleanup };
};
