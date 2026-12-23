"use strict";

const skillPriority = typeof module === 'object' ? require('./review-entry').practicePriority : practicePriority;

function dueSkills(result) {
  if (!Number.isInteger(result?.today) || !Array.isArray(result.records)) return [];
  return result.records.filter(r => Number.isInteger(r?.level) && r.level >= 1 && r.level <= 11 &&
    Number.isInteger(r.due) && r.due <= result.today && Number.isInteger(r.stage) && r.stage >= 0 && r.stage <= 4);
}

// Start with the student's choice, then practice the least established skills first.
function skillRound(selected, result) {
  const dueRecords = dueSkills(result);
  if (!dueRecords.some(record => record.level === selected)) return null;
  const sortedDue = [...dueRecords].sort((a, b) => {
    if (a.stage !== b.stage) return a.stage - b.stage;
    const difference = (a.due - skillPriority(a)) - (b.due - skillPriority(b));
    if (difference) return difference;
    if (a.due !== b.due) return a.due - b.due;
    return a.level - b.level;
  });

  let levels = [...new Set([selected, ...sortedDue.map(r => r.level)])].slice(0, 3);
  let completed = 0;
  return {
    get level() { return levels[0] ?? null; },
    get position() { return completed + 1; },
    get total() { return completed + levels.length; },
    get nextLevel() { return levels[1] ?? null; },
    advance(updatedResult) {
      if (!levels.length) return null;
      completed++;
      const due = new Set(dueSkills(updatedResult).map(r => r.level));
      levels = levels.slice(1).filter(level => due.has(level));
      return this.level;
    },
  };
}

if (typeof module === 'object') module.exports = { skillRound };
