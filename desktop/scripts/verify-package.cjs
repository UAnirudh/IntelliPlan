'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('node:assert/strict');
const asar = require('@electron/asar');

const [,, asarPath] = process.argv;
assert.ok(asarPath, 'Pass the installed resources/app.asar path');
const archive = path.resolve(asarPath);

assert.ok(fs.readFileSync(path.join(path.dirname(archive), 'icon.png'))
  .equals(fs.readFileSync(path.resolve(__dirname, '../../static/icons/icon-512.png'))),
  'Packaged tray icon mismatch');

const getFiles = (dir, base = '') => {
  let files = [];
  const list = fs.readdirSync(dir);
  list.forEach(file => {
    const fullPath = path.join(dir, file);
    const rel = path.join(base, file).replace(/\\/g, '/');
    if (fs.statSync(fullPath).isDirectory()) files.push(...getFiles(fullPath, rel));
    else if (!file.endsWith('.map')) files.push(rel);
  });
  return files;
};

const srcFiles = getFiles(path.join(__dirname, '../src'));
srcFiles.forEach(relPath => {
  const srcPath = path.join(__dirname, '../src', relPath);
  const content = fs.readFileSync(srcPath);
  const extracted = asar.extractFile(archive, path.join('src', relPath));
  assert.ok(content.equals(extracted), `Byte mismatch: ${relPath}`);
});

const pkg = JSON.parse(asar.extractFile(archive, 'package.json'));
const rootPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8'));
assert.strictEqual(pkg.version, rootPkg.version, 'Version mismatch');
assert.strictEqual(pkg.main, rootPkg.main, 'Main entry mismatch');

const updaterPkg = asar.extractFile(archive, path.join('node_modules', 'electron-updater', 'package.json'));
const updaterDeps = JSON.parse(updaterPkg).dependencies || {};

const entries = new Set(asar.listPackage(archive).map(name => name.replaceAll('\\', '/').replace(/^\//, '')));
for (const dep of Object.keys(updaterDeps)) {
  const file = 'node_modules/' + dep + '/package.json';
  assert.ok(entries.has(file) || entries.has('node_modules/electron-updater/' + file),
    'Missing packaged updater dependency: ' + dep);
}

console.log('Verified', srcFiles.length, 'desktop files, manifest and packaged updater dependencies.');
