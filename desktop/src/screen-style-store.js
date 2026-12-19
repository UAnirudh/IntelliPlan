'use strict';

const styles = new Set(['hint', 'simpler', 'practice', '']);
const levels = new Set([1, 2, 3, 4, 5, 6, '']);

function makePreferenceStore({ getScope, read, write }, key, values) {
  return async function preference(state, value) {
    const error = { error: 'Could not verify your saved preference. Reopen the monitor to retry.' };
    const { signal } = state;
    if (signal.aborted || state[`${key}Pending`] || (value !== undefined && !values.has(value))) return error;
    state[`${key}Pending`] = true;
    try {
      const scope = await getScope(signal);
      if (signal.aborted || typeof scope !== 'string' || !/^[a-f0-9]{64}$/.test(scope)) return error;
      const data = read() || {};
      if (value === undefined) {
        state[`${key}Scope`] = scope;
        return { [key]: values.has(data[scope]) ? data[scope] : '' };
      }
      if (scope !== state[`${key}Scope`]) return error;
      const next = { ...data };
      if (value) next[scope] = value;
      else delete next[scope];
      return write(next) ? { [key]: value } : { error: 'Could not save this preference. Try again.' };
    } catch {
      return error;
    } finally {
      state[`${key}Pending`] = false;
    }
  };
}

function makeStyleStore({ getScope, read, write }) {
  return makePreferenceStore({ getScope, read, write }, 'style', styles);
}

function makeLevelStore({ getScope, read, write }) {
  return makePreferenceStore({ getScope, read, write }, 'level', levels);
}

module.exports = { makeStyleStore, makeLevelStore };
