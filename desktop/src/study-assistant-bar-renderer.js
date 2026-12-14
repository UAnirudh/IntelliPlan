'use strict';

const assistant = window.studyAssistant;
const expand = document.getElementById('expand');
const review = document.getElementById('review-study-offer');
const dismiss = document.getElementById('dismiss-study-offer');

function showOffer(visible) {
  const offer = visible === true;
  const restoreFocus = !offer && [review, dismiss].includes(document.activeElement);
  expand.hidden = offer;
  review.hidden = dismiss.hidden = !offer;
  if (restoreFocus) expand.focus();
}

review.addEventListener('click', event => { if (event.isTrusted) void assistant.reviewStudyOffer(); });
dismiss.addEventListener('click', event => { if (event.isTrusted) void assistant.dismissStudyOffer(); });
let receivedOffer = false;
assistant.onStudyOffer(visible => {
  receivedOffer = true;
  showOffer(visible);
});
assistant.studyOfferStatus().then(result => {
  if (!receivedOffer) showOffer(result.visible);
});

for (const tool of ['voice', 'screen']) {
  document.getElementById('quick-' + tool).addEventListener('click', event => {
    if (event.isTrusted) void assistant.expand(tool);
  });
}
expand.addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.expand();
});
document.getElementById('hide').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.hideBar();
});
document.getElementById('open-app').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.openApp();
});

let timer;
let clockTimeout;
const label = expand.querySelector('span');
function setClock(clock) {
  clearInterval(timer);
  clearTimeout(clockTimeout);
  expand.toggleAttribute('data-shared', Boolean(clock?.shared));
  expand.dataset.clock = clock?.state || 'idle';
  const hint = clock ? 'Study timer ' + clock.state : 'Open Study Assistant from Study Bar';
  expand.setAttribute('aria-label', hint);
  expand.title = hint;
  if (!clock) {
    label.textContent = 'Plani';
    return;
  }
  const anchor = performance.now();
  const updateDisplay = () => {
    const total = clock.seconds + (clock.shared ? 0 : Math.floor((performance.now() - anchor) / 1000));
    const mins = Math.floor(total / 60);
    const pad = n => String(n).padStart(2, '0');
    label.textContent = mins < 60 ? pad(mins) + ':' + pad(total % 60) :
      Math.floor(mins / 60) + 'h ' + pad(mins % 60) + 'm';
  };
  updateDisplay();
  if (clock.shared) {
    const description = 'Shared study · ' + clock.state + ' · ' + label.textContent + ' saved';
    expand.setAttribute('aria-label', description);
    expand.title = description;
    // A missed tray refresh must not leave old progress on the desktop.
    clockTimeout = setTimeout(() => setClock(null), 80_000);
  } else if (clock.state === 'running') {
    timer = setInterval(updateDisplay, 1000);
  }
}
const unsubscribeClock = assistant.onBarClock(setClock);
window.addEventListener('pagehide', () => {
  unsubscribeClock();
  clearTimeout(clockTimeout);
  clearInterval(timer);
}, { once: true });
