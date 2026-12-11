'use strict';

const setup = window.planiSetup;
const byId = id => document.getElementById(id);
const account = byId('account-status');
const startup = byId('startup');
const startupStatus = byId('startup-status');
const signIn = byId('sign-in');
const refresh = byId('refresh');
const finish = byId('finish');
let statusRequest = 0;
let updatingStartup = false;

function showFeedback(message = '') {
  const feedback = byId('feedback');
  feedback.textContent = message;
  feedback.hidden = !message;
}

function showAccount(state) {
  account.textContent = {
    'signed-in': 'Signed in',
    'signed-out': 'Signed out',
    unavailable: 'Unable to verify sign-in',
    checking: 'Checking sign-in…',
  }[state];
  signIn.hidden = state !== 'signed-out' && state !== 'unavailable';
  refresh.hidden = state !== 'unavailable';
}

function showStartup(state) {
  startup.checked = state?.configured === true;
  startup.disabled = !state?.supported || state.unavailable;
  if (!state || state.unavailable) startupStatus.textContent = 'Unable to check startup settings.';
  else if (!state.supported) startupStatus.textContent = 'Unavailable on this platform.';
  else if (state.approvalRequired) startupStatus.textContent = 'Approve IntelliPlan in macOS Login Items.';
  else if (state.osDisabled) startupStatus.textContent = 'Disabled in system startup settings.';
  else if (state.active) startupStatus.textContent = 'On. Plani will start in the background.';
  else startupStatus.textContent = 'Off. Open IntelliPlan whenever you need it.';
}

async function refreshStatus() {
  if (updatingStartup) return;
  const request = ++statusRequest;
  showAccount('checking');
  try {
    const result = await setup.status();
    if (request !== statusRequest) return;
    showAccount(result.account || 'unavailable');
    showStartup(result.startup);
  } catch {
    if (request !== statusRequest) return;
    showAccount('unavailable');
    showStartup();
  }
}

startup.addEventListener('change', async () => {
  const enabled = startup.checked;
  ++statusRequest;
  updatingStartup = true;
  startup.disabled = true;
  showFeedback();
  try {
    const result = await setup.setStartup(enabled);
    showStartup(result.startup);
    if (result.error || result.startup?.unavailable || result.startup?.configured !== enabled) {
      showFeedback(result.error || 'The system did not save this startup change.');
    }
  } catch {
    showStartup();
    showFeedback('Could not update the startup setting.');
  } finally {
    updatingStartup = false;
    if (account.textContent === 'Checking sign-in…') void refreshStatus();
  }
});

document.querySelectorAll('[data-open]').forEach(button => {
  button.addEventListener('click', async () => {
    showFeedback();
    try {
      const result = await setup.open(button.dataset.open);
      showFeedback(result.error);
    } catch {
      showFeedback('Could not open IntelliPlan.');
    }
  });
});

finish.addEventListener('click', async () => {
  finish.disabled = true;
  try {
    const result = await setup.finish();
    showFeedback(result.error);
  } catch {
    showFeedback('Could not finish setup. Try again.');
  } finally {
    finish.disabled = false;
  }
});

refresh.addEventListener('click', refreshStatus);
window.addEventListener('focus', refreshStatus);
void refreshStatus();
