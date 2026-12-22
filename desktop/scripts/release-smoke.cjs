'use strict';

const electron = require('electron');
const { spawnSync } = require('node:child_process');
const path = require('path');

const desktop = path.resolve(__dirname, '..');
const scripts = [
  'scripts/plani-setup.smoke.cjs',
  'scripts/background-startup.smoke.cjs',
  'scripts/browser-pair.smoke.cjs',
  'scripts/study-assistant.smoke.cjs'
];

const flagSets = [
  ['--skill-panel-only', '--guided-only', '--retry-only'],
  ['--scheduled-materials-chapter-only'],
  ['--goal-review-only'],
  ['--goal-review-only', '--chapter-review'],
  ['--study-move-only']
];

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.IP_TARGET;
delete env.IP_TEST_ARCHIVE;
if (process.argv[2]) env.IP_TEST_ARCHIVE = path.resolve(process.argv[2]);

const assistant = scripts.pop();
const checks = [...scripts.map(script => [script]), ...flagSets.map(flags => [assistant, ...flags])];
for (const [script, ...flags] of checks) {
  const absoluteScript = path.resolve(desktop, script);
  console.log(`Running: ${script} with ${flags.join(' ')}`);

  const result = spawnSync(electron, [absoluteScript, ...flags], {
    cwd: desktop,
    stdio: 'inherit',
    timeout: 120000,
    windowsHide: true,
    env,
    shell: false
  });

  if (result.error || result.status !== 0) {
    console.error(`Failed: ${script}`, result.error || result.signal || result.status);
    process.exit(1);
  }
}
