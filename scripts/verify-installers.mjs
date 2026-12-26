#!/usr/bin/env node
// Safe, local verification of both Gurach installers.
// It never installs system packages, calls the real installer, pulls public images,
// accesses real install.env files or starts containers with project name "gurach".
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  access,
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { constants as fsConstants, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const json = process.argv.includes('--json');
const results = [];
const hexSecretNames = ['MONGO_KEY', 'MONGO_ROOT_PASSWORD', 'MONGO_APP_PASSWORD', 'MONGO_MIGRATOR_PASSWORD', 'CACHE_SECRET', 'INITIAL_PASSWORD'];
const keyringName = 'FIELD_KEYRING_B64';
const secretNames = [...hexSecretNames, keyringName];

function parseEnvText(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

const baseImagesText = readFileSync(path.join(root, 'deploy', 'base-images.env'), 'utf8');
const baseImages = parseEnvText(baseImagesText);
const NODE_IMAGE = baseImages.GURACH_NODE_IMAGE;
const MONGO_IMAGE = baseImages.GURACH_MONGO_IMAGE;
const API_IMAGE = `ghcr.io/example/gurach-api@sha256:${'a'.repeat(64)}`;
const CLIENT_IMAGE = `ghcr.io/example/gurach-client@sha256:${'b'.repeat(64)}`;
const UPDATED_API_IMAGE = `ghcr.io/example/gurach-api@sha256:${'c'.repeat(64)}`;
const UPDATED_CLIENT_IMAGE = `ghcr.io/example/gurach-client@sha256:${'d'.repeat(64)}`;

function releaseEnv(api = API_IMAGE, client = CLIENT_IMAGE, mongo = MONGO_IMAGE) {
  return `GURACH_API_IMAGE=${api}\nGURACH_CLIENT_IMAGE=${client}\nGURACH_MONGO_IMAGE=${mongo}\n`;
}

function releaseManifest(api = API_IMAGE, client = CLIENT_IMAGE, mongo = MONGO_IMAGE) {
  const entry = (ref) => ({ ref, digest: ref.slice(ref.lastIndexOf('@') + 1) });
  return `${JSON.stringify({
    manifestVersion: 1,
    images: {
      api: entry(api),
      client: entry(client),
      mongodb: entry(mongo),
    },
  })}\n`;
}

function sourceEnvText() {
  return `GURACH_NODE_IMAGE=${NODE_IMAGE}\nGURACH_MONGO_IMAGE=${MONGO_IMAGE}\n`;
}

const fakeDockerScript = `#!/bin/sh
set -eu
: "\${GURACH_FAKE_DOCKER_STATE:?}"
state=$GURACH_FAKE_DOCKER_STATE
mkdir -p "$state"
{
  printf 'CALL'
  for arg in "$@"; do printf ' %s' "$arg"; done
  printf '\\n'
} >> "$state/calls.log"
has_arg() {
  target=$1
  shift
  for arg in "$@"; do
    if [ "$arg" = "$target" ]; then return 0; fi
  done
  return 1
}
if has_arg image "$@" && has_arg inspect "$@"; then
  last=
  for arg in "$@"; do last=$arg; done
  ref=$last
  case "$ref" in
    *@sha256:*)
      digest=\${ref##*@}
      repo=\${ref%@*}
      name=\${repo##*/}
      case "$name" in *:*) repo=\${repo%:*};; esac
      if [ "\${GURACH_FAKE_DOCKER_MODE:-}" = fail_digest ]; then
        printf '%s@sha256:%064d\\n' "$repo" 0
      else
        printf '%s@%s\\n' "$repo" "$digest"
      fi
      exit 0
      ;;
    *) exit 3 ;;
  esac
fi
if has_arg pull "$@"; then
  if [ "\${GURACH_FAKE_DOCKER_MODE:-}" = fail_pull ]; then
    echo "Error response from daemon: Get https://registry-1.invalid/v2/: dial tcp: i/o timeout" >&2
    exit 1
  fi
fi
if has_arg build "$@"; then
  if [ "\${GURACH_FAKE_DOCKER_MODE:-}" = fail_build ]; then
    echo "simulated build failure: no space left on device" >&2
    exit 1
  fi
fi
if has_arg up "$@"; then
  : > "$state/up.started"
  case "\${GURACH_FAKE_DOCKER_MODE:-}" in
    fail_up)
      echo "Error response from daemon: Bind for 127.0.0.1:3000 failed: port is already allocated" >&2
      exit 1
      ;;
    slow_up)
      sleep "\${GURACH_FAKE_DOCKER_SLEEP:-5}"
      ;;
  esac
fi
if has_arg logs "$@"; then
  echo "gurach-setup-1  | Error: Installer schema bootstrap requires an empty database. Follow the documented migration workflow for existing data."
  echo "gurach-client-1 | Error response from daemon: Bind for 127.0.0.1:3000 failed: port is already allocated"
fi
if has_arg info "$@"; then
  if ! has_arg compose "$@"; then echo "Server Version: fake"; fi
fi
if has_arg version "$@"; then echo "Docker Compose version v2.40.3"; fi
exit 0
`;

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GURACH_') || key === 'COMPOSE_PROJECT_NAME' || key === 'DOCKER_HOST' || key === 'DOCKER_CONTEXT') {
      delete env[key];
    }
  }
  return { ...env, ...extra };
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

async function exists(file) {
  try {
    await access(file, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function createSandbox(name) {
  const parent = process.env.GURACH_VERIFY_TMP || os.tmpdir();
  const base = await mkdtemp(path.join(parent, `gurach-installer-${name}-`));
  await chmod(base, 0o700);
  const home = path.join(base, 'home');
  const bin = path.join(base, 'bin');
  const dockerState = path.join(base, 'docker');
  await mkdir(home, { mode: 0o700 });
  await mkdir(bin, { mode: 0o700 });
  await mkdir(dockerState, { mode: 0o700 });
  const fakeDocker = path.join(bin, 'docker');
  await writeFile(fakeDocker, fakeDockerScript, { mode: 0o755 });
  await chmod(fakeDocker, 0o755);
  const state = path.join(base, 'state');
  return { base, home, bin, dockerState, fakeDocker, state };
}

async function copyPackage(destination, { release = true, images = null, manifest = null } = {}) {
  await mkdir(path.join(destination, 'deploy'), { recursive: true });
  await mkdir(path.join(destination, 'docker', 'mongo'), { recursive: true });
  for (const relative of [
    'install.sh',
    'install.ps1',
    'install.cmd',
    'deploy/compose.yml',
    'deploy/compose.build.yml',
    'deploy/mongo-ready.js',
    'deploy/setup.mjs',
    'deploy/base-images.env',
    'deploy/check-image-refs.sh',
    'docker/mongo/entrypoint.sh',
    'docker/mongo/01-create-app-user.js',
    'docker/mongo/ensure-users.js',
  ]) {
    await copyFile(path.join(root, relative), path.join(destination, relative));
  }
  if (release) {
    await writeFile(path.join(destination, 'deploy', 'images.env'), images ?? releaseEnv(), { mode: 0o644 });
    await writeFile(path.join(destination, 'deploy', 'release-manifest.json'), manifest ?? releaseManifest(), { mode: 0o644 });
  } else {
    await copyFile(path.join(root, '.node-version'), path.join(destination, '.node-version'));
  }
}

function installEnv(sandbox, extra = {}) {
  return cleanEnv({
    HOME: sandbox.home,
    GURACH_INSTALL_DIR: sandbox.state,
    GURACH_FAKE_DOCKER_STATE: sandbox.dockerState,
    PATH: `${sandbox.bin}${path.delimiter}${process.env.PATH ?? ''}`,
    ...extra,
  });
}

function runInstall(pkg, sandbox, { mode = 'ok', env = {} } = {}) {
  return run('sh', [path.join(pkg, 'install.sh')], {
    cwd: sandbox.base,
    env: installEnv(sandbox, { GURACH_FAKE_DOCKER_MODE: mode, ...env }),
  });
}

async function readCalls(sandbox) {
  try {
    return (await readFile(path.join(sandbox.dockerState, 'calls.log'), 'utf8')).trim().split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

async function readEnv(file) {
  const text = await readFile(file, 'utf8');
  const entries = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    const separator = line.indexOf('=');
    assert.ok(separator > 0, 'invalid env line');
    entries[line.slice(0, separator)] = line.slice(separator + 1);
  }
  return entries;
}

function assertKeyring(value, label = 'keyring') {
  assert.match(value, /^[A-Za-z0-9+/]+={0,2}$/, `${label} is not base64`);
  assert.equal(value.length % 4, 0, `${label} base64 length`);
  const decoded = Buffer.from(value, 'base64').toString('utf8');
  const ring = JSON.parse(decoded);
  assert.equal(ring.active, 'v1', `${label} active key`);
  assert.match(ring.keys?.v1 ?? '', /^[0-9a-f]{64}$/, `${label} key material format`);
}

function assertSecretSafety(text, env, label) {
  for (const key of secretNames) {
    const value = env[`GURACH_${key}`];
    assert.ok(value, `missing GURACH_${key}`);
    assert.ok(!text.includes(value), `secret GURACH_${key} leaked into ${label}`);
  }
}

async function listFiles(directory, prefix = '') {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = path.join(prefix, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(path.join(directory, entry.name), relative));
    else files.push(relative);
  }
  return files;
}

async function test(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: detail?.startsWith('SKIP:') ? 'skip' : 'pass', detail: detail ?? '' });
  } catch (error) {
    results.push({ name, status: 'fail', detail: error?.message ?? String(error) });
  }
}

const cleanupRoots = [];
async function sandboxFor(name) {
  const sandbox = await createSandbox(name);
  cleanupRoots.push(sandbox.base);
  return sandbox;
}

await test('syntax-linux-scripts', async () => {
  const commands = [
    ['sh', ['-n', path.join(root, 'install.sh')]],
    ['sh', ['-n', path.join(root, 'docker', 'mongo', 'entrypoint.sh')]],
    ['bash', ['-n', path.join(root, 'docker', 'mongo', 'entrypoint.sh')]],
    ['node', ['--check', path.join(root, 'deploy', 'setup.mjs')]],
    ['node', ['--check', path.join(root, 'deploy', 'mongo-ready.js')]],
    ['node', ['--check', path.join(root, 'docker', 'mongo', '01-create-app-user.js')]],
  ];
  for (const [command, args] of commands) {
    const result = run(command, args, { cwd: root });
    assert.equal(result.status, 0, `${command} ${path.basename(args.at(-1))} failed: ${result.stderr}`);
  }
  return commands.length + ' syntax checks';
});

await test('static-installer-contracts', async () => {
  const sh = await readFile(path.join(root, 'install.sh'), 'utf8');
  const ps = await readFile(path.join(root, 'install.ps1'), 'utf8');
  const cmd = await readFile(path.join(root, 'install.cmd'), 'utf8');
  const compose = await readFile(path.join(root, 'deploy', 'compose.yml'), 'utf8');

  for (const key of secretNames) {
    assert.ok(sh.includes(key), `install.sh does not mention ${key}`);
    assert.ok(ps.includes(key), `install.ps1 does not mention ${key}`);
  }
  assert.ok(sh.includes('flock -n 9'), 'Linux single-run lock missing');
  assert.ok(ps.includes("'OpenOrCreate', 'ReadWrite', 'None'"), 'Windows single-run lock missing');
  assert.ok(sh.includes('chmod 600 "$install_env"'), 'Linux install.env hardening missing');
  assert.ok(sh.includes('validate_install_env'), 'Linux install.env validation missing');
  assert.ok(sh.includes('images_env.pending'), 'Linux atomic images.env staging missing');
  assert.ok(sh.includes('Could not download Gurach images'), 'Linux pull diagnostic missing');
  assert.ok(sh.includes('Could not build Gurach images'), 'Linux build diagnostic missing');
  assert.ok(sh.includes('Existing data was not deleted'), 'Linux failure data-safety diagnostic missing');
  assert.ok(sh.includes('--wait --wait-timeout 180'), 'Linux compose wait flags missing');
  assert.ok(sh.includes('GURACH_FIELD_KEYRING_B64') && sh.includes('validate_keyring_value'), 'Linux keyring validation/migration missing');
  assert.ok(sh.includes('GURACH_MONGO_MIGRATOR_PASSWORD') && sh.includes('validate_migrator_value'), 'Linux migrator secret validation missing');
  assert.ok(sh.includes('Upgrade an existing installation'), 'Linux legacy keyring append missing');
  assert.ok(sh.includes('prepare_env_pending') && sh.includes('install.env.pending'), 'Linux pending env staging missing');
  assert.ok(sh.includes('check-image-refs.sh') && sh.includes('verify_pulled_image'), 'Linux digest enforcement missing');
  assert.ok(sh.includes('GURACH_NODE_IMAGE') && sh.includes('GURACH_MONGO_IMAGE'), 'Linux pinned base image env missing');
  assert.ok(ps.includes('function Protect-PrivatePath'), 'Windows ACL hardening missing');
  assert.ok(ps.includes('function Assert-InstallEnv'), 'Windows install.env validation missing');
  assert.ok(ps.includes('function Assert-KeyringValue') && ps.includes('function Ensure-FieldKeyring'), 'Windows keyring validation/migration missing');
  assert.ok(ps.includes('function Assert-MigratorValue') && ps.includes('function Ensure-MigratorSecret'), 'Windows migrator validation/migration missing');
  assert.ok(ps.includes('install.env.pending'), 'Windows pending env staging missing');
  assert.ok(ps.includes('function Assert-ImagesEnv'), 'Windows images.env validation missing');
  assert.ok(ps.includes('function Assert-PinnedImageRef') && ps.includes('function Assert-ReleaseManifest') && ps.includes('function Assert-PulledImageDigest'), 'Windows digest enforcement missing');
  assert.ok(ps.includes('GURACH_NODE_IMAGE') && ps.includes('GURACH_MONGO_IMAGE'), 'Windows pinned base image env missing');
  assert.ok(ps.includes('images.env.pending'), 'Windows atomic images.env staging missing');
  assert.ok(ps.includes('Length -eq 0'), 'Windows empty install.env regeneration missing');
  assert.ok(ps.includes('Could not download Gurach images'), 'Windows pull diagnostic missing');
  assert.ok(ps.includes('Could not build Gurach images'), 'Windows build diagnostic missing');
  assert.ok(ps.includes('Existing data was not deleted'), 'Windows failure data-safety diagnostic missing');
  assert.ok(ps.includes('22631') && ps.includes('AMD64'), 'Windows OS architecture guard missing');
  assert.ok(ps.includes('-Resume') && ps.includes('GurachInstall'), 'Windows resume mechanism missing');
  assert.ok(ps.includes('--context desktop-linux') || ps.includes("'desktop-linux'"), 'Windows Docker context missing');
  assert.ok(cmd.includes('install.ps1') && cmd.includes('GURACH_INSTALL_EXIT') && cmd.includes('exit /b'), 'install.cmd exit propagation missing');
  assert.ok(compose.includes('127.0.0.1:${GURACH_API_PORT:-5000}:5000'), 'API port is not loopback-only');
  assert.ok(compose.includes('127.0.0.1:${GURACH_WEB_PORT:-3000}:3000'), 'web port is not loopback-only');
  assert.ok(compose.includes('FIELD_ENCRYPTION_KEYRING_BASE64: ${GURACH_FIELD_KEYRING_B64:?}'), 'compose keyring wiring missing');
  assert.ok(compose.includes('MIGRATOR_MONGODB_URI') && compose.includes('MONGO_MIGRATOR_PASSWORD') && compose.includes('ensure-users.js'), 'compose migrator role bootstrap wiring missing');
  assert.ok(!/GURACH_(MONGO_KEY|MONGO_ROOT_PASSWORD|MONGO_APP_PASSWORD|CACHE_SECRET|INITIAL_PASSWORD)=[0-9a-f]{32}/i.test(sh + ps), 'hardcoded installer secret found');
  return 'lock, permissions, validation, pinned wait, diagnostics and loopback checks';
});

await test('compose-config-isolation', async () => {
  const dockerVersion = run('docker', ['compose', 'version'], { cwd: root, env: cleanEnv() });
  if (dockerVersion.error?.code === 'ENOENT' || dockerVersion.status !== 0) {
    return 'SKIP: docker compose CLI unavailable; static loopback contract covered above';
  }
  const sandbox = await sandboxFor('compose');
  const envDir = path.join(sandbox.base, 'env');
  await mkdir(envDir, { mode: 0o700 });
  const installFile = path.join(envDir, 'install.env');
  const imagesFile = path.join(envDir, 'images.env');
  const fieldKeyring = Buffer.from(JSON.stringify({ active: 'v1', keys: { v1: 'a'.repeat(64) } })).toString('base64');
  await writeFile(installFile, [
    'GURACH_MONGO_KEY=test-key-material-not-a-secret',
    'GURACH_MONGO_ROOT_PASSWORD=test-root-password',
    'GURACH_MONGO_APP_PASSWORD=test-app-password',
    'GURACH_MONGO_MIGRATOR_PASSWORD=test-migrator-password',
    'GURACH_CACHE_SECRET=test-cache-secret',
    'GURACH_INITIAL_PASSWORD=test-initial-password',
    `GURACH_FIELD_KEYRING_B64=${fieldKeyring}`,
    'GURACH_WEB_PORT=33123',
    'GURACH_API_PORT=55123',
  ].join('\n') + '\n', { mode: 0o600 });
  await writeFile(imagesFile, sourceEnvText(), { mode: 0o600 });

  for (const extra of [[], ['-f', path.join(root, 'deploy', 'compose.build.yml')]]) {
    const result = run('docker', [
      'compose', '--env-file', imagesFile, '--env-file', installFile,
      '-f', path.join(root, 'deploy', 'compose.yml'), ...extra, 'config', '--format', 'json',
    ], { cwd: root, env: cleanEnv() });
    assert.equal(result.status, 0, `docker compose config failed: ${result.stderr}`);
    const config = JSON.parse(result.stdout);
    assert.equal(config.name, 'gurach');
    assert.deepEqual(Object.keys(config.volumes).sort(), ['database', 'media']);
    assert.ok(config.services.mongodb && config.services.roles && config.services.api && config.services.client && config.services.setup);
    assert.ok(!config.services.roles.ports, 'roles must not publish ports');
    assert.ok(config.services.roles.depends_on && config.services.roles.depends_on.mongodb);
    assert.ok(String(config.services.roles.command || '').includes('/opt/ensure-users.js') || JSON.stringify(config.services.roles.command).includes('ensure-users.js'));
    assert.ok(config.services.roles.environment.MONGO_MIGRATOR_PASSWORD === 'test-migrator-password');
    assert.ok(config.services.setup.depends_on && config.services.setup.depends_on.roles);
    assert.ok(String(config.services.setup.environment.MIGRATOR_MONGODB_URI).includes('gurach_migrator:test-migrator-password@mongodb'));
    assert.equal(config.services.client.ports.length, 1);
    assert.equal(config.services.client.ports[0].host_ip, '127.0.0.1');
    assert.equal(String(config.services.client.ports[0].published), '33123');
    assert.equal(config.services.client.ports[0].target, 3000);
    assert.equal(config.services.api.ports.length, 1);
    assert.equal(config.services.api.ports[0].host_ip, '127.0.0.1');
    assert.equal(String(config.services.api.ports[0].published), '55123');
    assert.equal(config.services.api.ports[0].target, 5000);
    for (const service of ['mongodb', 'setup']) assert.ok(!config.services[service].ports, `${service} must not publish ports`);
    assert.equal(config.services.mongodb.image, 'mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b');
    assert.equal(config.services.api.environment.FIELD_ENCRYPTION_KEYRING_BASE64, fieldKeyring);
    assert.equal(config.services.setup.environment.FIELD_ENCRYPTION_KEYRING_BASE64, fieldKeyring);
    assert.equal(config.services.client.environment.FIELD_ENCRYPTION_KEYRING_BASE64, undefined);
    if (extra.length) {
      assert.ok(config.services.api.build && config.services.client.build, 'build override missing');
      assert.equal(config.services.api.build.args.NODE_IMAGE, NODE_IMAGE);
      assert.equal(config.services.client.build.args.NODE_IMAGE, NODE_IMAGE);
      assert.equal(config.services.api.build.args.SOURCE_REVISION, 'source');
    }
  }
  return 'base and build overlays valid, both ports loopback-only, named volumes isolated';
});

await test('linux-release-clean-install', async () => {
  const sandbox = await sandboxFor('clean');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const result = runInstall(pkg, sandbox);
  assert.equal(result.status, 0, `installer failed: ${result.stderr}`);
  assert.match(result.stdout, /Gurach is ready at http:\/\/localhost:3000/);
  assert.match(result.stdout, /Initial account: gurach\. Password: GURACH_INITIAL_PASSWORD/);
  assert.equal((await stat(sandbox.state)).mode & 0o777, 0o700);
  const envFile = path.join(sandbox.state, 'install.env');
  const imagesFile = path.join(sandbox.state, 'images.env');
  const env = await readEnv(envFile);
  assert.equal((await stat(envFile)).mode & 0o777, 0o600);
  assert.equal((await stat(imagesFile)).mode & 0o777, 0o600);
  assert.equal((await stat(path.join(sandbox.state, 'install.lock'))).mode & 0o777, 0o600);
  assert.deepEqual(Object.keys(env).sort(), secretNames.map((key) => `GURACH_${key}`).sort());
  for (const key of hexSecretNames) {
    assert.match(env[`GURACH_${key}`], /^[0-9a-f]{64}$/, `GURACH_${key} is not 256-bit hex`);
  }
  assertKeyring(env.GURACH_FIELD_KEYRING_B64, 'clean-install keyring');
  assert.equal(await readFile(imagesFile, 'utf8'), await readFile(path.join(pkg, 'deploy', 'images.env'), 'utf8'));
  assertSecretSafety(`${result.stdout}\n${result.stderr}`, env, 'installer output');

  const runtime = path.join(sandbox.state, 'runtime');
  const files = await listFiles(runtime);
  assert.ok(files.includes(path.join('deploy', 'compose.yml')));
  assert.ok(files.includes(path.join('deploy', 'mongo-ready.js')));
  assert.ok(files.includes(path.join('deploy', 'setup.mjs')));
  assert.ok(files.includes(path.join('docker', 'mongo', 'entrypoint.sh')));
  assert.ok(files.includes(path.join('docker', 'mongo', '01-create-app-user.js')));
  for (const relative of files) {
    assert.equal((await stat(path.join(runtime, relative))).mode & 0o777, 0o644, `${relative} mode`);
  }
  const calls = await readCalls(sandbox);
  assert.ok(calls.some((line) => line.includes(' pull mongodb api client')), 'pull call missing');
  assert.ok(calls.some((line) => line.includes(' image inspect ')), 'digest inspection missing');
  assert.ok(calls.some((line) => line.includes(' up -d --wait --wait-timeout 180')), 'up call missing');
  return 'state 0700, secrets 0600, payload copied, release pull + digest verify + up, no secret output';
});

await test('linux-repeat-permissions-and-ports', async () => {
  const sandbox = await sandboxFor('repeat');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const first = runInstall(pkg, sandbox);
  assert.equal(first.status, 0, first.stderr);
  const envFile = path.join(sandbox.state, 'install.env');
  const imagesFile = path.join(sandbox.state, 'images.env');
  const beforeEnv = await readFile(envFile, 'utf8');
  const beforeImages = await readFile(imagesFile, 'utf8');

  await chmod(envFile, 0o644);
  await chmod(imagesFile, 0o644);
  await chmod(sandbox.state, 0o755);
  await writeFile(path.join(sandbox.state, 'data-marker'), 'keep-me', { mode: 0o600 });
  const second = runInstall(pkg, sandbox);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(await readFile(envFile, 'utf8'), beforeEnv, 'repeated install changed secrets');
  assert.equal(await readFile(imagesFile, 'utf8'), beforeImages, 'repeated install changed images');
  assert.equal((await stat(envFile)).mode & 0o777, 0o600);
  assert.equal((await stat(imagesFile)).mode & 0o777, 0o600);
  assert.equal((await stat(sandbox.state)).mode & 0o777, 0o700);
  assert.equal(await readFile(path.join(sandbox.state, 'data-marker'), 'utf8'), 'keep-me');

  await writeFile(envFile, beforeEnv + 'GURACH_WEB_PORT=3300\nGURACH_API_PORT=5500\n', { mode: 0o600 });
  const third = runInstall(pkg, sandbox);
  assert.equal(third.status, 0, third.stderr);
  assert.match(third.stdout, /Gurach is ready at http:\/\/localhost:3300/);
  const calls = await readCalls(sandbox);
  assert.equal(calls.filter((line) => line.includes(' up -d --wait')).length, 3);
  assert.equal(calls.filter((line) => line.includes(' pull mongodb api client')).length, 3);
  const env = await readEnv(envFile);
  assert.equal(env.GURACH_WEB_PORT, '3300');
  assert.equal(env.GURACH_API_PORT, '5500');
  assertSecretSafety(`${first.stdout}\n${first.stderr}\n${second.stdout}\n${second.stderr}\n${third.stdout}\n${third.stderr}`, env, 'repeat/port output');
  return 'secrets preserved, loose modes tightened, ports 3300/5500 persisted';
});

await test('linux-invalid-env-fails-without-write', async () => {
  const sandbox = await sandboxFor('invalid-env');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  assert.equal(runInstall(pkg, sandbox).status, 0);
  const envFile = path.join(sandbox.state, 'install.env');
  const good = await readFile(envFile, 'utf8');
  const secrets = await readEnv(envFile);

  const missing = good.split('\n').filter((line) => !line.startsWith('GURACH_CACHE_SECRET=')).join('\n');
  await writeFile(envFile, missing, { mode: 0o600 });
  const callsBefore = (await readCalls(sandbox)).length;
  const badMissing = runInstall(pkg, sandbox);
  assert.notEqual(badMissing.status, 0);
  assert.match(badMissing.stderr, /Missing GURACH_CACHE_SECRET in .*install\.env/);
  assert.equal(await readFile(envFile, 'utf8'), missing, 'missing-key failure rewrote install.env');
  assert.equal((await readCalls(sandbox)).length, callsBefore, 'missing-key failure continued to docker');
  assertSecretSafety(`${badMissing.stdout}\n${badMissing.stderr}`, secrets, 'missing-key output');

  for (const invalidPortValue of ['not-a-port', '999999999999999999999999999', '0']) {
    const invalidPort = good + `GURACH_WEB_PORT=${invalidPortValue}\n`;
    await writeFile(envFile, invalidPort, { mode: 0o600 });
    const badPort = runInstall(pkg, sandbox);
    assert.notEqual(badPort.status, 0, `port ${invalidPortValue} accepted`);
    assert.match(badPort.stderr, /Invalid GURACH_WEB_PORT in .*install\.env/);
    assert.equal(await readFile(envFile, 'utf8'), invalidPort);
    assert.equal((await readCalls(sandbox)).length, callsBefore, 'invalid-port failure continued to docker');
  }

  for (const badKeyringValue of ['', 'not-base64!', Buffer.from('{"active":"v1"}').toString('base64')]) {
    const invalidKeyring = good.split('\n').map((line) => line.startsWith('GURACH_FIELD_KEYRING_B64=')
      ? `GURACH_FIELD_KEYRING_B64=${badKeyringValue}` : line).join('\n');
    await writeFile(envFile, invalidKeyring, { mode: 0o600 });
    const badKeyring = runInstall(pkg, sandbox);
    assert.notEqual(badKeyring.status, 0, `keyring ${JSON.stringify(badKeyringValue)} accepted`);
    assert.match(badKeyring.stderr, /Invalid GURACH_FIELD_KEYRING_B64 in .*install\.env/);
    assert.equal(await readFile(envFile, 'utf8'), invalidKeyring, 'invalid keyring rewrote install.env');
    assert.equal((await readCalls(sandbox)).length, callsBefore, 'invalid-keyring failure continued to docker');
  }

  for (const badMigratorValue of ['', 'bad value!']) {
    const invalidMigrator = good.split('\n').map((line) => line.startsWith('GURACH_MONGO_MIGRATOR_PASSWORD=')
      ? `GURACH_MONGO_MIGRATOR_PASSWORD=${badMigratorValue}` : line).join('\n');
    await writeFile(envFile, invalidMigrator, { mode: 0o600 });
    const badMigrator = runInstall(pkg, sandbox);
    assert.notEqual(badMigrator.status, 0, `migrator ${JSON.stringify(badMigratorValue)} accepted`);
    assert.match(badMigrator.stderr, /Invalid GURACH_MONGO_MIGRATOR_PASSWORD in .*install\.env/);
    assert.equal(await readFile(envFile, 'utf8'), invalidMigrator, 'invalid migrator rewrote install.env');
    assert.equal((await readCalls(sandbox)).length, callsBefore, 'invalid-migrator failure continued to docker');
  }

  await writeFile(envFile, '', { mode: 0o644 });
  const regenerated = runInstall(pkg, sandbox);
  assert.equal(regenerated.status, 0, regenerated.stderr);
  const newEnv = await readEnv(envFile);
  assert.deepEqual(Object.keys(newEnv).sort(), secretNames.map((key) => `GURACH_${key}`).sort());
  assertKeyring(newEnv.GURACH_FIELD_KEYRING_B64, 'regenerated keyring');
  assert.equal((await stat(envFile)).mode & 0o777, 0o600);
  return 'missing secret, invalid ports and invalid keyring rejected before Docker; empty file regenerated safely';
});

await test('linux-legacy-install-keyring-migrator-migration', async () => {
  const sandbox = await sandboxFor('legacy-keyring');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const initial = runInstall(pkg, sandbox);
  assert.equal(initial.status, 0, initial.stderr);
  const envFile = path.join(sandbox.state, 'install.env');
  const full = await readFile(envFile, 'utf8');
  const legacyLines = full.split('\n').filter((line) =>
    !line.startsWith('GURACH_FIELD_KEYRING_B64=') && !line.startsWith('GURACH_MONGO_MIGRATOR_PASSWORD='));
  const legacy = legacyLines.join('\n').trimEnd();
  const legacySecrets = await readEnv(envFile);
  delete legacySecrets.GURACH_FIELD_KEYRING_B64;
  delete legacySecrets.GURACH_MONGO_MIGRATOR_PASSWORD;
  await writeFile(envFile, legacy, { mode: 0o644 });
  await writeFile(path.join(sandbox.state, 'data-marker'), 'existing-data', { mode: 0o600 });
  const callsBefore = (await readCalls(sandbox)).length;

  const migrated = runInstall(pkg, sandbox);
  assert.equal(migrated.status, 0, migrated.stderr);
  const after = await readEnv(envFile);
  for (const key of hexSecretNames.filter((key) => key !== 'MONGO_MIGRATOR_PASSWORD')) {
    assert.equal(after[`GURACH_${key}`], legacySecrets[`GURACH_${key}`], `legacy GURACH_${key} regenerated`);
  }
  assert.match(after.GURACH_MONGO_MIGRATOR_PASSWORD, /^[0-9a-f]{64}$/, 'legacy install did not receive a migrator secret');
  assertKeyring(after.GURACH_FIELD_KEYRING_B64, 'migrated keyring');
  assert.equal((await stat(envFile)).mode & 0o777, 0o600);
  assert.equal(await readFile(path.join(sandbox.state, 'data-marker'), 'utf8'), 'existing-data');
  assert.ok((await readCalls(sandbox)).length > callsBefore, 'legacy migration did not complete install');

  const migratedText = await readFile(envFile, 'utf8');
  const repeated = runInstall(pkg, sandbox);
  assert.equal(repeated.status, 0, repeated.stderr);
  assert.equal(await readFile(envFile, 'utf8'), migratedText, 'repeat regenerated migrated keyring or secrets');
  assert.equal(await readFile(path.join(sandbox.state, 'data-marker'), 'utf8'), 'existing-data');

  // Next legacy shape: keyring from the previous release already exists; only migrator is appended.
  const withoutMigrator = migratedText.split('\n').filter((line) => !line.startsWith('GURACH_MONGO_MIGRATOR_PASSWORD=')).join('\n').trimEnd();
  await writeFile(envFile, withoutMigrator, { mode: 0o600 });
  const keyringOnly = runInstall(pkg, sandbox);
  assert.equal(keyringOnly.status, 0, keyringOnly.stderr);
  const afterKeyringOnly = await readEnv(envFile);
  assert.equal(afterKeyringOnly.GURACH_FIELD_KEYRING_B64, after.GURACH_FIELD_KEYRING_B64, 'existing legacy keyring was replaced');
  for (const key of [...hexSecretNames.filter((key) => key !== 'MONGO_MIGRATOR_PASSWORD'), 'FIELD_KEYRING_B64']) {
    assert.equal(afterKeyringOnly[`GURACH_${key}`], after[`GURACH_${key}`], `existing GURACH_${key} changed`);
  }
  assert.match(afterKeyringOnly.GURACH_MONGO_MIGRATOR_PASSWORD, /^[0-9a-f]{64}$/);
  const keyringOnlyText = await readFile(envFile, 'utf8');
  assert.equal(runInstall(pkg, sandbox).status, 0);
  assert.equal(await readFile(envFile, 'utf8'), keyringOnlyText, 'migrator added twice on repeat');
  assertSecretSafety(`${initial.stdout}\n${initial.stderr}\n${migrated.stdout}\n${migrated.stderr}\n${repeated.stdout}\n${repeated.stderr}\n${keyringOnly.stdout}\n${keyringOnly.stderr}`, afterKeyringOnly, 'legacy migration output');
  return 'legacy install.env gains keyring and migrator once; existing keyring/migrator/secrets/data stay unchanged on repeat';
});

await test('linux-pull-failure-and-retry', async () => {
  const sandbox = await sandboxFor('pull-fail');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const first = runInstall(pkg, sandbox);
  assert.equal(first.status, 0, first.stderr);
  const envFile = path.join(sandbox.state, 'install.env');
  const imagesFile = path.join(sandbox.state, 'images.env');
  const envBefore = await readFile(envFile, 'utf8');
  const imagesBefore = await readFile(imagesFile, 'utf8');
  const callsBefore = await readCalls(sandbox);

  const imagesUpdate = releaseEnv(UPDATED_API_IMAGE, UPDATED_CLIENT_IMAGE);
  await writeFile(path.join(pkg, 'deploy', 'images.env'), imagesUpdate, { mode: 0o644 });
  await writeFile(path.join(pkg, 'deploy', 'release-manifest.json'), releaseManifest(UPDATED_API_IMAGE, UPDATED_CLIENT_IMAGE), { mode: 0o644 });
  const failed = runInstall(pkg, sandbox, { mode: 'fail_pull' });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Could not download Gurach images\. Check network access and free disk space/);
  assert.match(failed.stderr, /Existing data was not changed/);
  const env = await readEnv(envFile);
  assertSecretSafety(`${failed.stdout}\n${failed.stderr}`, env, 'pull failure output');
  assert.equal(await readFile(imagesFile, 'utf8'), imagesBefore, 'failed update replaced images.env');
  assert.ok(!(await exists(path.join(sandbox.state, 'images.env.pending'))), 'pending images.env left behind');
  assert.equal((await readCalls(sandbox)).filter((line) => line.includes(' up ')).length,
    callsBefore.filter((line) => line.includes(' up ')).length, 'up called after failed pull');

  const retry = runInstall(pkg, sandbox);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(await readFile(envFile, 'utf8'), envBefore, 'retry changed secrets');
  assert.equal(await readFile(imagesFile, 'utf8'), imagesUpdate, 'retry did not commit staged images');
  assert.ok(!(await exists(path.join(sandbox.state, 'images.env.pending'))));
  return 'failed pull keeps prior images/secrets and retry commits staged update';
});

await test('linux-source-build-and-build-failure', async () => {
  const sandbox = await sandboxFor('source');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: false });
  const failed = runInstall(pkg, sandbox, { mode: 'fail_build' });
  assert.notEqual(failed.status, 0);
  assert.match(failed.stderr, /Could not build Gurach images/);
  assert.match(failed.stderr, /Existing data was not changed/);
  assert.ok(!(await exists(path.join(sandbox.state, 'images.env'))), 'failed build committed images.env');
  assert.ok(!(await exists(path.join(sandbox.state, 'images.env.pending'))), 'pending images.env left after build failure');

  const success = runInstall(pkg, sandbox);
  assert.equal(success.status, 0, success.stderr);
  assert.equal(await readFile(path.join(sandbox.state, 'images.env'), 'utf8'), sourceEnvText());
  const calls = await readCalls(sandbox);
  assert.ok(calls.some((line) => line.includes(' build api client')));
  assert.ok(calls.some((line) => line.includes(' -f ') && line.includes('compose.build.yml')));
  assert.ok(!calls.some((line) => line.includes(' pull ')), 'source build unexpectedly pulled');
  return 'source build uses pinned base images and build override; failed build is replaceable';
});

await test('linux-release-digest-refusal', async () => {
  const sandbox = await sandboxFor('digest');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const imagesFile = path.join(sandbox.state, 'images.env');

  await writeFile(path.join(pkg, 'deploy', 'images.env'), releaseEnv('ghcr.io/example/gurach-api:latest'), { mode: 0o644 });
  await writeFile(path.join(pkg, 'deploy', 'release-manifest.json'), releaseManifest('ghcr.io/example/gurach-api:latest'), { mode: 0o644 });
  const tagOnly = runInstall(pkg, sandbox);
  assert.notEqual(tagOnly.status, 0, 'tag-only image reference accepted');
  assert.match(tagOnly.stderr, /Refusing unpinned image/);
  assert.ok(!(await exists(imagesFile)), 'tag-only reference committed images.env');
  assert.ok(!(await exists(path.join(sandbox.state, 'install.env'))), 'tag-only refusal created install.env');
  assert.ok(!(await exists(path.join(sandbox.state, 'install.env.pending'))), 'tag-only refusal left pending env');
  assert.ok(!(await readCalls(sandbox)).some((line) => line.includes(' pull ')), 'tag-only reference reached docker pull');

  await writeFile(path.join(pkg, 'deploy', 'images.env'), releaseEnv(), { mode: 0o644 });
  await writeFile(path.join(pkg, 'deploy', 'release-manifest.json'), releaseManifest(UPDATED_API_IMAGE), { mode: 0o644 });
  const mismatch = runInstall(pkg, sandbox);
  assert.notEqual(mismatch.status, 0, 'manifest digest mismatch accepted');
  assert.match(mismatch.stderr, /does not match release manifest/);
  assert.ok(!(await exists(imagesFile)), 'manifest mismatch committed images.env');
  assert.ok(!(await readCalls(sandbox)).some((line) => line.includes(' pull ')), 'manifest mismatch reached docker pull');

  await writeFile(path.join(pkg, 'deploy', 'images.env'), releaseEnv(), { mode: 0o644 });
  await writeFile(path.join(pkg, 'deploy', 'release-manifest.json'), releaseManifest(), { mode: 0o644 });
  const pulledMismatch = runInstall(pkg, sandbox, { mode: 'fail_digest' });
  assert.notEqual(pulledMismatch.status, 0, 'pulled digest mismatch accepted');
  assert.match(pulledMismatch.stderr, /pulled image digest does not match/);
  assert.ok(!(await exists(imagesFile)), 'digest mismatch committed images.env');
  const calls = await readCalls(sandbox);
  assert.ok(calls.some((line) => line.includes(' image inspect ')), 'pulled digest was not checked');
  assert.ok(!calls.some((line) => line.includes(' up ')), 'up ran after digest mismatch');
  return 'tag-only ref, manifest mismatch and pulled digest mismatch refuse before up/commit';
});

await test('linux-digest-refusal-keeps-legacy-install-env', async () => {
  const sandbox = await sandboxFor('digest-legacy');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const legacyEnv = [
    'GURACH_MONGO_KEY=legacy-key-value',
    'GURACH_MONGO_ROOT_PASSWORD=legacy-root-password',
    'GURACH_MONGO_APP_PASSWORD=legacy-app-password',
    'GURACH_CACHE_SECRET=legacy-cache-secret',
    'GURACH_INITIAL_PASSWORD=legacy-initial-password',
  ].join('\n') + '\n';
  const envFile = path.join(sandbox.state, 'install.env');
  await mkdir(sandbox.state, { recursive: true, mode: 0o700 });
  await writeFile(envFile, legacyEnv, { mode: 0o600 });
  await writeFile(path.join(pkg, 'deploy', 'images.env'), releaseEnv(), { mode: 0o644 });
  await writeFile(path.join(pkg, 'deploy', 'release-manifest.json'), releaseManifest(UPDATED_API_IMAGE), { mode: 0o644 });
  const refused = runInstall(pkg, sandbox, { mode: 'fail_digest' });
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /does not match release manifest/);
  assert.equal(await readFile(envFile, 'utf8'), legacyEnv, 'digest refusal migrated install.env before validation');
  assert.ok(!(await exists(path.join(sandbox.state, 'images.env'))), 'digest refusal committed images.env');
  assert.ok(!(await exists(path.join(sandbox.state, 'install.env.pending'))), 'digest refusal left pending env');
  assert.ok(!(await readCalls(sandbox)).some((line) => line.includes(' pull ')), 'digest refusal reached docker pull');
  assert.ok(!(await exists(path.join(sandbox.state, 'data-marker'))));
  return 'legacy install.env stays byte-identical and no pending/temp files remain on digest refusal';
});

await test('linux-up-failure-diagnostics-and-retry', async () => {
  const sandbox = await sandboxFor('up-fail');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const failed = runInstall(pkg, sandbox, { mode: 'fail_up' });
  assert.notEqual(failed.status, 0);
  const env = await readEnv(path.join(sandbox.state, 'install.env'));
  const logFile = path.join(sandbox.state, 'install-error.log');
  const log = await readFile(logFile, 'utf8');
  assert.equal((await stat(logFile)).mode & 0o777, 0o600);
  assert.match(log, /Gurach services did not become ready/);
  assert.match(log, /port is already allocated/);
  assert.match(log, /Installer schema bootstrap requires an empty database/);
  assert.match(failed.stderr, /Existing data was not deleted/);
  assertSecretSafety(`${failed.stdout}\n${failed.stderr}\n${log}`, env, 'up-failure diagnostics');
  assert.ok(await exists(path.join(sandbox.state, 'images.env')));

  const retry = runInstall(pkg, sandbox);
  assert.equal(retry.status, 0, retry.stderr);
  assert.equal(await readFile(path.join(sandbox.state, 'install.env'), 'utf8'), Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
  assert.match(retry.stdout, /Gurach is ready at http:\/\/localhost:3000/);
  return 'failure logs 0600, no secrets, retry succeeds with identical secrets';
});

await test('linux-lock-and-interrupted-run', async () => {
  const sandbox = await sandboxFor('lock');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const started = path.join(sandbox.dockerState, 'up.started');
  const child = spawn('sh', [path.join(pkg, 'install.sh')], {
    cwd: sandbox.base,
    env: installEnv(sandbox, { GURACH_FAKE_DOCKER_MODE: 'slow_up', GURACH_FAKE_DOCKER_SLEEP: '10' }),
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let childOutput = '';
  child.stdout.on('data', (chunk) => { childOutput += chunk; });
  child.stderr.on('data', (chunk) => { childOutput += chunk; });
  const deadline = Date.now() + 8_000;
  while (!(await exists(started)) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.ok(await exists(started), 'first installer never reached up');
  const concurrent = runInstall(pkg, sandbox);
  assert.notEqual(concurrent.status, 0);
  assert.match(concurrent.stderr, /already running/);
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    child.kill('SIGKILL');
  }
  await new Promise((resolve) => child.once('exit', resolve));
  const envAfterKill = await readEnv(path.join(sandbox.state, 'install.env'));
  assert.match(envAfterKill.GURACH_INITIAL_PASSWORD, /^[0-9a-f]{64}$/);
  const retry = runInstall(pkg, sandbox);
  assert.equal(retry.status, 0, `${retry.stderr}\n${childOutput}`);
  assert.equal((await readEnv(path.join(sandbox.state, 'install.env'))).GURACH_INITIAL_PASSWORD, envAfterKill.GURACH_INITIAL_PASSWORD);
  return 'concurrent run rejected; killed run leaves reusable secrets and releases lock';
});

await test('linux-default-state-path', async () => {
  const sandbox = await sandboxFor('default-path');
  const pkg = path.join(sandbox.base, 'package');
  await copyPackage(pkg, { release: true });
  const env = installEnv(sandbox, { GURACH_FAKE_DOCKER_MODE: 'ok' });
  delete env.GURACH_INSTALL_DIR;
  const result = run('sh', [path.join(pkg, 'install.sh')], { cwd: sandbox.base, env });
  assert.equal(result.status, 0, result.stderr);
  const expected = path.join(sandbox.home, '.local', 'share', 'gurach');
  assert.equal((await stat(expected)).mode & 0o777, 0o700);
  assert.equal((await stat(path.join(expected, 'install.env'))).mode & 0o777, 0o600);
  assert.match(result.stdout, new RegExp(expected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  return 'default ~/.local/share/gurach state created with private permissions';
});

await test('windows-powershell-parse', async () => {
  const candidates = ['pwsh', 'powershell'];
  let executable = null;
  for (const candidate of candidates) {
    const probe = spawnSync(candidate, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { cwd: root, encoding: 'utf8' });
    if (!probe.error && probe.status === 0) {
      executable = candidate;
      break;
    }
  }
  if (!executable) {
    return 'SKIP: pwsh/powershell not installed; install PowerShell 7 or run on Windows before release';
  }
  const file = path.join(root, 'install.ps1').replaceAll("'", "''");
  const command = `$errors = $null; $null = [System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$null, [ref]$errors); if ($errors) { $errors | ForEach-Object { Write-Output $_.Message }; exit 1 }`;
  const parsed = run(executable, ['-NoProfile', '-Command', command], { cwd: root });
  assert.equal(parsed.status, 0, `PowerShell parse failed: ${parsed.stdout}${parsed.stderr}`);
  return `parsed install.ps1 with ${executable}`;
});

await test('documented-manual-procedure', async () => {
  const doc = await readFile(path.join(root, 'docs', 'execution', 'installer-verification.md'), 'utf8');
  for (const required of [
    'node scripts/verify-installers.mjs',
    'Windows 11',
    'Ubuntu 24.04',
    'install.ps1',
    'install.sh',
    'install.env',
    'GURACH_WEB_PORT',
    'GURACH_FIELD_KEYRING_B64',
    'node scripts/dev-db.mjs',
  ]) {
    assert.ok(doc.includes(required), `procedure is missing ${required}`);
  }
  assert.ok(doc.includes('не выполнено') || doc.includes('Не выполнено'), 'procedure must state missing evidence');
  return 'procedure covers sandbox checks, Windows clean host, Ubuntu/systemd clean host and evidence template';
});

if (keep) {
  if (!json) console.log(`Keeping sandbox roots:\n${cleanupRoots.join('\n')}`);
} else {
  for (const rootPath of cleanupRoots) await rm(rootPath, { recursive: true, force: true });
}

const passed = results.filter((item) => item.status === 'pass').length;
const skipped = results.filter((item) => item.status === 'skip').length;
const failed = results.filter((item) => item.status === 'fail').length;
const summary = {
  status: failed ? 'fail' : 'pass',
  passed,
  skipped,
  failed,
  checks: results,
  skips: results.filter((item) => item.status === 'skip').map((item) => item.name),
};
if (json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  for (const item of results) {
    const label = item.status.toUpperCase();
    console.log(`${label.padEnd(4)} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
  }
  console.log(`\n${summary.status.toUpperCase()}: ${passed} passed, ${skipped} skipped, ${failed} failed (${results.length} checks)`);
}
process.exitCode = summary.status === 'fail' ? 1 : 0;
