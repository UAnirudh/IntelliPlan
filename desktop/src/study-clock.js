'use strict';

function savedCounter(value) {
  return Number.isSafeInteger(value) ? Math.max(0, value) : 0;
}

function studyClock(row, now = performance.now()) {
  return {
    id: row.id,
    minutes: Number.isInteger(row.planned_minutes) && row.planned_minutes > 0 &&
      row.planned_minutes <= 300 ? row.planned_minutes : null,
    state: row.state,
    activeSeconds: savedCounter(row.active_seconds),
    pausedSeconds: savedCounter(row.paused_seconds),
    pauseCount: savedCounter(row.pause_count),
    anchor: now,
  };
}

function studyCounters(clock, now = performance.now(), includeCurrentPause = false) {
  const elapsed = Math.floor(Math.max(0, now - clock.anchor) / 1000);
  return {
    active_seconds: clock.activeSeconds + (clock.state === 'running' ? elapsed : 0),
    paused_seconds: clock.pausedSeconds + (clock.state === 'paused' && includeCurrentPause ? elapsed : 0),
    pause_count: clock.pauseCount,
  };
}

function studyTransition(clock, state, now = performance.now()) {
  const counters = studyCounters(clock, now, clock.state === 'paused' && state === 'running');
  if (clock.state === 'running' && state === 'paused') counters.pause_count++;
  return { ...counters, state };
}

function sharedClockSnapshot(row) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) {
    return null;
  }

  const state = row.state;
  if (state !== 'running' && state !== 'paused') {
    return null;
  }

  const seconds = Object.hasOwn(row, 'seconds') ? row.seconds : row.active_seconds;
  if (!Number.isSafeInteger(seconds) || seconds < 0) {
    return null;
  }

  return { state, seconds, shared: true };
}

module.exports = { sharedClockSnapshot, studyClock, studyCounters, studyTransition };
