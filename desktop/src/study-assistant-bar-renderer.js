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

document.getElementById('expand').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.expand();
});
document.getElementById('hide').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.hideBar();
});
document.getElementById('open-app').addEventListener('click', event => {
  if (event.isTrusted) window.studyAssistant.openApp();
});
