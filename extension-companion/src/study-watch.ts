export function watchStudy(
  refresh: () => Promise<void>,
  doc: Document = document,
  win: Window = window
): () => void {
  let pending = false, stopped = false;
  let lastReadTime = -Infinity;
  const debounceDelay = 3000;
  const checkInterval = 30000;

  const triggerCheck = async () => {
    if (stopped || pending || doc.hidden) return;

    const now = Date.now();
    if (now >= lastReadTime && now - lastReadTime < debounceDelay) return;

    pending = true;
    lastReadTime = now;

    try {
      await refresh();
    } catch {
      // A failed read should not disable later checks.
    } finally {
      pending = false;
    }
  };

  doc.addEventListener('visibilitychange', triggerCheck);
  win.addEventListener('focus', triggerCheck);
  const intervalId = win.setInterval(triggerCheck, checkInterval);
  void triggerCheck();

  return () => {
    stopped = true;
    win.clearInterval(intervalId);
    doc.removeEventListener('visibilitychange', triggerCheck);
    win.removeEventListener('focus', triggerCheck);
  };
}
