'use strict';

// Run with Electron; every request and the profile below are synthetic.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const appSource = require('./smoke-source.cjs');
const { app, BrowserWindow, globalShortcut, session } = require('electron');

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'intelliplan-background-smoke-'));
app.setName('IntelliPlan Synthetic Background Test');
app.setPath('userData', profile);
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ studyBar: false }));
app.isDefaultProtocolClient = () => true;
app.setAsDefaultProtocolClient = () => true;
globalShortcut.register = () => false;
process.argv.push('--intelliplan-background');

const reads = [];
const server = http.createServer((req, res) => {
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname === '/static/desktop-reminders.html' || pathname === '/static/js/ip-desktop-feed.js') {
    const file = pathname.endsWith('.html') ? '../../static/desktop-reminders.html' : '../../static/js/ip-desktop-feed.js';
    res.writeHead(200, { 'Content-Type': pathname.endsWith('.html') ? 'text/html' : 'text/javascript' });
    res.end(fs.readFileSync(path.resolve(__dirname, file)));
  } else if (pathname === '/api/notifications/desktop-feed') {
    reads.push({ url: req.url, signedIn: req.headers.cookie?.includes('synthetic_session=present') });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ notifications: [] }));
  } else if (pathname === '/api/active/next') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ next: null }));
  } else {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<!doctype html><title>Synthetic app</title>');
  }
});

async function until(fn, message) {
  for (let i = 0; i < 150; i++) {
    const value = await fn();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out: ' + message);
}

server.listen(0, '127.0.0.1', async () => {
  const origin = `http://127.0.0.1:${server.address().port}`;
  process.env.IP_TARGET = origin;
  require(path.join(appSource, 'main.js'));
  try {
    await app.whenReady();
    await session.defaultSession.cookies.set({ url: origin, name: 'synthetic_session', value: 'present' });
    const worker = await until(() => BrowserWindow.getAllWindows().find(win =>
      win.webContents.getURL() === origin + '/static/desktop-reminders.html'), 'hidden reminder window');
    await until(() => worker.webContents.executeJavaScript('Boolean(window.IPDesktopFeed)'), 'poller initialized');
    assert.equal(worker.isVisible(), false);
    assert.equal(BrowserWindow.getAllWindows().length, 1, 'full app is not opened at background login');
    await worker.webContents.executeJavaScript('localStorage.setItem("ip_desktopInstallId", "synthetic-install")');
    await worker.webContents.executeJavaScript('window.IPDesktopFeed.poll()');
    await until(() => reads.length, 'authenticated reminder feed');
    assert.equal(reads[0].signedIn, true);
    assert.match(reads[0].url, /install=synthetic-install/);
    app.emit('activate');
    const main = await until(() => BrowserWindow.getAllWindows().find(win => win !== worker), 'main app window');
    main.once('ready-to-show', () => main.hide());
    await until(() => main.webContents.executeJavaScript('Boolean(window.intelliplan?.backgroundReminders)'), 'main bridge');
    assert.equal(await main.webContents.executeJavaScript('window.intelliplan.backgroundReminders()'), true);
    console.log('PASS actual background startup, shared session, install ID, and worker handshake');
    server.close();
    app.quit();
  } catch (error) {
    console.error(error);
    server.close();
    app.exit(1);
  }
});
