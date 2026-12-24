'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const call = (name, value) => ipcRenderer.invoke('study-assistant:' + name, value);
contextBridge.exposeInMainWorld('studyAssistant', {
  expand: tool => call('expand', tool),
  onQuickTool(callback) {
    const listener = (_event, tool) => callback(tool);
    ipcRenderer.on('study-assistant:quick-tool', listener);
    return () => ipcRenderer.removeListener('study-assistant:quick-tool', listener);
  },
  openApp: () => call('open-app'),
  hideBar: () => call('hide-bar'),
  studyOfferStatus: () => call('study-offer-status'),
  reviewStudyOffer: () => call('review-study-offer'),
  dismissStudyOffer: () => call('dismiss-study-offer'),
  toggleClock: token => call('toggle-clock', token),
  onBarClock(callback) {
    const listener = (_event, clock) => callback(clock);
    ipcRenderer.on('study-assistant:bar-clock', listener);
    return () => ipcRenderer.removeListener('study-assistant:bar-clock', listener);
  },
  onStudyOffer(callback) {
    ipcRenderer.on('study-assistant:study-offer', (_event, timing) => callback(timing));
  },
  skillReviews: action => call('skill-reviews', action),
  plan: () => call('plan'),
  agenda: day => call('agenda', day),
  closeAgenda: () => call('close-agenda'),
  browseCalendar: () => call('browse-calendar'),
  findCalendarEvent: interval => call('find-calendar-event', interval),
  reviewStudy: review => call('review-study', review),
  cancelReview: () => call('cancel-review'),
  previewMove: (review, start, options) => call('preview-move', {
    review, start, destinationDate: options?.destinationDate, durationMinutes: options?.durationMinutes,
    findOpening: options?.findOpening, earlier: options?.earlier, fullLength: options?.fullLength,
  }),
  cancelMove: review => call('cancel-move', review),
  confirmMove: review => call('confirm-move', review),
  startReviewedStudy: review => call('start-reviewed-study', review),
  startStudy: () => call('start-study'),
  updateStudy: action => call('update-study', action),
  sharedSession: () => call('shared-session'),
  onSessionChanged(callback) {
    const listener = (_event, reason) => callback(reason);
    ipcRenderer.on('study-assistant:session-changed', listener);
    return () => ipcRenderer.removeListener('study-assistant:session-changed', listener);
  },
  ask: (question, image, assignment, compareStep) => call('ask', { question, image, assignment, compareStep }),
  listAssignments: request => call('list-assignments', request),
  chooseAssignment: selection => call('choose-assignment', selection),
  assignmentMaterials: selection => call('assignment-materials', selection),
  saveQuizCard: (selection, card) => call('save-quiz-card', { selection, card }),
  closeMaterials: () => call('close-materials'),
  clearAssignment: () => call('clear-assignment'),
  dueCount: () => call('due-count'),
  reviewNotes: () => call('review-notes'),
  scheduleReview: grades => call('schedule-review', grades),
  revealNote: selection => call('reveal-note', selection),
  closeNotes: () => call('close-notes'),
  manageNotes: () => call('manage-notes'),
  recentChat: () => call('recent-chat'),
  beginAudio: () => call('begin-audio'),
  endAudio: () => call('end-audio'),
  transcribe: (mime, bytes) => call('transcribe', { mime, bytes }),
  sources: () => call('sources'),
  chooseSource: id => call('choose-source', id),
  layout: mode => call('layout', mode),
  textSize: () => call('text-size'),
  setTextSize: value => call('text-size', value),
  resize: (dx, dy) => call('resize', { dx, dy }),
  resetSize: () => call('resize', { reset: true }),
  close: () => call('close'),
  openMonitoring: () => call('open-monitoring'),
  openActive: review => call('active', review),
  openTutor: () => call('tutor'),
  openPlanner: () => call('planner'),
  openLogin: () => call('login'),
});
