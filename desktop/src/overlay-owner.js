module.exports = function watchOwner({ fetchAccess, onChange }) {
  let currentStatus = null;
  let isStopped = false;
  let currentAbortController = null;
  let timer = null;

  const execute = async () => {
    if (isStopped) return;

    const controller = new AbortController();
    currentAbortController = controller;

    let success = false;
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]);
      success = (await fetchAccess(signal)).status === 204;
    } catch {
      // The private bar stays closed while offline.
    }
    if (isStopped || currentAbortController !== controller) return;
    currentAbortController = null;
    if (success !== currentStatus) {
      currentStatus = success;
      onChange(success);
    }
  };

  // Initial check
  execute();

  // Periodic check
  timer = setInterval(execute, 60000);

  return {
    refresh: () => {
      if (currentAbortController) currentAbortController.abort();
      execute();
    },
    stop: () => {
      isStopped = true;
      if (currentAbortController) currentAbortController.abort();
      clearInterval(timer);
    }
  };
};
