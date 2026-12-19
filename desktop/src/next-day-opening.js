'use strict';

async function nextDayOpening(payload, firstResult, isCurrent, postMove) {
  // 07:45 is used to ensure the server's +15min buffer lands exactly on 08:00
  const shouldRetry =
    firstResult.noOpening === true &&
    firstResult.unsaved === true &&
    !!firstResult.error &&
    payload.start > '07:45' &&
    isCurrent();

  if (shouldRetry) {
    const retryPayload = { ...payload, start: '07:45', preview: true, find_opening: true };
    const retryResult = await postMove(retryPayload);

    if (!isCurrent()) {
      return null;
    }

    return { result: retryResult, anchor: '07:45' };
  }

  return { result: firstResult, anchor: payload.start };
}

module.exports = { nextDayOpening };
