'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { Buffer } = require('buffer');

const scriptPath = path.join(__dirname, 'screen-ocr.ps1');
const powershellPath = path.join(process.env.SystemRoot || '', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

function validCrop(image) {
  if (typeof image !== 'string' || image.length > 2 * 1024 * 1024 || !/^[A-Za-z0-9+/]+={0,2}$/.test(image)) return false;
  const buffer = Buffer.from(image, 'base64');
  if (buffer.length < 24) return false;

  // Validate PNG Signature
  const signature = buffer.toString('hex', 0, 8);
  if (signature !== '89504e470d0a1a0a' || buffer.toString('hex', 8, 16) !== '0000000d49484452') return false;

  // Validate IHDR chunk
  const ihdrPos = 16;
  const width = buffer.readInt32BE(ihdrPos);
  const height = buffer.readInt32BE(ihdrPos + 4);

  return width >= 16 && width <= 2048 && height >= 16 && height <= 2048;
}

async function readEquation(image, signal) {
  if (process.platform !== 'win32' || !process.env.SystemRoot || signal?.aborted || !validCrop(image)) return '';

  return new Promise((resolve) => {
    const script = fs.readFileSync(scriptPath, 'utf8');

    const child = execFile(powershellPath, [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      script
    ], {
      windowsHide: true,
      timeout: 7500,
      maxBuffer: 8192,
      signal
    }, (error, output) => resolve(error || signal?.aborted ? '' : output.trim()));
    child.stdin.on('error', () => resolve(''));
    child.stdin.end(image);
  }).catch(() => '');
}

module.exports = {
  readEquation,
  validCrop
};
