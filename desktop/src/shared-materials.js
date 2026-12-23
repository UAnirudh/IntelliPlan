'use strict';

async function readSharedAssignments(target, allowed, readCurrent, readAssignments) {
  const cancelled = { cancelled: true };
  if (!Number.isSafeInteger(target?.sessionId) || target.sessionId <= 0 ||
      typeof target.title !== 'string' || !target.title.trim() ||
      typeof target.course !== 'string' || typeof target.dueDate !== 'string') return cancelled;

  const matches = ({ session, error }) =>
    !error && session?.state === 'running' &&
    session.id === target.sessionId && session.title === target.title &&
    (session.course ?? '') === target.course && (session.due_date ?? '') === target.dueDate;

  try {
    if (!allowed() || !matches(await readCurrent()) || !allowed()) return cancelled;
    const result = await readAssignments();
    if (!allowed() || !matches(await readCurrent()) || !allowed()) return cancelled;
    return result;
  } catch { return cancelled; }
}

const makeHistory = (limit) => {
  const cache = new Map();
  return {
    get: (k) => {
      if (!cache.has(k)) return null;
      const v = cache.get(k);
      cache.delete(k);
      cache.set(k, v);
      return v;
    },
    set: (k, v) => {
      cache.delete(k);
      cache.set(k, v);
      if (cache.size > limit) {
        const first = cache.keys().next().value;
        cache.delete(first);
      }
    }
  };
};

// Keep the last 24 sessions in memory, without titles or assignment content.
function makeSharedPreparation() {
  const history = makeHistory(24);
  let active = null;
  function canStart(scope, id) {
    return !active && typeof scope === 'string' && /^[a-f0-9]{64}$/.test(scope) &&
      Number.isSafeInteger(id) && id > 0 && history.get(scope + ':' + id) !== 2;
  }
  function begin(scope, id) {
    if (!canStart(scope, id)) return null;
    const key = scope + ':' + id;
    const attempts = history.get(key) || 0;
    const finish = retry => {
      if (active !== finish) return;
      history.set(key, retry ? attempts + 1 : 2);
      active = null;
    };
    active = finish;
    return finish;
  }
  return { canStart, begin };
}

module.exports = { readSharedAssignments, makeSharedPreparation };
