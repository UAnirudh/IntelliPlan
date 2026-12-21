const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const createLoginWindowPolicy = require('../src/overlay-login');

const origin = 'https://example.test';
const scenarios = [
  ['return to bar after login', true, () => {}],
  ['stay on study page even after navigating back', false, ({ navigate }) => {
    navigate(origin + '/active');
    navigate(origin + '/command-center');
  }],
  ['reject similar origin', false, ({ navigate }) => navigate(origin + '.evil/login')],
  ['keep a shared task', false, ({ navigate }) => navigate(origin + '/command-center?task=1')],
  ['keep a window receiving input', false, ({ wc }) => wc.emit('before-input-event')],
  ['do nothing on close', false, ({ win }) => win.emit('closed')],
];

for (const [name, expected, interact] of scenarios) {
  test(name, async () => {
    const win = new EventEmitter();
    const wc = new EventEmitter();
    let url = origin + '/login';
    win.webContents = wc;
    win.isDestroyed = () => false;
    wc.getURL = () => url;
    const navigate = next => {
      url = next;
      wc.emit('did-navigate');
    };
    const retired = [];
    const policy = createLoginWindowPolicy({origin, retire: w => retired.push(w), delay: 5});
    policy.track(win);
    policy.granted();
    navigate(origin + '/command-center');
    interact({win, wc, navigate});
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.deepEqual(retired, expected ? [win] : []);
    assert.equal(wc.listenerCount('did-navigate'), 0);
  });
}
