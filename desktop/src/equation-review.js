'use strict';

function updateReviews(saved, action, today) {
  const map = new Map();
  if (Array.isArray(saved)) {
    saved.slice(0, 11).forEach(r => {
      if (Number.isInteger(r?.level) && r.level >= 1 && r.level <= 11 &&
          Number.isInteger(r.due) && r.due >= 0 && r.due <= today + 30 &&
          Number.isInteger(r.stage) && r.stage >= 0 && r.stage <= 4) {
        map.set(r.level, { level: r.level, due: r.due, stage: r.stage });
      }
    });
  }
  const sorted = () => Array.from(map.values()).sort((a, b) => a.due - b.due || a.level - b.level);
  if (action === undefined) return sorted();
  if (action === '') return [];
  if (!action || typeof action !== 'object' || Array.isArray(action) || Object.keys(action).length !== 2) return null;
  const { level, independent } = action;
  if (!Number.isInteger(level) || level < 1 || level > 11 || typeof independent !== 'boolean') return null;

  const current = map.get(level);
  if (!independent || !current || current.due <= today) {
    const stage = independent ? Math.min((current?.stage ?? 0) + 1, 4) : 0;
    const due = today + [0, 1, 3, 7, 14][stage];
    map.set(level, { level, due, stage });
  }
  return sorted();
}

function makeReviewStore({ getScope, read, write, now = Date.now }) {
  return async function reviews(state, action) {
    const error = { error: 'Could not access saved reviews.' };
    const { signal } = state;

    if (signal.aborted || state.reviewPending) return error;

    state.reviewPending = true;
    try {
      const scope = await getScope(signal);
      if (signal.aborted || typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) return error;

      const date = new Date(now());
      const today = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
      const data = read() || {};
      const records = updateReviews(data[scope], action, today);
      if (!records) return error;
      if (action === undefined) state.reviewScope = scope;
      else {
        if (scope !== state.reviewScope) return error;
        const next = { ...data };
        if (action === '') delete next[scope];
        else next[scope] = records;
        if (!write(next)) return error;
      }
      return { records, today };
    } catch {
      return error;
    } finally {
      state.reviewPending = false;
    }
  };
}

module.exports = { updateReviews, makeReviewStore };
