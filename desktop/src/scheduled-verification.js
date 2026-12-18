'use strict';

const { setTimeout: delay } = require('node:timers/promises');

async function verifyScheduledStart(id, readCurrent, valid, signal, wait = delay) {
  if (!Number.isSafeInteger(id) || id <= 0) {
    return null;
  }

  try {
    if (signal.aborted || !valid()) return null;

    let result = await readCurrent();
    if (signal.aborted || !valid()) return null;

    if (
      result &&
      result.error &&
      result.retryVerification === true &&
      !result.signIn &&
      !result.session
    ) {
      await wait(1200, undefined, { signal });
      if (signal.aborted || !valid()) return null;

      result = await readCurrent();
      if (signal.aborted || !valid()) return null;
    }
    const row = result?.session;
    return !result?.error && !result?.signIn && row?.id === id && row.state === 'running' ? row : null;
  } catch {
    return null;
  }
}

module.exports = { verifyScheduledStart };
