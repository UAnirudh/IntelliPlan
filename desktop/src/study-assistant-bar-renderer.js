'use strict';

const assistant = window.studyAssistant;
const expand = document.getElementById('expand');
const review = document.getElementById('review-study-offer');
const dismiss = document.getElementById('dismiss-study-offer');

let offerTimeout;
function showOffer(timing) {
  const now = Date.now();
  clearTimeout(offerTimeout);

  const isVisible = Number.isFinite(timing?.startsAt) && Number.isFinite(timing?.expiresAt) &&
    now < timing.expiresAt;
  const previous = document.activeElement;
  expand.hidden = isVisible;
  review.hidden = dismiss.hidden = !isVisible;

  if (isVisible) {
    const minutes = Math.ceil((timing.startsAt - now) / 60000);
    const isStartingNow = minutes <= 0;

    review.textContent = timing.retry ? 'Retry' : isStartingNow ? 'Study now' : `Study in ${minutes}m`;
    review.title = timing.retry ? 'Could not check the session. Retry review' : isStartingNow ? 'Review study session starting now' : `Review study session starting in ${minutes} minute${minutes === 1 ? "" : "s"}`;
    review.setAttribute('aria-label', review.title);
    review.toggleAttribute('data-now', isStartingNow);

    if (previous === expand) review.focus();
    const nextWake = minutes > 0
      ? Math.min(timing.expiresAt, timing.startsAt - (minutes - 1) * 60000)
      : timing.expiresAt;

    offerTimeout = setTimeout(() => showOffer(timing), nextWake - now);
  } else if (previous === review || previous === dismiss) {
    expand.focus();
  }
}

review.addEventListener('click', event => { if (event.isTrusted) void assistant.reviewStudyOffer(); });
dismiss.addEventListener('click', event => { if (event.isTrusted) void assistant.dismissStudyOffer(); });
let receivedOffer = false;
assistant.onStudyOffer(timing => {
  receivedOffer = true;
  showOffer(timing);
});
assistant.studyOfferStatus().then(result => {
  if (!receivedOffer) showOffer(result);
});

for (const tool of ['voice', 'screen', 'review']) {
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

let clockControl = null;
let pending = false;

function syncBarToggle(clock) {
  const btn = document.getElementById('bar-toggle');
  const pauseSvg = document.getElementById('bar-pause');
  const resumeSvg = document.getElementById('bar-resume');
  const feedback = document.getElementById('bar-feedback');

  clockControl = clock?.shared ? null : clock?.control;
  btn.hidden = !clockControl;
  btn.disabled = false;
  btn.toggleAttribute('data-error', false);
  feedback.textContent = '';
  if (btn.hidden) return;
  pending = false;

  btn.title = clock.state === 'running' ? 'Pause timer' : 'Resume timer';
  btn.setAttribute('aria-label', clock.state === 'running' ? 'Pause timer' : 'Resume timer');
  btn.setAttribute('data-state', clock.state);

  pauseSvg.toggleAttribute('hidden', clock.state !== 'running');
  resumeSvg.toggleAttribute('hidden', clock.state === 'running');
}

document.getElementById('bar-toggle').addEventListener('click', async event => {
  if (!event.isTrusted || pending || document.hidden || !document.hasFocus()) return;

  const token = clockControl;
  if (!token) return;

  pending = true;
  const btn = document.getElementById('bar-toggle');
  const feedback = document.getElementById('bar-feedback');

  btn.disabled = true;
  const result = await assistant.toggleClock(token).catch(() => null);
  if (clockControl !== token) return;
  btn.disabled = false;
  if (!result?.ok) {
    btn.title = 'Could not update timer. Click to retry.';
    btn.setAttribute('data-error', '');
    document.getElementById('clock-caption').textContent = 'Try again';
    feedback.textContent = btn.title;
  }

  pending = false;
});

function clockCaption(clock, total, valid) {
  if (!clock) return '';

  if (clock.shared) {
    return clock.state === 'paused' ? 'Paused' : 'Saved';
  }

  const remainingSeconds = clock.minutes * 60 - total;
  if (valid && remainingSeconds <= 0) return 'Goal met';
  if (clock.state === 'paused') return 'Paused';
  if (!valid) return 'Studying';
  return remainingSeconds < 60 ? `${remainingSeconds}s left` : `${Math.ceil(remainingSeconds / 60)}m left`;
}

function syncProgress(clock, total) {
  const button = document.getElementById('bar-toggle');
  const ring = document.getElementById('timer-progress');
  const arc = document.getElementById('progress-bar');

  const valid = Boolean(clock?.control) && !clock.shared && Number.isInteger(clock.minutes) &&
    clock.minutes >= 1 && clock.minutes <= 300;

  const caption = document.getElementById('clock-caption');
  const description = button.hasAttribute?.('data-error') ? 'Try again' : clockCaption(clock, total, valid);
  if (caption.textContent !== description) caption.textContent = description;
  ring.toggleAttribute('hidden', !valid);
  button.toggleAttribute('data-complete', valid && total >= clock.minutes * 60);

  if (!valid) return;

  const elapsed = Math.min(Math.max(0, total), clock.minutes * 60);
  const percentage = 100 - (elapsed / (clock.minutes * 60)) * 100;
  arc.setAttribute('stroke-dashoffset', String(percentage));

  const left = clock.minutes * 60 - total;
  const status = left <= 0 ? 'Goal reached · Review session' : left < 60
    ? left + (left === 1 ? ' second left' : ' seconds left') : Math.ceil(left / 60) + ' min left';
  const title = 'Study timer ' + clock.state + ' · ' + status;
  if (expand.title !== title) {
    expand.title = title;
    expand.setAttribute('aria-label', title);
  }
}

let timer;
let clockTimeout;
const label = expand.querySelector('span');
function setClock(clock) {
  syncBarToggle(clock);
  clearInterval(timer);
  clearTimeout(clockTimeout);
  expand.toggleAttribute('data-shared', Boolean(clock?.shared));
  expand.dataset.clock = clock?.state || 'idle';
  const hint = clock ? 'Study timer ' + clock.state : 'Open Study Assistant from Study Bar';
  expand.setAttribute('aria-label', hint);
  expand.title = hint;
  if (!clock) {
    syncProgress(null, 0);
    label.textContent = 'Plani';
    return;
  }
  const anchor = performance.now();
  const updateDisplay = () => {
    const ticking = !clock.shared && clock.state === 'running';
    const total = clock.seconds + (ticking ? Math.floor((performance.now() - anchor) / 1000) : 0);
    syncProgress(clock, total);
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
  clearTimeout(offerTimeout);
  clearTimeout(clockTimeout);
  clearInterval(timer);
}, { once: true });
