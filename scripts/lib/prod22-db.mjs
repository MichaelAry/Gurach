// Local wrapper for the read-only verification helper. Queries arrive on stdin
// from the Playwright suite; no credentials are passed as command-line arguments.
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const remote = await readFile(path.join(here, 'prod22-db-remote.mjs'), 'utf8');

if (process.env.PROD22_DB_TRANSPORT === 'docker') {
  const container = process.env.PROD22_DB_CONTAINER;
  if (!container || !/^[a-zA-Z0-9_.-]+$/.test(container)) {
    process.stderr.write('Verification container is not configured\n');
    process.exit(1);
  }
  const input = await new Promise((resolve, reject) => {
    const chunks = [];
    process.stdin.on('data', (chunk) => chunks.push(chunk));
    process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', reject);
  });
  const result = spawnSync('docker', [
    'exec', '-i', container, 'node', '--input-type=module', '-e', remote,
  ], {
    input,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    timeout: 20_000,
  });
  if (result.error || result.status !== 0) {
    process.stderr.write(`${(result.stderr || '').trim().slice(0, 300) || 'Verification failed'}\n`);
    process.exit(result.status && result.status > 0 ? result.status : 1);
  }
  process.stdout.write(result.stdout);
} else {
  process.env.PROD22_SERVER_PACKAGE = path.join(root, 'server', 'package.json');
  await import(pathToFileURL(path.join(here, 'prod22-db-remote.mjs')).href);
}
