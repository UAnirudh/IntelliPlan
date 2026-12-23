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
const prepareShared = byId('prepare-shared');
const prepareCanvas = byId('prepare-canvas');
const proactiveMode = byId('proactive-mode');
const proactiveStatus = byId('proactive-status');
const saveProactiveMode = byId('save-proactive-mode');
let statusRequest = 0;
let updatingStartup = false;
let scheduledSetting;
let savingScheduledMode = false;
let proactiveSetting;
let savingProactiveMode = false;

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
  if (updatingStartup || savingScheduledMode || savingProactiveMode) return;
  const request = ++statusRequest;
  showAccount('checking');
  try {
    const result = await setup.status();
    if (request !== statusRequest) return;
    showAccount(result.account || 'unavailable');
    showStartup(result.startup);
    void refreshScheduledMode(result.account, request);
    void refreshProactiveMode(result.account, request);
  } catch {
    if (request !== statusRequest) return;
    showAccount('unavailable');
    showStartup();
    showScheduledMode(undefined, 'Sign in to manage scheduled study starts.');
    showProactiveMode(undefined, 'Sign in to manage study offers.');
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

function showProactiveMode(setting, message) {
  proactiveSetting = setting;
  prepareCanvas.checked = setting?.prepareCanvas === true;
  prepareShared.checked = setting?.prepareShared === true;
  prepareShared.disabled = !setting;
  byId('shared-status').textContent = !setting ? '' : prepareShared.checked ? 'Matching is on.' : 'Matching is off.';
  prepareCanvas.disabled = !setting || (setting.manualStart && !prepareCanvas.checked);
  byId('prepare-status').textContent = !setting ? '' : setting.manualStart
    ? 'Requires automatic starts.' : prepareCanvas.checked ? 'Matching is on.' : 'Matching is off.';
  proactiveMode.value = setting?.mode || 'off';
  proactiveMode.disabled = !setting;
  saveProactiveMode.disabled = true;
  proactiveStatus.textContent = message || (!setting || setting.mode === 'off' ? 'Study offers are off.' :
    !setting.manualStart ? 'Offers resume when you choose Ask me first.' :
    setting.mode === 'gentle' ? 'Gentle offers are on.' : 'Active offers are on.');
}

async function refreshProactiveMode(accountState, request) {
  if (accountState !== 'signed-in') {
    showProactiveMode(undefined, 'Sign in to manage study offers.');
    return;
  }
  showProactiveMode(undefined, 'Checking your setting…');
  try {
    const setting = await setup.proactivePreference();
    if (request !== statusRequest || savingProactiveMode) return;
    showProactiveMode(setting?.error ? undefined : setting, setting?.error);
  } catch {
    if (request === statusRequest) showProactiveMode(undefined, 'Could not verify the study offer setting.');
  }
}

scheduledMode.addEventListener('change', () => {
  saveScheduledMode.disabled = !scheduledSetting || scheduledMode.value === scheduledSetting.mode;
});
saveScheduledMode.addEventListener('click', async event => {
  if (!event.isTrusted || saveScheduledMode.disabled || savingScheduledMode || savingProactiveMode) return;
  savingScheduledMode = true;
  ++statusRequest;
  const mode = scheduledMode.value;
  showScheduledMode(undefined, 'Saving your setting…');
  let error;
  try {
    const result = await setup.setScheduledPreference(mode);
    error = result?.error;
    if (!error) {
      showScheduledMode(result);
      void refreshProactiveMode('signed-in', statusRequest);
    }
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

function bindMatching(control, key, statusId) {
  control.addEventListener('change', async event => {
    if (!event.isTrusted || savingScheduledMode || savingProactiveMode || !proactiveSetting) {
      control.checked = proactiveSetting?.[key] === true;
      return;
    }

    savingProactiveMode = true;
    const pendingMode = proactiveMode.value;
    const enabled = control.checked;

    prepareCanvas.disabled = prepareShared.disabled = true;
    proactiveMode.disabled = true;
    saveProactiveMode.disabled = true;
    byId(statusId).textContent = 'Saving…';

    try {
      const result = await setup[key](enabled);
      if (result?.error) {
        showProactiveMode(undefined);
        showFeedback(result.error);
      } else {
        showProactiveMode(result);
        proactiveMode.value = pendingMode;
        saveProactiveMode.disabled = pendingMode === result.mode;
        showFeedback();
      }
    } catch {
      showProactiveMode(undefined);
      showFeedback('Could not save Canvas matching.');
    } finally {
      savingProactiveMode = false;
      if (!proactiveSetting) void refreshStatus();
    }
  });
}
bindMatching(prepareCanvas, 'prepareCanvas', 'prepare-status');
bindMatching(prepareShared, 'prepareShared', 'shared-status');

proactiveMode.addEventListener('change', () => {
  saveProactiveMode.disabled = !proactiveSetting || proactiveMode.value === proactiveSetting.mode;
});
saveProactiveMode.addEventListener('click', async event => {
  if (!event.isTrusted || saveProactiveMode.disabled || savingProactiveMode || savingScheduledMode) return;
  savingProactiveMode = true;
  ++statusRequest;
  const mode = proactiveMode.value;
  showProactiveMode(undefined, 'Saving your setting…');
  let error;
  try {
    const result = await setup.setProactivePreference(mode);
    error = result?.error;
    if (!error) showProactiveMode(result);
  } catch {
    error = 'Could not save the study offer setting.';
  } finally {
    savingProactiveMode = false;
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
