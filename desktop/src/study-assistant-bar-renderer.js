'use strict';

document.getElementById('expand').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.expand();
});
document.getElementById('hide').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.hideBar();
});
document.getElementById('open-app').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.openApp();
});
