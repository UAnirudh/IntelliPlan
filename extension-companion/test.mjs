import { readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { build } from 'esbuild';

const files = (await readdir('tests')).filter((name) => name.endsWith('.test.mjs'));
if (!files.length) throw new Error('No companion tests found.');
await build({
  entryPoints: files.map((name) => 'tests/' + name),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outExtension: { '.js': '.mjs' },
  outdir: '.test-build',
});
const result = spawnSync(process.execPath, ['--test', ...files.map((name) => '.test-build/' + name)],
  { stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
