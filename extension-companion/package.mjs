import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { zipSync } from 'fflate';

const files = [
  'manifest.json', 'popup.html', 'sidepanel.html', 'popup.js', 'popup.css', 'background.js',
  'icons/icon-16.png', 'icons/icon-32.png', 'icons/icon-48.png', 'icons/icon-128.png',
];
const manifest = JSON.parse(await readFile('dist/manifest.json', 'utf8'));
const contents = await Promise.all(files.map(async (name) =>
  [name, new Uint8Array(await readFile('dist/' + name))]));
await mkdir('artifacts', { recursive: true });
const output = 'artifacts/IntelliPlan-Study-Companion-' + manifest.version + '.zip';
await writeFile(output, zipSync(Object.fromEntries(contents), { level: 9 }));
console.log(output);
