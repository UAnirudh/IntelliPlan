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
module.exports = { readSharedAssignments };
