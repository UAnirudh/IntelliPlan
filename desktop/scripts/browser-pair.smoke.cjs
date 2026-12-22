const { app, session, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const appSource = require('./smoke-source.cjs');
const os = require('os');
const assert = require('node:assert/strict');
const { createBrowserPair } = require(path.join(appSource, 'browser-pair'));

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pair-test-'));
app.setPath('userData', tmpDir);

let stored = null;
let messages = [];

const dialog = {
  showMessageBox: (options) => {
    messages.push(options.message);
    return { response: 0 };
  }
};

app.whenReady().then(async () => {
  session.defaultSession.protocol.handle('https', async (request) => {
    const origin = request.headers.get('Origin');
    const xReg = request.headers.get('X-Plani-Registration');

    assert.equal(origin, 'https://intelliplan.tech');
    if (request.url.endsWith('/request')) {
      return Response.json({ registration: 's'.repeat(43), comparison: '123456' });
    }
    assert.strictEqual(xReg, 's'.repeat(43));
    return Response.json({ pairId: 'p'.repeat(43), label: 'School' });
  });

  try {
    const pair = createBrowserPair({
      dialog,
      session,
      safeStorage,
      readSetting: () => stored,
      writeSetting: (key, value) => { stored = value; return true; },
      origin: () => 'https://intelliplan.tech',
      userAgent: () => 'test'
    });

    await pair();

    assert.ok(stored && !stored.includes('s'.repeat(43)), 'Stored value should be encrypted');
    assert.ok(messages[0].includes('123456'), 'Message 1 mismatch');
    assert.ok(messages[1].includes('School'), 'Message 2 mismatch');

    console.log('PASS encrypted desktop connection');
    app.exit(0);
  } catch (err) {
    console.error(err);
    app.exit(1);
  }
});
