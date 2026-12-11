'use strict';

// Run with Electron. Uses only a synthetic HTTP server and temporary profile.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow, globalShortcut, session } = require('electron');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'plani-setup-smoke-'));
const settingsFile = path.join(profile, 'settings.json');
app.setName('IntelliPlan Synthetic Setup Test');
app.setPath('userData', profile);
fs.writeFileSync(settingsFile, JSON.stringify({ studyBar: false }));
app.isDefaultProtocolClient = () => true;
globalShortcut.register = () => false;
let startup = false;
app.getLoginItemSettings = () => ({ openAtLogin: startup, executableWillLaunchAtLogin: startup, status: 'enabled' });
app.setLoginItemSettings = settings => { startup = settings.openAtLogin; };

const server = http.createServer((request, response) => {
  if (request.url === '/api/auth/password/status') {
    const signedIn = request.headers.cookie?.includes('synthetic_session=present');
    response.writeHead(signedIn ? 200 : 401, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(signedIn ? { status: 'ok', has_password: false } : { status: 'error' }));
  } else if (request.url.startsWith('/api/')) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end('{}');
  } else {
    response.writeHead(200, { 'Content-Type': 'text/html' });
    response.end('<!doctype html><title>Synthetic app</title><h1>Synthetic sign-in</h1>');
  }
});

async function until(check, message) {
  for (let count = 0; count < 150; count++) {
    const result = await check();
    if (result) return result;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out: ' + message);
}

server.listen(0, '127.0.0.1', async () => {
  const origin = 'http://127.0.0.1:' + server.address().port;
  process.env.IP_TARGET = origin;
  require('../src/main');
  try {
    await app.whenReady();
    const setup = await until(() => BrowserWindow.getAllWindows().find(window =>
      window.isVisible() && window.webContents.getURL().endsWith('/plani-setup.html')), 'visible first-run setup');
    const run = code => setup.webContents.executeJavaScript(code);
    const account = () => run('document.querySelector("#account-status").textContent');
    await until(async () => await account() === 'Signed out', 'signed-out setup');
    assert.equal(startup, false);
    assert.match(await run('document.body.textContent'), /Disconnected/);
    await run('document.querySelector("#sign-in").click()');
    await until(() => BrowserWindow.getAllWindows().some(window =>
      window.webContents.getURL() === origin + '/login'), 'hosted sign-in');
    await session.defaultSession.cookies.set({ url: origin, name: 'synthetic_session', value: 'present' });
    setup.focus();
    await until(async () => await account() === 'Signed in', 'current desktop session');
    if (['win32', 'darwin'].includes(process.platform)) {
      assert.equal(await run('document.querySelector("#startup").disabled'), false);
      await run('document.querySelector("#startup").click()');
      await until(() => startup === true, 'startup enabled explicitly');
      await until(() => run('!document.querySelector("#startup").disabled'), 'startup setting refreshed');
      await run('document.querySelector("#startup").click()');
      await until(() => startup === false, 'startup disabled again');
    } else {
      assert.equal(await run('document.querySelector("#startup").disabled'), true);
    }
    try { await run('document.querySelector("#finish").click()'); }
    catch (error) { if (!setup.isDestroyed()) throw error; }
    await until(() => setup.isDestroyed(), 'setup dismissed');
    assert.equal(JSON.parse(fs.readFileSync(settingsFile)).planiDesktopSetupSeen, true);
    console.log('PASS first-run setup, desktop session, explicit startup, and saved completion');
    server.close();
    app.quit();
  } catch (error) {
    console.error(error);
    server.close();
    app.exit(1);
  }
});
