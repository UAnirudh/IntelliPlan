'use strict';

const setup = window.planiSetup;
const byId = id => document.getElementById(id);
const account = byId('account-status');
const startup = byId('startup');
const startupStatus = byId('startup-status');
const signIn = byId('sign-in');
const refresh = byId('refresh');
const finish = byId('finish');
const scheduledMode = byId('scheduled-mode');
const scheduledStatus = byId('scheduled-status');
const saveScheduledMode = byId('save-scheduled-mode');
let statusRequest = 0;
let updatingStartup = false;
let scheduledSetting;
let savingScheduledMode = false;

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
  if (updatingStartup || savingScheduledMode) return;
  const request = ++statusRequest;
  showAccount('checking');
  try {
    const result = await setup.status();
    if (request !== statusRequest) return;
    showAccount(result.account || 'unavailable');
    showStartup(result.startup);
    void refreshScheduledMode(result.account, request);
  } catch {
    if (request !== statusRequest) return;
    showAccount('unavailable');
    showStartup();
    showScheduledMode(undefined, 'Sign in to manage scheduled study starts.');
  }
}

function showScheduledMode(setting, message) {
  scheduledSetting = setting;
  scheduledMode.value = setting?.mode || 'ask';
  scheduledMode.options[1].disabled = setting?.available !== true;
  scheduledMode.disabled = !setting || (!setting.available && setting.mode !== 'auto');
  saveScheduledMode.disabled = true;
  scheduledStatus.textContent = message || (setting?.available
    ? (setting.mode === 'auto' ? 'Automatic start is enabled. Times use ' + setting.timezone + '.'
      : 'Plani waits for you to start each session.')
    : setting?.mode === 'auto' ? 'Automatic start is paused for this account or time zone.'
      : 'Automatic start requires an available account and a saved time zone.');
}

async function refreshScheduledMode(accountState, request) {
  if (accountState !== 'signed-in') {
    showScheduledMode(undefined, 'Sign in to manage scheduled study starts.');
    return;
  }
  showScheduledMode(undefined, 'Checking your setting…');
  try {
    const setting = await setup.scheduledPreference();
    if (request !== statusRequest || savingScheduledMode) return;
    showScheduledMode(setting?.error ? undefined : setting, setting?.error);
  } catch {
    if (request === statusRequest) showScheduledMode(undefined, 'Could not verify the scheduled start setting.');
  }
}

scheduledMode.addEventListener('change', () => {
  saveScheduledMode.disabled = !scheduledSetting || scheduledMode.value === scheduledSetting.mode;
});
saveScheduledMode.addEventListener('click', async event => {
  if (!event.isTrusted || saveScheduledMode.disabled || savingScheduledMode) return;
  savingScheduledMode = true;
  ++statusRequest;
  const mode = scheduledMode.value;
  showScheduledMode(undefined, 'Saving your setting…');
  let error;
  try {
    const result = await setup.setScheduledPreference(mode);
    error = result?.error;
    if (!error) showScheduledMode(result);
  } catch {
    error = 'Could not save the scheduled start setting.';
  } finally {
    savingScheduledMode = false;
  }
  if (error) {
    showFeedback(error);
    void refreshStatus();
  }
});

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
