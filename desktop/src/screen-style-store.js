'use strict';

const styles = new Set(['hint', 'simpler', 'practice', '']);

function makeStyleStore({ getScope, read, write }) {
  return async function preference(state, value) {
    const error = { error: 'Could not verify your saved preference. Reopen the monitor to retry.' };
    const { signal } = state;
    if (signal.aborted || state.stylePending || (value !== undefined && !styles.has(value))) return error;
    state.stylePending = true;
    try {
      const scope = await getScope(signal);
      if (signal.aborted || typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) return error;
      const data = read() || {};
      if (value === undefined) {
        state.styleScope = scope;
        return { style: styles.has(data[scope]) ? data[scope] : '' };
      }
      if (scope !== state.styleScope) return error;
      const next = { ...data };
      if (value) next[scope] = value;
      else delete next[scope];
      return write(next) ? { style: value } : { error: 'Could not save this preference. Try again.' };
    } catch {
      return error;
    } finally {
      state.stylePending = false;
    }
  };
}

module.exports = { makeStyleStore };
