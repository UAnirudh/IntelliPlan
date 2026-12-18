'use strict';
function makeGoalReminder({ read, verifyScope, notify, open }) {
  let generation = 0, pending = false, sent = false, dismiss;
  function cancel() {
    generation++;
    pending = false;
    dismiss?.();
    dismiss = undefined;
  }
  function clear() { cancel(); sent = false; }
  async function check(clock, seconds, panelOpen = false) {
    if (pending || sent || clock?.state !== 'running' || !Number.isSafeInteger(clock.id) || clock.id < 1 ||
        !Number.isInteger(clock.minutes) || clock.minutes < 1 || clock.minutes > 300 ||
        !Number.isSafeInteger(seconds) || seconds < clock.minutes * 60) return;
    // The expanded panel already shows the recall action. Do not notify later on close.
    if (panelOpen) {
      sent = true;
      return;
    }
    const token = generation;
    const scope = read()?.scope;
    const valid = () => {
      const prefs = read();
      return token === generation && prefs?.scope === scope && prefs?.mode === 'active';
    };
    if (typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope) || !valid()) return;
    pending = true;
    try {
      const verified = await verifyScope();
      if (verified !== scope || !valid()) return;
      sent = true;
      dismiss = notify(async () => {
        if (valid()) await open(clock.id, valid);
      });
    } catch {
      // The next heartbeat can retry a failed account check.
    } finally {
      if (token === generation) pending = false;
    }
  }
  return { check, cancel, clear };
}
module.exports = { makeGoalReminder };
