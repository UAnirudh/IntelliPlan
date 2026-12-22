'use strict';

// Run with Electron on Windows. Use an isolated profile and intercept the whole origin.
const { app, BrowserWindow, session } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: sleep } = require('node:timers/promises');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ip-overlay-smoke-'));
app.setPath('userData', profile);
app.isDefaultProtocolClient = () => true;
require('../package.json').overlayBeta = true;

const origin = 'https://intelliplan.tech';
const windows = () => BrowserWindow.getAllWindows();
const find = suffix => windows().find(w => w.webContents.getURL().endsWith(suffix));
async function until(check, label) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await sleep(75);
  }
  throw new Error('Timed out waiting for ' + label);
}

async function run() {
  const ses = session.defaultSession;
  let approved = false;
  ses.protocol.handle('https', request => {
    const url = new URL(request.url);
    if (url.origin !== origin) return new Response(null, {status: 403});
    if (url.pathname === '/overlay/access') return new Response(null, {status: approved ? 204 : 404});
    return new Response('<title>Test</title>', {headers: {'Content-Type':'text/html'}});
  });
  const bar = () => find('study-assistant-bar.html');
  await until(() => find('/login'), 'initial login');
  const login = find('/login');
  assert.ok(!bar());
  assert.ok(!find('desktop-reminders.html'));
  approved = true;
  await ses.cookies.set({url:origin, name:'session', value:'fixture'});
  await login.loadURL(origin + '/command-center');
  await until(() => bar()?.isVisible() && login.isDestroyed(), 'bar without login window');
  assert.ok(bar().isAlwaysOnTop());
  await until(() => find('desktop-reminders.html'), 'reminder worker');
  console.log('PASS verified sign-in releases the full window and keeps the study bar');
  approved = false;
  await ses.cookies.remove(origin, 'session');
  await until(() => !bar() && !find('desktop-reminders.html'), 'logout');
  assert.equal(windows().length, 0);
  console.log('PASS logout releases the bar and reminder worker');
}

app.whenReady().then(run).then(() => app.exit(0), error => {
  console.error(error);
  app.exit(1);
});
require('../src/main');
