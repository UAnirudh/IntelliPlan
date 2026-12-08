import { createHash, createPublicKey } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const manifest = JSON.parse(await readFile('manifest.json', 'utf8'));
const publicKey = process.env.INTELLIPLAN_EXTENSION_PUBLIC_KEY?.replace(/\s/g, '');
if (publicKey) {
  const key = createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' });
  const der = key.export({ format: 'der', type: 'spki' });
  manifest.key = der.toString('base64');
  const digest = createHash('sha256').update(der).digest('hex').slice(0, 32);
  const id = [...digest].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join('');
  console.log('Extension ID ' + id);
}

await mkdir('dist', { recursive: true });
await Promise.all([
  writeFile('dist/manifest.json', JSON.stringify(manifest, null, 2) + '\n'),
  cp('popup.html', 'dist/popup.html'),
  cp('popup.html', 'dist/sidepanel.html'),
  cp('../extension/icons', 'dist/icons', { recursive: true }),
  build({
    entryPoints: { popup: 'src/popup.tsx', background: 'src/background.ts' },
    bundle: true,
    platform: 'browser',
    format: 'esm',
    outdir: 'dist',
    target: 'chrome120',
    define: { 'process.env.NODE_ENV': '"production"' },
    minify: true,
  }),
]);
