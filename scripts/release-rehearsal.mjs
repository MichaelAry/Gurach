#!/usr/bin/env node
// Real local release rehearsal on the PROD-04 isolated stand with PROD-05 TLS
// ingress: two immutable local image versions backed by the real Next/Nest,
// MongoDB replica set and media volume. It only creates an own synthetic stand
// under .local, never publishes/tags artifacts and never touches real data.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { parseEnv, STAND_NAME_PATTERN, validateStandEnv } from './lib/stand-config.mjs';
import { validateIngressConfig } from './ingress/config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXERCISE_LABEL = 'gurach.release.exercise';
const ROLE_LABEL = 'gurach.release.role';
const SECRET_KEY = /(PASSWORD|SECRET|MONGO_KEY|INITIAL_PASSWORD|FIELD_KEYRING)/;
const ROUTE_UPSTREAMS = {
  next: 'next-candidate',
  nest: 'nest-candidate',
};
const ROUTE_IDS = new Set(['media-audio', 'media-picture', 'bff-upload', 'bff', 'web']);

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const jsonOutput = args.includes('--json');
let explicitName = null;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--name') {
    explicitName = args[index + 1];
    if (!explicitName) throw new Error('--name requires a value');
    index += 1;
  } else if (args[index].startsWith('--name=')) {
    explicitName = args[index].slice('--name='.length);
  } else if (!['--keep', '--json'].includes(args[index])) {
    throw new Error(`Unknown option ${args[index]}`);
  }
}

const exerciseId = randomBytes(8).toString('hex');
const standName = explicitName ?? `rel-${randomBytes(4).toString('hex')}`;
if (!STAND_NAME_PATTERN.test(standName)) throw new Error('Stand name has an invalid format');
const releaseDir = path.join(root, '.local', 'release', standName);
const releaseRoot = path.dirname(releaseDir);
const releaseRootExisted = existsSync(releaseRoot);
const paths = {
  stateDir: path.join(root, '.local', 'stand', standName),
  stateFile: path.join(root, '.local', 'stand', standName, 'state.json'),
  envFile: path.join(root, '.local', 'stand', standName, 'stand.env'),
  ingressDir: path.join(root, '.local', 'ingress', standName),
};
if (existsSync(paths.stateDir)) throw new Error(`Stand ${standName} already exists; use a new --name`);

const checks = [];
const evidence = { exerciseId, standName, version: '2026-12-26-real-stand' };
let secrets = [];
let currentPhase = 'setup';
const requestRecords = [];

function redact(value) {
  let result = String(value ?? '')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '[REDACTED_MONGODB_URI]')
    .replace(/((?:password|passwd|pwd|secret|token)\s*[=:]\s*)[^\s&,;]+/gi, '$1[REDACTED]');
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 8) result = result.split(secret).join('[REDACTED]');
  }
  return result;
}

function record(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), ...(detail ? { detail: redact(detail) } : {}) });
}

function pass(name, detail = '') {
  record(name, true, detail);
}

function check(name, condition, detail = '') {
  if (!condition) throw new Error(`${name}${detail ? `: ${detail}` : ''}`);
  pass(name, detail);
}

function fail(message) {
  throw new Error(redact(message));
}

function docker(argsList, { allowFailure = false, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const result = spawnSync('docker', argsList, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) fail(`docker ${argsList[0]} could not run: ${result.error.message}`);
  if (!allowFailure && result.status !== 0) {
    const detail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
    fail(`docker ${argsList[0]} failed (${result.status ?? 'unknown'}): ${detail.slice(-5000)}`);
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function rememberExistingStandSecrets() {
  try {
    const parsed = parseEnv(readFileSync(paths.envFile, 'utf8'));
    for (const [key, value] of Object.entries(parsed)) {
      if (SECRET_KEY.test(key) && typeof value === 'string' && value.length >= 8 && !secrets.includes(value)) {
        secrets.push(value);
      }
    }
  } catch { /* failed stand up may not have written stand.env */ }
}

function runNode(script, scriptArgs = [], { allowFailure = false } = {}) {
  const result = spawnSync(process.execPath, [path.join(root, script), ...scriptArgs], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (result.error) fail(`${script} could not run: ${result.error.message}`);
  if (!allowFailure && result.status !== 0) {
    rememberExistingStandSecrets();
    const detail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
    fail(`${script} failed (${result.status ?? 'unknown'}): ${detail.slice(-5000)}`);
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([length, typeBytes, data, crc]);
}

function syntheticPng(width = 32, height = 32) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y += 1) {
    const row = y * (1 + width * 3);
    raw[row] = 0;
    for (let x = 0; x < width; x += 1) {
      raw[row + 1 + x * 3] = 32;
      raw[row + 2 + x * 3] = 96;
      raw[row + 3 + x * 3] = 192;
    }
  }
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function syntheticWav({ sampleRate = 8000, durationSeconds = 0.5, frequency = 440 } = {}) {
  const samples = Math.round(sampleRate * durationSeconds);
  const data = Buffer.alloc(samples * 2);
  for (let index = 0; index < samples; index += 1) {
    const sample = Math.round(Math.sin(2 * Math.PI * frequency * index / sampleRate) * 12000);
    data.writeInt16LE(sample, index * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

function readSecretFile(filePath) {
  const stats = lstatSync(filePath);
  if (!stats.isFile() || stats.isSymbolicLink()) fail('stand.env must be a regular file');
  if ((stats.mode & 0o077) !== 0) fail('stand.env must stay private');
  const env = parseEnv(readFileSync(filePath, 'utf8'));
  const errors = validateStandEnv(env);
  if (errors.length) fail(`stand.env is invalid: ${errors.join('; ')}`);
  secrets = Object.entries(env)
    .filter(([key]) => SECRET_KEY.test(key))
    .map(([, value]) => value);
  return env;
}

function headerValue(response, name) {
  const raw = response.headers[String(name).toLowerCase()];
  if (Array.isArray(raw)) return raw[0] ?? '';
  return raw ?? '';
}

let standCtx = null;

function httpsRequest({ method = 'GET', path: requestPath, headers = {}, body = null, agent = false, timeoutMs = 60000 } = {}) {
  const state = standCtx.state;
  const port = state.ingress.httpsPort;
  const host = state.ingress.publicHost;
  const ca = standCtx.ca;
  return new Promise((resolve, reject) => {
    const started = process.hrtime.bigint();
    const request = https.request({
      host: '127.0.0.1',
      port,
      method,
      path: requestPath,
      ca,
      servername: host,
      rejectUnauthorized: true,
      agent,
      headers: {
        host: `${host}:${port}`,
        ...headers,
      },
    }, (response) => {
      const localPort = response.socket?.localPort ?? null;
      const chunks = [];
      let size = 0;
      response.on('data', (chunk) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) {
          response.destroy(new Error('response exceeds rehearsal limit'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: buffer,
          text: buffer.toString('utf8'),
          localPort,
          durationMs: Number((Number(process.hrtime.bigint() - started) / 1e6).toFixed(2)),
        });
      });
      response.on('error', reject);
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error(`ingress request timeout (${method} ${requestPath})`)));
    request.on('error', reject);
    if (body !== null && body !== undefined) request.end(body);
    else request.end();
  });
}

let requestSeq = 0;
function nextRequestId() {
  requestSeq += 1;
  return `reh-${requestSeq}-${randomBytes(4).toString('hex')}`;
}

async function traced(method, requestPath, { headers = {}, body = null, agent = false, phase = currentPhase, timeoutMs = 60000 } = {}) {
  const requestId = nextRequestId();
  const response = await httpsRequest({
    method,
    path: requestPath,
    headers: { ...headers, 'x-request-id': requestId },
    body,
    agent,
    timeoutMs,
  });
  requestRecords.push({
    phase,
    method,
    path: requestPath.split('?')[0],
    status: response.status,
    durationMs: response.durationMs,
    requestId,
  });
  return { ...response, requestId };
}

function cookieHeaders(token, { origin = false, json = false, extra = {} } = {}) {
  const headers = {
    accept: 'application/json',
    cookie: `__Host-gurach_session=${token}`,
    ...extra,
  };
  if (origin) {
    headers.origin = standCtx.state.urls.webOrigin;
    headers['x-gurach-request'] = '1';
  }
  if (json) headers['content-type'] = 'application/json';
  return headers;
}

async function login() {
  const body = JSON.stringify({ username: 'gurach', password: standCtx.env.GURACH_INITIAL_PASSWORD });
  const response = await traced('POST', '/api/auth/login', {
    phase: 'baseline-login',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      origin: standCtx.state.urls.webOrigin,
      'x-gurach-request': '1',
      'content-length': String(Buffer.byteLength(body)),
    },
    body,
  });
  assert.equal(response.status, 200, `login failed with status ${response.status}`);
  const payload = JSON.parse(response.text);
  assert.equal(payload?.user?.username, 'gurach');
  assert.equal(payload?.user?.role, 'admin');
  assert.ok(!Object.hasOwn(payload, 'token'));
  const setCookie = headerValue(response, 'set-cookie');
  const match = /__Host-gurach_session=([A-Za-z0-9_-]{43})/.exec(setCookie);
  assert.ok(match, 'login did not set a real session cookie');
  const upstream = (await ingressUpstreamFor(response.requestId));
  assert.equal(upstream, 'next', 'baseline login must pass through the baseline web upstream');
  return { token: match[1], cookie: `__Host-gurach_session=${match[1]}`, user: payload.user };
}

async function ingressEvents() {
  const result = docker(['logs', '--tail', '5000', standCtx.ingressContainerId], { allowFailure: true });
  const events = [];
  for (const line of `${result.stdout ?? ''}${result.stderr ?? ''}`.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line);
      if (parsed && typeof parsed.event === 'string') {
        events.push(parsed.fields && typeof parsed.fields === 'object' ? parsed : { ...parsed, fields: parsed });
      }
    } catch { /* ignore non-JSON container output */ }
  }
  return events;
}

async function ingressUpstreamFor(requestId, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const events = await ingressEvents();
    const found = events.find((entry) => entry.event === 'ingress.request' && entry.fields?.requestId === requestId);
    if (found) return found.fields.upstream;
    await sleep(100);
  }
  throw new Error(`ingress request log missing for ${requestId}`);
}

async function ingressUpstreamsFor(requestIds, timeoutMs = 5000) {
  const pending = new Set(requestIds);
  const result = new Map();
  const deadline = Date.now() + timeoutMs;
  while (pending.size > 0 && Date.now() < deadline) {
    const events = await ingressEvents();
    for (const entry of events) {
      if (entry.event !== 'ingress.request' || !pending.has(entry.fields?.requestId)) continue;
      result.set(entry.fields.requestId, entry.fields.upstream);
      pending.delete(entry.fields.requestId);
    }
    if (pending.size > 0) await sleep(100);
  }
  if (pending.size > 0) throw new Error(`ingress request logs missing for ${pending.size} request(s)`);
  return result;
}

function countReloadEvents(events) {
  return events.filter((entry) => entry.event === 'ingress.reload_requested').length;
}

async function reloadIngress(configContent) {
  const configPath = standCtx.state.ingress.configFile;
  const text = typeof configContent === 'string'
    ? configContent
    : `${JSON.stringify(validateIngressConfig(configContent), null, 2)}\n`;
  if (typeof configContent !== 'string') validateIngressConfig(configContent);
  const before = countReloadEvents(await ingressEvents());
  const original = lstatSync(configPath);
  const temporary = `${configPath}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  writeFileSync(temporary, text, { mode: 0o600, flag: 'wx' });
  chmodSync(temporary, 0o600);
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    chownSync(temporary, original.uid, original.gid);
  }
  renameSync(temporary, configPath);
  chmodSync(configPath, 0o600);
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    chownSync(configPath, original.uid, original.gid);
  }
  docker(['kill', '--signal', 'HUP', standCtx.ingressContainerId]);
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const events = await ingressEvents();
    const reloads = events.filter((entry) => entry.event === 'ingress.reload_requested');
    if (reloads.length > before) {
      const latest = reloads.at(-1);
      if (!latest.ok) throw new Error(`ingress reload rejected: ${latest.error ?? 'unknown'}`);
      return latest;
    }
    await sleep(100);
  }
  throw new Error('ingress did not report a config reload after SIGHUP');
}

function weightedConfig(baseConfig, { totalWeight, baselineWeight, candidateWeight }) {
  const config = structuredClone(baseConfig);
  assert.deepEqual(config.internalPolicy, baseConfig.internalPolicy, 'candidate config must keep the startup network policy');
  config.upstreams['next-candidate'] = { protocol: 'http', host: 'client-candidate', port: 3000 };
  config.upstreams['nest-candidate'] = { protocol: 'http', host: 'api-candidate', port: 5000 };
  assert.equal(baselineWeight + candidateWeight, totalWeight);
  for (const route of config.routes) {
    if (!ROUTE_IDS.has(route.id)) continue;
    const isClientRoute = ['bff-upload', 'bff', 'web'].includes(route.id);
    const baselineUpstream = isClientRoute ? 'next' : 'nest';
    const candidateUpstream = isClientRoute ? 'next-candidate' : 'nest-candidate';
    delete route.upstream;
    route.backends = [
      { upstream: baselineUpstream, weight: baselineWeight },
      { upstream: candidateUpstream, weight: candidateWeight },
    ];
  }
  return validateIngressConfig(config);
}

function findTrafficSplit(tokens) {
  let best = null;
  for (let totalWeight = 1000; totalWeight >= 200; totalWeight -= 1) {
    const buckets = tokens.map((token) => ({
      token,
      bucket: createHash('sha256').update(token).digest().readUInt32BE(0) % totalWeight,
    }));
    const sorted = [...buckets].sort((left, right) => left.bucket - right.bucket);
    for (let boundaryIndex = 1; boundaryIndex < sorted.length; boundaryIndex += 1) {
      const baselineWeight = sorted[boundaryIndex].bucket;
      if (baselineWeight < 1 || baselineWeight >= totalWeight) continue;
      if (sorted[boundaryIndex - 1].bucket >= baselineWeight) continue;
      const candidateWeight = totalWeight - baselineWeight;
      if (candidateWeight < 1) continue;
      const baselineCount = sorted.filter((item) => item.bucket < baselineWeight).length;
      const candidateCount = tokens.length - baselineCount;
      if (!baselineCount || !candidateCount) continue;
      const balancePenalty = Math.abs(baselineCount - candidateCount) * 4
        + Math.abs(candidateWeight / totalWeight - 0.5) * 3
        + (1000 - totalWeight) * 0.0001;
      if (!best || balancePenalty < best.penalty) {
        best = {
          totalWeight,
          baselineWeight,
          candidateWeight,
          baselineCount,
          candidateCount,
          penalty: balancePenalty,
          assignments: buckets.map((item) => ({
            token: item.token,
            bucket: item.bucket,
            side: item.bucket < baselineWeight ? 'baseline' : 'candidate',
          })),
        };
      }
    }
  }
  if (!best) throw new Error('could not find a non-zero traffic split for the real sessions');
  return best;
}

function envFileText(values) {
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`Invalid candidate env key ${key}`);
    if (typeof value !== 'string' || /[\r\n]/.test(value)) throw new Error(`Invalid candidate env value for ${key}`);
  }
  return `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`;
}

function writePrivate(pathname, content) {
  writeFileSync(pathname, content, { mode: 0o600, flag: 'wx' });
  chmodSync(pathname, 0o600);
}

function inspectContainer(name) {
  const result = docker(['inspect', name], { allowFailure: true });
  if (result.status !== 0) return null;
  const parsed = JSON.parse(result.stdout);
  assert.ok(Array.isArray(parsed) && parsed.length === 1);
  return parsed[0];
}

function containerState(name) {
  const inspected = inspectContainer(name);
  return inspected ? {
    id: inspected.Id,
    running: Boolean(inspected.State?.Running),
    status: inspected.State?.Status,
    exitCode: inspected.State?.ExitCode,
    imageId: inspected.Image,
    labels: inspected.Config?.Labels ?? {},
    hostConfig: inspected.HostConfig ?? {},
    mounts: inspected.Mounts ?? [],
  } : null;
}

function candidateEnvValues(role) {
  const env = standCtx.env;
  if (role === 'api') {
    return {
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PORT: '5000',
      MONGODB_URI: `mongodb://gurach_app:${env.GURACH_MONGO_APP_PASSWORD}@mongodb:27017/gurach?authSource=gurach&replicaSet=rs0`,
      PUBLIC_URL: env.GURACH_API_PUBLIC_URL,
      CORS_ORIGINS: env.GURACH_CORS_ORIGINS,
      CACHE_EVENT_URL: env.GURACH_CACHE_EVENT_URL,
      CACHE_EVENT_SECRET: env.GURACH_CACHE_SECRET,
      BFF_PROXY_SECRET: env.GURACH_BFF_PROXY_SECRET,
      FIELD_ENCRYPTION_KEYRING_BASE64: env.GURACH_FIELD_KEYRING_B64,
      PUBLIC_REGISTRATION_ENABLED: 'false',
      STATIC_DIR: '/data/static',
      MEDIA_STAGING_DIR: '/data/staging',
      ACCOUNT_QUOTA_MB: '256',
      ACCOUNT_QUOTA_TRACKS: '100',
      SHUTDOWN_DRAIN_MS: env.GURACH_SHUTDOWN_DRAIN_MS,
      SHUTDOWN_DRAIN_DELAY_MS: env.GURACH_SHUTDOWN_DRAIN_DELAY_MS,
    };
  }
  return {
    NODE_ENV: 'production',
    NEXT_TELEMETRY_DISABLED: '1',
    API_URL: 'http://api-candidate:5000',
    APP_ORIGIN: env.GURACH_WEB_ORIGIN,
    CACHE_EVENT_SECRET: env.GURACH_CACHE_SECRET,
    BFF_PROXY_SECRET: env.GURACH_BFF_PROXY_SECRET,
    EDGE_PROXY_SECRET: env.GURACH_EDGE_PROXY_SECRET,
    PUBLIC_REGISTRATION_ENABLED: 'false',
  };
}

function buildCandidateImages() {
  const marker = `candidate-${exerciseId}`;
  const buildArgs = standCtx.env.GURACH_NODE_IMAGE
    ? [
        '--build-arg', `NODE_IMAGE=${standCtx.env.GURACH_NODE_IMAGE}`,
        '--build-arg', `SOURCE_REVISION=${standCtx.env.GURACH_SOURCE_REVISION}`,
      ]
    : ['--build-arg', `NODE_VERSION=${standCtx.env.GURACH_NODE_VERSION}`];
  buildArgs.push('--build-arg', `GURACH_RELEASE_ID=${marker}`);
  const tags = {
    api: `gurach-rehearsal-${exerciseId}-api:candidate`,
    client: `gurach-rehearsal-${exerciseId}-client:candidate`,
  };
  for (const role of ['api', 'client']) {
    const dockerfile = role === 'api' ? 'deploy/Dockerfile.api' : 'deploy/Dockerfile.client';
    const result = spawnSync('docker', [
      'build', '--progress=plain',
      ...buildArgs,
      '--label', `${EXERCISE_LABEL}=${exerciseId}`,
      '--label', `${ROLE_LABEL}=${role}`,
      '-f', dockerfile,
      '-t', tags[role],
      '.',
    ], {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (result.error) fail(`docker build ${role} could not run: ${result.error.message}`);
    if (result.status !== 0) {
      const detail = `${result.stdout ?? ''}\n${result.stderr ?? ''}`.trim();
      fail(`docker build ${role} failed (${result.status ?? 'unknown'}): ${detail.slice(-5000)}`);
    }
  }
  const images = {};
  for (const role of ['api', 'client']) {
    const inspected = JSON.parse(docker(['image', 'inspect', tags[role]]).stdout)[0];
    const labels = inspected.Config?.Labels ?? {};
    assert.equal(labels[EXERCISE_LABEL], exerciseId);
    assert.equal(labels[ROLE_LABEL], role);
    assert.equal(labels['gurach.release.id'], marker);
    images[role] = {
      tag: tags[role],
      id: inspected.Id,
      releaseId: labels['gurach.release.id'],
    };
  }
  const baselineApi = JSON.parse(docker(['image', 'inspect', standCtx.state.images.api]).stdout)[0];
  const baselineClient = JSON.parse(docker(['image', 'inspect', standCtx.state.images.client]).stdout)[0];
  assert.notEqual(images.api.id, baselineApi.Id, 'candidate API image must differ from baseline');
  assert.notEqual(images.client.id, baselineClient.Id, 'candidate client image must differ from baseline');
  assert.notEqual(images.api.id, images.client.id);
  evidence.images = {
    baseline: { api: baselineApi.Id, client: baselineClient.Id },
    candidate: { api: images.api.id, client: images.client.id },
    candidateMarker: marker,
  };
  return { ...images, marker };
}

function startCandidateContainer({ role, image, containerName, envFile, alias, extraMounts = [] }) {
  const argsList = [
    'run', '-d',
    '--name', containerName,
    '--label', `${EXERCISE_LABEL}=${exerciseId}`,
    '--label', `${ROLE_LABEL}=${role}`,
    '--network', standCtx.state.network,
    '--network-alias', alias,
    '--restart=no',
    '--security-opt', 'no-new-privileges:true',
    '--read-only',
    '--cap-drop', 'ALL',
    '--pids-limit', '256',
    '--cpus', role === 'api' ? '1.0' : '1.0',
    '--memory', role === 'api' ? '512m' : '384m',
    '--memory-swap', role === 'api' ? '512m' : '384m',
    '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=16m,mode=1777',
    ...(role === 'client'
      ? ['--tmpfs', '/app/.next/cache:rw,nosuid,nodev,noexec,size=128m,mode=1777']
      : []),
    '--log-driver', 'json-file',
    '--log-opt', 'max-size=5m',
    '--log-opt', 'max-file=2',
    ...extraMounts,
    '--env-file', envFile,
    image,
  ];
  const result = docker(argsList);
  const id = result.stdout.trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  return id;
}

async function waitForCandidateReady(containerName, url, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  const code = `fetch(${JSON.stringify(url)},{signal:AbortSignal.timeout(2000)}).then(async r=>{const t=await r.text();console.log(JSON.stringify({status:r.status,body:t}))}).catch(()=>process.exit(1))`;
  let last = 'no response';
  while (Date.now() < deadline) {
    const container = containerState(containerName);
    if (!container) throw new Error(`candidate container ${containerName} disappeared`);
    if (!container.running) {
      const logs = docker(['logs', '--tail', '80', containerName], { allowFailure: true });
      fail(`candidate ${containerName} exited with code ${container.exitCode}: ${`${logs.stdout ?? ''}${logs.stderr ?? ''}`.slice(-4000)}`);
    }
    const exec = docker(['exec', containerName, 'node', '-e', code], { allowFailure: true });
    if (exec.status === 0) {
      try {
        const parsed = JSON.parse(exec.stdout.trim().split(/\r?\n/).at(-1));
        if (parsed.status === 200 && JSON.parse(parsed.body)?.status === 'ok') return;
        last = `status=${parsed.status} body=${String(parsed.body).slice(0, 120)}`;
      } catch { last = 'invalid readiness output'; }
    }
    await sleep(500);
  }
  const logs = docker(['logs', '--tail', '80', containerName], { allowFailure: true });
  fail(`candidate ${containerName} did not become ready (${last}): ${`${logs.stdout ?? ''}${logs.stderr ?? ''}`.slice(-4000)}`);
}

function mongoProbe(trackId) {
  const script = `const d=db.getSiblingDB('gurach');const t=d.tracks.findOne({_id:ObjectId(${JSON.stringify(trackId)})},{_id:1,name:1,artist:1,audio:1,picture:1,lifecycle:1});const f=d.getCollection('accountfavorites').countDocuments({trackId:ObjectId(${JSON.stringify(trackId)})});print(JSON.stringify({track:t&&{id:String(t._id),name:t.name,artist:t.artist,audio:t.audio,picture:t.picture,lifecycle:t.lifecycle},favorites:f}));`;
  const shell = 'mongosh --quiet --username "$MONGO_INITDB_ROOT_USERNAME" --password "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin --eval "$1"';
  const result = docker(['exec', standCtx.stateContainers.mongodb, 'sh', '-c', shell, 'sh', script]);
  const lines = result.stdout.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.startsWith('{'));
  if (!lines.length) fail('MongoDB probe returned no JSON');
  return JSON.parse(lines.at(-1));
}

function mediaFileHashes(track) {
  const audioName = path.posix.basename(new URL(track.audio).pathname);
  const pictureName = path.posix.basename(new URL(track.picture).pathname);
  for (const name of [audioName, pictureName]) {
    if (!/^[A-Za-z0-9._-]+$/.test(name)) fail('track media name has an unexpected format');
  }
  const result = docker(['exec', standCtx.stateContainers.api, 'sha256sum',
    `/data/static/audio/${audioName}`, `/data/static/picture/${pictureName}`]);
  const hashes = {};
  for (const line of result.stdout.trim().split(/\r?\n/)) {
    const match = /^([a-f0-9]{64})\s+(\S+)$/.exec(line.trim());
    if (!match) continue;
    if (match[2].endsWith(`/audio/${audioName}`)) hashes.audio = match[1];
    if (match[2].endsWith(`/picture/${pictureName}`)) hashes.picture = match[1];
  }
  if (!hashes.audio || !hashes.picture) fail('could not read media hashes from baseline API container');
  return { audioName, pictureName, hashes };
}

function multipartForm({ fields, files, boundary }) {
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  for (const [name, file] of Object.entries(files)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"; filename="${file.filename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`));
    parts.push(file.data);
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

async function createTrack(session) {
  const boundary = `----gurach-rehearsal-${exerciseId}`;
  const body = multipartForm({
    boundary,
    fields: {
      name: `Release rehearsal ${exerciseId}`,
      artist: 'Synthetic Stand',
    },
    files: {
      audio: { filename: 'rehearsal-tone.wav', contentType: 'audio/wav', data: syntheticWav() },
      picture: { filename: 'rehearsal-cover.png', contentType: 'image/png', data: syntheticPng() },
    },
  });
  const response = await traced('POST', '/api/tracks', {
    phase: 'baseline-upload',
    headers: {
      ...cookieHeaders(session.token, { origin: true }),
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(body.length),
    },
    body,
    timeoutMs: 120000,
  });
  assert.equal(response.status, 201, `track upload failed (${response.status}): ${response.text.slice(0, 300)}`);
  const track = JSON.parse(response.text);
  assert.match(track._id, /^[a-f0-9]{24}$/);
  assert.equal(track.name, `Release rehearsal ${exerciseId}`);
  assert.equal(track.artist, 'Synthetic Stand');
  assert.match(track.audio, /\/static\/audio\/[A-Za-z0-9._-]+\.mp3$/);
  assert.match(track.picture, /\/static\/picture\/[A-Za-z0-9._-]+\.png$/);
  assert.ok(Number(track.duration) > 0);
  const upstream = await ingressUpstreamFor(response.requestId);
  assert.equal(upstream, 'next');
  return track;
}

async function exerciseBaseline() {
  currentPhase = 'baseline';
  const upResult = runNode('scripts/stand.mjs', [
    'up', '--name', standName, '--mode', 'tls',
    '--ingress-allow-host', 'api-candidate',
    '--ingress-allow-host', 'client-candidate',
  ]);
  const stateResult = runNode('scripts/stand.mjs', ['state', '--name', standName]);
  const state = JSON.parse(stateResult.stdout);
  assert.equal(state.name, standName);
  assert.equal(state.mode, 'tls');
  const env = readSecretFile(state.envFile);
  const ca = readFileSync(state.ingress.caCertFile);
  standCtx = { state, env, ca };
  const containerNames = {
    mongodb: `${state.project}-mongodb-1`,
    setup: `${state.project}-setup-1`,
    api: `${state.project}-api-1`,
    client: `${state.project}-client-1`,
    ingress: `${state.project}-ingress-1`,
  };
  standCtx.stateContainers = containerNames;
  standCtx.ingressContainerId = inspectContainer(containerNames.ingress)?.Id;
  assert.ok(standCtx.ingressContainerId);
  const verifyCount = /\[stand\] verification: (\d+) checks passed/.exec(upResult.stdout);
  assert.ok(verifyCount, 'stand up did not report successful verification');
  evidence.baseline = { mode: state.mode, publicOrigin: state.urls.webOrigin, verifyChecks: verifyCount[1] };
  pass('baseline-stand-started-and-verified', `mode=tls stand=${standName} verify=${verifyCount[1]} checks origin=${state.urls.webOrigin}`);

  const session = await login();
  pass('baseline-real-session-created', `user=${session.user.username} role=${session.user.role} cookie=__Host-gurach_session`);

  const track = await createTrack(session);
  evidence.track = { id: track._id, name: track.name, audioPath: new URL(track.audio).pathname, picturePath: new URL(track.picture).pathname };
  pass('baseline-track-uploaded-through-real-media-pipeline', `track=${track._id} duration=${track.duration} audio=${new URL(track.audio).pathname}`);

  const me = await traced('GET', '/api/auth/me', { headers: cookieHeaders(session.token), phase: 'baseline-data' });
  assert.equal(me.status, 200);
  assert.equal(JSON.parse(me.text).user.id, session.user.id);

  const favorite = await traced('PUT', `/api/account/favorites/${track._id}`, {
    headers: cookieHeaders(session.token, { origin: true }),
    phase: 'baseline-data',
  });
  assert.equal(favorite.status, 204);
  const favoriteIds = await traced('GET', '/api/account/favorite-ids', { headers: cookieHeaders(session.token), phase: 'baseline-data' });
  assert.equal(favoriteIds.status, 200);
  assert.ok(JSON.parse(favoriteIds.text).includes(track._id));

  const detail = await traced('GET', `/api/tracks/${track._id}`, { headers: cookieHeaders(session.token), phase: 'baseline-data' });
  assert.equal(detail.status, 200);
  const detailJson = JSON.parse(detail.text);
  assert.equal(detailJson._id, track._id);
  assert.equal(detailJson.name, track.name);

  const audioPath = new URL(track.audio).pathname;
  const picturePath = new URL(track.picture).pathname;
  const fullAudio = await traced('GET', audioPath, { headers: cookieHeaders(session.token), phase: 'baseline-media' });
  assert.equal(fullAudio.status, 200);
  assert.ok(fullAudio.body.length > 0);
  const rangeAudio = await traced('GET', audioPath, {
    headers: cookieHeaders(session.token, { extra: { range: 'bytes=0-63' } }),
    phase: 'baseline-media',
  });
  assert.equal(rangeAudio.status, 206);
  assert.match(headerValue(rangeAudio, 'content-range'), /^bytes 0-63\/\d+$/);
  assert.equal(rangeAudio.body.length, 64);
  assert.deepEqual(rangeAudio.body, fullAudio.body.subarray(0, 64));
  const picture = await traced('GET', picturePath, { headers: cookieHeaders(session.token), phase: 'baseline-media' });
  assert.equal(picture.status, 200);
  assert.ok(picture.body.length > 0);
  const audioHash = sha256(fullAudio.body);
  const pictureHash = sha256(picture.body);
  const files = mediaFileHashes(track);
  assert.equal(files.hashes.audio, audioHash, 'served audio differs from volume media');
  assert.equal(files.hashes.picture, pictureHash, 'served picture differs from volume media');
  const db = mongoProbe(track._id);
  assert.equal(db.track?.lifecycle, 'active');
  assert.equal(db.track?.audio, files.audioName);
  assert.equal(db.track?.picture, files.pictureName);
  assert.equal(db.favorites, 1);
  evidence.baseline.media = {
    audioBytes: fullAudio.body.length,
    audioSha256: audioHash,
    pictureBytes: picture.body.length,
    pictureSha256: pictureHash,
  };
  evidence.baseline.track = db.track;
  pass('baseline-data-and-media-readable', `track=${track._id} favorites=${db.favorites} audioBytes=${fullAudio.body.length} range=206 pictureBytes=${picture.body.length} mongo=active`);

  // Additional real sessions created before any candidate traffic is enabled.
  const sessions = [session];
  for (let index = 0; index < 1; index += 1) sessions.push(await login());
  standCtx.sessions = sessions;
  standCtx.track = track;
  standCtx.audioPath = audioPath;
  standCtx.picturePath = picturePath;
  standCtx.audioHash = audioHash;
  standCtx.pictureHash = pictureHash;
  standCtx.audioBody = fullAudio.body;
  standCtx.pictureBody = picture.body;
  standCtx.split = findTrafficSplit(sessions.map((item) => item.token));
  pass('baseline-multiple-real-sessions-ready', `sessions=${sessions.length} plannedSplit candidateWeight=${standCtx.split.candidateWeight}/${standCtx.split.totalWeight} baselineSessions=${standCtx.split.baselineCount} candidateSessions=${standCtx.split.candidateCount}`);
}

async function buildAndStartCandidate() {
  currentPhase = 'candidate';
  mkdirSync(releaseRoot, { recursive: true, mode: 0o700 });
  mkdirSync(releaseDir, { recursive: true, mode: 0o700 });
  chmodSync(releaseDir, 0o700);
  const apiEnvFile = path.join(releaseDir, 'candidate-api.env');
  const clientEnvFile = path.join(releaseDir, 'candidate-client.env');
  writePrivate(apiEnvFile, envFileText(candidateEnvValues('api')));
  writePrivate(clientEnvFile, envFileText(candidateEnvValues('client')));

  const names = {
    api: `gurach-rehearsal-${exerciseId}-api-candidate`,
    client: `gurach-rehearsal-${exerciseId}-client-candidate`,
  };
  standCtx.candidate = { names, images: null };
  const images = buildCandidateImages();
  standCtx.candidate.images = images;
  startCandidateContainer({
    role: 'api',
    image: images.api.tag,
    containerName: names.api,
    envFile: apiEnvFile,
    alias: 'api-candidate',
    extraMounts: [
      '--mount', `type=volume,source=${standCtx.state.volumes.media},target=/data`,
    ],
  });
  startCandidateContainer({
    role: 'client',
    image: images.client.tag,
    containerName: names.client,
    envFile: clientEnvFile,
    alias: 'client-candidate',
  });
  await waitForCandidateReady(names.api, 'http://127.0.0.1:5000/health/ready');
  await waitForCandidateReady(names.client, 'http://127.0.0.1:3000/health/ready');

  const apiExec = docker(['exec', names.api, 'cat', '/app/release-id']).stdout.trim();
  const clientExec = docker(['exec', names.client, 'cat', '/app/release-id']).stdout.trim();
  const baselineApiMarker = docker(['exec', standCtx.stateContainers.api, 'cat', '/app/release-id']).stdout.trim();
  assert.equal(apiExec, images.marker);
  assert.equal(clientExec, images.marker);
  assert.equal(baselineApiMarker, 'local');
  pass('candidate-images-immutable', `api=${images.api.id.slice(0, 19)} client=${images.client.id.slice(0, 19)} marker=${images.marker} distinctFromBaseline=yes`);

  const apiState = containerState(names.api);
  const clientState = containerState(names.client);
  assert.equal(apiState.labels[EXERCISE_LABEL], exerciseId);
  assert.equal(clientState.labels[EXERCISE_LABEL], exerciseId);
  assert.equal(Object.hasOwn(apiState.labels, 'gurach.stand.name'), false);
  assert.equal(Object.hasOwn(clientState.labels, 'gurach.stand.name'), false);
  for (const state of [apiState, clientState]) {
    assert.equal(state.hostConfig.ReadonlyRootfs, true);
    assert.equal(state.hostConfig.Privileged, false);
    assert.ok((state.hostConfig.CapDrop ?? []).map((item) => String(item).toUpperCase()).includes('ALL'));
    assert.ok(Number(state.hostConfig.Memory) > 0);
    assert.ok(Number(state.hostConfig.PidsLimit) > 0);
  }
  const apiDataMount = apiState.mounts.find((mount) => mount.Destination === '/data');
  assert.equal(apiDataMount?.Type, 'volume');
  assert.equal(apiDataMount?.Name, standCtx.state.volumes.media);
  assert.equal(apiDataMount?.RW, true);
  assert.equal(clientState.mounts.length, 0);
  pass('candidate-running-isolated', `api=healthy client=healthy network=${standCtx.state.network} mediaVolume=${standCtx.state.volumes.media} standLabels=none`);
}

function chooseKeepAliveSession(split) {
  const candidate = split.assignments.find((item) => item.side === 'candidate');
  assert.ok(candidate);
  return standCtx.sessions.find((session) => session.token === candidate.token);
}

async function switchTrafficAndExercise() {
  currentPhase = 'partial-traffic';
  const baseConfigText = readFileSync(standCtx.state.ingress.configFile, 'utf8');
  const baseConfig = JSON.parse(baseConfigText);
  validateIngressConfig(baseConfig);
  assert.deepEqual(baseConfig.internalPolicy.allowedInsecureHosts, ['api', 'client', 'api-candidate', 'client-candidate']);
  standCtx.baseConfigText = baseConfigText;
  standCtx.baseConfig = baseConfig;

  const tokens = standCtx.sessions.map((session) => session.token);
  const split = standCtx.split ?? findTrafficSplit(tokens);
  const candidateConfig = weightedConfig(baseConfig, {
    totalWeight: split.totalWeight,
    baselineWeight: split.baselineWeight,
    candidateWeight: split.candidateWeight,
  });
  const keepAliveToken = chooseKeepAliveSession(split).token;
  const keepAliveAgent = new https.Agent({ keepAlive: true, maxSockets: 1, ca: standCtx.ca });
  let beforeReload;
  try {
    beforeReload = await traced('GET', '/api/auth/me', {
      headers: cookieHeaders(keepAliveToken),
      agent: keepAliveAgent,
      phase: 'pre-reload-keepalive',
    });
    assert.equal(beforeReload.status, 200);
    assert.equal(await ingressUpstreamFor(beforeReload.requestId), 'next');

    await reloadIngress(candidateConfig);
    const activeAfterReload = JSON.parse(readFileSync(standCtx.state.ingress.configFile, 'utf8'));
    assert.deepEqual(activeAfterReload.internalPolicy, baseConfig.internalPolicy, 'hot reload must not change allowed network policy');
    pass('ingress-weighted-config-reloaded', `totalWeight=${split.totalWeight} baselineWeight=${split.baselineWeight} candidateWeight=${split.candidateWeight} upstreams=4 routes=${candidateConfig.routes.length} networkPolicy=unchanged`);

    const afterReload = await traced('GET', '/api/auth/me', {
      headers: cookieHeaders(keepAliveToken),
      agent: keepAliveAgent,
      phase: 'post-reload-keepalive',
    });
    assert.equal(afterReload.status, 200);
    assert.equal(await ingressUpstreamFor(afterReload.requestId), 'next-candidate');
    assert.equal(afterReload.localPort, beforeReload.localPort, 'keep-alive connection was not reused across SIGHUP');
    pass('keepalive-session-switched-without-reconnect', `status=200 sameLocalPort=${afterReload.localPort} baseline->candidate`);

    const tracked = [];
    const expectations = new Map();
    for (const session of standCtx.sessions) {
      const assignment = split.assignments.find((item) => item.token === session.token);
      const expectedClient = assignment.side === 'baseline' ? 'next' : 'next-candidate';
      const expectedApi = assignment.side === 'baseline' ? 'nest' : 'nest-candidate';
      const checksForSession = [
        ['GET', '/api/auth/me', cookieHeaders(session.token), expectedClient, 200, 'client'],
        ['GET', '/api/auth/me', cookieHeaders(session.token), expectedClient, 200, 'client'],
        ['GET', '/api/account/favorites?count=10', cookieHeaders(session.token), expectedClient, 200, 'client'],
        ['GET', `/api/tracks/${standCtx.track._id}`, cookieHeaders(session.token), expectedClient, 200, 'client'],
        ['GET', '/', cookieHeaders(session.token, { extra: { accept: 'text/html' } }), expectedClient, 200, 'client'],
        ['GET', standCtx.audioPath, cookieHeaders(session.token, { extra: { range: 'bytes=0-63' } }), expectedApi, 206, 'audio'],
        ['GET', standCtx.picturePath, cookieHeaders(session.token), expectedApi, 200, 'picture'],
      ];
      for (const [method, requestPath, headers, expectedUpstream, expectedStatus, kind] of checksForSession) {
        const response = await traced(method, requestPath, { headers, phase: `partial-${assignment.side}` });
        assert.equal(response.status, expectedStatus, `${method} ${requestPath.split('?')[0]} returned ${response.status}`);
        if (kind === 'client') {
          if (requestPath === '/') {
            assert.match(response.text, /<html/i);
          } else {
            const payload = JSON.parse(response.text);
            if (requestPath === '/api/auth/me') assert.equal(payload.user.username, 'gurach');
            if (requestPath.startsWith('/api/account/favorites')) assert.ok(payload.items.some((item) => item._id === standCtx.track._id));
            if (requestPath.startsWith('/api/tracks/')) assert.equal(payload._id, standCtx.track._id);
          }
        } else if (kind === 'audio') {
          assert.equal(response.body.length, 64);
          assert.deepEqual(response.body, standCtx.audioBody.subarray(0, 64));
          assert.match(headerValue(response, 'content-range'), /^bytes 0-63\/\d+$/);
        } else {
          assert.equal(sha256(response.body), standCtx.pictureHash);
        }
        tracked.push(response.requestId);
        expectations.set(response.requestId, expectedUpstream);
      }
    }
    const upstreams = await ingressUpstreamsFor(tracked);
    for (const [requestId, expected] of expectations) {
      assert.equal(upstreams.get(requestId), expected, `unexpected upstream for ${requestId}`);
    }
    const observed = new Set(upstreams.values());
    for (const name of ['next', 'next-candidate', 'nest', 'nest-candidate']) {
      assert.ok(observed.has(name), `expected both versions to serve traffic, missing ${name}`);
    }
    const baselineSessions = split.assignments.filter((item) => item.side === 'baseline').length;
    const candidateSessions = split.assignments.filter((item) => item.side === 'candidate').length;
    evidence.traffic = {
      totalWeight: split.totalWeight,
      baselineWeight: split.baselineWeight,
      candidateWeight: split.candidateWeight,
      baselineSessions,
      candidateSessions,
      observedUpstreams: [...observed].sort(),
    };
    pass('partial-traffic-and-session-affinity', `sessions baseline=${baselineSessions} candidate=${candidateSessions} requests=${tracked.length} observed=${[...observed].sort().join(',')}`);

    const candidateSession = standCtx.sessions.find((session) => split.assignments.find((item) => item.token === session.token).side === 'candidate');
    const baselineSession = standCtx.sessions.find((session) => split.assignments.find((item) => item.token === session.token).side === 'baseline');
    assert.ok(candidateSession && baselineSession);
    const removeFavorite = await traced('DELETE', `/api/account/favorites/${standCtx.track._id}`, {
      headers: cookieHeaders(candidateSession.token, { origin: true }),
      phase: 'candidate-write',
    });
    assert.equal(removeFavorite.status, 204);
    assert.equal(await ingressUpstreamFor(removeFavorite.requestId), 'next-candidate');
    const afterRemove = await traced('GET', '/api/account/favorite-ids', {
      headers: cookieHeaders(baselineSession.token),
      phase: 'baseline-read',
    });
    assert.equal(afterRemove.status, 200);
    assert.equal(await ingressUpstreamFor(afterRemove.requestId), 'next');
    assert.ok(!JSON.parse(afterRemove.text).includes(standCtx.track._id));
    const addFavorite = await traced('PUT', `/api/account/favorites/${standCtx.track._id}`, {
      headers: cookieHeaders(candidateSession.token, { origin: true }),
      phase: 'candidate-write',
    });
    assert.equal(addFavorite.status, 204);
    assert.equal(await ingressUpstreamFor(addFavorite.requestId), 'next-candidate');
    const afterRestore = await traced('GET', '/api/account/favorite-ids', {
      headers: cookieHeaders(baselineSession.token),
      phase: 'baseline-read',
    });
    assert.equal(afterRestore.status, 200);
    assert.ok(JSON.parse(afterRestore.text).includes(standCtx.track._id));
    const db = mongoProbe(standCtx.track._id);
    assert.equal(db.favorites, 1);
    pass('candidate-writes-visible-across-versions', `candidateRemovedFavorite=204 baselineSawRemoved=yes candidateRestoredFavorite=204 baselineSawRestored=yes mongoFavorites=1`);
  } finally {
    keepAliveAgent.destroy();
  }
}

async function rollbackAndStopCandidate() {
  currentPhase = 'rollback';
  await reloadIngress(standCtx.baseConfigText);
  const restored = JSON.parse(readFileSync(standCtx.state.ingress.configFile, 'utf8'));
  assert.deepEqual(restored, standCtx.baseConfig);
  const tracked = [];
  for (const session of standCtx.sessions) {
    const me = await traced('GET', '/api/auth/me', { headers: cookieHeaders(session.token), phase: 'rollback' });
    assert.equal(me.status, 200);
    assert.equal(JSON.parse(me.text).user.username, 'gurach');
    tracked.push(me.requestId);
    const favorites = await traced('GET', '/api/account/favorite-ids', { headers: cookieHeaders(session.token), phase: 'rollback' });
    assert.equal(favorites.status, 200);
    assert.ok(JSON.parse(favorites.text).includes(standCtx.track._id));
    tracked.push(favorites.requestId);
  }
  const range = await traced('GET', standCtx.audioPath, {
    headers: cookieHeaders(standCtx.sessions[0].token, { extra: { range: 'bytes=0-63' } }),
    phase: 'rollback',
  });
  assert.equal(range.status, 206);
  assert.deepEqual(range.body, standCtx.audioBody.subarray(0, 64));
  tracked.push(range.requestId);
  const upstreams = await ingressUpstreamsFor(tracked);
  assert.ok([...upstreams.values()].every((name) => name === 'next' || name === 'nest'), 'non-baseline upstream after rollback');
  assert.ok(tracked.some((id) => upstreams.get(id) === 'next'));
  assert.ok(tracked.some((id) => upstreams.get(id) === 'nest'));
  pass('rollback-config-restored', `configIdentical=yes requests=${tracked.length} upstreams=baseline-only`);

  const clientStop = containerState(standCtx.candidate.names.client);
  const apiStop = containerState(standCtx.candidate.names.api);
  docker(['stop', '-t', '30', standCtx.candidate.names.client]);
  const clientStopped = containerState(standCtx.candidate.names.client);
  docker(['stop', '-t', '30', standCtx.candidate.names.api]);
  const apiStopped = containerState(standCtx.candidate.names.api);
  assert.equal(clientStop.running, true);
  assert.equal(apiStop.running, true);
  assert.equal(clientStopped.running, false);
  assert.equal(apiStopped.running, false);
  assert.equal(clientStopped.status, 'exited');
  assert.equal(apiStopped.status, 'exited');
  assert.ok([0, 143].includes(clientStopped.exitCode), `candidate client exited ${clientStopped.exitCode}`);
  assert.ok([0, 143].includes(apiStopped.exitCode), `candidate API exited ${apiStopped.exitCode}`);
  docker(['rm', standCtx.candidate.names.client, standCtx.candidate.names.api]);
  assert.equal(inspectContainer(standCtx.candidate.names.client), null);
  assert.equal(inspectContainer(standCtx.candidate.names.api), null);
  evidence.candidateStop = { clientExitCode: clientStopped.exitCode, apiExitCode: apiStopped.exitCode };
  pass('candidate-stopped-gracefully', `clientExit=${clientStopped.exitCode} apiExit=${apiStopped.exitCode} containersRemoved=yes`);

  const me = await traced('GET', '/api/auth/me', { headers: cookieHeaders(standCtx.sessions[0].token), phase: 'post-stop' });
  assert.equal(me.status, 200);
  const track = await traced('GET', `/api/tracks/${standCtx.track._id}`, { headers: cookieHeaders(standCtx.sessions[0].token), phase: 'post-stop' });
  assert.equal(track.status, 200);
  assert.equal(JSON.parse(track.text).name, standCtx.track.name);
  const fullAudio = await traced('GET', standCtx.audioPath, { headers: cookieHeaders(standCtx.sessions[0].token), phase: 'post-stop' });
  assert.equal(fullAudio.status, 200);
  assert.equal(sha256(fullAudio.body), standCtx.audioHash);
  const picture = await traced('GET', standCtx.picturePath, { headers: cookieHeaders(standCtx.sessions[0].token), phase: 'post-stop' });
  assert.equal(picture.status, 200);
  assert.equal(sha256(picture.body), standCtx.pictureHash);
  const db = mongoProbe(standCtx.track._id);
  assert.equal(db.track?.lifecycle, 'active');
  assert.equal(db.favorites, 1);
  const files = mediaFileHashes(standCtx.track);
  assert.equal(files.hashes.audio, standCtx.audioHash);
  assert.equal(files.hashes.picture, standCtx.pictureHash);
  pass('data-and-media-preserved-after-stop', `session=200 catalog=200 mongo=active favorites=1 audioSha256=${standCtx.audioHash.slice(0, 12)}… pictureSha256=${standCtx.pictureHash.slice(0, 12)}…`);

  const verifyAfter = runNode('scripts/stand.mjs', ['verify', '--name', standName, '--json']);
  const verifyPayload = JSON.parse(verifyAfter.stdout);
  assert.equal(verifyPayload.ok, true);
  const passed = verifyPayload.checks.filter((item) => item.ok).length;
  const total = verifyPayload.checks.length;
  evidence.rollbackVerify = `${passed}/${total}`;
  pass('baseline-stand-verified-after-rollback', `verify=${passed}/${total} candidateRemoved=yes`);

  const failed = requestRecords.filter((item) => item.status >= 500 || item.status === 0);
  const durations = requestRecords.map((item) => item.durationMs).sort((a, b) => a - b);
  const p95 = durations.length ? durations[Math.min(durations.length - 1, Math.ceil(durations.length * 0.95) - 1)] : 0;
  assert.equal(failed.length, 0, `exercise saw ${failed.length} error response(s)`);
  evidence.requests = {
    total: requestRecords.length,
    errors: failed.length,
    p95Ms: p95,
    maxMs: durations.at(-1) ?? 0,
  };
  pass('no-exercise-request-errors', `requests=${requestRecords.length} errors=0 p95Ms=${p95} maxMs=${durations.at(-1) ?? 0}`);
}

function listRemainingResources() {
  const remaining = {
    containers: [],
    networks: [],
    volumes: [],
    images: [],
    paths: [],
  };
  const containerNames = docker(['ps', '-a', '--format', '{{.Names}}']).stdout.split(/\r?\n/).filter(Boolean);
  const expectedNames = [
    `${standCtx?.state?.project ?? `gurach-stand-${standName}`}-mongodb-1`,
    `${standCtx?.state?.project ?? `gurach-stand-${standName}`}-setup-1`,
    `${standCtx?.state?.project ?? `gurach-stand-${standName}`}-api-1`,
    `${standCtx?.state?.project ?? `gurach-stand-${standName}`}-client-1`,
    `${standCtx?.state?.project ?? `gurach-stand-${standName}`}-ingress-1`,
    `gurach-rehearsal-${exerciseId}-api-candidate`,
    `gurach-rehearsal-${exerciseId}-client-candidate`,
  ];
  for (const name of containerNames) {
    if (expectedNames.includes(name)) remaining.containers.push(name);
  }
  for (const filter of [`label=gurach.stand.name=${standName}`, `label=${EXERCISE_LABEL}=${exerciseId}`]) {
    const ids = docker(['ps', '-aq', '--filter', filter]).stdout.split(/\s+/).filter(Boolean);
    for (const id of ids) {
      const name = docker(['inspect', '--format', '{{.Name}}', id], { allowFailure: true }).stdout.trim().replace(/^\//, '');
      if (name && !remaining.containers.includes(name)) remaining.containers.push(name);
    }
  }
  const networkNames = docker(['network', 'ls', '--format', '{{.Name}}']).stdout.split(/\r?\n/).filter(Boolean);
  const expectedNetwork = standCtx?.state?.network ?? `gurach-stand-${standName}_stand`;
  if (networkNames.includes(expectedNetwork)) remaining.networks.push(expectedNetwork);
  for (const filter of [`label=gurach.stand.name=${standName}`, `label=${EXERCISE_LABEL}=${exerciseId}`]) {
    const ids = docker(['network', 'ls', '-q', '--filter', filter]).stdout.split(/\s+/).filter(Boolean);
    for (const id of ids) {
      const name = docker(['network', 'inspect', '--format', '{{.Name}}', id], { allowFailure: true }).stdout.trim();
      if (name && !remaining.networks.includes(name)) remaining.networks.push(name);
    }
  }
  const volumeNames = docker(['volume', 'ls', '--format', '{{.Name}}']).stdout.split(/\r?\n/).filter(Boolean);
  const expectedVolumes = [
    standCtx?.state?.volumes?.database ?? `gurach-stand-${standName}_database`,
    standCtx?.state?.volumes?.media ?? `gurach-stand-${standName}_media`,
  ];
  for (const name of expectedVolumes) if (volumeNames.includes(name)) remaining.volumes.push(name);
  for (const filter of [`label=gurach.stand.name=${standName}`, `label=${EXERCISE_LABEL}=${exerciseId}`]) {
    const names = docker(['volume', 'ls', '-q', '--filter', filter]).stdout.split(/\s+/).filter(Boolean);
    for (const name of names) if (!remaining.volumes.includes(name)) remaining.volumes.push(name);
  }
  const imageRefs = docker(['image', 'ls', '-a', '--format', '{{.Repository}}:{{.Tag}}']).stdout.split(/\r?\n/).filter(Boolean);
  const expectedImages = [
    standCtx?.state?.images?.api ?? `gurach-stand-${standName}-api:local`,
    standCtx?.state?.images?.client ?? `gurach-stand-${standName}-client:local`,
    `gurach-rehearsal-${exerciseId}-api:candidate`,
    `gurach-rehearsal-${exerciseId}-client:candidate`,
  ];
  for (const ref of expectedImages) if (imageRefs.includes(ref)) remaining.images.push(ref);
  for (const filter of [`label=gurach.stand.name=${standName}`, `label=${EXERCISE_LABEL}=${exerciseId}`]) {
    const ids = docker(['image', 'ls', '-aq', '--filter', filter]).stdout.split(/\s+/).filter(Boolean);
    for (const id of ids) {
      const ref = docker(['image', 'inspect', '--format', '{{index .RepoTags 0}}', id], { allowFailure: true }).stdout.trim();
      const label = ref || id.slice(0, 19);
      if (!remaining.images.includes(label)) remaining.images.push(label);
    }
  }
  for (const pathname of [paths.stateDir, paths.ingressDir, releaseDir]) {
    if (existsSync(pathname)) remaining.paths.push(path.relative(root, pathname));
  }
  return remaining;
}

async function cleanupCandidate() {
  const names = new Set([
    standCtx?.candidate?.names?.client,
    standCtx?.candidate?.names?.api,
    `gurach-rehearsal-${exerciseId}-api-candidate`,
    `gurach-rehearsal-${exerciseId}-client-candidate`,
  ].filter(Boolean));
  const labeled = docker(['ps', '-aq', '--filter', `label=${EXERCISE_LABEL}=${exerciseId}`], { allowFailure: true });
  for (const id of labeled.stdout.split(/\s+/).filter(Boolean)) {
    const inspected = docker(['inspect', '--format', '{{.Name}}', id], { allowFailure: true });
    const name = inspected.stdout.trim().replace(/^\//, '');
    if (name) names.add(name);
  }
  for (const name of names) {
    const state = containerState(name);
    if (!state) continue;
    if (state.labels[EXERCISE_LABEL] !== exerciseId) continue;
    if (state.running) docker(['stop', '-t', '30', name], { allowFailure: true });
    docker(['rm', '-f', name], { allowFailure: true });
  }
}

function removeCandidateImages() {
  const refs = new Map();
  const candidateImages = standCtx?.candidate?.images;
  if (candidateImages) {
    for (const role of ['client', 'api']) {
      const image = candidateImages[role];
      if (image?.tag) refs.set(image.tag, { role });
    }
  }
  const labeled = docker(['image', 'ls', '-aq', '--filter', `label=${EXERCISE_LABEL}=${exerciseId}`], { allowFailure: true });
  for (const id of labeled.stdout.split(/\s+/).filter(Boolean)) {
    const inspected = docker(['image', 'inspect', id], { allowFailure: true });
    if (inspected.status !== 0) continue;
    const parsed = JSON.parse(inspected.stdout)[0];
    if (parsed.Config?.Labels?.[EXERCISE_LABEL] !== exerciseId) continue;
    const tags = Array.isArray(parsed.RepoTags) ? parsed.RepoTags.filter((tag) => tag && tag !== '<none>:<none>') : [];
    if (tags.length === 0) refs.set(parsed.Id, { role: parsed.Config?.Labels?.[ROLE_LABEL] ?? null });
    for (const tag of tags) refs.set(tag, { role: parsed.Config?.Labels?.[ROLE_LABEL] ?? null });
  }
  for (const [ref, expected] of refs) {
    const inspect = docker(['image', 'inspect', ref], { allowFailure: true });
    if (inspect.status !== 0) continue;
    const parsed = JSON.parse(inspect.stdout)[0];
    const labels = parsed.Config?.Labels ?? {};
    if (labels[EXERCISE_LABEL] !== exerciseId || (expected.role && labels[ROLE_LABEL] !== expected.role)) {
      throw new Error(`Refusing to remove foreign candidate image ${ref}`);
    }
    docker(['image', 'rm', ref], { allowFailure: true });
  }
}

async function cleanupAndVerify() {
  const cleanupErrors = [];
  if (keep) {
    pass('cleanup-skipped', '--keep requested');
    return;
  }
  currentPhase = 'cleanup';
  try {
    await cleanupCandidate();
  } catch (error) {
    cleanupErrors.push(`candidate containers: ${error.message}`);
  }
  try {
    removeCandidateImages();
  } catch (error) {
    cleanupErrors.push(`candidate images: ${error.message}`);
  }
  if (existsSync(paths.stateFile)) {
    const destroy = runNode('scripts/stand.mjs', ['destroy', '--name', standName], { allowFailure: true });
    if (destroy.status !== 0) cleanupErrors.push(`stand destroy: ${`${destroy.stdout}${destroy.stderr}`.trim().slice(-2000)}`);
  } else if (standCtx?.state) {
    cleanupErrors.push('stand state file missing before destroy');
  }
  try {
    if (existsSync(releaseDir)) rmSync(releaseDir, { recursive: true, force: true });
    if (!releaseRootExisted && existsSync(releaseRoot)) {
      try { rmSync(releaseRoot, { recursive: true, force: true }); } catch { /* other rehearsal state may exist */ }
    }
  } catch (error) {
    cleanupErrors.push(`release state: ${error.message}`);
  }
  const remaining = listRemainingResources();
  const leftoverCount = remaining.containers.length + remaining.networks.length + remaining.volumes.length
    + remaining.images.length + remaining.paths.length;
  if (leftoverCount || cleanupErrors.length) {
    fail(`cleanup left resources: ${JSON.stringify(remaining)} errors=${cleanupErrors.join('; ')}`);
  }
  pass('cleanup-resources-removed', `containers=0 networks=0 volumes=0 images=0 paths=0 standDestroyed=yes releaseStateRemoved=yes`);
}

let flowError = null;
try {
  await exerciseBaseline();
  await buildAndStartCandidate();
  await switchTrafficAndExercise();
  await rollbackAndStopCandidate();
} catch (error) {
  flowError = error;
  record('rehearsal-flow', false, error?.message ?? String(error));
} finally {
  try {
    await cleanupAndVerify();
  } catch (error) {
    record('cleanup-resources-removed', false, error?.message ?? String(error));
  }
}

if (!flowError) pass('rehearsal-flow', `track=${standCtx.track._id} sessions=${standCtx.sessions.length} requests=${requestRecords.length}`);
const failed = checks.filter((item) => !item.ok);
const summary = {
  ok: failed.length === 0,
  checks: checks.length,
  passed: checks.length - failed.length,
  failed: failed.length,
  evidence,
};
if (jsonOutput) {
  process.stdout.write(`${JSON.stringify({ ...summary, checkResults: checks }, null, 2)}\n`);
} else {
  for (const item of checks) {
    const marker = item.ok ? 'PASS' : 'FAIL';
    process.stdout.write(`${marker} ${item.name}${item.detail ? ` — ${item.detail}` : ''}\n`);
  }
  process.stdout.write(`\n${summary.ok ? 'PASS' : 'FAIL'}: ${summary.passed}/${summary.checks} checks${summary.ok ? `; stand=${standName}; track=${evidence.track?.id ?? 'n/a'}` : ''}\n`);
}
if (failed.length) {
  for (const item of failed) process.stderr.write(`FAIL ${item.name}: ${item.detail ?? ''}\n`);
  process.exitCode = 1;
}
