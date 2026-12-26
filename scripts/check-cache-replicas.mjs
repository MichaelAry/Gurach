#!/usr/bin/env node
/**
 * PROD-17 reproducible multi-replica cache check.
 *
 * Copies the server/client sources (without .env, private paths or source
 * symlinks) and dependencies into an isolated temporary workspace, builds that
 * copy, starts two production Next replicas with isolated caches, Nest and a
 * disposable loopback MongoDB container, then checks invalidation delivery,
 * lost acknowledgements, secret rotation, cache privacy and error handling.
 * The original checkout is read-only; all temporary files, child processes,
 * ports and the container are owned by this invocation and removed on exit.
 */
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'server');
const clientDir = path.join(root, 'client');
const mongoImage = 'mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b';
const token = randomUUID().replaceAll('-', '');
const container = `gurach-cache-check-${token.slice(0, 16)}`;
const database = `gurach_cache_check_${token.slice(0, 16)}`;
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const { MongoClient, ObjectId } = createRequire(path.join(serverDir, 'package.json'))('mongodb');

const startedAt = Date.now();
const phase = (text) => console.log(`[${((Date.now() - startedAt) / 1000).toFixed(1)}s] ${text}`);
const secrets = {
  s1: randomBytes(32).toString('base64url'),
  s2: randomBytes(32).toString('base64url'),
};
const keyring = { active: 'v1', keys: { v1: randomBytes(32).toString('hex') } };
const sessionSecrets = [];

let tempRoot;
let mongoPort;
let containerCreated = false;
let proxyServer;
let dbClient;
const procs = new Map();
const runtimeLogs = new Map();
const results = [];
let cleaning;

const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) throw new Error(`Check failed: ${name}${detail ? ` ${detail}` : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const redact = (text) => {
  let output = text;
  for (const value of [secrets.s1, secrets.s2, ...sessionSecrets]) {
    if (value) output = output.replaceAll(value, '[REDACTED]');
  }
  return output;
};
const appendLog = (name, chunk) => {
  const next = `${runtimeLogs.get(name) ?? ''}${chunk.toString()}`;
  runtimeLogs.set(name, next.slice(-8192));
};
const start = (name, command, args, options) => {
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => appendLog(name, chunk));
  child.stderr.on('data', (chunk) => appendLog(name, chunk));
  procs.set(name, child);
  return child;
};
async function stop(name) {
  const child = procs.get(name);
  if (!child) return;
  procs.delete(name);
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => child.once('exit', resolve)),
    sleep(5000).then(() => { if (child.exitCode === null) child.kill('SIGKILL'); }),
  ]);
}
async function cleanup() {
  if (cleaning) return cleaning;
  cleaning = (async () => {
    for (const name of [...procs.keys()]) await stop(name).catch(() => undefined);
    await new Promise((resolve) => proxyServer ? proxyServer.close(() => resolve()) : resolve());
    await dbClient?.close().catch(() => undefined);
    if (containerCreated) {
      const label = spawnSync('docker', ['inspect', '--format', '{{ index .Config.Labels "gurach.cache-replicas" }}', container], { encoding: 'utf8' });
      if (label.status === 0 && label.stdout.trim() === token) spawnSync('docker', ['rm', '-f', container], { stdio: 'ignore' });
    }
    if (tempRoot) await rm(tempRoot, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined);
  })();
  return cleaning;
}
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    void cleanup().finally(() => process.exit(130));
  });
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      server.close(() => resolve(port));
    });
  });
}
async function allocatePorts() {
  const used = new Set();
  const result = {};
  for (const name of ['api', 'a', 'b', 'proxy']) {
    let port;
    do { port = await freePort(); } while (used.has(port));
    used.add(port);
    result[name] = port;
  }
  return result;
}
function runBuild(command, args, options) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with status ${result.status}`);
}
function sourceFilter(source, sourceRoot) {
  const rel = path.relative(sourceRoot, source);
  if (!rel) return true;
  const parts = rel.split(path.sep);
  const base = parts.at(-1);
  if (parts.some((part) =>
    part === 'node_modules' || part === '.git' || part === '.local' || part.startsWith('.next')
    || part === 'dist' || part === '.tools' || part === 'coverage' || part === '.nyc_output'
    || part === 'test-results' || part === 'test-results-https' || part === 'playwright-report')) return false;
  if (base.startsWith('.env') || base === '.npmrc' || base === '.netrc' || /\.(pem|key|p12|pfx)$/i.test(base)) return false;
  try { return !lstatSync(source).isSymbolicLink(); } catch { return false; }
}
async function copySource(sourceRoot, targetRoot) {
  await cp(sourceRoot, targetRoot, {
    recursive: true,
    dereference: false,
    preserveTimestamps: true,
    filter: (source) => sourceFilter(source, sourceRoot),
  });
}
function copyDependencies(source, target) {
  const args = ['-a', ...(process.platform === 'linux' ? ['--reflink=auto'] : []), source, target];
  const result = spawnSync('cp', args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Could not copy dependencies from ${path.relative(root, source)} for the isolated build`);
}
async function waitForUrl(url, timeout = 60_000, validate = (response) => response.status < 500) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    try {
      const response = await fetch(url, { redirect: 'manual' });
      last = String(response.status);
      await response.body?.cancel().catch(() => undefined);
      if (validate(response)) return response;
    } catch (error) {
      last = error?.code ?? String(error);
    }
    await sleep(200);
  }
  throw new Error(`Timeout waiting for ${url} (last=${last})`);
}
async function fetchText(url, init = {}) {
  const response = await fetch(url, { redirect: 'manual', ...init });
  const text = await response.text();
  return { response, text };
}

function dockerMongoProbe(script) {
  const auth = "const a=db.getSiblingDB('admin'); const ok=a.auth(process.env.MONGO_INITDB_ROOT_USERNAME,process.env.MONGO_INITDB_ROOT_PASSWORD); if(ok!==1&&ok?.ok!==1)quit(21);";
  return spawnSync('docker', ['exec', container, 'mongosh', '--quiet', '--host', '127.0.0.1', '--port', '27017', '--eval', `try { ${auth} ${script} } catch(e) { if(e.codeName) print(e.codeName); quit(24); }`], { encoding: 'utf8', timeout: 10_000 });
}

try {
  const ports = await allocatePorts();
  tempRoot = await mkdtemp(path.join(os.tmpdir(), 'gurach-cache-replicas-'));
  await chmod(tempRoot, 0o700);
  const staticDir = path.join(tempRoot, 'static');
  const stagingDir = path.join(tempRoot, 'staging');
  const isolatedHome = path.join(tempRoot, 'home');
  const isolatedTmp = path.join(tempRoot, 'tmp');
  await mkdir(path.join(staticDir, 'audio'), { recursive: true });
  await mkdir(stagingDir, { recursive: true, mode: 0o700 });
  await mkdir(isolatedHome, { recursive: true, mode: 0o700 });
  await mkdir(isolatedTmp, { recursive: true, mode: 0o700 });
  const baseEnv = {
    PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ''}`,
    HOME: isolatedHome,
    TMPDIR: isolatedTmp,
    XDG_CACHE_HOME: path.join(tempRoot, 'cache'),
    npm_config_cache: path.join(tempRoot, 'npm-cache'),
    LANG: process.env.LANG ?? 'C.UTF-8',
  };
  await writeFile(path.join(staticDir, 'audio', 'cache-check.mp3'), Buffer.alloc(4096));
  const keyringFile = path.join(tempRoot, 'keyring.json');
  await writeFile(keyringFile, JSON.stringify(keyring), { mode: 0o600 });
  await chmod(keyringFile, 0o600);

  // Build isolated copies only: the original checkout is read, never modified.
  const workspaceDir = path.join(tempRoot, 'workspace');
  const serverCopy = path.join(workspaceDir, 'server');
  const clientCopy = path.join(workspaceDir, 'client');
  await mkdir(workspaceDir, { recursive: true, mode: 0o700 });
  await copySource(serverDir, serverCopy);
  await copySource(clientDir, clientCopy);
  copyDependencies(path.join(serverDir, 'node_modules'), path.join(serverCopy, 'node_modules'));
  copyDependencies(path.join(clientDir, 'node_modules'), path.join(clientCopy, 'node_modules'));
  phase('isolated source and dependencies copied');
  runBuild(npm, ['run', 'build'], {
    cwd: serverCopy,
    env: { ...baseEnv, NODE_OPTIONS: '--max-old-space-size=1536', UV_THREADPOOL_SIZE: '2' },
  });
  phase('server build complete');
  runBuild(npm, ['run', 'build'], {
    cwd: clientCopy,
    env: {
      ...baseEnv,
      NODE_ENV: 'production',
      API_URL: `http://127.0.0.1:${ports.api}`,
      APP_ORIGIN: `http://127.0.0.1:${ports.a}`,
      DEPLOYMENT_ID: `cache-check-${token.slice(0, 8)}`,
      NEXT_DIST_DIR: '.next-build',
      NEXT_TELEMETRY_DISABLED: '1',
      NODE_OPTIONS: '--max-old-space-size=2048',
      CIRCLE_NODE_TOTAL: '2',
    },
  });
  phase('client build complete');
  copyDependencies(path.join(clientCopy, '.next-build'), path.join(clientCopy, '.next-a'));
  copyDependencies(path.join(clientCopy, '.next-build'), path.join(clientCopy, '.next-b'));
  phase('replica caches prepared');

  // Disposable authenticated replica set with runtime, migrator and root
  // accounts. Migrations run as migrator; the app connects as the runtime role.
  const imageCheck = spawnSync('docker', ['image', 'inspect', mongoImage], { stdio: 'ignore' });
  if (imageCheck.status !== 0) {
    throw new Error(`Docker image ${mongoImage} is not available locally; pull it explicitly before running this check`);
  }
  const mongoTemp = path.join(tempRoot, 'mongo');
  const mongoScripts = path.join(mongoTemp, 'scripts');
  await mkdir(mongoTemp, { recursive: true, mode: 0o700 });
  await mkdir(mongoScripts, { recursive: true, mode: 0o700 });
  await chmod(mongoTemp, 0o700);
  const envFile = path.join(mongoTemp, 'mongo.env');
  const keyFile = path.join(mongoTemp, 'keyfile');
  const rootUser = 'gurach_cache_root';
  const rootPassword = randomBytes(36).toString('base64url');
  const appUser = 'gurach_cache_app';
  const appPassword = randomBytes(36).toString('base64url');
  const migratorUser = 'gurach_cache_migrator';
  const migratorPassword = randomBytes(36).toString('base64url');
  sessionSecrets.push(rootPassword, appPassword, migratorPassword);
  await writeFile(envFile, Object.entries({
    MONGO_INITDB_ROOT_USERNAME: rootUser,
    MONGO_INITDB_ROOT_PASSWORD: rootPassword,
    MONGO_INITDB_DATABASE: database,
    MONGO_APP_USERNAME: appUser,
    MONGO_APP_PASSWORD: appPassword,
    MONGO_MIGRATOR_USERNAME: migratorUser,
    MONGO_MIGRATOR_PASSWORD: migratorPassword,
    MONGO_APP_DATABASE: database,
  }).map(([key, value]) => `${key}=${value}`).join('\n') + '\n', { mode: 0o600 });
  await writeFile(keyFile, `${randomBytes(768).toString('base64').replace(/=+$/, '')}\n`, { mode: 0o600 });
  await chmod(envFile, 0o600);
  await chmod(keyFile, 0o600);
  for (const name of ['entrypoint.sh', '01-create-app-user.js']) {
    const destination = path.join(mongoScripts, name);
    await cp(path.join(root, 'docker/mongo', name), destination);
    await chmod(destination, 0o644);
  }
  const dockerRun = spawnSync('docker', [
    'run', '-d', '--rm', '--name', container, '--label', `gurach.cache-replicas=${token}`,
    '--memory', '512m', '--env-file', envFile,
    '--volume', `${keyFile}:/run/mongo-keyfile:ro`,
    '--volume', `${path.join(mongoScripts, 'entrypoint.sh')}:/opt/mongo-entrypoint.sh:ro`,
    '--volume', `${path.join(mongoScripts, '01-create-app-user.js')}:/docker-entrypoint-initdb.d/10-create-app-user.js:ro`,
    '--entrypoint', '/bin/bash',
    '-p', '127.0.0.1::27017', mongoImage,
    '/opt/mongo-entrypoint.sh', 'mongod', '--bind_ip_all', '--replSet', 'rs0', '--wiredTigerCacheSizeGB', '0.25',
  ], { encoding: 'utf8' });
  if (dockerRun.status !== 0) throw new Error(`docker run failed: ${dockerRun.error?.code ?? dockerRun.status}`);
  containerCreated = true;
  const portResult = spawnSync('docker', ['port', container, '27017/tcp'], { encoding: 'utf8' });
  const portMatch = /^127\.0\.0\.1:(\d+)$/m.exec(portResult.stdout.trim());
  if (!portMatch) throw new Error('Disposable Mongo did not bind a loopback port');
  mongoPort = Number(portMatch[1]);
  const mongoDeadline = Date.now() + 90_000;
  let stage = 'keyfile';
  while (Date.now() < mongoDeadline) {
    if (stage === 'keyfile') {
      const probe = spawnSync('docker', ['exec', container, 'bash', '-c', "test -s /tmp/mongo-keyfile && test \"$(stat -c '%U:%G:%a' /tmp/mongo-keyfile)\" = mongodb:mongodb:400"], { encoding: 'utf8', timeout: 10_000 });
      if (probe.status === 0) stage = 'init';
    } else if (stage === 'init') {
      const probe = spawnSync('docker', ['exec', container, 'bash', '-c', 'test "$(cat /proc/1/comm)" = mongod'], { encoding: 'utf8', timeout: 10_000 });
      if (probe.status === 0) stage = 'auth';
    } else if (stage === 'auth') {
      if (dockerMongoProbe('quit(0);').status === 0) stage = 'replica';
    } else if (stage === 'replica') {
      if (dockerMongoProbe("try { const s=rs.status(); if(s.set!=='rs0')quit(27); } catch(e) { if(e.code!==94)throw e; const r=rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}); if(r.ok!==1)quit(28); } quit(0);").status === 0) stage = 'primary';
    } else if (stage === 'primary') {
      if (dockerMongoProbe("const s=rs.status(); if(s.set!=='rs0')quit(27); quit(s.myState===1 ? 0 : 22);").status === 0) break;
    }
    const state = spawnSync('docker', ['inspect', '--format', '{{.State.Running}}', container], { encoding: 'utf8' });
    if (state.status !== 0 || state.stdout.trim() !== 'true') throw new Error('Disposable Mongo stopped before becoming ready');
    await sleep(250);
  }
  if (stage !== 'primary') throw new Error(`Disposable Mongo startup timed out (stage=${stage})`);
  const appUri = new URL(`mongodb://${encodeURIComponent(appUser)}:${encodeURIComponent(appPassword)}@127.0.0.1:${mongoPort}/${database}`);
  appUri.searchParams.set('authSource', database);
  appUri.searchParams.set('replicaSet', 'rs0');
  appUri.searchParams.set('directConnection', 'true');
  const migratorUri = new URL(`mongodb://${encodeURIComponent(migratorUser)}:${encodeURIComponent(migratorPassword)}@127.0.0.1:${mongoPort}/${database}`);
  migratorUri.searchParams.set('authSource', database);
  migratorUri.searchParams.set('replicaSet', 'rs0');
  migratorUri.searchParams.set('directConnection', 'true');
  const migration = spawnSync(process.execPath, [
    path.join(serverCopy, 'dist/scripts/migrate.js'), 'db:initialize', '--database', database, '--apply',
  ], {
    cwd: serverCopy, encoding: 'utf8', timeout: 120_000,
    env: {
      ...baseEnv, NODE_ENV: 'development',
      MONGODB_URI: appUri.toString(), MIGRATOR_MONGODB_URI: migratorUri.toString(),
      STATIC_DIR: staticDir, MEDIA_STAGING_DIR: stagingDir,
    },
  });
  if (migration.error || migration.status !== 0) {
    throw new Error(`Migrations failed for cache-replicas stand (exit=${migration.status ?? migration.error?.code ?? 'unknown'})`);
  }
  let migrationReport;
  try { migrationReport = JSON.parse(migration.stdout); } catch { throw new Error('Migrations returned an unexpected report'); }
  const migrationCount = (migrationReport.applied?.length ?? 0) + (migrationReport.verified?.length ?? 0);
  if (migrationCount !== 14) throw new Error(`Expected 14 migrations, got ${migrationCount}`);
  phase(`migrations ${migrationCount}/14 and runtime/migrator roles ready`);
  dbClient = new MongoClient(appUri.toString(), { serverSelectionTimeoutMS: 5000 });
  await dbClient.connect();
  const db = dbClient.db(database);
  phase(`mongo ready on loopback port ${mongoPort}`);

  // Synthetic catalogue, accounts, sessions and queues.
  const trackId = new ObjectId();
  const trackHex = String(trackId);
  await db.collection('tracks').insertOne({
    _id: trackId, name: 'Cache Check Before', artist: 'Synthetic', nameKey: 'cache check before', artistKey: 'synthetic',
    audio: 'cache-check.mp3', duration: 12, listens: 0, lifecycle: 'active', publishedAt: new Date('2026-12-26T09:00:00Z'), commentWriteRevision: 0,
  });
  const tokens = {};
  for (const letter of ['a', 'b']) {
    const userId = new ObjectId();
    const session = randomBytes(32).toString('base64url');
    sessionSecrets.push(session);
    tokens[letter] = session;
    await db.collection('users').insertOne({
      _id: userId, username: `cache_check_${letter}`, displayName: `Synthetic ${letter.toUpperCase()}`, role: 'user', disabled: false,
      passwordHash: { algorithm: 'scrypt', salt: 's', hash: 'h', cost: 1, blockSize: 8, parallelization: 1, keyLength: 1 },
      createdAt: new Date(), updatedAt: new Date(),
    });
    await db.collection('sessions').insertOne({
      userId, tokenHash: createHash('sha256').update(session).digest('hex'),
      expiresAt: new Date(Date.now() + 3_600_000), revokedAt: null, createdAt: new Date(), updatedAt: new Date(),
    });
    await db.collection('queues').insertOne({
      userId, revision: 1, lastMutationId: null, lastMutationHash: null, createdAt: new Date(), updatedAt: new Date(),
      entries: [{ source: 'manual', entryId: randomUUID(), trackId, display: { name: `Queue marker ${letter.toUpperCase()}`, artist: 'Synthetic' } }],
    });
  }

  // Local proxy in front of replica B; can forward a request, receive Next's
  // acknowledgement and then destroy the client socket before answering Nest.
  let failNextAck = false;
  let failedAck = 0;
  proxyServer = createServer((request, response) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const upstream = httpRequest({
        hostname: '127.0.0.1', port: ports.b, path: request.url, method: request.method,
        headers: { ...request.headers, host: `127.0.0.1:${ports.b}`, 'content-length': String(body.length) },
      }, (up) => {
        const replyChunks = [];
        up.on('data', (chunk) => replyChunks.push(chunk));
        up.on('end', () => {
          if (failNextAck && request.url === '/api/internal/cache-events') {
            failNextAck = false;
            failedAck += 1;
            request.socket.destroy();
            return;
          }
          response.writeHead(up.statusCode ?? 502, up.headers);
          response.end(Buffer.concat(replyChunks));
        });
      });
      upstream.on('error', () => { response.writeHead(502); response.end(); });
      upstream.end(body);
    });
  });
  await new Promise((resolve) => proxyServer.listen(ports.proxy, '127.0.0.1', resolve));

  const nextEnvBase = {
    ...baseEnv,
    NODE_ENV: 'production', API_URL: `http://127.0.0.1:${ports.api}`, DEPLOYMENT_ID: `cache-check-${token.slice(0, 8)}`,
    NEXT_TELEMETRY_DISABLED: '1', NODE_OPTIONS: '--max-old-space-size=768', UV_THREADPOOL_SIZE: '2',
  };
  const iso = {
    CACHE_EVENT_URL: '', CACHE_EVENT_SECRET_FILE: '', CACHE_EVENT_SECRET_PREVIOUS_FILE: '',
    FIELD_ENCRYPTION_KEYRING_BASE64: '', RECOVERY_DELIVERY_URL: '', RECOVERY_DELIVERY_SECRET: '',
    BFF_PROXY_SECRET: '', BFF_PROXY_SECRET_FILE: '', BFF_PROXY_SECRET_PREVIOUS: '', BFF_PROXY_SECRET_PREVIOUS_FILE: '',
    EDGE_PROXY_SECRET: '', EDGE_PROXY_SECRET_FILE: '', EDGE_PROXY_SECRET_PREVIOUS: '', EDGE_PROXY_SECRET_PREVIOUS_FILE: '',
    PUBLIC_REGISTRATION_ENABLED: 'false', LASTFM_API_KEY: '', THEAUDIODB_API_KEY: '', DISCOGS_TOKEN: '',
  };
  const apiEnvBase = {
    ...baseEnv, ...iso,
    NODE_ENV: 'production', HOST: '127.0.0.1', PORT: String(ports.api), PUBLIC_URL: `http://127.0.0.1:${ports.api}`,
    CORS_ORIGINS: `http://127.0.0.1:${ports.a},http://127.0.0.1:${ports.b}`,
    STATIC_DIR: staticDir, MEDIA_STAGING_DIR: stagingDir, FIELD_ENCRYPTION_KEYRING_FILE: keyringFile,
    MAINTENANCE_POLL_INTERVAL_MS: '250', THROTTLE_LIMIT: '1000', THROTTLE_LISTEN_LIMIT: '100',
    NODE_OPTIONS: '--max-old-space-size=512', UV_THREADPOOL_SIZE: '2',
  };
  const startNext = async (name, port, distDir, current, previous) => {
    start(name, process.execPath, [
      path.join(clientCopy, 'node_modules/next/dist/bin/next'), 'start', '-H', '127.0.0.1', '-p', String(port),
    ], {
      cwd: clientCopy,
      env: {
        ...iso, ...nextEnvBase, APP_ORIGIN: `http://127.0.0.1:${port}`, NEXT_DIST_DIR: distDir,
        CACHE_EVENT_SECRET: current, CACHE_EVENT_SECRET_PREVIOUS: previous ?? '',
      },
    });
    await waitForUrl(`http://127.0.0.1:${port}/api/auth/me`, 60_000, (response) => response.status === 401);
  };
  const startApi = async (current, previous) => {
    start('api', process.execPath, ['dist/main.js'], {
      cwd: serverCopy,
      env: {
        ...apiEnvBase, MONGODB_URI: appUri.toString(),
        CACHE_EVENT_URLS: `http://127.0.0.1:${ports.a}/api/internal/cache-events,http://127.0.0.1:${ports.proxy}/api/internal/cache-events`,
        CACHE_EVENT_SECRET: current, CACHE_EVENT_SECRET_PREVIOUS: previous ?? '',
      },
    });
    await waitForUrl(`http://127.0.0.1:${ports.api}/health/live`, 60_000, (response) => response.status === 200);
  };
  const eventId = (type = 'updated') => `${randomUUID()}:${type}`;
  const insertEvent = (id, type) => db.collection('cacheevents').insertOne({
    eventId: id, type, trackId, state: 'pending', attempts: 0, nextAttemptAt: new Date(0), createdAt: new Date(), updatedAt: new Date(),
  });
  const waitDelivered = async (id, timeout = 20_000) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      const row = await db.collection('cacheevents').findOne({ eventId: id });
      if (row?.state === 'delivered') return row;
      await sleep(100);
    }
    throw new Error(`Event was not delivered: ${id}`);
  };

  await startApi(secrets.s1);
  await startNext('next-a', ports.a, '.next-a', secrets.s1);
  await startNext('next-b', ports.b, '.next-b', secrets.s1);
  await waitForUrl(`http://127.0.0.1:${ports.proxy}/api/auth/me`, 10_000, (response) => response.status === 401);

  // 1-2. Isolated replica caches and delivery to both after an event.
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    for (const route of ['/tracks', '/', `/tracks/${trackHex}`]) {
      const { response, text } = await fetchText(`http://127.0.0.1:${port}${route}`);
      check(`prime ${label} ${route}`, response.status === 200 && text.includes('Cache Check Before'), `status=${response.status}`);
    }
  }
  await db.collection('tracks').updateOne({ _id: trackId }, { $set: { name: 'Cache Check After', nameKey: 'cache check after' } });
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    for (const route of ['/tracks', '/', `/tracks/${trackHex}`]) {
      const { text } = await fetchText(`http://127.0.0.1:${port}${route}`);
      check(`stale ${label} ${route} before event`, text.includes('Cache Check Before') && !text.includes('Cache Check After'));
    }
  }
  const updateEvent = eventId();
  await insertEvent(updateEvent, 'track.updated');
  const deliveredUpdate = await waitDelivered(updateEvent);
  check('multi-replica event delivered to both replicas',
    deliveredUpdate.deliveries.length === 2 && deliveredUpdate.deliveries.every((d) => d.state === 'delivered' && d.attempts === 1));
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    for (const route of ['/tracks', '/', `/tracks/${trackHex}`]) {
      const { text } = await fetchText(`http://127.0.0.1:${port}${route}`);
      check(`fresh ${label} ${route} after event`, text.includes('Cache Check After') && !text.includes('Cache Check Before'));
    }
  }

  // 3. Deletion invalidates catalogue, home, detail and comments on both replicas.
  await db.collection('tracks').updateOne({ _id: trackId }, { $set: { lifecycle: 'deleting' } });
  const deleteEvent = `track.deleted:${trackHex}`;
  await insertEvent(deleteEvent, 'track.deleted');
  await waitDelivered(deleteEvent);
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    const list = await fetchText(`http://127.0.0.1:${port}/tracks`);
    check(`delete ${label} catalogue`, !list.text.includes('Cache Check After') && !list.text.includes('Cache Check Before'));
    const detail = await fetchText(`http://127.0.0.1:${port}/tracks/${trackHex}`);
    check(`delete ${label} detail removed`,
      detail.response.status === 404 || (detail.response.status === 200 && !detail.text.includes('Cache Check After') && !detail.text.includes('Cache Check Before')),
      `status=${detail.response.status}`);
  }

  // 4. Lost acknowledgement: receiver processed, reply dropped, retry only that target.
  await db.collection('tracks').updateOne({ _id: trackId }, { $set: { lifecycle: 'active', name: 'Cache Check Retry Before', nameKey: 'cache check retry before' } });
  const retryPrimeEvent = eventId();
  await insertEvent(retryPrimeEvent, 'track.updated');
  await waitDelivered(retryPrimeEvent);
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    const { text } = await fetchText(`http://127.0.0.1:${port}/tracks`);
    check(`prime retry ${label}`, text.includes('Cache Check Retry Before'));
  }
  await db.collection('tracks').updateOne({ _id: trackId }, { $set: { name: 'Cache Check Retry After', nameKey: 'cache check retry after' } });
  failNextAck = true;
  const lostEvent = eventId();
  await insertEvent(lostEvent, 'track.updated');
  for (let i = 0; i < 100 && failedAck < 1; i++) await sleep(100);
  check('lost acknowledgement exercised', failedAck === 1);
  const pending = await db.collection('cacheevents').findOne({ eventId: lostEvent });
  check('lost response keeps event pending with per-target error',
    pending?.state === 'pending' && pending?.deliveries?.some((d) => d.url.includes(`:${ports.proxy}/`) && d.state === 'pending' && Boolean(d.lastErrorCode)));
  const receiverFresh = await fetchText(`http://127.0.0.1:${ports.b}/tracks`);
  check('receiver applied invalidation before lost ack', receiverFresh.text.includes('Cache Check Retry After'));
  const retried = await waitDelivered(lostEvent, 25_000);
  const viaProxy = retried.deliveries.find((d) => d.url.includes(`:${ports.proxy}/`));
  const direct = retried.deliveries.find((d) => d.url.includes(`:${ports.a}/`));
  check('retry redelivers only missing target and completes event', viaProxy?.state === 'delivered' && viaProxy?.attempts === 2 && direct?.attempts === 1);
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    const { text } = await fetchText(`http://127.0.0.1:${port}/tracks`);
    check(`retry ${label} fresh`, text.includes('Cache Check Retry After') && !text.includes('Cache Check Retry Before'));
  }

  // 5. Mixed secret rotation: A accepts S2/S1, B only S1, Nest sends S2 then falls back to S1.
  await db.collection('tracks').updateOne({ _id: trackId }, { $set: { name: 'Cache Check Rotate', nameKey: 'cache check rotate' } });
  await stop('next-a');
  await startNext('next-a', ports.a, '.next-a', secrets.s2, secrets.s1);
  await stop('api');
  await startApi(secrets.s2, secrets.s1);
  const rotateEvent = eventId();
  await insertEvent(rotateEvent, 'track.updated');
  await waitDelivered(rotateEvent, 25_000);
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    const { text } = await fetchText(`http://127.0.0.1:${port}/tracks`);
    check(`rotation fallback ${label}`, text.includes('Cache Check Rotate'));
  }

  // 6. Retire the previous secret everywhere.
  await stop('next-a');
  await stop('next-b');
  await startNext('next-a', ports.a, '.next-a', secrets.s2);
  await startNext('next-b', ports.b, '.next-b', secrets.s2);
  await stop('api');
  await startApi(secrets.s2);
  const retiredBody = JSON.stringify({ eventId: eventId(), type: 'track.updated', trackId: trackHex });
  const oldResponse = await fetch(`http://127.0.0.1:${ports.a}/api/internal/cache-events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-gurach-cache-secret': secrets.s1 }, body: retiredBody,
  });
  check('retired previous secret rejected', oldResponse.status === 401);
  const newResponse = await fetch(`http://127.0.0.1:${ports.a}/api/internal/cache-events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-gurach-cache-secret': secrets.s2 }, body: retiredBody,
  });
  check('new current secret accepted', newResponse.status === 202);

  // 7. Private responses and per-account isolation across replicas.
  for (const pathName of ['/api/auth/me', '/api/queue', '/api/account/history', '/api/home/activity', '/api/home/discovery']) {
    for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
      const { response } = await fetchText(`http://127.0.0.1:${port}${pathName}`);
      check(`private headers ${label} ${pathName}`,
        response.status === 401 && response.headers.get('cache-control') === 'private, no-store',
        `status=${response.status} cc=${response.headers.get('cache-control')}`);
    }
  }
  for (const [letter, label] of [['a', 'A'], ['b', 'B']]) {
    for (const [replica, port] of [['A', ports.a], ['B', ports.b]]) {
      const { response, text } = await fetchText(`http://127.0.0.1:${port}/api/queue`, {
        headers: { cookie: `__Host-gurach_session=${tokens[letter]}` },
      });
      check(`queue isolation account ${label} replica ${replica}`,
        response.status === 200 && response.headers.get('cache-control') === 'private, no-store'
        && text.includes(`Queue marker ${label}`) && !text.includes(`Queue marker ${letter === 'a' ? 'B' : 'A'}`),
        `status=${response.status} cc=${response.headers.get('cache-control')}`);
    }
  }
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    const { response, text } = await fetchText(`http://127.0.0.1:${port}/api/tracks`, {
      headers: { cookie: `__Host-gurach_session=${tokens.a}` },
    });
    check(`public catalogue ignores session cookie ${label}`,
      response.status === 200 && response.headers.get('cache-control') === 'no-store'
      && !response.headers.has('set-cookie') && text.includes('Cache Check Rotate'),
      `status=${response.status} cc=${response.headers.get('cache-control')}`);
  }

  // 8. Backend failure stays uncached and recovery becomes visible on both replicas.
  await stop('api');
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    const failure = await fetchText(`http://127.0.0.1:${port}/api/home/releases`);
    check(`backend error not cached ${label}`,
      failure.response.status === 502 && failure.response.headers.get('cache-control') === 'no-store',
      `status=${failure.response.status} cc=${failure.response.headers.get('cache-control')}`);
    const shell = await fetchText(`http://127.0.0.1:${port}/`);
    check(`home failure stays non-cached shell ${label}`,
      shell.response.status < 500 && !shell.response.headers.get('cache-control')?.includes('s-maxage'),
      `status=${shell.response.status} cc=${shell.response.headers.get('cache-control')}`);
  }
  await startApi(secrets.s2);
  await db.collection('tracks').updateOne({ _id: trackId }, { $set: { name: 'Cache Check Recovered', nameKey: 'cache check recovered' } });
  const recoveryEvent = eventId();
  await insertEvent(recoveryEvent, 'track.updated');
  await waitDelivered(recoveryEvent, 25_000);
  for (const [label, port] of [['A', ports.a], ['B', ports.b]]) {
    const home = await fetchText(`http://127.0.0.1:${port}/api/home/releases`);
    const list = await fetchText(`http://127.0.0.1:${port}/tracks`);
    check(`fresh after outage ${label}`,
      home.response.status === 200 && home.text.includes('Cache Check Recovered') && list.text.includes('Cache Check Recovered'),
      `status=${home.response.status}`);
  }

  const passed = results.filter((result) => result.ok).length;
  console.log(`\nSUMMARY ${passed}/${results.length} checks passed in ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
  if (passed !== results.length) process.exitCode = 1;
} catch (error) {
  console.error(redact(`CHECK FAILED: ${error instanceof Error ? error.message : String(error)}`));
  for (const [name, log] of runtimeLogs) {
    if (!log.trim()) continue;
    const tail = redact(log).trim().split('\n').slice(-8).join('\n');
    console.error(`--- ${name} (tail) ---\n${tail}`);
  }
  process.exitCode = 1;
} finally {
  await cleanup();
}
