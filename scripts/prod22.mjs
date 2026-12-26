#!/usr/bin/env node
// PROD-22 end-to-end execution harness.
//
// Local mode starts a fresh, isolated stack from this checkout:
//   Playwright/Chromium -> TLS ingress -> Next production -> Nest -> authenticated
//   MongoDB replica set, with separate public/static and private staging trees.
// It provisions synthetic users, a synthetic >100-track catalogue and real media,
// runs the browser/API scenario, rehearses dependency outages locally, writes a
// sanitized result file and removes everything it created.
//
// Existing stand mode reuses the PROD-04 stand interface (`state --name --json`
// and its envFile) and does not duplicate the stand implementation. It never
// runs destructive outage drills or changes stand keys.
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  chmod, copyFile, link, mkdir, mkdtemp, readFile, rm, stat, writeFile,
} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_DIR = path.join(ROOT, 'server');
const CLIENT_DIR = path.join(ROOT, 'client');
const PROD22_DB = path.join(ROOT, 'scripts', 'lib', 'prod22-db.mjs');
const MONGO_IMAGE = 'mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b';
const NEXT_DIST = '.next';
const TMP_PARENT = '/tmp/opencode';
const activeSecrets = new Set();

function parseArgs(argv) {
  const options = {
    report: 'docs/execution/prod22-ci-result.json',
    keep: false,
    prepare: false,
    attachStand: undefined,
    attachEnv: undefined,
    webOrigin: undefined,
    skipBuild: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--keep') options.keep = true;
    else if (arg === '--prepare') options.prepare = true;
    else if (arg === '--skip-build') options.skipBuild = true;
    else if (arg === '--report' || arg === '--attach-stand' || arg === '--web-origin' || arg === '--attach-env') {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      if (arg === '--report') options.report = value;
      else if (arg === '--attach-stand') options.attachStand = value;
      else if (arg === '--attach-env') options.attachEnv = value;
      else options.webOrigin = value;
    } else if (arg.startsWith('--report=')) options.report = arg.slice('--report='.length);
    else if (arg.startsWith('--attach-stand=')) options.attachStand = arg.slice('--attach-stand='.length);
    else if (arg.startsWith('--web-origin=')) options.webOrigin = arg.slice('--web-origin='.length);
    else if (arg.startsWith('--attach-env=')) options.attachEnv = arg.slice('--attach-env='.length);
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function redact(value) {
  let text = String(value ?? '')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '[REDACTED_MONGODB_URI]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, '$1 [REDACTED]')
    .replace(/\b(authorization|cookie|set-cookie|x-gurach-cache-secret|x-gurach-edge-secret|x-gurach-boundary|x-gurach-proxy-secret)\b(["']?\s*[:=]\s*["']?)([^\r\n"',;}]+)/gi, '$1$2[REDACTED]')
    .replace(/\b(password|passwd|secret|token|api_key|apikey|email)\b(["']?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;}\]\r\n]+)/gi, '$1$2[REDACTED]')
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
  for (const secret of activeSecrets) {
    if (typeof secret === 'string' && secret.length >= 8) text = text.split(secret).join('[REDACTED]');
  }
  return text;
}

function addSecret(value) {
  if (typeof value === 'string' && value.length >= 8) activeSecrets.add(value);
  return value;
}

function secret(bytes = 32) {
  return addSecret(randomBytes(bytes).toString('base64url'));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function log(message) {
  process.stdout.write(`[prod22] ${redact(message)}\n`);
}

function writeRunLogLine(file, message) {
  process.stderr.write(`${redact(message)}\n`);
  if (file) {
    try {
      // Logs are private and local; writing asynchronously is unnecessary here.
      requireFsAppend(file, `${new Date().toISOString()} ${redact(message)}\n`);
    } catch { /* Best effort diagnostic only. */ }
  }
}

let appendFileImpl;
function requireFsAppend(file, text) {
  if (!appendFileImpl) {
    const fs = createRequire(import.meta.url)('node:fs');
    appendFileImpl = fs.appendFileSync;
  }
  appendFileImpl(file, text);
}

async function allocatePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close((error) => {
        if (error) reject(error);
        else if (!address || typeof address === 'string') reject(new Error('Could not allocate loopback port'));
        else resolve(address.port);
      });
    });
  });
}

async function allocatePorts(count) {
  const ports = new Set();
  while (ports.size < count) ports.add(await allocatePort());
  return [...ports];
}

function runCommand(command, args, { cwd = ROOT, env, input, allowFailure = false, timeout = 600_000, logFile } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: env ?? process.env,
    input,
    encoding: Buffer.isBuffer(input) ? undefined : 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
    timeout,
  });
  if (logFile) {
    try {
      requireFsAppend(logFile, `$ ${command} ${args.filter((arg) => !arg.includes('password')).map(redact).join(' ')}\n${redact(result.stdout?.toString?.() ?? '')}\n${redact(result.stderr?.toString?.() ?? '')}\n`);
    } catch { /* ignore diagnostic log failure */ }
  }
  if (result.error) throw new Error(`${command} could not run: ${result.error.code ?? result.error.message}`);
  if (!allowFailure && result.status !== 0) {
    const tail = `${result.stdout?.toString?.() ?? ''}\n${result.stderr?.toString?.() ?? ''}`.trim().slice(-1600);
    throw new Error(`${command} ${args[0] ?? ''} exited ${result.status}: ${redact(tail)}`);
  }
  return result;
}

function runDocker(args, options = {}) {
  return runCommand('docker', args, options);
}

function parseEnvText(text) {
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    let value = trimmed.slice(eq + 1);
    if (value.startsWith('"')) {
      try { value = JSON.parse(value); } catch { /* keep raw */ }
    }
    values[trimmed.slice(0, eq)] = value;
  }
  return values;
}

function formatEnv(values) {
  return `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`;
}

function httpRequest(url, { method = 'GET', headers = {}, body, timeoutMs = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const lib = target.protocol === 'https:' ? requireHttps() : requireHttp();
    const request = lib.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port,
      method,
      path: `${target.pathname}${target.search}`,
      headers: { ...headers, ...(body !== undefined ? { 'content-length': Buffer.byteLength(body) } : {}) },
      rejectUnauthorized: false,
      ...(target.hostname.endsWith('.test') ? {
        lookup: (hostname, options, callback) => {
          if (typeof options === 'function') callback = options;
          if (typeof options === 'object' && options?.all) callback(null, [{ address: '127.0.0.1', family: 4 }]);
          else callback(null, '127.0.0.1', 4);
        },
      } : {}),
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks),
        text: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('request timeout')));
    request.on('error', reject);
    if (body !== undefined) request.write(body);
    request.end();
  });
}

let httpsImpl;
let httpImpl;
function requireHttps() {
  if (!httpsImpl) httpsImpl = createRequire(import.meta.url)('node:https');
  return httpsImpl;
}
function requireHttp() {
  if (!httpImpl) httpImpl = createRequire(import.meta.url)('node:http');
  return httpImpl;
}

async function waitFor(description, check, { timeout = 60_000, interval = 500 } = {}) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${description}${lastError ? `: ${redact(lastError.message)}` : ''}`);
}

async function generateFixtures(fixturesDir) {
  await mkdir(fixturesDir, { recursive: true, mode: 0o700 });
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  const audio = (file, frequency, seconds) => runCommand(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `sine=frequency=${frequency}:duration=${seconds}`,
    '-c:a', 'libmp3lame', '-b:a', '128k', path.join(fixturesDir, file),
  ], { timeout: 60_000 });
  audio('seed.mp3', 330, 12);
  audio('upload-a.mp3', 550, 60);
  audio('upload-b.mp3', 770, 8);
  audio('upload-c.mp3', 990, 8);
  const cover = (file, color) => runCommand(ffmpeg, [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `color=c=${color}:s=96x96`,
    '-frames:v', '1', '-update', '1', path.join(fixturesDir, file),
  ], { timeout: 30_000 });
  cover('cover.png', '0x336699');
  cover('cover-b.png', '0x996633');
  // A small text payload with an audio extension is used for failed-job cleanup.
  await writeFile(path.join(fixturesDir, 'invalid.mp3'), 'synthetic invalid audio payload\n', { mode: 0o600 });
}

function makeSecrets() {
  const token = secret(6).slice(0, 12);
  const mongoRootPassword = secret(32);
  const mongoAppPassword = secret(32);
  const cacheSecret = secret(32);
  const bffSecret = secret(32);
  const edgeSecret = secret(32);
  const keyringRaw = JSON.stringify({ active: 'v1', keys: { v1: randomBytes(32).toString('hex') } });
  const keyring = addSecret(Buffer.from(keyringRaw, 'utf8').toString('base64'));
  return {
    token,
    mongoRootPassword,
    mongoAppPassword,
    cacheSecret,
    bffSecret,
    edgeSecret,
    keyring,
    adminPassword: secret(32),
    user1Password: secret(32),
    user2Password: secret(32),
  };
}

function makeAccounts(token, secrets) {
  const short = token.slice(0, 8);
  return {
    user1: { username: `prod22_a_${short}`, displayName: 'Prod22 Listener A', password: secrets.user1Password, role: 'user' },
    user2: { username: `prod22_b_${short}`, displayName: 'Prod22 Listener B', password: secrets.user2Password, role: 'user' },
    admin: { username: `prod22_mod_${short}`, displayName: 'Prod22 Moderator', password: secrets.adminPassword, role: 'admin' },
  };
}

async function startMongo(tempRoot, secrets, databaseName, logFile, mongoPort) {
  const containerName = `gurach-prod22-mongo-${secrets.token.slice(0, 10)}`;
  const envFile = path.join(tempRoot, 'mongo.env');
  const keyFile = path.join(tempRoot, 'mongo-keyfile');
  const rootUser = 'prod22_root';
  const appUser = 'prod22_app';
  const env = {
    MONGO_INITDB_ROOT_USERNAME: rootUser,
    MONGO_INITDB_ROOT_PASSWORD: secrets.mongoRootPassword,
    MONGO_INITDB_DATABASE: databaseName,
    MONGO_APP_USERNAME: appUser,
    MONGO_APP_PASSWORD: secrets.mongoAppPassword,
    MONGO_APP_DATABASE: databaseName,
  };
  await writeFile(envFile, formatEnv(env), { flag: 'wx', mode: 0o600 });
  await writeFile(keyFile, `${randomBytes(768).toString('base64').replace(/=+$/, '')}\n`, { flag: 'wx', mode: 0o600 });
  await chmod(envFile, 0o600);
  await chmod(keyFile, 0o600);
  const inspectImage = runDocker(['image', 'inspect', MONGO_IMAGE], { allowFailure: true, logFile });
  if (inspectImage.status !== 0) throw new Error(`Pinned MongoDB image is not available locally: ${MONGO_IMAGE}`);
  runDocker([
    'run', '-d', '--name', containerName,
    '--label', `gurach.prod22.run=${secrets.token}`,
    '--env-file', envFile,
    '--volume', `${keyFile}:/run/mongo-keyfile:ro`,
    '--volume', `${path.join(ROOT, 'docker/mongo/entrypoint.sh')}:/opt/mongo-entrypoint.sh:ro`,
    '--volume', `${path.join(ROOT, 'docker/mongo/01-create-app-user.js')}:/docker-entrypoint-initdb.d/10-create-app-user.js:ro`,
    '--entrypoint', '/bin/bash',
    '--cpus', '1', '--memory', '512m', '--pids-limit', '512',
    '--security-opt', 'no-new-privileges:true',
    '-p', `127.0.0.1:${mongoPort}:27017`,
    MONGO_IMAGE,
    '/opt/mongo-entrypoint.sh', 'mongod', '--bind_ip_all', '--replSet', 'rs0',
  ], { logFile });
  const binding = runDocker(['port', containerName, '27017/tcp'], { logFile }).stdout.trim();
  const match = /^127\.0\.0\.1:(\d+)$/m.exec(binding);
  if (!match || match[1] !== String(mongoPort)) throw new Error('Disposable MongoDB did not bind to the allocated loopback port');
  const port = match[1];
  const probe = (script) => {
    const auth = `
      const admin = db.getSiblingDB('admin');
      const authResult = admin.auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
      if (authResult !== 1 && authResult?.ok !== 1) quit(21);
    `;
    return runDocker(['exec', containerName, 'mongosh', '--quiet', '--host', '127.0.0.1', '--port', '27017', '--eval', `${auth}${script}`], { allowFailure: true, logFile });
  };
  await waitFor('MongoDB authenticated replica-set primary', async () => {
    const health = runDocker(['inspect', '--format', '{{.State.Running}}', containerName], { allowFailure: true, logFile });
    if (health.status !== 0 || health.stdout.trim() !== 'true') return false;
    const init = runDocker(['exec', containerName, 'bash', '-c', 'test "$(cat /proc/1/comm)" = mongod'], { allowFailure: true, logFile });
    if (init.status !== 0) return false;
    const result = probe(`
      const hello = db.adminCommand({ hello: 1 });
      if (hello.setName === 'rs0' && hello.isWritablePrimary === true) quit(0);
      try {
        const status = rs.status();
        if (status.set !== 'rs0') quit(22);
      } catch (error) {
        if (error.code !== 94) quit(23);
        const started = rs.initiate({ _id: 'rs0', members: [{ _id: 0, host: 'localhost:27017' }] });
        if (started.ok !== 1) quit(24);
      }
      quit(1);
    `);
    return result.status === 0;
  }, { timeout: 90_000, interval: 1000 });
  const appUri = new URL(`mongodb://${encodeURIComponent(appUser)}:${encodeURIComponent(secrets.mongoAppPassword)}@127.0.0.1:${port}/${databaseName}`);
  appUri.searchParams.set('authSource', databaseName);
  appUri.searchParams.set('replicaSet', 'rs0');
  appUri.searchParams.set('directConnection', 'true');
  appUri.searchParams.set('serverSelectionTimeoutMS', '3000');
  appUri.searchParams.set('connectTimeoutMS', '3000');
  const rootUri = new URL(`mongodb://${encodeURIComponent(rootUser)}:${encodeURIComponent(secrets.mongoRootPassword)}@127.0.0.1:${port}/${databaseName}`);
  rootUri.searchParams.set('authSource', 'admin');
  rootUri.searchParams.set('replicaSet', 'rs0');
  rootUri.searchParams.set('directConnection', 'true');
  return { containerName, port, appUser, appUri: appUri.toString(), rootUri: rootUri.toString() };
}

async function registeredMigrationIds(mongo, logFile) {
  const registry = pathToFileURL(path.join(SERVER_DIR, '.tools', 'src', 'scripts', 'migrations', 'registry.js')).href;
  const result = runCommand(process.execPath, [
    '--input-type=module', '-e',
    `const { migrationDefinitions } = await import(${JSON.stringify(registry)}); process.stdout.write(JSON.stringify(migrationDefinitions.map((entry) => entry.id)));`,
  ], {
    cwd: SERVER_DIR,
    env: { ...process.env, NODE_ENV: 'test', MONGODB_URI: mongo.appUri },
    logFile,
    timeout: 30_000,
  });
  const ids = JSON.parse(result.stdout);
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(id))) {
    throw new Error('Registered migration registry returned an invalid list');
  }
  return ids;
}

async function applyMigrations(mongo, databaseName, logFile) {
  const privateDir = path.join(SERVER_DIR, '.local', 'migration-private');
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  await chmod(privateDir, 0o700);
  const env = { ...process.env, NODE_ENV: 'test', MONGODB_URI: mongo.appUri };
  const migrations = await registeredMigrationIds(mongo, logFile);
  for (const migration of migrations) {
    const args = [
      '.tools/src/scripts/migrate.js', 'db:migrate:apply',
      '--migration', migration, '--database', databaseName, '--apply',
    ];
    if (migration === '002-comment-parents') {
      const report = `.local/migration-private/prod22-${sortToken(mongo)}-002.json`;
      await rm(path.join(SERVER_DIR, report), { force: true });
      args.push('--report', report);
    }
    runCommand(process.execPath, args, { cwd: SERVER_DIR, env, logFile, timeout: 120_000 });
  }
  return migrations;
}

function sortToken(mongo) {
  return createHash('sha256').update(mongo.appUri).digest('hex').slice(0, 10);
}

function provisionAccount(mongo, databaseName, account, logFile) {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let result;
    try {
      result = runCommand(process.execPath, [
        'dist/scripts/auth-provision.js', account.username, account.displayName, account.role, databaseName,
      ], {
        cwd: SERVER_DIR,
        env: { ...process.env, NODE_ENV: 'test', MONGODB_URI: mongo.appUri },
        input: account.password,
        logFile,
        timeout: 60_000,
      });
    } catch (error) {
      if (attempt === 0) continue;
      throw error;
    }
    if (result.stdout.includes('Account provisioned')) return;
  }
  throw new Error(`Provisioning did not confirm account ${account.username}`);
}

function seedDocuments(token) {
  const suffix = token.slice(0, 8);
  const documents = [];
  const media = [];
  for (let index = 1; index <= 121; index += 1) {
    const hex = index.toString(16).padStart(12, '0');
    const audioName = `00000000-0000-4000-8000-${hex}.mp3`;
    const pictureName = `00000000-0000-4000-8000-${hex}.png`;
    const name = `Synthetic ${suffix} Track ${index}`;
    const artist = `Synthetic Artist ${index}`;
    media.push({ audioName, pictureName });
    documents.push({
      _id: { $oid: (index + 1000).toString(16).padStart(24, '0') },
      lifecycle: 'active',
      name,
      artist,
      nameKey: name.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase(),
      artistKey: artist.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase(),
      audio: audioName,
      picture: pictureName,
      duration: 12,
      listens: 0,
      publishedAt: { $date: new Date(Date.now() - (121 - index) * 1000).toISOString() },
      commentWriteRevision: 0,
      album: 'Synthetic Album',
      genres: ['Synthetic'],
    });
  }
  return { documents, media };
}

async function seedLocalMedia(staticDir, fixturesDir, media) {
  for (const dir of ['audio', 'picture']) await mkdir(path.join(staticDir, dir), { recursive: true, mode: 0o750 });
  for (const { audioName, pictureName } of media) {
    const audioTarget = path.join(staticDir, 'audio', audioName);
    const pictureTarget = path.join(staticDir, 'picture', pictureName);
    try { await link(path.join(fixturesDir, 'seed.mp3'), audioTarget); }
    catch (error) { if (error.code !== 'EEXIST') await copyFile(path.join(fixturesDir, 'seed.mp3'), audioTarget); }
    try { await link(path.join(fixturesDir, 'cover.png'), pictureTarget); }
    catch (error) { if (error.code !== 'EEXIST') await copyFile(path.join(fixturesDir, 'cover.png'), pictureTarget); }
  }
}

async function seedLocalDatabase(mongo, databaseName) {
  const require = createRequire(path.join(SERVER_DIR, 'package.json'));
  const { MongoClient, ObjectId } = require('mongodb');
  const client = new MongoClient(mongo.appUri, { serverSelectionTimeoutMS: 10_000 });
  try {
    await client.connect();
    const db = client.db(databaseName);
    const docs = seedDocuments(sortToken(mongo)).documents.map((doc) => ({
      ...doc,
      _id: new ObjectId(doc._id.$oid),
      publishedAt: new Date(doc.publishedAt.$date),
    }));
    const existing = await db.collection('tracks').countDocuments({ lifecycle: 'active' });
    if (existing === 0) await db.collection('tracks').insertMany(docs, { ordered: true });
    return docs.length;
  } finally {
    await client.close();
  }
}

async function dbCountLocal(mongo, databaseName, collection, filter = {}) {
  const require = createRequire(path.join(SERVER_DIR, 'package.json'));
  const { MongoClient } = require('mongodb');
  const client = new MongoClient(mongo.appUri, { serverSelectionTimeoutMS: 5000 });
  try {
    await client.connect();
    return await client.db(databaseName).collection(collection).countDocuments(filter);
  } finally {
    await client.close();
  }
}

function startLongProcess(name, command, args, env, logFile, cwd = ROOT) {
  const logFd = createRequire(import.meta.url)('node:fs').openSync(logFile, 'a');
  const child = spawn(command, args, {
    cwd,
    env,
    stdio: ['ignore', logFd, logFd],
  });
  child.once('exit', () => {
    try { createRequire(import.meta.url)('node:fs').closeSync(logFd); } catch { /* ignore */ }
  });
  return child;
}

async function stopProcess(child, name, logFile) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  const exited = new Promise((resolve) => child.once('exit', () => resolve(true)));
  child.kill('SIGTERM');
  const stopped = await Promise.race([exited, sleep(12_000).then(() => false)]);
  if (!stopped) {
    child.kill('SIGKILL');
    await Promise.race([exited, sleep(3000)]);
  }
  writeRunLogLine(logFile, `[prod22] stopped ${name}`);
  return true;
}

async function waitHttp(description, url, { expectedStatuses = [200], timeout = 60_000, headers, } = {}) {
  return waitFor(description, async () => {
    try {
      const response = await httpRequest(url, { timeoutMs: 5000, headers });
      return expectedStatuses.includes(response.status) ? response : false;
    } catch {
      return false;
    }
  }, { timeout, interval: 700 });
}

function smokeEnvForProcess(keys, extraEnv) {
  return {
    ...process.env,
    NEXT_TELEMETRY_DISABLED: '1',
    CI: '1',
    ...extraEnv,
  };
}

async function runPlaywrightSuite({ baseURL, ignoreHttpsErrors, stateDir, fixturesDir, dbEnv, staticDir, stagingDir, fileContainer, accounts, runToken, logsDir, logFile, dnsMapHost }) {
  const statePath = path.join(stateDir, 'playwright.json');
  const outputDir = path.join(stateDir, 'test-results');
  const env = {
    ...process.env,
    CI: '1',
    NEXT_TELEMETRY_DISABLED: '1',
    PROD22_BASE_URL: baseURL,
    PROD22_IGNORE_HTTPS_ERRORS: ignoreHttpsErrors ? '1' : '0',
    PROD22_STATE_DIR: stateDir,
    PROD22_FIXTURES_DIR: fixturesDir,
    PROD22_DB_HELPER: PROD22_DB,
    PROD22_STATIC_DIR: staticDir,
    PROD22_STAGING_DIR: stagingDir,
    PROD22_USER1_USERNAME: accounts.user1.username,
    PROD22_USER1_PASSWORD: accounts.user1.password,
    PROD22_USER2_USERNAME: accounts.user2.username,
    PROD22_USER2_PASSWORD: accounts.user2.password,
    PROD22_ADMIN_USERNAME: accounts.admin.username,
    PROD22_ADMIN_PASSWORD: accounts.admin.password,
    PROD22_RUN_TOKEN: runToken,
    PROD22_PLAYWRIGHT_JSON: statePath,
    PROD22_PLAYWRIGHT_OUTPUT: outputDir,
    ...dbEnv,
  };
  if (fileContainer) env.PROD22_FILE_CONTAINER = fileContainer;
  if (dnsMapHost) {
    const patchFile = path.join(stateDir, 'dns-map.cjs');
    const safeHost = JSON.stringify(dnsMapHost);
    await writeFile(patchFile, `const dns = require('node:dns');\nconst mappedHost = ${safeHost};\nconst originalLookup = dns.lookup.bind(dns);\ndns.lookup = function patchedLookup(hostname, options, callback) {\n  if (typeof options === 'function') { callback = options; options = {}; }\n  if (hostname === mappedHost) return originalLookup('127.0.0.1', options, callback);\n  return originalLookup(hostname, options, callback);\n};\nconst originalPromiseLookup = dns.promises.lookup.bind(dns.promises);\ndns.promises.lookup = function patchedPromiseLookup(hostname, options) {\n  return originalPromiseLookup(hostname === mappedHost ? '127.0.0.1' : hostname, options);\n};\n`, { mode: 0o600 });
    env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --require ${patchFile}`.trim();
    env.PROD22_HOST_RESOLVER_RULE = `MAP ${dnsMapHost} 127.0.0.1`;
  }
  const playwrightBin = path.join(CLIENT_DIR, 'node_modules', '.bin', 'playwright');
  const logFd = createRequire(import.meta.url)('node:fs').openSync(logFile, 'a');
  const code = await new Promise((resolve) => {
    const child = spawn(playwrightBin, ['test', '--config', 'playwright.prod22.config.ts'], {
      cwd: CLIENT_DIR,
      env,
      stdio: ['ignore', logFd, logFd],
    });
    child.once('error', (error) => {
      writeRunLogLine(logFile, `Playwright spawn error: ${error.message}`);
      resolve(1);
    });
    child.once('exit', (exitCode) => resolve(exitCode ?? 1));
  });
  try { createRequire(import.meta.url)('node:fs').closeSync(logFd); } catch { /* ignore */ }
  let raw = null;
  try { raw = JSON.parse(await readFile(statePath, 'utf8')); } catch { /* failed before report */ }
  return { exitCode: code, raw };
}

function collectSpecs(suites, output = []) {
  for (const suite of suites ?? []) {
    for (const spec of suite.specs ?? []) {
      for (const test of spec.tests ?? []) {
        const result = test.results?.at(-1);
        let status = 'skipped';
        if (test.status === 'expected') status = 'passed';
        else if (test.status === 'unexpected' || test.status === 'flaky') status = test.status === 'flaky' ? 'passed' : 'failed';
        else if (result?.status === 'passed') status = 'passed';
        else if (result?.status === 'failed' || result?.status === 'timedOut') status = 'failed';
        output.push({
          title: spec.title,
          file: spec.file ?? suite.file ?? '',
          status,
          durationMs: result?.duration ?? 0,
          ...(result?.errors?.length && status !== 'passed'
            ? { error: redact(result.errors[0]?.message ?? 'Playwright test failed').slice(0, 600) }
            : {}),
        });
      }
    }
    collectSpecs(suite.suites, output);
  }
  return output;
}

const REQUIREMENT_TAGS = {
  'PROD22-AUTH': 'login and revocation',
  'PROD22-MEDIA': 'catalogue, playback, Range and media access',
  'PROD22-UPLOAD': 'background upload resume, duplicate and retry',
  'PROD22-COMMENTS': 'comments',
  'PROD22-NOTIFICATIONS': 'notifications',
  'PROD22-FAVORITES': 'favorites',
  'PROD22-CASE': 'personal music-finding case',
  'PROD22-QUEUE': 'duplicate queue entries and two tabs',
  'PROD22-PLAYLIST': 'playlist link and revocation',
  'PROD22-FRIENDS': 'friendship',
  'PROD22-BLOCK': 'blocking and unblocking',
  'PROD22-REPORT': 'report/moderation queue',
  'PROD22-UNPUBLISH': 'unpublish cleanup',
  'PROD22-ERRORS': '4xx/5xx, cleanup and retry',
};

function buildReport({
  startedAt, mode, sourceBase, target, playwright, drills = [], cleanup, requirements = null, notes = [],
}) {
  const tests = collectSpecs(playwright?.raw?.suites ?? []);
  const rawStats = playwright?.raw?.stats;
  const stats = {
    total: tests.length,
    passed: tests.filter((test) => test.status === 'passed').length,
    failed: tests.filter((test) => test.status === 'failed').length,
    skipped: tests.filter((test) => test.status === 'skipped').length,
    durationMs: rawStats?.duration ?? 0,
    exitCode: playwright?.exitCode ?? null,
  };
  const coverage = {};
  for (const [tag, description] of Object.entries(REQUIREMENT_TAGS)) {
    const matching = tests.filter((test) => test.title.includes(`[${tag}]`));
    coverage[tag] = {
      description,
      tests: matching.map((test) => test.title),
      status: matching.length === 0 ? 'missing' : matching.every((test) => test.status === 'passed') ? 'passed' : 'failed',
    };
  }
  const failedDrills = drills.filter((drill) => drill.status === 'failed');
  const allPassed = stats.failed === 0 && !playwright?.exitCode && failedDrills.length === 0
    && Object.values(coverage).every((entry) => entry.status === 'passed');
  const result = {
    version: 1,
    task: 'PROD-22',
    title: 'End-to-end browser -> HTTPS -> Next production -> Nest -> authenticated MongoDB replica set -> media',
    status: allPassed ? 'passed' : 'failed',
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - Date.parse(startedAt),
    sourceBase,
    mode,
    target: JSON.parse(redact(JSON.stringify(target))),
    syntheticDataOnly: true,
    externalServices: {
      mail: 'not used: accounts provisioned by operator CLI; recovery delivery disabled',
      catalogs: 'not called: metadata autofill unchecked in upload browser flow; synthetic catalogue seeded',
      externalNetwork: 'none required',
    },
    environment: {
      node: process.version,
      platform: process.platform,
      components: ['Playwright Chromium', 'TLS ingress', 'Next production', 'Nest production', 'MongoDB authenticated replica set rs0', 'isolated static and staging media', 'FFmpeg/ffprobe/Chromaprint'],
    },
    requirements: requirements ?? coverage,
    coverage,
    playwright: { ...stats, tests },
    infrastructureDrills: drills,
    cleanup,
    notes,
    secretPolicy: 'No credentials, cookies, tokens, Mongo URIs, media bytes or real user data are stored in this report.',
  };
  return result;
}

async function gitBase() {
  const result = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

async function writeReport(reportPath, report) {
  const absolute = path.resolve(ROOT, reportPath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, `${JSON.stringify(JSON.parse(redact(JSON.stringify(report))), null, 2)}\n`, 'utf8');
  return absolute;
}

async function resolveAttach(options, logsDir, notes = []) {
  let state;
  let envValues = {};
  let standName = options.attachStand;
  let project;
  if (options.attachStand) {
    const standScript = path.join(ROOT, 'scripts', 'stand.mjs');
    if (!existsSync(standScript)) {
      throw new Error('scripts/stand.mjs is not present in this checkout; merge PROD-04 or use --attach-env');
    }
    const result = runCommand(process.execPath, [standScript, 'state', '--name', options.attachStand, '--json'], { cwd: ROOT, timeout: 30_000, logFile: path.join(logsDir, 'attach.log') });
    state = JSON.parse(result.stdout);
    const envFile = path.resolve(ROOT, state.envFile);
    const info = await stat(envFile);
    if ((info.mode & 0o077) !== 0) throw new Error('Stand env file is not private (must be 0600)');
    envValues = parseEnvText(await readFile(envFile, 'utf8'));
    for (const [key, value] of Object.entries(envValues)) {
      if (/(PASSWORD|SECRET|MONGO_KEY|KEYRING)/.test(key) && typeof value === 'string' && value.length >= 8) addSecret(value);
    }
    project = state.project;
  } else {
    const envFile = path.resolve(ROOT, options.attachEnv);
    const info = await stat(envFile);
    if ((info.mode & 0o077) !== 0) throw new Error('Attach env file is not private (must be 0600)');
    envValues = parseEnvText(await readFile(envFile, 'utf8'));
    for (const [key, value] of Object.entries(envValues)) {
      if (/(PASSWORD|SECRET|MONGO_KEY|KEYRING)/.test(key) && typeof value === 'string' && value.length >= 8) addSecret(value);
    }
  }
  const pick = (name) => envValues[name] ?? envValues[`PROD22_${name}`];
  const webOrigin = options.webOrigin
    ?? envValues.PROD22_WEB_ORIGIN
    ?? state?.urls?.httpsOrigin
    ?? state?.urls?.webOrigin
    ?? state?.webOrigin;
  if (!webOrigin) throw new Error('Attach target has no web origin');
  const parsedWeb = new URL(webOrigin);
  if (parsedWeb.protocol !== 'https:') {
    throw new Error('PROD-22 attach target must be the HTTPS ingress origin (PROD-05); pass --web-origin https://... if the stand state still exposes plain HTTP');
  }
  const apiOrigin = envValues.PROD22_API_ORIGIN ?? state?.urls?.apiPublic ?? state?.apiPublic;
  let apiContainer = envValues.PROD22_API_CONTAINER;
  if (!apiContainer && project) {
    const ids = runDocker(['ps', '-q', '--filter', `label=com.docker.compose.project=${project}`, '--filter', 'label=com.docker.compose.service=api'], { allowFailure: true }).stdout.trim().split(/\s+/).filter(Boolean);
    if (ids.length !== 1) throw new Error(`Could not identify one API container for stand project ${project}`);
    apiContainer = ids[0];
  }
  if (!apiContainer) throw new Error('Attach target requires PROD22_API_CONTAINER for verification/provisioning');
  const runToken = secret(6).slice(0, 12);
  const keyringNamePresent = ['GURACH_FIELD_KEYRING_B64', 'FIELD_ENCRYPTION_KEYRING_BASE64', 'FIELD_ENCRYPTION_KEYRING_FILE', 'PROD22_KEYRING_PRESENT']
    .some((name) => envValues[name]);
  if (!keyringNamePresent) {
    notes.push('Stand env file does not show a field-encryption keyring variable; the running API must already be adapted to PROD-07 keyring configuration.');
  }
  let accounts;
  if (options.prepare) {
    const short = runToken.slice(0, 8);
    accounts = {
      user1: { username: `prod22_a_${short}`, displayName: 'Prod22 Listener A', password: secret(32), role: 'user' },
      user2: { username: `prod22_b_${short}`, displayName: 'Prod22 Listener B', password: secret(32), role: 'user' },
      admin: { username: `prod22_mod_${short}`, displayName: 'Prod22 Moderator', password: secret(32), role: 'admin' },
    };
    const logFile = path.join(logsDir, 'attach-prepare.log');
    for (const role of ['user1', 'user2', 'admin']) {
      const account = accounts[role];
      runDocker([
        'exec', '-i', apiContainer, 'node', 'dist/scripts/auth-provision.js',
        account.username, account.displayName, account.role, envValues.PROD22_DATABASE ?? 'gurach',
      ], { input: account.password, logFile });
    }
    // Seed the synthetic catalogue and media only into the already isolated stand.
    const fixtureDir = path.join(logsDir, 'fixtures-attach');
    await generateFixtures(fixtureDir);
    const seeded = seedDocuments(runToken);
    const baseAudio = `/data/static/audio/.prod22-seed-${runToken}.mp3`;
    const basePicture = `/data/static/picture/.prod22-seed-${runToken}.png`;
    runDocker(['exec', '-i', apiContainer, 'sh', '-c', 'umask 077; mkdir -p /data/static/audio /data/static/picture; cat > "$1"', 'sh', baseAudio], { input: await readFile(path.join(fixtureDir, 'seed.mp3')), logFile });
    runDocker(['exec', '-i', apiContainer, 'sh', '-c', 'umask 077; cat > "$1"', 'sh', basePicture], { input: await readFile(path.join(fixtureDir, 'cover.png')), logFile });
    for (const { audioName, pictureName } of seeded.media) {
      runDocker(['exec', apiContainer, 'sh', '-c', 'umask 077; ln "$1" "/data/static/audio/$2"; ln "$3" "/data/static/picture/$4"', 'sh', baseAudio, audioName, basePicture, pictureName], { logFile });
    }
    runDocker(['exec', apiContainer, 'sh', '-c', 'rm -f "$1" "$2"', 'sh', baseAudio, basePicture], { logFile });
    runCommand(process.execPath, [PROD22_DB], {
      env: {
        ...process.env,
        PROD22_DB_TRANSPORT: 'docker',
        PROD22_DB_CONTAINER: apiContainer,
        PROD22_DATABASE: envValues.PROD22_DATABASE ?? 'gurach',
        PROD22_IGNORE_HTTPS_ERRORS: '0',
      },
      input: JSON.stringify({ op: 'insertMany', collection: 'tracks', documents: seeded.documents }),
      logFile,
    });
  } else {
    accounts = {
      user1: { username: pick('USER1_USERNAME'), password: pick('USER1_PASSWORD'), displayName: 'User 1', role: 'user' },
      user2: { username: pick('USER2_USERNAME'), password: pick('USER2_PASSWORD'), displayName: 'User 2', role: 'user' },
      admin: { username: pick('ADMIN_USERNAME'), password: pick('ADMIN_PASSWORD'), displayName: 'Admin', role: 'admin' },
    };
    for (const [name, value] of Object.entries(accounts)) {
      if (!value.username || !value.password) throw new Error(`Attach config lacks credentials for ${name}`);
    }
  }
  return {
    mode: standName ? `external-stand:${standName}` : 'external-attach',
    baseURL: parsedWeb.origin,
    ignoreHttpsErrors: envValues.PROD22_IGNORE_HTTPS_ERRORS === '0' ? false : (envValues.PROD22_IGNORE_HTTPS_ERRORS === '1' || !['localhost', '127.0.0.1', '[::1]'].includes(parsedWeb.hostname)),
    dnsMapHost: envValues.PROD22_DNS_MAP_HOST || (!['localhost', '127.0.0.1', '[::1]'].includes(parsedWeb.hostname) ? parsedWeb.hostname : undefined),
    stateDir: path.join(logsDir, 'playwright-state'),
    fixturesDir: path.join(logsDir, 'fixtures'),
    staticDir: envValues.PROD22_STATIC_DIR ?? '/data/static',
    stagingDir: envValues.PROD22_STAGING_DIR ?? '/data/staging',
    fileContainer: apiContainer,
    dbEnv: {
      PROD22_DB_TRANSPORT: 'docker',
      PROD22_DB_CONTAINER: apiContainer,
      PROD22_DATABASE: envValues.PROD22_DATABASE ?? 'gurach',
    },
    accounts,
    runToken,
    apiOrigin,
    target: { mode: 'external', webOrigin: parsedWeb.origin, standName: standName ?? null, project: project ?? null, prepared: options.prepare },
  };
}

async function runAttach(options, logsDir) {
  const startedAt = new Date().toISOString();
  await mkdir(logsDir, { recursive: true, mode: 0o700 });
  const notes = [];
  const config = await resolveAttach(options, logsDir, notes);
  await generateFixtures(config.fixturesDir);
  await mkdir(config.stateDir, { recursive: true, mode: 0o700 });
  const playwright = await runPlaywrightSuite({
    ...config,
    logsDir,
    logFile: path.join(logsDir, 'playwright.log'),
  });
  const report = buildReport({
    startedAt,
    mode: config.mode,
    sourceBase: await gitBase(),
    target: config.target,
    playwright,
    drills: [],
    cleanup: { externalStand: 'left intact; only synthetic PROD-22 records were created in the isolated target' },
    notes: [...notes, 'Outage drills are intentionally skipped for external targets. Local mode proves dependency failures and retries.'],
  });
  if (options.prepare) {
    report.externalServices.catalogs = 'synthetic catalogue seeded into the isolated stand; external catalogs not called';
  }
  const pathWritten = await writeReport(options.report, report);
  log(`report ${pathWritten}`);
  return report.status === 'passed';
}

async function loadIngressModules() {
  const ingressDir = process.env.PROD22_INGRESS_DIR
    ? path.resolve(process.env.PROD22_INGRESS_DIR)
    : path.join(ROOT, 'scripts', 'ingress');
  const proxyModule = path.join(ingressDir, 'proxy.mjs');
  const pkiModule = path.join(ingressDir, 'stand-pki.mjs');
  if (!existsSync(proxyModule) || !existsSync(pkiModule)) {
    throw new Error('PROD-05 ingress module is unavailable. Merge PROD-05 scripts/ingress or set PROD22_INGRESS_DIR to its scripts/ingress directory.');
  }
  const [{ createIngressProxy }, { createLocalCa, issueCertificate }] = await Promise.all([
    import(pathToFileURL(proxyModule).href),
    import(pathToFileURL(pkiModule).href),
  ]);
  return { ingressDir, createIngressProxy, createLocalCa, issueCertificate };
}

async function startLocalIngress({ tempRoot, secure, publicHost, httpsPort, webPort, apiPort }) {
  const { createIngressProxy, createLocalCa, issueCertificate } = await loadIngressModules();
  const pkiDir = path.join(tempRoot, 'ingress-pki');
  const ca = createLocalCa(path.join(pkiDir, 'ca'), 'Gurach PROD-22 Local Test CA');
  const cert = issueCertificate(ca, { host: publicHost, outputDirectory: path.join(pkiDir, 'app') });
  const secretFile = path.join(tempRoot, 'ingress-edge-secret');
  await writeFile(secretFile, `${secure.edgeSecret}\n`, { mode: 0o600 });
  await chmod(secretFile, 0o600);
  const config = {
    version: 1,
    environment: 'local-stand',
    listeners: { https: { host: '127.0.0.1', port: httpsPort } },
    tls: {
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      certificates: [{ host: publicHost, certFile: cert.certFile, keyFile: cert.keyFile, renewBeforeDays: 14 }],
      hsts: { enabled: false, maxAgeSeconds: 0, includeSubDomains: false, preload: false },
      renewalCheckIntervalMs: 0,
    },
    edgeSecretFile: secretFile,
    upstreams: {
      next: { protocol: 'http', host: '127.0.0.1', port: webPort },
      nest: { protocol: 'http', host: '127.0.0.1', port: apiPort },
    },
    internalPolicy: { allowInsecureLoopback: true, allowedInsecureHosts: [] },
    routes: [
      { id: 'media-audio', action: 'proxy', pathPrefix: '/static/audio/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
      { id: 'media-picture', action: 'proxy', pathPrefix: '/static/picture/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
      { id: 'deny-internal', action: 'reject', pathPrefix: '/api/internal', status: 404 },
      { id: 'deny-health', action: 'reject', pathPrefix: '/health', status: 404 },
      { id: 'deny-metrics', action: 'reject', pathPrefix: '/metrics', status: 404 },
      { id: 'deny-other-static', action: 'reject', pathPrefix: '/static/', status: 404 },
      { id: 'bff-upload', action: 'proxy', pathPrefix: '/api/tracks', methods: ['POST'], upstream: 'next', streaming: true, maxRequestBodyBytes: 65 * 1024 * 1024 },
      { id: 'bff', action: 'proxy', pathPrefix: '/api/', methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], upstream: 'next', streaming: true, maxRequestBodyBytes: 1024 * 1024 },
      { id: 'web', action: 'proxy', pathPrefix: '/', methods: ['GET', 'HEAD'], upstream: 'next', streaming: true, maxRequestBodyBytes: 0 },
    ],
    limits: {
      maxConnections: 256,
      maxConcurrentRequests: 128,
      maxHeaderBytes: 16384,
      upstreamTimeoutMs: 60_000,
      requestTimeoutMs: 120_000,
      shutdownTimeoutMs: 5_000,
    },
  };
  const proxy = await createIngressProxy(config, { logger: { info() {}, warn() {}, error() {} } });
  return proxy;
}

async function runLocal(options, logsDir) {
  const startedAt = new Date().toISOString();
  await mkdir(logsDir, { recursive: true, mode: 0o700 });
  const logFile = path.join(logsDir, 'orchestrator.log');
  const secure = makeSecrets();
  const token = secure.token;
  const runToken = token.slice(0, 8);
  const databaseName = `gurach_test_prod22_${token.replace(/[^a-zA-Z0-9_]/g, '')}`.slice(0, 60);
  const accounts = makeAccounts(token, secure);
  const stack = {
    tempRoot: undefined,
    mongo: undefined,
    nest: undefined,
    next: undefined,
    ingress: undefined,
    staticDir: undefined,
    stagingDir: undefined,
    fixturesDir: undefined,
    stateDir: undefined,
    buildDistRemoved: false,
  };
  let report;
  let keep = options.keep;
  try {
    if (!existsSync(TMP_PARENT)) throw new Error(`${TMP_PARENT} is required for isolated temp data`);
    stack.tempRoot = await mkdtemp(path.join(TMP_PARENT, 'gurach-prod22-'));
    await chmod(stack.tempRoot, 0o700);
    stack.staticDir = path.join(stack.tempRoot, 'static');
    stack.stagingDir = path.join(stack.tempRoot, 'staging');
    stack.fixturesDir = path.join(stack.tempRoot, 'fixtures');
    stack.stateDir = path.join(stack.tempRoot, 'playwright-state');
    await mkdir(stack.staticDir, { recursive: true, mode: 0o750 });
    await mkdir(stack.stagingDir, { recursive: true, mode: 0o700 });
    await chmod(stack.stagingDir, 0o700);
    await mkdir(stack.stateDir, { recursive: true, mode: 0o700 });
    await generateFixtures(stack.fixturesDir);

    const [apiPort, webPort, httpsPort, mongoPort] = await allocatePorts(4);
    const publicHost = 'app.gurach.test';
    const httpsOrigin = `https://${publicHost}:${httpsPort}`;

    if (!existsSync(path.join(CLIENT_DIR, 'node_modules')) || !existsSync(path.join(SERVER_DIR, 'node_modules'))) {
      log('installing package dependencies from local npm cache');
      if (!existsSync(path.join(CLIENT_DIR, 'node_modules'))) runCommand('npm', ['ci', '--offline', '--no-audit', '--no-fund', '--prefix', 'client'], { timeout: 300_000, logFile });
      if (!existsSync(path.join(SERVER_DIR, 'node_modules'))) runCommand('npm', ['ci', '--offline', '--no-audit', '--no-fund', '--prefix', 'server'], { timeout: 300_000, logFile });
    }

    log('starting disposable authenticated MongoDB replica set');
    stack.mongo = await startMongo(stack.tempRoot, secure, databaseName, logFile, mongoPort);

    if (!options.skipBuild) {
      log('building Nest and migration tools');
      runCommand('npm', ['run', 'build', '--prefix', 'server'], { env: smokeEnvForProcess([], {}), timeout: 180_000, logFile });
      runCommand('npm', ['run', 'tools:build', '--prefix', 'server'], { env: smokeEnvForProcess([], {}), timeout: 120_000, logFile });
    }

    log('applying all registered migrations to the empty isolated database');
    const appliedMigrations = await applyMigrations(stack.mongo, databaseName, logFile);
    log(`applied ${appliedMigrations.length} registered migrations`);

    for (const key of ['user1', 'user2', 'admin']) provisionAccount(stack.mongo, databaseName, accounts[key], logFile);
    const seeded = seedDocuments(token);
    await seedLocalMedia(stack.staticDir, stack.fixturesDir, seeded.media);
    const seededCount = await seedLocalDatabase(stack.mongo, databaseName);
    log(`seeded ${seededCount} synthetic tracks and separate public media files`);

    const apiInternal = `http://127.0.0.1:${apiPort}`;
    const nextInternal = `http://127.0.0.1:${webPort}`;
    const nextBuildEnv = smokeEnvForProcess([], {
      API_URL: apiInternal,
      APP_ORIGIN: httpsOrigin,
    });
    if (!options.skipBuild) {
      log('building Next production with runtime API and HTTPS app origin');
      await rm(path.join(CLIENT_DIR, NEXT_DIST), { recursive: true, force: true });
      stack.buildDistRemoved = true;
      runCommand('npm', ['run', 'build', '--prefix', 'client'], { env: nextBuildEnv, timeout: 240_000, logFile });
    }

    const nestEnv = smokeEnvForProcess([], {
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(apiPort),
      MONGODB_URI: stack.mongo.appUri,
      PUBLIC_URL: httpsOrigin,
      CORS_ORIGINS: httpsOrigin,
      CACHE_EVENT_URL: `${nextInternal}/api/internal/cache-events`,
      CACHE_EVENT_SECRET: secure.cacheSecret,
      BFF_PROXY_SECRET: secure.bffSecret,
      FIELD_ENCRYPTION_KEYRING_BASE64: secure.keyring,
      STATIC_DIR: stack.staticDir,
      MEDIA_STAGING_DIR: stack.stagingDir,
      MAINTENANCE_POLL_INTERVAL_MS: '2500',
      THROTTLE_LIMIT: '1000',
      THROTTLE_LISTEN_LIMIT: '1000',
      ACCOUNT_QUOTA_MB: '1024',
      ACCOUNT_QUOTA_TRACKS: '1000',
      PUBLIC_REGISTRATION_ENABLED: 'false',
    });
    const nextEnv = smokeEnvForProcess([], {
      NODE_ENV: 'production',
      API_URL: apiInternal,
      APP_ORIGIN: httpsOrigin,
      CACHE_EVENT_SECRET: secure.cacheSecret,
      BFF_PROXY_SECRET: secure.bffSecret,
      EDGE_PROXY_SECRET: secure.edgeSecret,
      PUBLIC_REGISTRATION_ENABLED: 'false',
    });
    const nestLog = path.join(logsDir, 'nest.log');
    const nextLog = path.join(logsDir, 'next.log');
    const startNest = () => {
      stack.nest = startLongProcess('nest', process.execPath, [path.join(SERVER_DIR, 'dist', 'main.js')], nestEnv, nestLog, SERVER_DIR);
    };
    const startNext = () => {
      stack.next = startLongProcess('next', process.execPath, [path.join(CLIENT_DIR, 'node_modules', 'next', 'dist', 'bin', 'next'), 'start', '--hostname', '127.0.0.1', '--port', String(webPort)], nextEnv, nextLog, CLIENT_DIR);
    };

    log(`starting Nest production on loopback ${apiPort}`);
    startNest();
    await waitHttp('Nest readiness', `${apiInternal}/health/ready`, { timeout: 60_000 });
    log(`starting Next production on loopback ${webPort}`);
    startNext();
    await waitHttp('Next login page', `${nextInternal}/login`, { timeout: 60_000 });

    stack.ingress = await startLocalIngress({ tempRoot: stack.tempRoot, secure, publicHost, httpsPort, webPort, apiPort });
    log('PROD-05 TLS ingress ready');
    await waitHttp('HTTPS ingress login page', `${httpsOrigin}/login`, { timeout: 30_000 });

    const dbEnv = {
      PROD22_MONGODB_URI: stack.mongo.appUri,
      PROD22_DATABASE: databaseName,
      PROD22_DB_TRANSPORT: 'local',
    };
    log('running PROD-22 Playwright scenario against the isolated stack');
    const playwright = await runPlaywrightSuite({
      baseURL: httpsOrigin,
      ignoreHttpsErrors: true,
      stateDir: stack.stateDir,
      fixturesDir: stack.fixturesDir,
      dbEnv,
      staticDir: stack.staticDir,
      stagingDir: stack.stagingDir,
      fileContainer: undefined,
      accounts,
      runToken,
      logsDir,
      logFile: path.join(logsDir, 'playwright.log'),
      dnsMapHost: publicHost,
    });

    const drills = [];
    if (playwright.exitCode === 0) {
      const drillLog = path.join(logsDir, 'drills.log');
      drills.push(...await runDependencyDrills({
        httpsOrigin, apiInternal, nextInternal, stack, secure, dbEnv, databaseName,
        startNest, startNext, nestEnv, nextEnv, nestLog, nextLog, logFile: drillLog,
      }));
    } else {
      drills.push({ id: 'dependency-drills', status: 'skipped', detail: 'Playwright scenario failed; outage drills skipped' });
    }

    report = buildReport({
      startedAt,
      mode: 'local-isolated',
      sourceBase: await gitBase(),
      target: {
        mode: 'local', webOrigin: httpsOrigin, apiOrigin: apiInternal, mongoImage: MONGO_IMAGE,
        migrationsApplied: appliedMigrations.length,
      },
      playwright,
      drills,
      cleanup: { planned: true },
      notes: [
        'SSH/operator CLI provisioning created the synthetic users; public registration stayed disabled.',
        'External mail and music metadata catalogs were not contacted; media tools and test audio are synthetic.',
      ],
    });
  } catch (error) {
    log(`failed: ${error.message}`);
    report = buildReport({
      startedAt,
      mode: 'local-isolated',
      sourceBase: await gitBase(),
      target: { mode: 'local' },
      playwright: null,
      drills: [],
      cleanup: { planned: true },
      notes: [`Execution error: ${redact(error.message).slice(0, 800)}`],
    });
  } finally {
    if (options.keep) {
      log(`keeping isolated stack for inspection; temp root: ${stack.tempRoot}`);
      report = report ?? buildReport({ startedAt, mode: 'local-isolated', sourceBase: await gitBase(), target: { mode: 'local' }, playwright: null, cleanup: { kept: true } });
      report.cleanup = { kept: true, tempRoot: stack.tempRoot ?? null, note: '--keep requested' };
      const pathWritten = await writeReport(options.report, report);
      log(`report ${pathWritten}`);
      return report.status === 'passed';
    }
    const cleanup = await cleanupLocal(stack, logFile);
    if (report) {
      report.cleanup = cleanup;
      const pathWritten = await writeReport(options.report, report);
      log(`report ${pathWritten}`);
    }
  }
  return report?.status === 'passed';
}

async function cleanupLocal(stack, logFile) {
  const cleanup = { processesStopped: [], containerRemoved: false, tempRemoved: false };
  if (stack.ingress) {
    await stack.ingress.close();
    cleanup.processesStopped.push('tls-ingress-prod05');
  }
  if (stack.next) { await stopProcess(stack.next, 'next', logFile); cleanup.processesStopped.push('next'); }
  if (stack.nest) { await stopProcess(stack.nest, 'nest', logFile); cleanup.processesStopped.push('nest'); }
  if (stack.mongo?.containerName) {
    const removed = runDocker(['rm', '-f', stack.mongo.containerName], { allowFailure: true, logFile });
    cleanup.containerRemoved = removed.status === 0;
    const stillThere = runDocker(['inspect', stack.mongo.containerName], { allowFailure: true, logFile });
    cleanup.containerGone = stillThere.status !== 0;
  }
  if (stack.buildDistRemoved) {
    await rm(path.join(CLIENT_DIR, NEXT_DIST), { recursive: true, force: true }).catch(() => undefined);
    cleanup.nextBuildDirRemoved = true;
  }
  if (stack.tempRoot) {
    await rm(stack.tempRoot, { recursive: true, force: true }).catch(() => undefined);
    cleanup.tempRemoved = !existsSync(stack.tempRoot);
  }
  return cleanup;
}

async function runDependencyDrills({
  httpsOrigin, apiInternal, nextInternal, stack, edgeSecret, databaseName, startNest, startNext, logFile,
}) {
  const checks = [];
  const add = (id, title, status, detail) => {
    checks.push({ id, title, status, ...(detail ? { detail: redact(detail) } : {}) });
    if (status !== 'passed') writeRunLogLine(logFile, `${id} ${status}: ${detail ?? ''}`);
  };
  const origin = new URL(httpsOrigin).origin;
  const request = async (url, options = {}) => {
    try {
      return await httpRequest(url, options);
    } catch (error) {
      return { status: 0, headers: {}, text: '', error: redact(error.message) };
    }
  };
  const baselineTracks = await dbCountLocal(stack.mongo, databaseName, 'tracks', { lifecycle: 'active' });
  const baseline = await request(`${httpsOrigin}/api/tracks?count=1`);
  const audioResponse = baseline.status === 200 ? await request(`${httpsOrigin}/api/tracks?count=100`) : null;
  let audioUrl = null;
  if (audioResponse?.status === 200) {
    try {
      const parsed = JSON.parse(audioResponse.text);
      const first = parsed.items?.find((item) => item.audio);
      if (first) {
        const full = new URL(first.audio);
        audioUrl = `${httpsOrigin}${full.pathname}`;
      }
    } catch { /* checked below */ }
  }

  // 1) Nest outage: Next BFF fails closed with 502/no-store, media route is
  // unreachable, then a fresh Nest process recovers the same persisted data.
  await stopProcess(stack.nest, 'nest', logFile);
  const nestDownBff = await request(`${httpsOrigin}/api/tracks?count=1`, { timeoutMs: 8000 });
  let nestDownCode = null;
  try { nestDownCode = JSON.parse(nestDownBff.text).error?.code; } catch { /* ignore */ }
  add(
    'drill-nest-bff-502',
    'Nest outage yields no-store 502 from Next BFF',
    nestDownBff.status === 502 && /no-store/.test(String(nestDownBff.headers['cache-control'] ?? '')) && nestDownCode === 'BACKEND_UNAVAILABLE'
      ? 'passed' : 'failed',
    `status=${nestDownBff.status} code=${nestDownCode} cache=${nestDownBff.headers['cache-control'] ?? ''}`,
  );
  if (audioUrl) {
    const nestDownMedia = await request(audioUrl, { headers: { Range: 'bytes=0-15' }, timeoutMs: 8000 });
    add('drill-nest-media-502', 'TLS ingress returns no-store 502 when media Nest is down',
      nestDownMedia.status === 502 && /no-store/.test(String(nestDownMedia.headers['cache-control'] ?? ''))
        ? 'passed' : 'failed', `status=${nestDownMedia.status}`);
  }
  startNest();
  await waitHttp('Nest readiness after restart', `${apiInternal}/health/ready`, { timeout: 60_000 });
  const nestRecovered = await request(`${httpsOrigin}/api/tracks?count=1`);
  const tracksAfterNest = await dbCountLocal(stack.mongo, databaseName, 'tracks', { lifecycle: 'active' });
  add('drill-nest-recovery', 'Nest restart recovers service and stored catalogue',
    nestRecovered.status === 200 && tracksAfterNest === baselineTracks ? 'passed' : 'failed',
    `status=${nestRecovered.status} tracks=${tracksAfterNest}/${baselineTracks}`);
  if (audioUrl) {
    const rangeAfterNest = await request(audioUrl, { headers: { Range: 'bytes=0-15' } });
    add('drill-nest-media-retry', 'Range media retry succeeds after Nest recovery',
      rangeAfterNest.status === 206 && rangeAfterNest.body?.length === 16 && /^bytes 0-15\//.test(String(rangeAfterNest.headers['content-range'] ?? ''))
        ? 'passed' : 'failed', `status=${rangeAfterNest.status} bytes=${rangeAfterNest.body?.length}`);
  }

  // 2) MongoDB outage: ready 503, BFF 5xx with no-store, restart reconnects
  // without manual process intervention and data survives.
  runDocker(['stop', '-t', '10', stack.mongo.containerName], { allowFailure: true, logFile, timeout: 30_000 });
  let readyDown = null;
  try {
    readyDown = await waitFor('Nest readiness 503 while MongoDB is down', async () => {
      const response = await request(`${apiInternal}/health/ready`, { timeoutMs: 45_000 });
      return response.status === 503 ? response : false;
    }, { timeout: 90_000, interval: 500 });
  } catch { /* reported below */ }
  add('drill-mongo-ready-503', 'Nest readiness returns 503 when MongoDB is down',
    readyDown?.status === 503 ? 'passed' : 'failed', `status=${readyDown?.status ?? 'timeout'}`);
  const bffDown = await request(`${httpsOrigin}/api/tracks?count=1`, { timeoutMs: 20_000 });
  let bffDownCode = null;
  try { bffDownCode = JSON.parse(bffDown.text).error?.code; } catch { /* ignore */ }
  add('drill-mongo-bff-5xx', 'BFF returns no-store 5xx while MongoDB is down',
    [502, 503, 504].includes(bffDown.status) && /no-store/.test(String(bffDown.headers['cache-control'] ?? ''))
      && ['BACKEND_UNAVAILABLE', 'BACKEND_TIMEOUT'].includes(bffDownCode)
      ? 'passed' : 'failed', `status=${bffDown.status} code=${bffDownCode}`);
  runDocker(['start', stack.mongo.containerName], { logFile, timeout: 30_000 });
  await waitHttp('Nest readiness after MongoDB restart', `${apiInternal}/health/ready`, { timeout: 90_000 });
  const tracksAfterMongo = await dbCountLocal(stack.mongo, databaseName, 'tracks', { lifecycle: 'active' });
  const bffRecovered = await request(`${httpsOrigin}/api/tracks?count=1`);
  add('drill-mongo-retry', 'MongoDB restart reconnects and preserves records',
    bffRecovered.status === 200 && tracksAfterMongo === baselineTracks ? 'passed' : 'failed',
    `status=${bffRecovered.status} tracks=${tracksAfterMongo}/${baselineTracks}`);

  // 3) Next outage: ingress fails closed, Nest media still available, restart
  // recovers without redeploying or losing data.
  await stopProcess(stack.next, 'next', logFile);
  const pageDown = await request(`${httpsOrigin}/`, { timeoutMs: 8000 });
  add('drill-next-502', 'TLS ingress fails closed when Next is down',
    pageDown.status === 502 && /no-store/.test(String(pageDown.headers['cache-control'] ?? ''))
      ? 'passed' : 'failed', `status=${pageDown.status}`);
  if (audioUrl) {
    const mediaDuringNextOutage = await request(audioUrl, { headers: { Range: 'bytes=0-15' } });
    add('drill-media-independent', 'Media path remains available through Nest while Next is down',
      mediaDuringNextOutage.status === 206 && mediaDuringNextOutage.body?.length === 16 ? 'passed' : 'failed',
      `status=${mediaDuringNextOutage.status}`);
  }
  startNext();
  await waitHttp('Next login page after restart', `${nextInternal}/login`, { timeout: 60_000 });
  const nextRecovered = await request(`${httpsOrigin}/api/tracks?count=1`, { timeoutMs: 12_000 });
  add('drill-next-retry', 'Next restart serves BFF again without rebuild',
    nextRecovered.status === 200 ? 'passed' : 'failed', `status=${nextRecovered.status}`);

  // Products can observe the dependency outage in the proxy's response code.
  void origin; void edgeSecret;
  return checks;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(`PROD-22 verification harness

Usage:
  node scripts/prod22.mjs [--report <path>] [--keep] [--skip-build]
  node scripts/prod22.mjs --attach-stand <stand-name> --prepare [--web-origin https://...] [--report <path>]
  node scripts/prod22.mjs --attach-env <private-env-file> [--web-origin https://...] [--report <path>]

Local mode starts its own disposable authenticated MongoDB replica set and
production Nest/Next/TLS ingress from this checkout, seeds synthetic accounts,
121 tracks and media, runs Playwright and local outage drills, then removes
all created resources unless --keep is given.

--attach-stand reads PROD-04's \`node scripts/stand.mjs state --name <id> --json\`
and its private envFile, then targets that isolated stand through its HTTPS
ingress (PROD-05). --prepare provisions synthetic users/catalogue there.
`);
    return;
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const logsDir = path.join(ROOT, '.local', 'prod22', `${stamp}-${randomBytes(3).toString('hex')}`);
  await mkdir(logsDir, { recursive: true, mode: 0o700 });
  await chmod(logsDir, 0o700);
  if (!options.attachStand && !options.attachEnv) {
    // PROD-05's standalone proxy can emit ERR_STREAM_UNABLE_TO_PIPE when a
    // browser aborts a response just before the upstream body is piped. The
    // client socket is already gone; keep the orchestrator alive for the
    // remaining scenario instead of failing unrelated checks.
    process.on('uncaughtException', (error) => {
      if (error && typeof error === 'object' && error.code === 'ERR_STREAM_UNABLE_TO_PIPE') {
        log('ignored aborted-client stream while piping an ingress response');
        return;
      }
      console.error(`[prod22] fatal: ${redact(error?.stack ?? error?.message ?? error)}`);
      process.exit(1);
    });
  }
  const passed = options.attachStand || options.attachEnv
    ? await runAttach(options, logsDir)
    : await runLocal(options, logsDir);
  log(`finished: ${passed ? 'PASSED' : 'FAILED'} (private logs: ${path.relative(ROOT, logsDir)})`);
  process.exitCode = passed ? 0 : 1;
}

main().catch((error) => {
  console.error(`[prod22] fatal: ${redact(error.message)}`);
  process.exit(1);
});
