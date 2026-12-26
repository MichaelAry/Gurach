#!/usr/bin/env node
// PROD-16 isolated local media-delivery verification.
// Starts a disposable loopback MongoDB container, a real Nest production
// process, an HTTPS streaming reverse proxy and synthetic media only.
// No real data, external network, public release or host configuration changes.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const serverDir = path.join(root, 'server');
const argv = process.argv.slice(2);
const keep = argv.includes('--keep');
const jsonOutput = argv.includes('--json');
const noBrowser = argv.includes('--no-browser') || process.env.PROD16_NO_BROWSER === '1';
const requireBrowser = argv.includes('--require-browser');
const reportIndex = argv.indexOf('--report');
const reportPath = reportIndex >= 0 ? argv[reportIndex + 1] : null;
const apiPort = Number(process.env.PROD16_API_PORT ?? '5716');
const proxyPort = Number(process.env.PROD16_PROXY_PORT ?? '5717');
const harnessPort = Number(process.env.PROD16_BROWSER_PORT ?? '5718');
const proxyHost = 'app.gurach.test';
const proxyConnectHost = '127.0.0.1';
const ALLOWED_ORIGIN = 'https://app.prod16.invalid';
const mongoImage = 'mongo@sha256:0f64db83d5926400d1cbcbaf35fbf2b0dfa6a4eaa71e04a26481a38cd803b27b';

const token = randomUUID().replaceAll('-', '');
const mongoContainer = `gurach-prod16-${token.slice(0, 16)}`;
const mongoLabel = `gurach.prod16-run=${token}`;
const databaseName = `gurach_test_prod16_${token.slice(0, 20)}`;
const adminUsername = 'prod16_admin';
const adminPassword = randomBytes(24).toString('base64url');
const cacheSecret = randomBytes(36).toString('base64url');
const proxyUrl = `https://${proxyHost}:${proxyPort}`;
const publicOrigin = new URL(proxyUrl).origin;
const proxyHostHeader = `${proxyHost}:${proxyPort}`;
const checks = [];
const secretsToRedact = [];
const cleanup = [];
let sandbox;
let currentStep = 'setup';
let proxyCaBuffer = null;
let ingressHashes = {};

function redact(text) {
  let value = String(text ?? '');
  for (const secret of secretsToRedact.filter(Boolean)) value = value.replaceAll(secret, '[REDACTED]');
  value = value.replace(/mongodb:\/\/[^\s"']+/g, 'mongodb://[REDACTED]');
  return value;
}

async function step(name, fn) {
  currentStep = name;
  const started = performance.now();
  const value = await fn();
  const durationMs = Number((performance.now() - started).toFixed(1));
  checks.push({ name, status: 'pass', durationMs, detail: typeof value === 'string' ? value : 'ok' });
  return value;
}

function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

function sha256File(file) {
  return sha256(readFileSync(file));
}

function mode(file) {
  return statSync(file).mode & 0o777;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function checkPortFree(port, label) {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', (error) => reject(new Error(`${label} port ${port} is unavailable (${error.code})`)));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve()));
  });
}

function runSync(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

function runAsync(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    const timer = options.timeout ? setTimeout(() => child.kill('SIGKILL'), options.timeout) : null;
    child.on('error', (error) => { if (timer) clearTimeout(timer); reject(error); });
    child.on('close', (status) => {
      if (timer) clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    if (options.input !== undefined) child.stdin.end(options.input);
    else child.stdin.end();
  });
}

function runChecked(command, args, options = {}) {
  const result = runSync(command, args, options);
  if (result.status !== 0) {
    throw new Error(`${command} failed (exit=${result.status}): ${redact(`${result.stdout}\n${result.stderr}`).slice(0, 1500)}`);
  }
  return result.stdout;
}

function writeFilePrivate(file, data) {
  writeFileSync(file, data, { mode: 0o600 });
  chmodSync(file, 0o600);
}

function listFiles(dir, prefix = '') {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, relative));
    else out.push(relative);
  }
  return out;
}

function requestLoopback({ protocol = 'http:', port, method = 'GET', path: requestPath = '/', headers = {}, body = null, ca = null, timeoutMs = 15000, connectHost = '127.0.0.1', servername = null, hostHeader = null }) {
  return new Promise((resolve, reject) => {
    const transport = protocol === 'https:' ? https : http;
    const requestHeaders = { ...headers };
    if (hostHeader && !Object.keys(requestHeaders).some((key) => key.toLowerCase() === 'host')) requestHeaders.host = hostHeader;
    const options = {
      host: connectHost,
      port,
      method,
      path: requestPath,
      headers: requestHeaders,
      timeout: timeoutMs,
      ...(servername ? { servername } : {}),
    };
    if (protocol === 'https:') {
      if (ca) { options.ca = ca; options.rejectUnauthorized = true; }
      else options.rejectUnauthorized = false;
    }
    const req = transport.request(options, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, body: buffer, text: buffer.toString('utf8') });
      });
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function proxyRequest(method, requestPath, { headers = {}, body = null, ca = null } = {}) {
  return requestLoopback({
    protocol: 'https:',
    port: Number(new URL(proxyUrl).port || '443'),
    method,
    path: requestPath,
    headers,
    body,
    ca: ca ?? proxyCaCa(),
    connectHost: proxyConnectHost,
    servername: proxyHost,
    hostHeader: proxyHostHeader,
  });
}

function proxyCaCa() {
  return proxyCaBuffer;
}

function apiRequest(method, requestPath, { token: authToken, headers = {}, body = null, json = false } = {}) {
  const requestHeaders = { ...headers };
  if (authToken) requestHeaders.authorization = `Bearer ${authToken}`;
  let payload = body;
  if (json && body !== null) {
    payload = Buffer.from(JSON.stringify(body));
    requestHeaders['content-type'] = 'application/json';
  }
  if (payload !== null) requestHeaders['content-length'] = Buffer.byteLength(payload);
  return requestLoopback({ port: apiPort, method, path: requestPath, headers: requestHeaders, body: payload });
}

function multipart(fields, files) {
  const boundary = `----prod16-${randomBytes(12).toString('hex')}`;
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const file of files) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${file.field}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`));
    chunks.push(file.data);
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return { body: Buffer.concat(chunks), contentType: `multipart/form-data; boundary=${boundary}` };
}

function startCacheStub() {
  const events = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      try {
        const event = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        events.push({ path: req.url, headers: req.headers, event });
      } catch {
        events.push({ path: req.url, malformed: true });
      }
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end('{"accepted":true}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, events }));
  });
}

function mongoProbe(script, timeoutMs = 10000) {
  const auth = "const a=db.getSiblingDB('admin'); const ok=a.auth(process.env.MONGO_INITDB_ROOT_USERNAME,process.env.MONGO_INITDB_ROOT_PASSWORD); if(!ok&&ok?.ok!==1){print('auth-fail');quit(21);}";
  return runSync('docker', ['exec', mongoContainer, 'mongosh', '--quiet', '--host', '127.0.0.1', '--port', '27017', '--eval', `try { ${auth} ${script} } catch (e) { if (Number.isInteger(e.code)) print('mongo-code=' + e.code); if (e.codeName) print(e.codeName); quit(24); }`], { timeout: timeoutMs });
}

async function startDisposableMongo() {
  const presence = runSync('docker', ['image', 'inspect', mongoImage]);
  if (presence.status !== 0) throw new Error('Pinned MongoDB image is not present locally; this isolated scenario does not pull external images');
  const collision = runSync('docker', ['inspect', mongoContainer]);
  if (collision.status === 0) throw new Error('Generated disposable Mongo container name already exists');

  const mongoTemp = path.join(sandbox, 'mongo');
  mkdirSync(mongoTemp, { mode: 0o700 });
  const envFile = path.join(mongoTemp, 'mongo.env');
  const keyFile = path.join(mongoTemp, 'keyfile');
  const rootUser = 'gurach_test_root';
  const rootPassword = randomBytes(36).toString('base64url');
  const appUser = 'gurach_test_app';
  const appPassword = randomBytes(36).toString('base64url');
  const migratorUser = 'gurach_test_migrator';
  const migratorPassword = randomBytes(36).toString('base64url');
  secretsToRedact.push(rootPassword, appPassword, migratorPassword);
  writeFilePrivate(envFile, Object.entries({
    MONGO_INITDB_ROOT_USERNAME: rootUser,
    MONGO_INITDB_ROOT_PASSWORD: rootPassword,
    MONGO_INITDB_DATABASE: databaseName,
    MONGO_APP_USERNAME: appUser,
    MONGO_APP_PASSWORD: appPassword,
    MONGO_MIGRATOR_USERNAME: migratorUser,
    MONGO_MIGRATOR_PASSWORD: migratorPassword,
    MONGO_APP_DATABASE: databaseName,
  }).map(([key, value]) => `${key}=${value}`).join('\n') + '\n');
  writeFilePrivate(keyFile, `${randomBytes(768).toString('base64').replace(/=+$/, '')}\n`);
  const scriptsDir = path.join(mongoTemp, 'scripts');
  mkdirSync(scriptsDir, { mode: 0o700 });
  for (const name of ['entrypoint.sh', '01-create-app-user.js']) {
    copyFileSync(path.join(root, 'docker/mongo', name), path.join(scriptsDir, name));
    chmodSync(path.join(scriptsDir, name), 0o644);
  }

  let created = false;
  let startAttempted = false;
  const removeContainer = () => {
    if (!created) return;
    const ownership = runSync('docker', ['inspect', '--format', '{{ index .Config.Labels "gurach.prod16-run" }}', mongoContainer]);
    if (ownership.status === 0 && ownership.stdout.trim() === token) {
      runSync('docker', ['rm', '-f', mongoContainer]);
    }
  };
  try {
    startAttempted = true;
    const started = runSync('docker', [
      'run', '-d', '--name', mongoContainer, '--label', mongoLabel,
      '--env-file', envFile,
      '--volume', `${keyFile}:/run/mongo-keyfile:ro`,
      '--volume', `${path.join(scriptsDir, 'entrypoint.sh')}:/opt/mongo-entrypoint.sh:ro`,
      '--volume', `${path.join(scriptsDir, '01-create-app-user.js')}:/docker-entrypoint-initdb.d/10-create-app-user.js:ro`,
      '--entrypoint', '/bin/bash',
      '-p', '127.0.0.1::27017',
      mongoImage,
      '/opt/mongo-entrypoint.sh', 'mongod', '--bind_ip_all', '--replSet', 'rs0',
    ], { timeout: 30000 });
    if (started.status !== 0) throw new Error('Disposable MongoDB container failed to start');
    created = true;
    const binding = runChecked('docker', ['port', mongoContainer, '27017/tcp']).trim();
    const match = /^127\.0\.0\.1:(\d+)$/m.exec(binding);
    if (!match) throw new Error('Disposable MongoDB did not bind to a loopback port');
    const port = Number(match[1]);
    const deadline = Date.now() + 90000;
    let stage = 'keyfile';
    while (Date.now() < deadline) {
      if (stage === 'keyfile') {
        const probe = runSync('docker', ['exec', mongoContainer, 'bash', '-c', "test -s /tmp/mongo-keyfile && test \"$(stat -c '%U:%G:%a' /tmp/mongo-keyfile)\" = mongodb:mongodb:400"]);
        if (probe.status === 0) stage = 'pid1';
      } else if (stage === 'pid1') {
        const probe = runSync('docker', ['exec', mongoContainer, 'bash', '-c', 'test "$(cat /proc/1/comm)" = mongod']);
        if (probe.status === 0) stage = 'auth';
      } else if (stage === 'auth') {
        const probe = mongoProbe('quit(0);');
        if (probe.status === 0) stage = 'replica';
      } else if (stage === 'replica') {
        const probe = mongoProbe("try { const s=rs.status(); if(s.set!=='rs0') quit(27); } catch(e) { if(e.code!==94) throw e; const r=rs.initiate({_id:'rs0',members:[{_id:0,host:'localhost:27017'}]}); if(r.ok!==1) quit(28); } quit(0);");
        if (probe.status === 0) stage = 'primary';
      } else if (stage === 'primary') {
        const probe = mongoProbe("const s=rs.status(); if(s.set!=='rs0') quit(27); quit(s.myState===1 ? 0 : 22);");
        if (probe.status === 0) break;
      }
      await sleep(250);
    }
    if (stage !== 'primary' || Date.now() >= deadline) throw new Error(`Disposable MongoDB did not become primary (stage=${stage})`);
    const uri = `mongodb://${encodeURIComponent(appUser)}:${encodeURIComponent(appPassword)}@127.0.0.1:${port}/${databaseName}?authSource=${databaseName}&replicaSet=rs0&directConnection=true`;
    const migratorUri = `mongodb://${encodeURIComponent(migratorUser)}:${encodeURIComponent(migratorPassword)}@127.0.0.1:${port}/${databaseName}?authSource=${databaseName}&replicaSet=rs0&directConnection=true`;
    const rootUri = `mongodb://${encodeURIComponent(rootUser)}:${encodeURIComponent(rootPassword)}@127.0.0.1:${port}/admin?authSource=admin&replicaSet=rs0&directConnection=true`;
    cleanup.push(async () => {
      removeContainer();
      rmSync(mongoTemp, { recursive: true, force: true });
    });
    return { port, uri, migratorUri, rootUri, appUser, appPassword, migratorUser, migratorPassword, rootUser, rootPassword };
  } catch (error) {
    if (startAttempted && !created) {
      const ownership = runSync('docker', ['inspect', '--format', '{{ index .Config.Labels "gurach.prod16-run" }}', mongoContainer]);
      created = ownership.status === 0 && ownership.stdout.trim() === token;
    }
    removeContainer();
    rmSync(mongoTemp, { recursive: true, force: true });
    throw error;
  }
}

async function applyMigrations(mongo, staticDir, stagingDir) {
  process.env.NODE_ENV = 'development';
  process.env.MONGODB_URI = mongo.uri;
  process.env.MIGRATOR_MONGODB_URI = mongo.migratorUri;
  process.env.STATIC_DIR = staticDir;
  process.env.MEDIA_STAGING_DIR = stagingDir;
  const requireServer = createRequire(path.join(serverDir, 'package.json'));
  const { MongoClient } = requireServer('mongodb');
  const context = await import(pathToFileURL(path.join(serverDir, 'dist/scripts/lib/migration-context.js')).href);
  const runnerModule = await import(pathToFileURL(path.join(serverDir, 'dist/scripts/lib/migration-runner.js')).href);
  const registry = await import(pathToFileURL(path.join(serverDir, 'dist/scripts/migrations/registry.js')).href);
  const client = new MongoClient(mongo.migratorUri, { serverSelectionTimeoutMS: 10000 });
  try {
    await client.connect();
    const db = client.db(databaseName);
    const hello = await client.db('admin').command({ hello: 1 });
    if (!hello.isWritablePrimary || hello.setName !== 'rs0') throw new Error('Mongo replica set is not writable primary');
    const fingerprint = context.createTargetFingerprint(databaseName, hello);
    const runner = new runnerModule.MigrationRunner(db);
    let verified = 0;
    for (const migration of registry.migrationDefinitions) {
      const state = await db.collection('_gurach_migration_state').findOne({ _id: migration.id });
      if (!(state?.status === 'completed' && state.migrationVersion === migration.version && state.targetFingerprint === fingerprint)) {
        await runner.apply(migration, { targetFingerprint: fingerprint, batchSize: 100 });
      }
      const verification = await runner.verify(migration, { targetFingerprint: fingerprint, batchSize: 100 });
      if (verification.issueCount !== 0) throw new Error(`Migration verification failed: ${migration.id}`);
      verified += 1;
    }
    if (verified !== 14 || registry.migrationDefinitions.length !== 14) {
      throw new Error(`Expected 14 verified migrations, got ${verified}/${registry.migrationDefinitions.length}`);
    }
    return { fingerprint, verified, total: registry.migrationDefinitions.length };
  } finally {
    await client.close();
  }
}

function generateMedia(sandboxDir) {
  const sourceDir = path.join(sandboxDir, 'source');
  mkdirSync(sourceDir, { mode: 0o700 });
  const audio = path.join(sourceDir, 'audio.mp3');
  const cover = path.join(sourceDir, 'cover.png');
  const legacyCover = path.join(sourceDir, 'legacy.jpg');
  const legacyAudio = path.join(sourceDir, 'legacy.wav');
  const ffmpeg = process.env.FFMPEG_PATH || 'ffmpeg';
  runChecked(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2.4', '-c:a', 'libmp3lame', '-b:a', '128k', audio]);
  runChecked(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'color=c=0x269ac7:s=64x64:d=1', '-frames:v', '1', cover]);
  runChecked(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'color=c=0xaa5533:s=32x32:d=1', '-frames:v', '1', legacyCover]);
  runChecked(ffmpeg, ['-v', 'error', '-nostdin', '-y', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '55', '-c:a', 'pcm_s16le', legacyAudio]);
  for (const file of [audio, cover, legacyCover, legacyAudio]) chmodSync(file, 0o600);
  return { sourceDir, audio, cover, legacyCover, legacyAudio };
}

function startNest(env, logFile) {
  const logFd = openSync(logFile, 'w', 0o600);
  const child = spawn(process.execPath, [path.join(serverDir, 'dist/main.js')], {
    cwd: serverDir,
    env,
    stdio: ['ignore', logFd, logFd],
  });
  closeSync(logFd);
  return child;
}

async function waitForNest(port, child, logFile) {
  const deadline = Date.now() + 30000;
  let lastStatus = 'no-response';
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      const tail = redact(readFileSync(logFile, 'utf8')).slice(-2500);
      throw new Error(`Nest exited with code ${child.exitCode}: ${tail}`);
    }
    try {
      const response = await requestLoopback({ port, method: 'GET', path: '/health/ready', timeoutMs: 1000 });
      lastStatus = String(response.status);
      if (response.status === 200) return response;
    } catch (error) {
      lastStatus = error.code ?? error.message;
    }
    await sleep(150);
  }
  const tail = redact(readFileSync(logFile, 'utf8')).slice(-2500);
  throw new Error(`Nest readiness timeout (last=${lastStatus}): ${tail}`);
}

async function waitForProxyReady() {
  const deadline = Date.now() + 15000;
  let last = 'no-response';
  while (Date.now() < deadline) {
    try {
      const response = await proxyRequest('GET', '/static/audio/prod16-ready-probe');
      if (response.status === 404) return;
      last = String(response.status);
    } catch (error) {
      last = error.code ?? error.message;
    }
    await sleep(100);
  }
  throw new Error(`HTTPS proxy did not become ready (last=${last})`);
}

function assertNoStore(response, label) {
  const cacheControl = String(response.headers['cache-control'] ?? '');
  assert.match(cacheControl, /private/, `${label}: Cache-Control must be private`);
  assert.match(cacheControl, /no-store/, `${label}: Cache-Control must be no-store`);
}

function assertNoBodyMismatch(response, expected) {
  assert.ok(!response.body.equals(expected), 'private original bytes were exposed');
}

async function main() {
  if (!Number.isInteger(apiPort) || apiPort < 1 || apiPort > 65535) throw new Error('Invalid PROD16_API_PORT');
  if (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) throw new Error('Invalid PROD16_PROXY_PORT');
  await checkPortFree(apiPort, 'API');
  await checkPortFree(proxyPort, 'proxy');
  const ingressModules = {
    config: path.join(root, 'scripts/ingress/config.mjs'),
    proxy: path.join(root, 'scripts/ingress/proxy.mjs'),
    serve: path.join(root, 'scripts/ingress/serve.mjs'),
    pki: path.join(root, 'scripts/ingress/stand-pki.mjs'),
  };
  const missingModule = Object.values(ingressModules).find((file) => !existsSync(file));
  if (missingModule) {
    throw new Error(`PROD-05 ingress module is missing (${path.relative(root, missingModule)}). Merge PROD-05 or run in an overlay verification copy; no duplicate local proxy is bundled.`);
  }
  if (!existsSync(path.join(serverDir, 'dist/main.js'))) {
    throw new Error('server/dist/main.js is missing; run npm ci --prefix server && npm run build --prefix server');
  }
  sandbox = mkdtempSync(path.join(os.tmpdir(), 'gurach-prod16-'));
  chmodSync(sandbox, 0o700);
  const staticDir = path.join(sandbox, 'static');
  const stagingDir = path.join(sandbox, 'media-staging');
  const dataDir = path.join(sandbox, 'data');
  for (const dir of [staticDir, stagingDir, dataDir]) mkdirSync(dir, { mode: 0o700 });
  mkdirSync(path.join(staticDir, 'audio'), { mode: 0o700 });
  mkdirSync(path.join(staticDir, 'picture'), { mode: 0o700 });
  mkdirSync(path.join(stagingDir, 'originals'), { mode: 0o700 });

  const keyringFile = path.join(sandbox, 'field-keyring.json');
  const keyring = { active: 'prod16-k1', keys: { 'prod16-k1': randomBytes(32).toString('hex') } };
  writeFilePrivate(keyringFile, JSON.stringify(keyring));
  secretsToRedact.push(keyring.keys['prod16-k1']);

  const media = generateMedia(sandbox);
  secretsToRedact.push(adminPassword);
  const cacheStub = await startCacheStub();
  cleanup.push(async () => new Promise((resolve) => cacheStub.server.close(() => resolve())));
  const mongo = await startDisposableMongo();
  const migrationState = await applyMigrations(mongo, staticDir, stagingDir);

  const nestEnv = {
    ...process.env,
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: String(apiPort),
    MONGODB_URI: mongo.uri,
    PUBLIC_URL: proxyUrl,
    CORS_ORIGINS: `${ALLOWED_ORIGIN},http://127.0.0.1:${harnessPort}`,
    CACHE_EVENT_URL: `http://127.0.0.1:${cacheStub.port}/api/internal/cache-events`,
    CACHE_EVENT_SECRET: cacheSecret,
    FIELD_ENCRYPTION_KEYRING_FILE: keyringFile,
    STATIC_DIR: staticDir,
    MEDIA_STAGING_DIR: stagingDir,
    MAINTENANCE_POLL_INTERVAL_MS: '60000',
    THROTTLE_LIMIT: '10000',
    THROTTLE_LISTEN_LIMIT: '10000',
    PUBLIC_REGISTRATION_ENABLED: 'false',
  };
  secretsToRedact.push(cacheSecret);
  const nestLog = path.join(sandbox, 'nest.log');
  const nest = startNest(nestEnv, nestLog);
  cleanup.push(async () => {
    if (nest.exitCode === null) {
      nest.kill('SIGTERM');
      await Promise.race([new Promise((resolve) => nest.once('exit', resolve)), sleep(3000)]);
      if (nest.exitCode === null) nest.kill('SIGKILL');
    }
  });

  // Start the actual PROD-05 ingress module from the repository with a
  // generated local-stand config and synthetic PKI. No duplicate proxy exists.
  const { generateStandPki } = await import(pathToFileURL(ingressModules.pki).href);
  const { validateIngressConfig } = await import(pathToFileURL(ingressModules.config).href);
  const pki = generateStandPki(path.join(sandbox, 'ingress-pki'), { publicHost: proxyHost });
  const edgeSecretFile = path.join(sandbox, 'ingress-edge.secret');
  writeFilePrivate(edgeSecretFile, `${randomBytes(36).toString('base64url')}\n`);
  const ingressConfig = {
    version: 1,
    environment: 'local-stand',
    listeners: { https: { host: '127.0.0.1', port: proxyPort } },
    tls: {
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      certificates: [{ host: proxyHost, certFile: pki.app.certFile, keyFile: pki.app.keyFile, renewBeforeDays: 14 }],
      hsts: { enabled: true, maxAgeSeconds: 300, includeSubDomains: false, preload: false },
      renewalCheckIntervalMs: 0,
    },
    edgeSecretFile,
    upstreams: {
      nest: { protocol: 'http', host: '127.0.0.1', port: apiPort },
      next: { protocol: 'http', host: '127.0.0.1', port: apiPort },
    },
    internalPolicy: { allowInsecureLoopback: true },
    routes: [
      { id: 'media-audio', action: 'proxy', pathPrefix: '/static/audio/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
      { id: 'media-picture', action: 'proxy', pathPrefix: '/static/picture/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
      { id: 'deny-internal', action: 'reject', pathPrefix: '/api/internal', status: 404 },
      { id: 'deny-health', action: 'reject', pathPrefix: '/health', status: 404 },
      { id: 'deny-metrics', action: 'reject', pathPrefix: '/metrics', status: 404 },
      { id: 'deny-other-static', action: 'reject', pathPrefix: '/static/', status: 404 },
      { id: 'bff-upload', action: 'proxy', pathPrefix: '/api/tracks', methods: ['POST'], upstream: 'next', streaming: true, maxRequestBodyBytes: 68157440 },
      { id: 'bff', action: 'proxy', pathPrefix: '/api/', methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], upstream: 'next', streaming: true, maxRequestBodyBytes: 1048576 },
      { id: 'web', action: 'proxy', pathPrefix: '/', methods: ['GET', 'HEAD'], upstream: 'next', streaming: true, maxRequestBodyBytes: 0 },
    ],
    limits: { maxConnections: 64, maxConcurrentRequests: 32, maxHeaderBytes: 16384, upstreamTimeoutMs: 30000, requestTimeoutMs: 30000, shutdownTimeoutMs: 5000 },
  };
  validateIngressConfig(ingressConfig);
  const ingressConfigFile = path.join(sandbox, 'ingress.config.json');
  writeFileSync(ingressConfigFile, `${JSON.stringify(ingressConfig, null, 2)}\n`, { mode: 0o600 });
  chmodSync(ingressConfigFile, 0o600);
  proxyCaBuffer = readFileSync(pki.publicCa.certFile);
  ingressHashes = {
    'scripts/ingress/proxy.mjs': sha256File(ingressModules.proxy),
    'scripts/ingress/config.mjs': sha256File(ingressModules.config),
    'scripts/ingress/serve.mjs': sha256File(ingressModules.serve),
  };
  const proxyLog = path.join(sandbox, 'ingress-proxy.log');
  const proxyLogFd = openSync(proxyLog, 'w', 0o600);
  const proxyChild = spawn(process.execPath, [ingressModules.serve, '--config', ingressConfigFile], {
    cwd: root,
    detached: true,
    stdio: ['ignore', proxyLogFd, proxyLogFd],
  });
  closeSync(proxyLogFd);
  cleanup.push(async () => {
    if (proxyChild.exitCode === null) {
      try { process.kill(-proxyChild.pid, 'SIGTERM'); } catch { proxyChild.kill('SIGTERM'); }
      await Promise.race([new Promise((resolve) => proxyChild.once('exit', resolve)), sleep(3000)]);
      if (proxyChild.exitCode === null) {
        try { process.kill(-proxyChild.pid, 'SIGKILL'); } catch { proxyChild.kill('SIGKILL'); }
      }
    }
  });

  await waitForNest(apiPort, nest, nestLog);
  await waitForProxyReady();

  const provision = runSync(process.execPath, ['dist/scripts/auth-provision.js', adminUsername, 'Prod16 Admin', 'admin', databaseName], {
    cwd: serverDir,
    env: nestEnv,
    input: adminPassword,
    encoding: 'utf8',
    timeout: 30000,
  });
  if (provision.status !== 0) throw new Error(`Synthetic admin provisioning failed: ${redact(provision.stderr).slice(0, 500)}`);
  const login = await apiRequest('POST', '/auth/login', { json: true, body: { username: adminUsername, password: adminPassword } });
  assert.equal(login.status, 200, `login failed: ${login.status}`);
  const loginBody = JSON.parse(login.text);
  const authToken = loginBody.token;
  const adminId = loginBody.user.id;
  secretsToRedact.push(authToken);

  // PROD-08 requires personal MFA enrollment and fresh confirmation before
  // operator moderation. Enroll the synthetic admin, then use one-time
  // recovery codes to request fresh confirmation tokens per dangerous action.
  const setupMfa = await apiRequest('POST', '/auth/mfa/setup', {
    token: authToken, json: true, body: { password: adminPassword },
  });
  assert.equal(setupMfa.status, 200, `MFA setup failed: ${setupMfa.status} ${setupMfa.text}`);
  const mfaSecret = JSON.parse(setupMfa.text).secret;
  secretsToRedact.push(mfaSecret);
  const { totpCode } = await import(pathToFileURL(path.join(serverDir, 'dist/auth/mfa.service.js')).href);
  const enableMfa = await apiRequest('POST', '/auth/mfa/enable', {
    token: authToken, json: true, body: { code: totpCode(mfaSecret, Math.floor(Date.now() / 30_000)) },
  });
  assert.equal(enableMfa.status, 200, `MFA enrollment failed: ${enableMfa.status} ${enableMfa.text}`);
  const enabledMfa = JSON.parse(enableMfa.text);
  assert.equal(enabledMfa.mfaEnabled, true);
  const adminRecoveryCodes = enabledMfa.recoveryCodes;
  assert.ok(Array.isArray(adminRecoveryCodes) && adminRecoveryCodes.length >= 4);
  secretsToRedact.push(...adminRecoveryCodes);
  let recoveryCodeIndex = 0;
  async function adminConfirmation() {
    const code = adminRecoveryCodes[recoveryCodeIndex++];
    assert.ok(code, 'synthetic admin recovery code available');
    const confirmed = await apiRequest('POST', '/auth/confirm', {
      token: authToken, json: true, body: { password: adminPassword, code },
    });
    assert.equal(confirmed.status, 200, `admin confirmation failed: ${confirmed.status} ${confirmed.text}`);
    const confirmationToken = JSON.parse(confirmed.text).confirmationToken;
    secretsToRedact.push(confirmationToken);
    return { 'x-gurach-confirm': confirmationToken };
  }

  // Insert a synthetic legacy active track with an old WAV format and JPEG cover.
  const legacyAudioName = `${randomUUID()}.wav`;
  const legacyPictureName = `${randomUUID()}.jpg`;
  const legacyAudioBytes = readFileSync(media.legacyAudio);
  const legacyPictureBytes = readFileSync(media.legacyCover);
  writeFileSync(path.join(staticDir, 'audio', legacyAudioName), legacyAudioBytes, { mode: 0o600 });
  writeFileSync(path.join(staticDir, 'picture', legacyPictureName), legacyPictureBytes, { mode: 0o600 });
  chmodSync(path.join(staticDir, 'audio', legacyAudioName), 0o600);
  chmodSync(path.join(staticDir, 'picture', legacyPictureName), 0o600);
  const requireServer = createRequire(path.join(serverDir, 'package.json'));
  const { MongoClient, ObjectId } = requireServer('mongodb');
  const mongoClient = new MongoClient(mongo.uri, { serverSelectionTimeoutMS: 10000 });
  await mongoClient.connect();
  cleanup.push(async () => mongoClient.close().catch(() => undefined));
  const db = mongoClient.db(databaseName);
  const legacyTrackId = new ObjectId();
  await db.collection('tracks').insertOne({
    _id: legacyTrackId,
    lifecycle: 'active',
    name: 'Prod16 Legacy WAV',
    artist: 'Synthetic Artist',
    audio: legacyAudioName,
    picture: legacyPictureName,
    duration: 55,
    listens: 0,
    ownerId: new ObjectId(adminId),
    publishedAt: new Date(),
    commentWriteRevision: 0,
  });
  await db.collection('comments').insertOne({
    track_id: legacyTrackId,
    username: 'Synthetic Listener',
    text: 'Synthetic moderation comment',
    rating: 8,
    createdAt: new Date(),
  });

  await step('ready-and-login-through-isolated-stack', async () => {
    const direct = await requestLoopback({ port: apiPort, path: '/health/ready' });
    assert.equal(direct.status, 200);
    assert.equal(JSON.parse(direct.text).status, 'ok');
    return `ready 200, proxy=repo-prod05-ingress tlsVerify=${Boolean(proxyCaBuffer)}, migrations ${migrationState.verified}/${migrationState.total}, runtime/migrator roles active`;
  });

  await step('legacy-wav-delivery-mime-head-get-range-416-cors', async () => {
    const pathAudio = `/static/audio/${legacyAudioName}`;
    const head = await proxyRequest('HEAD', pathAudio);
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-type'], 'audio/wav');
    assert.equal(Number(head.headers['content-length']), legacyAudioBytes.length);
    assert.equal(head.body.length, 0);
    assert.equal(head.headers['accept-ranges'], 'bytes');
    assertNoStore(head, 'legacy HEAD');
    const full = await proxyRequest('GET', pathAudio);
    assert.equal(full.status, 200);
    assert.equal(full.headers['content-type'], 'audio/wav');
    assert.ok(full.body.equals(legacyAudioBytes));
    assertNoStore(full, 'legacy GET');
    const range = await proxyRequest('GET', pathAudio, { headers: { range: 'bytes=0-15' } });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-range'], `bytes 0-15/${legacyAudioBytes.length}`);
    assert.equal(range.headers['content-length'], '16');
    assert.equal(range.headers['accept-ranges'], 'bytes');
    assert.ok(range.body.equals(legacyAudioBytes.subarray(0, 16)));
    assertNoStore(range, 'legacy range');
    const headRange = await proxyRequest('HEAD', pathAudio, { headers: { range: 'bytes=4-11' } });
    assert.ok([200, 206].includes(headRange.status));
    const unsatisfiable = await proxyRequest('GET', pathAudio, { headers: { range: `bytes=${legacyAudioBytes.length + 10}-` } });
    assert.equal(unsatisfiable.status, 416);
    assert.equal(unsatisfiable.headers['content-range'], `bytes */${legacyAudioBytes.length}`);
    assertNoStore(unsatisfiable, 'legacy 416');
    const cors = await proxyRequest('GET', pathAudio, { headers: { origin: ALLOWED_ORIGIN, range: 'bytes=0-3' } });
    assert.equal(cors.status, 206);
    assert.equal(cors.headers['access-control-allow-origin'], ALLOWED_ORIGIN);
    assert.match(String(cors.headers['access-control-expose-headers'] ?? ''), /Content-Range/i);
    assert.match(String(cors.headers['access-control-expose-headers'] ?? ''), /Accept-Ranges/i);
    const deniedOrigin = await proxyRequest('GET', pathAudio, { headers: { origin: 'https://denied.invalid' } });
    assert.ok(!deniedOrigin.headers['access-control-allow-origin'] || deniedOrigin.headers['access-control-allow-origin'] !== 'https://denied.invalid');
    const cover = await proxyRequest('GET', `/static/picture/${legacyPictureName}`);
    assert.equal(cover.status, 200);
    assert.equal(cover.headers['content-type'], 'image/jpeg');
    assert.ok(cover.body.equals(legacyPictureBytes));
    assertNoStore(cover, 'legacy cover');
    return 'audio/wav, image/jpeg, GET/HEAD/206/416, Content-Range, CORS and private no-store verified through HTTPS proxy';
  });

  await step('download-attachment-and-old-url-access', async () => {
    const download = await proxyRequest('GET', `/static/audio/${legacyAudioName}?download=${legacyTrackId.toHexString()}`);
    assert.equal(download.status, 200);
    const legacyDisposition = String(download.headers['content-disposition'] ?? '');
    assert.match(legacyDisposition, /^attachment;/);
    assert.ok(legacyDisposition.includes('Prod16 Legacy WAV - Synthetic Artist.wav') || legacyDisposition.includes(encodeURIComponent('Prod16 Legacy WAV - Synthetic Artist.wav')), legacyDisposition);
    assert.ok(download.body.equals(legacyAudioBytes));
    assertNoStore(download, 'download');
    const invalid = await proxyRequest('GET', `/static/audio/${legacyAudioName}?download=not-an-id`);
    assert.equal(invalid.status, 400);
    return 'attachment disposition and bounded download identity verified';
  });

  // Start an in-flight range response, pause it, then unpublish during playback.
  await step('moderation-in-flight-and-next-online-request', async () => {
    const pathAudio = `/static/audio/${legacyAudioName}`;
    const rangeEnd = Math.min(legacyAudioBytes.length - 1, 1024 * 1024 - 1);
    let firstResolve;
    const firstPromise = new Promise((resolve) => { firstResolve = resolve; });
    let endResolve;
    let endReject;
    const endPromise = new Promise((resolve, reject) => { endResolve = resolve; endReject = reject; });
    const chunks = [];
    let pausedResponse;
    let resumePaused;
    const resumePromise = new Promise((resolve) => { resumePaused = resolve; });
    const req = https.request({
      host: proxyConnectHost,
      port: Number(new URL(proxyUrl).port),
      method: 'GET',
      path: pathAudio,
      headers: { range: `bytes=0-${rangeEnd}`, ...(proxyHostHeader ? { host: proxyHostHeader } : {}) },
      servername: proxyHost,
      rejectUnauthorized: Boolean(proxyCaCa()),
      ...(proxyCaCa() ? { ca: proxyCaCa() } : {}),
      timeout: 15000,
    }, (res) => {
      pausedResponse = res;
      res.on('data', (chunk) => {
        chunks.push(chunk);
        if (chunks.length === 1) {
          res.pause();
          firstResolve({ status: res.statusCode, headers: res.headers });
        }
      });
      res.on('end', () => endResolve(Buffer.concat(chunks)));
      res.on('error', endReject);
      void resumePromise.then(() => res.resume());
    });
    req.on('error', endReject);
    req.end();
    const firstResponse = await firstPromise;
    assert.equal(firstResponse.status, 206);
    assert.equal(firstResponse.headers['content-range'], `bytes 0-${rangeEnd}/${legacyAudioBytes.length}`);
    const unpublish = await apiRequest('POST', `/tracks/${legacyTrackId.toHexString()}/unpublish`, {
      token: authToken,
      headers: await adminConfirmation(),
      json: true,
      body: { reason: 'PROD-16 synthetic moderation drill' },
    });
    assert.equal(unpublish.status, 202, `unpublish failed: ${unpublish.status} ${unpublish.text}`);
    assert.ok(existsSync(path.join(staticDir, 'audio', legacyAudioName)), 'file should remain until cleanup worker runs');
    const afterHead = await proxyRequest('HEAD', pathAudio);
    assert.equal(afterHead.status, 404);
    assertNoStore(afterHead, 'moderation HEAD');
    const afterGet = await proxyRequest('GET', pathAudio, { headers: { range: 'bytes=0-15' } });
    assert.equal(afterGet.status, 404);
    const afterCover = await proxyRequest('GET', `/static/picture/${legacyPictureName}`);
    assert.equal(afterCover.status, 404);
    const afterDownload = await proxyRequest('GET', `/static/audio/${legacyAudioName}?download=${legacyTrackId.toHexString()}`);
    assert.equal(afterDownload.status, 404);
    const detail = await apiRequest('GET', `/tracks/${legacyTrackId.toHexString()}`);
    assert.equal(detail.status, 404);
    assert.ok(pausedResponse);
    resumePaused();
    const fullBody = await endPromise;
    assert.ok(fullBody.equals(legacyAudioBytes.subarray(0, rangeEnd + 1)), 'in-flight bytes changed after moderation');
    return `in-flight range completed (${rangeEnd + 1} bytes); subsequent HEAD/GET/cover/download are 404 with no-store`;
  });

  await step('cleanup-legacy-moderation-deletes-media-and-comments', async () => {
    const maintenance = await runAsync(process.execPath, ['dist/scripts/maintenance-once.js'], { cwd: serverDir, env: nestEnv, encoding: 'utf8', timeout: 30000 });
    assert.equal(maintenance.status, 0, `maintenance failed: ${redact(`${maintenance.stdout}\n${maintenance.stderr}`).slice(0, 800)}`);
    assert.equal(existsSync(path.join(staticDir, 'audio', legacyAudioName)), false);
    assert.equal(existsSync(path.join(staticDir, 'picture', legacyPictureName)), false);
    const doc = await db.collection('tracks').findOne({ _id: legacyTrackId });
    assert.equal(doc.lifecycle, 'deleted');
    assert.equal(await db.collection('comments').countDocuments({ track_id: legacyTrackId }), 0);
    const operation = await db.collection('mediaoperations').findOne({ kind: 'delete', trackId: legacyTrackId });
    assert.equal(operation.state, 'done');
    assert.ok(cacheStub.events.some((item) => item.event?.type === 'track.deleted' && item.event?.trackId === legacyTrackId.toHexString()));
    const afterDelete = await proxyRequest('GET', `/static/audio/${legacyAudioName}`);
    assert.equal(afterDelete.status, 404);
    return 'deleted lifecycle, media/comment removal, cache event delivery and 404 verified';
  });

  let uploaded;
  await step('background-upload-publishes-compatible-public-media-and-retains-private-original', async () => {
    const form = multipart({ name: 'Prod16 Background Track', artist: 'Synthetic Artist' }, [
      { field: 'audio', filename: 'audio.mp3', contentType: 'audio/mpeg', data: readFileSync(media.audio) },
      { field: 'picture', filename: 'cover.png', contentType: 'image/png', data: readFileSync(media.cover) },
    ]);
    const accepted = await apiRequest('POST', '/tracks/uploads', {
      token: authToken,
      headers: { 'content-type': form.contentType },
      body: form.body,
    });
    assert.equal(accepted.status, 202, `upload enqueue failed: ${accepted.status} ${accepted.text}`);
    const acceptedBody = JSON.parse(accepted.text);
    const operationId = acceptedBody.operationId;
    const trackId = acceptedBody.trackId;
    assert.match(operationId, /^[a-f0-9-]{36}$/i);
    assert.match(trackId, /^[a-f0-9]{24}$/i);
    const operationPath = path.join(stagingDir, operationId);
    assert.equal(mode(operationPath), 0o700, 'staging operation dir must be owner-only 0700');
    for (const name of ['audio.upload', 'picture.upload', 'operation.json']) {
      assert.ok(existsSync(path.join(operationPath, name)), `staging file missing: ${name}`);
    }
    assert.equal(mode(path.join(operationPath, 'audio.upload')), 0o600);
    assert.equal(mode(path.join(operationPath, 'picture.upload')), 0o600);
    assert.equal(sha256File(path.join(operationPath, 'audio.upload')), sha256File(media.audio));
    assert.equal(sha256File(path.join(operationPath, 'picture.upload')), sha256File(media.cover));
    assert.ok(realpathSync(stagingDir) !== realpathSync(staticDir));
    assert.ok(!realpathSync(stagingDir).startsWith(`${realpathSync(staticDir)}${path.sep}`), 'staging dir must be outside public static root');
    assert.deepEqual(listFiles(path.join(staticDir, 'audio')).filter((name) => name.includes(operationId)), []);

    const maintenance = await runAsync(process.execPath, ['dist/scripts/maintenance-once.js'], { cwd: serverDir, env: nestEnv, encoding: 'utf8', timeout: 45000 });
    assert.equal(maintenance.status, 0, `maintenance failed: ${redact(`${maintenance.stdout}\n${maintenance.stderr}`).slice(0, 800)}`);
    const status = await apiRequest('GET', `/tracks/uploads/${operationId}`, { token: authToken });
    assert.equal(status.status, 200);
    assert.equal(JSON.parse(status.text).status, 'published');
    const detail = await apiRequest('GET', `/tracks/${trackId}`);
    assert.equal(detail.status, 200);
    const body = JSON.parse(detail.text);
    const audioPath = new URL(body.audio).pathname;
    const picturePath = new URL(body.picture).pathname;
    assert.ok(body.audio.startsWith(`${publicOrigin}/static/audio/`), `audio URL must use public proxy origin: ${body.audio}`);
    assert.ok(body.picture.startsWith(`${publicOrigin}/static/picture/`), `picture URL must use public proxy origin: ${body.picture}`);
    const audioName = path.basename(audioPath);
    const pictureName = path.basename(picturePath);
    const publicAudio = path.join(staticDir, 'audio', audioName);
    const publicPicture = path.join(staticDir, 'picture', pictureName);
    assert.ok(existsSync(publicAudio) && existsSync(publicPicture));
    assert.equal(mode(publicAudio), 0o600);
    assert.equal(mode(publicPicture), 0o600);
    assert.deepEqual(listFiles(path.join(staticDir)).filter((name) => name.includes('.pending-')), []);
    assert.equal(sha256File(path.join(operationPath, 'audio.upload')), sha256File(media.audio));
    assert.equal(sha256File(path.join(operationPath, 'picture.upload')), sha256File(media.cover));
    assert.deepEqual(listFiles(operationPath).filter((name) => /\.mp3$/i.test(name)), []);
    const activation = await db.collection('mediaoperations').findOne({ operationId });
    assert.equal(activation.state, 'done');
    assert.equal(activation.result, 'published');
    assert.ok(cacheStub.events.some((item) => item.event?.type === 'track.activated' && item.event?.trackId === trackId));
    uploaded = { operationId, trackId, body, audioPath, picturePath, audioName, pictureName, operationPath, publicAudio, publicPicture };
    return `published MP3/cover with 0600 modes, private original retained outside static, no pending temp files`;
  });

  await step('new-media-delivery-mime-head-get-range-416-cors-download-thumbnail', async () => {
    const publicAudioBytes = readFileSync(uploaded.publicAudio);
    const publicPictureBytes = readFileSync(uploaded.publicPicture);
    assert.equal(uploaded.body.audio, `${publicOrigin}${uploaded.audioPath}`);
    const head = await proxyRequest('HEAD', uploaded.audioPath);
    assert.equal(head.status, 200);
    assert.equal(head.headers['content-type'], 'audio/mpeg');
    assert.equal(Number(head.headers['content-length']), publicAudioBytes.length);
    assert.equal(head.body.length, 0);
    assert.equal(head.headers['accept-ranges'], 'bytes');
    assertNoStore(head, 'public audio HEAD');
    const get = await proxyRequest('GET', uploaded.audioPath);
    assert.equal(get.status, 200);
    assert.equal(get.headers['content-type'], 'audio/mpeg');
    assert.ok(get.body.equals(publicAudioBytes));
    assertNoStore(get, 'public audio GET');
    const start = 10;
    const end = Math.min(publicAudioBytes.length - 1, 109);
    const range = await proxyRequest('GET', uploaded.audioPath, { headers: { range: `bytes=${start}-${end}` } });
    assert.equal(range.status, 206);
    assert.equal(range.headers['content-range'], `bytes ${start}-${end}/${publicAudioBytes.length}`);
    assert.equal(Number(range.headers['content-length']), end - start + 1);
    assert.ok(range.body.equals(publicAudioBytes.subarray(start, end + 1)));
    assertNoStore(range, 'public audio range');
    const tailStart = Math.max(0, publicAudioBytes.length - 7);
    const tail = await proxyRequest('GET', uploaded.audioPath, { headers: { range: `bytes=${tailStart}-` } });
    assert.equal(tail.status, 206);
    assert.equal(tail.headers['content-range'], `bytes ${tailStart}-${publicAudioBytes.length - 1}/${publicAudioBytes.length}`);
    assert.ok(tail.body.equals(publicAudioBytes.subarray(tailStart)));
    const unsatisfiable = await proxyRequest('GET', uploaded.audioPath, { headers: { range: `bytes=${publicAudioBytes.length + 50}-` } });
    assert.equal(unsatisfiable.status, 416);
    assert.equal(unsatisfiable.headers['content-range'], `bytes */${publicAudioBytes.length}`);
    assertNoStore(unsatisfiable, 'public audio 416');
    const wrongRange = await proxyRequest('GET', uploaded.audioPath, { headers: { range: 'bytes=abc' } });
    assert.ok([200, 416].includes(wrongRange.status));
    const cors = await proxyRequest('GET', uploaded.audioPath, { headers: { origin: ALLOWED_ORIGIN, range: 'bytes=0-7' } });
    assert.equal(cors.status, 206);
    assert.equal(cors.headers['access-control-allow-origin'], ALLOWED_ORIGIN);
    assert.match(String(cors.headers['access-control-expose-headers'] ?? ''), /Content-Range/i);
    const download = await proxyRequest('GET', `${uploaded.audioPath}?download=${uploaded.trackId}`);
    assert.equal(download.status, 200);
    const newDisposition = String(download.headers['content-disposition'] ?? '');
    assert.match(newDisposition, /^attachment;/);
    assert.ok(newDisposition.includes('Prod16 Background Track - Synthetic Artist.mp3') || newDisposition.includes(encodeURIComponent('Prod16 Background Track - Synthetic Artist.mp3')), newDisposition);
    assert.ok(download.body.equals(publicAudioBytes));
    const cover = await proxyRequest('GET', uploaded.picturePath);
    assert.equal(cover.status, 200);
    assert.equal(cover.headers['content-type'], 'image/png');
    assert.ok(cover.body.equals(publicPictureBytes));
    assertNoStore(cover, 'public picture');
    const coverHead = await proxyRequest('HEAD', uploaded.picturePath);
    assert.equal(coverHead.status, 200);
    assert.equal(Number(coverHead.headers['content-length']), publicPictureBytes.length);
    assert.equal(coverHead.body.length, 0);
    const thumb = await proxyRequest('GET', `${uploaded.picturePath}?size=96`);
    assert.equal(thumb.status, 200);
    assert.equal(thumb.headers['content-type'], 'image/webp');
    assert.ok(thumb.body.length > 0 && thumb.body.length < publicPictureBytes.length + 4096);
    assert.equal(thumb.body.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(thumb.body.subarray(8, 12).toString('ascii'), 'WEBP');
    assertNoStore(thumb, 'thumbnail');
    const thumbHead = await proxyRequest('HEAD', `${uploaded.picturePath}?size=96`);
    assert.equal(thumbHead.status, 200);
    assert.equal(thumbHead.headers['content-type'], 'image/webp');
    assert.equal(thumbHead.body.length, 0);
    const badSize = await proxyRequest('GET', `${uploaded.picturePath}?size=100`);
    assert.equal(badSize.status, 400);
    return 'GET/HEAD/206/416, tail range, CORS, download attachment, PNG cover and WebP thumbnail verified';
  });

  await step('private-originals-and-paths-not-exposed', async () => {
    const originalAudio = readFileSync(path.join(uploaded.operationPath, 'audio.upload'));
    const originalPicture = readFileSync(path.join(uploaded.operationPath, 'picture.upload'));
    const forbiddenPaths = [
      `/media-staging/${uploaded.operationId}/audio.upload`,
      `/media-staging/${uploaded.operationId}/picture.upload`,
      `/staging/${uploaded.operationId}/audio.upload`,
      `/.local/media-staging/${uploaded.operationId}/audio.upload`,
      `/static/../media-staging/${uploaded.operationId}/audio.upload`,
      `/static/..%2fmedia-staging%2f${uploaded.operationId}%2faudio.upload`,
      `/static/audio/..%2f..%2fmedia-staging%2f${uploaded.operationId}%2faudio.upload`,
      `/static/${encodeURIComponent(`../${path.basename(stagingDir)}`)}/${uploaded.operationId}/audio.upload`,
      `/static/audio/${uploaded.operationId}/audio.upload`,
      `/static/picture/${uploaded.operationId}/picture.upload`,
      `/static/audio/${uploaded.audioName}?download=not-a-valid-id`,
    ];
    const statuses = [];
    for (const requestPath of forbiddenPaths) {
      const response = await proxyRequest('GET', requestPath);
      statuses.push(`${requestPath.split('?')[0]}->${response.status}`);
      assert.notEqual(response.status, 200, `private path unexpectedly served: ${requestPath}`);
      assertNoBodyMismatch(response, originalAudio);
      assertNoBodyMismatch(response, originalPicture);
    }
    // Public static URL must stay inaccessible if a proxy tries to serve the static directory directly.
    assert.equal(mode(path.join(uploaded.operationPath, 'audio.upload')), 0o600);
    assert.equal(mode(path.join(uploaded.operationPath, 'picture.upload')), 0o600);
    assert.equal(mode(uploaded.operationPath), 0o700);
    assert.equal(mode(stagingDir), 0o700);
    assert.ok(!realpathSync(stagingDir).startsWith(`${realpathSync(staticDir)}${path.sep}`));
    return `${forbiddenPaths.length} private/original/traversal probes denied; staging root/operation/files keep 0700/0700/0600`;
  });

  let browserResult = null;
  if (!noBrowser) {
    try {
      const browserModule = await import(pathToFileURL(path.join(root, 'scripts/lib/browser-offline-check.mjs')).href);
      browserResult = await browserModule.runBrowserOfflineCheck({
        proxyUrl,
        proxyCa: proxyCaCa(),
        proxyConnectHost,
        proxyHost,
        workerScriptPath: path.join(root, 'client/public/audio-cache-worker.js'),
        harnessPort,
        mediaPath: uploaded.audioPath,
        expectedBytes: readFileSync(uploaded.publicAudio),
        triggerDeletion: async () => {
          const deletion = await apiRequest('DELETE', `/tracks/${uploaded.trackId}`, {
            token: authToken, headers: await adminConfirmation(),
          });
          assert.equal(deletion.status, 202, `delete failed: ${deletion.status} ${deletion.text}`);
          return deletion;
        },
      });
      checks.push({ name: 'browser-offline-cache-during-deletion', status: 'pass', detail: browserResult.detail });
    } catch (error) {
      if (error.message.startsWith('SKIP:')) {
        checks.push({ name: 'browser-offline-cache-during-deletion', status: 'skip', detail: error.message });
        if (requireBrowser) throw new Error(error.message);
      } else {
        throw error;
      }
    }
  } else {
    checks.push({ name: 'browser-offline-cache-during-deletion', status: 'skip', detail: 'SKIP: --no-browser' });
    if (requireBrowser) throw new Error('Browser check is required but --no-browser was requested');
  }

  await step('cleanup-deletion-removes-public-media-private-original-and-quota', async () => {
    const recordBefore = await db.collection('tracks').findOne({ _id: new ObjectId(uploaded.trackId) });
    assert.ok(recordBefore, 'uploaded track missing');
    if (recordBefore.lifecycle === 'active') {
      const deletion = await apiRequest('DELETE', `/tracks/${uploaded.trackId}`, {
        token: authToken, headers: await adminConfirmation(),
      });
      assert.equal(deletion.status, 202, `delete failed: ${deletion.status} ${deletion.text}`);
    }
    const immediateHead = await proxyRequest('HEAD', uploaded.audioPath);
    assert.equal(immediateHead.status, 404);
    const maintenance = await runAsync(process.execPath, ['dist/scripts/maintenance-once.js'], { cwd: serverDir, env: nestEnv, timeout: 30000 });
    assert.equal(maintenance.status, 0, `cleanup maintenance failed: ${redact(`${maintenance.stdout}\n${maintenance.stderr}`).slice(0, 800)}`);
    assert.equal(existsSync(uploaded.publicAudio), false);
    assert.equal(existsSync(uploaded.publicPicture), false);
    assert.equal(existsSync(uploaded.operationPath), false);
    const finalTrack = await db.collection('tracks').findOne({ _id: new ObjectId(uploaded.trackId) });
    assert.equal(finalTrack.lifecycle, 'deleted');
    const user = await db.collection('users').findOne({ username: adminUsername });
    assert.equal((user.quotaEntries ?? []).filter((entry) => entry.trackId?.toString() === uploaded.trackId).length, 0);
    const deleteOperation = await db.collection('mediaoperations').findOne({ kind: 'delete', trackId: new ObjectId(uploaded.trackId) });
    assert.equal(deleteOperation.state, 'done');
    assert.ok(cacheStub.events.some((item) => item.event?.type === 'track.deleted' && item.event?.trackId === uploaded.trackId));
    const oldUrl = await proxyRequest('GET', uploaded.audioPath, { headers: { range: 'bytes=0-15' } });
    assert.equal(oldUrl.status, 404);
    assertNoStore(oldUrl, 'deleted media');
    if (!browserResult) {
      // Without a browser, exercise deletion path here directly.
    }
    return 'public MP3/cover, retained private original operation dir and quota entry removed; old URL 404';
  });

  if (keep) checks.push({ name: 'sandbox-kept', status: 'pass', detail: sandbox });
}

let failure = null;
try {
  await main();
} catch (error) {
  failure = error;
  checks.push({ name: `FAILED:${currentStep}`, status: 'fail', detail: redact(error.stack ?? error.message).slice(0, 4000) });
} finally {
  for (const task of cleanup.reverse()) {
    try { await task(); } catch { /* best-effort isolated cleanup */ }
  }
  if (sandbox && !keep) rmSync(sandbox, { recursive: true, force: true });
}
const results = {
  status: failure ? 'fail' : 'pass',
  isolatedLocal: true,
  realNestProcess: true,
  realMongoContainer: mongoContainer,
  databaseName,
  proxy: {
    mode: 'repo-prod05-ingress',
    url: proxyUrl,
    tlsVerified: true,
    connectHost: proxyConnectHost,
    tlsHost: proxyHost,
    moduleSha256: ingressHashes,
  },
  serviceWorkerSha256: sha256File(path.join(root, 'client/public/audio-cache-worker.js')),
  apiPort,
  checks,
  ...(keep && sandbox ? { sandbox } : {}),
};
if (reportPath) writeFileSync(reportPath, `${JSON.stringify(results, null, 2)}\n`, { mode: 0o600 });
if (jsonOutput) {
  console.log(JSON.stringify(results, null, 2));
} else {
  for (const item of checks) console.log(`${item.status.toUpperCase().padEnd(4)} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
  const failed = checks.filter((item) => item.status === 'fail').length;
  const skipped = checks.filter((item) => item.status === 'skip').length;
  console.log(`\n${failure ? 'FAIL' : 'PASS'}: ${checks.filter((item) => item.status === 'pass').length} passed, ${skipped} skipped, ${failed} failed`);
  if (keep) console.log(`Kept sandbox: ${sandbox}`);
}
if (failure) process.exitCode = 1;
