#!/usr/bin/env node
// Safe local release-switch, stop and rollback drill.
// Binds only to 127.0.0.1, keeps all data in a temporary directory, and never
// touches Docker, public traffic, real databases or real credentials.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
  renameSync,
  openSync,
  fsyncSync,
  closeSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const jsonOutput = args.includes('--json');
const reportIndex = args.indexOf('--report');
const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : null;

function sessionBucket(token) {
  return Number.parseInt(createHash('sha256').update(token).digest('hex').slice(0, 8), 16) % 100;
}

function writeJsonAtomic(file, value) {
  const temp = `${file}.tmp`;
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const fd = openSync(temp, 'w', 0o600);
  try {
    writeFileSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  renameSync(temp, file);
}

function listFiles(directory, prefix = '') {
  if (!existsSync(directory)) return [];
  const entries = readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    if (entry.name.endsWith('.tmp')) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...listFiles(full, relative));
    else if (entry.isFile()) files.push(relative);
  }
  return files;
}

function checksumDirectory(directory) {
  const hash = createHash('sha256');
  for (const file of listFiles(directory)) {
    hash.update(file);
    hash.update('\0');
    hash.update(readFileSync(path.join(directory, file)));
    hash.update('\0');
  }
  return hash.digest('hex');
}

class Store {
  constructor(root) {
    this.dataDir = path.join(root, 'data');
    this.dbPath = path.join(this.dataDir, 'db.json');
    mkdirSync(path.join(this.dataDir, 'static', 'audio'), { recursive: true, mode: 0o700 });
    mkdirSync(path.join(this.dataDir, 'staging', 'originals'), { recursive: true, mode: 0o700 });
  }

  readDb() {
    return JSON.parse(readFileSync(this.dbPath, 'utf8'));
  }

  writeDb(db) {
    writeJsonAtomic(this.dbPath, db);
  }

  checksum() {
    return checksumDirectory(this.dataDir);
  }
}

function createInitialStand(root) {
  const store = new Store(root);
  const audio1 = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
  const audio2 = Buffer.from(Array.from({ length: 192 }, (_, index) => (index * 3 + 7) % 256));
  writeFileSync(path.join(store.dataDir, 'static', 'audio', 'audio-1.bin'), audio1, { mode: 0o600 });
  writeFileSync(path.join(store.dataDir, 'static', 'audio', 'audio-2.bin'), audio2, { mode: 0o600 });
  writeFileSync(path.join(store.dataDir, 'staging', 'originals', 'original-1.bin'), audio1, { mode: 0o600 });
  const sessions = {};
  for (let index = 0; index < 12; index += 1) {
    sessions[`sess-${index}`] = { userId: index % 2 === 0 ? 'alice' : 'bob' };
  }
  store.writeDb({
    schemaVersion: 1,
    users: {
      alice: { id: 'u1', displayName: 'Alice' },
      bob: { id: 'u2', displayName: 'Bob' },
    },
    sessions,
    tracks: [
      { id: 'track-1', title: 'Existing Track One', artist: 'Test Artist', audioFile: 'audio-1.bin', durationSec: 120 },
      { id: 'track-2', title: 'Existing Track Two', artist: 'Test Artist', audioFile: 'audio-2.bin', durationSec: 90 },
    ],
    playlists: {
      'pl-1': { id: 'pl-1', owner: 'alice', name: 'Old open client playlist', trackIds: ['track-1'] },
    },
    queues: { alice: ['track-1'], bob: [] },
    listens: { alice: 1, bob: 0 },
    writes: 0,
    workerTicks: 0,
  });
  return store;
}

function findSessionToken(store, userId, predicate) {
  const db = store.readDb();
  for (let index = 0; index < 500; index += 1) {
    const token = `sess-${userId}-${index}`;
    if (predicate(sessionBucket(token))) {
      db.sessions[token] = { userId };
      store.writeDb(db);
      return token;
    }
  }
  throw new Error('could not find deterministic session token for traffic bucket');
}

function snapshotData(store, snapshotDir) {
  mkdirSync(snapshotDir, { recursive: true, mode: 0o700 });
  const destination = path.join(snapshotDir, 'data');
  cpSync(store.dataDir, destination, { recursive: true });
  const files = listFiles(destination).map((file) => {
    const full = path.join(destination, file);
    return {
      file,
      bytes: statSync(full).size,
      sha256: createHash('sha256').update(readFileSync(full)).digest('hex'),
    };
  });
  const manifest = {
    createdAt: new Date().toISOString(),
    checksum: checksumDirectory(destination),
    files,
  };
  writeJsonAtomic(path.join(snapshotDir, 'manifest.json'), manifest);
  return manifest;
}

function restoreSnapshot(store, snapshotDir) {
  const manifestPath = path.join(snapshotDir, 'manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const source = path.join(snapshotDir, 'data');
  if (checksumDirectory(source) !== manifest.checksum) throw new Error('snapshot checksum mismatch before restore');
  for (const item of manifest.files) {
    const full = path.join(source, item.file);
    const actual = createHash('sha256').update(readFileSync(full)).digest('hex');
    if (actual !== item.sha256) throw new Error(`snapshot file checksum mismatch: ${item.file}`);
  }
  rmSync(store.dataDir, { recursive: true, force: true });
  cpSync(source, store.dataDir, { recursive: true });
  if (store.checksum() !== manifest.checksum) throw new Error('restored data checksum does not match snapshot');
  return manifest;
}

function sendJson(res, status, payload, headers = {}) {
  const body = Buffer.from(`${JSON.stringify(payload)}\n`);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length, ...headers });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function parseCookie(header, name) {
  const match = new RegExp(`(?:^|;\\s*)${name}=([^;]+)`).exec(header ?? '');
  return match ? decodeURIComponent(match[1]) : null;
}

function createApp({ version, schema, store, control, fault = null }) {
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      const db = store.readDb();
      const baseHeaders = { 'x-gurach-app-version': version };
      if (db.schemaVersion !== schema) {
        sendJson(res, 503, { error: 'schema_mismatch', version, requiredSchema: schema, actualSchema: db.schemaVersion }, baseHeaders);
        return;
      }
      if (fault && fault({ pathname: url.pathname, method: req.method, control })) {
        sendJson(res, 500, { error: 'simulated_release_failure', version }, baseHeaders);
        return;
      }
      if (url.pathname === '/health/ready') {
        sendJson(res, 200, { status: 'ok', version, schemaVersion: db.schemaVersion }, baseHeaders);
        return;
      }
      const token = parseCookie(req.headers.cookie, 'gurach_session');
      const session = token ? db.sessions[token] : null;
      if (!session) {
        sendJson(res, 401, { error: 'unauthenticated' }, baseHeaders);
        return;
      }
      const user = db.users[session.userId];
      if (url.pathname === '/api/me') {
        sendJson(res, 200, {
          user,
          version,
          schemaVersion: db.schemaVersion,
          features: version.startsWith('candidate') ? ['compatible-release'] : [],
        }, baseHeaders);
        return;
      }
      if (url.pathname === '/api/state') {
        sendJson(res, 200, {
          user,
          queue: db.queues[session.userId] ?? [],
          tracks: db.tracks.map((track) => ({ id: track.id, title: track.title })),
          version,
          schemaVersion: db.schemaVersion,
          features: version.startsWith('candidate') ? ['compatible-release'] : [],
          legacyFields: true,
        }, baseHeaders);
        return;
      }
      if (url.pathname === '/api/playlists/pl-1') {
        const playlist = db.playlists['pl-1'];
        sendJson(res, 200, {
          id: playlist.id,
          name: playlist.name,
          owner: playlist.owner,
          trackTitles: playlist.trackIds.map((id) => db.tracks.find((track) => track.id === id)?.title).filter(Boolean),
          legacyFields: true,
          version,
        }, baseHeaders);
        return;
      }
      if (url.pathname === '/api/queue' && req.method === 'POST') {
        if (control.writersStopped) {
          sendJson(res, 503, { error: 'writes_frozen', version }, baseHeaders);
          return;
        }
        const body = JSON.parse((await readBody(req)).toString('utf8') || '{}');
        const track = db.tracks.find((item) => item.id === body.trackId);
        if (!track) {
          sendJson(res, 400, { error: 'unknown_track' }, baseHeaders);
          return;
        }
        const queue = db.queues[session.userId] ?? [];
        if (!queue.includes(track.id)) queue.push(track.id);
        db.queues[session.userId] = queue;
        db.writes += 1;
        store.writeDb(db);
        sendJson(res, 201, { queue, version, schemaVersion: db.schemaVersion }, baseHeaders);
        return;
      }
      const audioMatch = /^\/api\/tracks\/([^/]+)\/audio$/.exec(url.pathname);
      if (audioMatch && (req.method === 'GET' || req.method === 'HEAD')) {
        const track = db.tracks.find((item) => item.id === audioMatch[1]);
        if (!track) {
          sendJson(res, 404, { error: 'not_found' }, baseHeaders);
          return;
        }
        const full = readFileSync(path.join(store.dataDir, 'static', 'audio', track.audioFile));
        const range = req.headers.range;
        let start = 0;
        let end = full.length - 1;
        let status = 200;
        if (range) {
          const match = /^bytes=(\d*)-(\d*)$/.exec(range);
          if (!match) {
            sendJson(res, 416, { error: 'invalid_range' }, baseHeaders);
            return;
          }
          if (match[1] !== '') start = Number(match[1]);
          if (match[2] !== '') end = Math.min(Number(match[2]), full.length - 1);
          if (start < 0 || end < start || start >= full.length) {
            sendJson(res, 416, { error: 'invalid_range' }, baseHeaders);
            return;
          }
          status = 206;
        }
        const slice = full.subarray(start, end + 1);
        const headers = {
          ...baseHeaders,
          'Content-Type': 'audio/mpeg',
          'Accept-Ranges': 'bytes',
          'Content-Length': slice.length,
        };
        if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${full.length}`;
        res.writeHead(status, headers);
        if (req.method === 'HEAD') {
          res.end();
          return;
        }
        if (url.searchParams.get('slow') === '1' && slice.length > 5) {
          res.write(slice.subarray(0, 5));
          const timer = setTimeout(() => res.end(slice.subarray(5)), 120);
          res.on('close', () => clearTimeout(timer));
        } else {
          res.end(slice);
        }
        return;
      }
      sendJson(res, 404, { error: 'not_found' }, baseHeaders);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: 'stand_app_error', message: error.message });
      else res.end();
    }
  });
  let closed = false;
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        version,
        schema,
        port: address.port,
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => {
          if (closed) { done(); return; }
          closed = true;
          server.close(() => done());
        }),
      });
    });
  });
}

function newMetrics() {
  return {
    previous: { requests: 0, completed: 0, errors: 0, failures: 0, latencies: [] },
    candidate: { requests: 0, completed: 0, errors: 0, failures: 0, latencies: [] },
  };
}

function p95(latencies) {
  if (!latencies.length) return 0;
  const sorted = [...latencies].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
}

function metricsSnapshot(metrics) {
  const result = {};
  for (const name of ['previous', 'candidate']) {
    const item = metrics[name];
    result[name] = {
      requests: item.requests,
      completed: item.completed,
      errors: item.errors,
      failures: item.failures,
      errorRate: item.requests ? item.errors / item.requests : 0,
      p95Ms: p95(item.latencies),
    };
  }
  return result;
}

function createProxy({ control, metrics, getBackend }) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/__stand/metrics') {
      sendJson(res, 200, metricsSnapshot(metrics));
      return;
    }
    if (control.writersStopped && req.method !== 'GET' && req.method !== 'HEAD') {
      sendJson(res, 503, { error: 'writes_frozen' });
      return;
    }
    const token = parseCookie(req.headers.cookie, 'gurach_session');
    const key = token ?? req.headers['x-client-id'] ?? 'anonymous';
    let backendName = 'previous';
    if (control.candidatePercent >= 100) backendName = 'candidate';
    else if (control.candidatePercent > 0 && sessionBucket(key) < control.candidatePercent) backendName = 'candidate';
    const app = getBackend(backendName);
    if (!app) {
      sendJson(res, 503, { error: 'backend_unavailable', backend: backendName });
      return;
    }
    const item = metrics[backendName];
    item.requests += 1;
    const started = process.hrtime.bigint();
    const headers = { ...req.headers, host: `127.0.0.1:${app.port}` };
    const upstream = http.request({
      host: '127.0.0.1',
      port: app.port,
      method: req.method,
      path: req.url,
      headers,
    }, (upstreamRes) => {
      const status = upstreamRes.statusCode ?? 502;
      const latency = Number(process.hrtime.bigint() - started) / 1e6;
      item.latencies.push(latency);
      if (status >= 500) item.errors += 1;
      const responseHeaders = {
        ...upstreamRes.headers,
        'x-gurach-backend': backendName,
        'x-gurach-release-version': app.version,
      };
      res.writeHead(status, responseHeaders);
      upstreamRes.on('end', () => {
        item.completed += 1;
        if (backendName === 'candidate' && control.stopOnErrorRate !== undefined &&
            item.requests >= (control.minMonitorRequests ?? 1) &&
            (item.errors / item.requests) >= control.stopOnErrorRate) {
          control.candidatePercent = 0;
          control.autoStopped = true;
          control.autoStopReason = `candidate error rate ${(item.errors / item.requests).toFixed(2)} exceeded ${control.stopOnErrorRate}`;
        }
      });
      upstreamRes.pipe(res);
    });
    upstream.on('error', () => {
      item.errors += 1;
      item.failures += 1;
      if (!res.headersSent) sendJson(res, 502, { error: 'backend_unreachable', backend: backendName });
      else res.end();
    });
    req.pipe(upstream);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        port: address.port,
        url: `http://127.0.0.1:${address.port}`,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function request(baseUrl, method, requestPath, { headers = {}, body = null, onFirstChunk = null } = {}) {
  const target = new URL(requestPath, baseUrl);
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method,
      headers,
    }, (res) => {
      const chunks = [];
      let first = true;
      res.on('data', (chunk) => {
        if (first) {
          first = false;
          if (onFirstChunk) onFirstChunk(res);
        }
        chunks.push(chunk);
      });
      res.on('end', () => resolve({
        status: res.statusCode,
        headers: res.headers,
        bodyText: Buffer.concat(chunks).toString('utf8'),
        body: Buffer.concat(chunks),
      }));
      res.on('error', reject);
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function startWorker(store, control) {
  let stopped = false;
  const timer = setInterval(() => {
    if (stopped || control.workersStopped) return;
    const db = store.readDb();
    db.workerTicks = (db.workerTicks ?? 0) + 1;
    store.writeDb(db);
  }, 10);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

const checks = [];

function check(name, fn) {
  try {
    const detail = fn();
    checks.push({ scenario: currentScenario, name, status: 'pass', detail: detail ?? '' });
  } catch (error) {
    checks.push({ scenario: currentScenario, name, status: 'fail', detail: error.message });
    throw error;
  }
}

let currentScenario = 'init';

async function scenarioCompatibleCanary(root) {
  currentScenario = 'compatible-canary';
  const scenarioRoot = path.join(root, 'compatible-canary');
  mkdirSync(scenarioRoot, { mode: 0o700 });
  const store = createInitialStand(scenarioRoot);
  const control = { candidatePercent: 0, writersStopped: false, workersStopped: false, autoStopped: false };
  const metrics = newMetrics();
  const previous = await createApp({ version: 'previous-v1', schema: 1, store, control });
  const candidate = await createApp({ version: 'candidate-v1', schema: 1, store, control });
  const proxy = await createProxy({
    control,
    metrics,
    getBackend: (name) => (name === 'candidate' ? candidate : previous),
  });
  try {
    const aliceCandidate = findSessionToken(store, 'alice', (bucket) => bucket < 50);
    const bobPrevious = findSessionToken(store, 'bob', (bucket) => bucket >= 50);
    const aliceCookie = `gurach_session=${aliceCandidate}`;
    const bobCookie = `gurach_session=${bobPrevious}`;

    control.candidatePercent = 50;
    const firstCandidate = await request(proxy.url, 'GET', '/api/me', { headers: { cookie: aliceCookie } });
    check('partial-traffic-candidate', () => {
      assert.equal(firstCandidate.status, 200);
      assert.equal(firstCandidate.headers['x-gurach-backend'], 'candidate');
      assert.equal(JSON.parse(firstCandidate.bodyText).user.displayName, 'Alice');
    });
    const repeatedCandidate = await request(proxy.url, 'GET', '/api/me', { headers: { cookie: aliceCookie } });
    check('session-stickiness-candidate', () => {
      assert.equal(repeatedCandidate.headers['x-gurach-backend'], 'candidate');
    });
    const previousResponse = await request(proxy.url, 'GET', '/api/me', { headers: { cookie: bobCookie } });
    check('partial-traffic-previous', () => {
      assert.equal(previousResponse.status, 200);
      assert.equal(previousResponse.headers['x-gurach-backend'], 'previous');
      assert.equal(JSON.parse(previousResponse.bodyText).user.displayName, 'Bob');
    });
    const stateCandidate = await request(proxy.url, 'GET', '/api/state', { headers: { cookie: aliceCookie } });
    const legacyCandidate = await request(proxy.url, 'GET', '/api/playlists/pl-1', {
      headers: { cookie: aliceCookie, 'x-gurach-client': 'legacy' },
    });
    check('old-client-and-compatible-fields', () => {
      assert.equal(stateCandidate.status, 200);
      assert.equal(JSON.parse(stateCandidate.bodyText).features[0], 'compatible-release');
      assert.equal(legacyCandidate.status, 200);
      const playlist = JSON.parse(legacyCandidate.bodyText);
      assert.equal(playlist.legacyFields, true);
      assert.deepEqual(playlist.trackTitles, ['Existing Track One']);
    });

    const writeCandidate = await request(proxy.url, 'POST', '/api/queue', {
      headers: { cookie: aliceCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ trackId: 'track-2' }),
    });
    const writePrevious = await request(proxy.url, 'POST', '/api/queue', {
      headers: { cookie: bobCookie, 'content-type': 'application/json' },
      body: JSON.stringify({ trackId: 'track-2' }),
    });
    check('writes-on-both-backends', () => {
      assert.equal(writeCandidate.status, 201);
      assert.equal(writeCandidate.headers['x-gurach-backend'], 'candidate');
      assert.equal(writePrevious.status, 201);
      assert.equal(writePrevious.headers['x-gurach-backend'], 'previous');
      const db = store.readDb();
      assert.deepEqual(db.queues.alice, ['track-1', 'track-2']);
      assert.deepEqual(db.queues.bob, ['track-2']);
    });

    control.candidatePercent = 0;
    const stateAfterStop = await request(proxy.url, 'GET', '/api/state', { headers: { cookie: aliceCookie } });
    check('stop-returns-traffic-and-keeps-compatible-data', () => {
      assert.equal(stateAfterStop.headers['x-gurach-backend'], 'previous');
      assert.deepEqual(JSON.parse(stateAfterStop.bodyText).queue, ['track-1', 'track-2']);
    });

    control.candidatePercent = 100;
    const fullCandidate = await request(proxy.url, 'GET', '/api/state', {
      headers: { cookie: bobCookie, 'x-gurach-client': 'legacy' },
    });
    const audioCandidate = await request(proxy.url, 'GET', '/api/tracks/track-1/audio', {
      headers: { cookie: aliceCookie, range: 'bytes=10-29' },
    });
    check('full-candidate-live-session-legacy-audio', () => {
      assert.equal(fullCandidate.status, 200);
      assert.equal(fullCandidate.headers['x-gurach-backend'], 'candidate');
      assert.equal(JSON.parse(fullCandidate.bodyText).user.displayName, 'Bob');
      assert.equal(audioCandidate.status, 206);
      assert.equal(audioCandidate.headers['x-gurach-backend'], 'candidate');
      assert.equal(audioCandidate.headers['content-range'], 'bytes 10-29/256');
      assert.deepEqual(audioCandidate.body, Buffer.from(Array.from({ length: 20 }, (_, index) => index + 10)));
    });

    control.candidatePercent = 0;
    let switched = false;
    const slowRequest = request(proxy.url, 'GET', '/api/tracks/track-1/audio?slow=1', {
      headers: { cookie: aliceCookie, range: 'bytes=0-199' },
      onFirstChunk: () => {
        control.candidatePercent = 100;
        switched = true;
      },
    });
    const slowResponse = await slowRequest;
    check('audio-in-flight-during-switch', () => {
      assert.equal(switched, true);
      assert.equal(slowResponse.status, 206);
      assert.equal(slowResponse.headers['x-gurach-backend'], 'previous');
      assert.deepEqual(slowResponse.body, Buffer.from(Array.from({ length: 200 }, (_, index) => index)));
    });
    const afterSwitchAudio = await request(proxy.url, 'GET', '/api/tracks/track-1/audio', {
      headers: { cookie: aliceCookie, range: 'bytes=0-19' },
    });
    check('new-audio-after-switch', () => {
      assert.equal(afterSwitchAudio.headers['x-gurach-backend'], 'candidate');
      assert.equal(afterSwitchAudio.status, 206);
      assert.deepEqual(afterSwitchAudio.body, Buffer.from(Array.from({ length: 20 }, (_, index) => index)));
    });
    const metricsValue = await request(proxy.url, 'GET', '/__stand/metrics');
    const snapshot = JSON.parse(metricsValue.bodyText);
    check('metrics-record-both-backends', () => {
      assert.ok(snapshot.previous.requests > 0);
      assert.ok(snapshot.candidate.requests > 0);
      assert.equal(snapshot.candidate.errors, 0);
      assert.ok(snapshot.candidate.p95Ms >= 0);
      assert.ok(snapshot.previous.p95Ms >= 0);
    });
    return {
      name: 'compatible-canary',
      checks: checks.filter((item) => item.scenario === currentScenario),
      metrics: snapshot,
    };
  } finally {
    await proxy.close();
    await Promise.all([previous.close(), candidate.close()]);
  }
}

async function scenarioBadCanary(root) {
  currentScenario = 'bad-canary';
  const scenarioRoot = path.join(root, 'bad-canary');
  mkdirSync(scenarioRoot, { mode: 0o700 });
  const store = createInitialStand(scenarioRoot);
  const control = {
    candidatePercent: 50,
    writersStopped: false,
    workersStopped: false,
    stopOnErrorRate: 0.5,
    minMonitorRequests: 2,
    autoStopped: false,
  };
  const metrics = newMetrics();
  const previous = await createApp({ version: 'previous-v1', schema: 1, store, control });
  const candidate = await createApp({
    version: 'candidate-bad',
    schema: 1,
    store,
    control,
    fault: ({ pathname }) => pathname === '/api/playlists/pl-1',
  });
  const proxy = await createProxy({
    control,
    metrics,
    getBackend: (name) => (name === 'candidate' ? candidate : previous),
  });
  try {
    const token = findSessionToken(store, 'alice', (bucket) => bucket < 50);
    const cookie = `gurach_session=${token}`;
    const baselineChecksum = store.checksum();
    const failed = await request(proxy.url, 'GET', '/api/playlists/pl-1', { headers: { cookie } });
    const failedAgain = await request(proxy.url, 'GET', '/api/playlists/pl-1', { headers: { cookie } });
    check('monitor-sees-errors', () => {
      assert.equal(failed.status, 500);
      assert.equal(failedAgain.status, 500);
      assert.equal(failed.headers['x-gurach-backend'], 'candidate');
      assert.equal(control.autoStopped, true);
      assert.equal(control.candidatePercent, 0);
      assert.match(control.autoStopReason, /error rate/);
    });
    const recovered = await request(proxy.url, 'GET', '/api/playlists/pl-1', { headers: { cookie } });
    const me = await request(proxy.url, 'GET', '/api/me', { headers: { cookie } });
    check('auto-stop-returns-all-traffic', () => {
      assert.equal(recovered.status, 200);
      assert.equal(recovered.headers['x-gurach-backend'], 'previous');
      assert.equal(me.status, 200);
      assert.equal(me.headers['x-gurach-backend'], 'previous');
      assert.equal(store.checksum(), baselineChecksum);
    });
    const metricsValue = await request(proxy.url, 'GET', '/__stand/metrics');
    const snapshot = JSON.parse(metricsValue.bodyText);
    check('bad-canary-metrics', () => {
      assert.ok(snapshot.candidate.errors >= 2);
      assert.ok(snapshot.candidate.errorRate >= 0.5);
      assert.ok(snapshot.candidate.completed >= 2);
      assert.ok(snapshot.candidate.p95Ms >= 0);
      assert.equal(snapshot.previous.errors, 0);
    });
    return {
      name: 'bad-canary',
      checks: checks.filter((item) => item.scenario === currentScenario),
      metrics: snapshot,
    };
  } finally {
    await proxy.close();
    await Promise.all([previous.close(), candidate.close()]);
  }
}

async function scenarioIncompatibleRollback(root) {
  currentScenario = 'incompatible-schema-rollback';
  const scenarioRoot = path.join(root, 'incompatible-rollback');
  mkdirSync(scenarioRoot, { mode: 0o700 });
  const store = createInitialStand(scenarioRoot);
  const control = { candidatePercent: 0, writersStopped: false, workersStopped: false };
  const metrics = newMetrics();
  const previous = await createApp({ version: 'previous-v1', schema: 1, store, control });
  const candidate = await createApp({
    version: 'candidate-v2',
    schema: 2,
    store,
    control,
    fault: ({ pathname, control: state }) => state.failV2 === true && pathname === '/api/me',
  });
  const proxy = await createProxy({
    control,
    metrics,
    getBackend: (name) => (name === 'candidate' ? candidate : previous),
  });
  const worker = startWorker(store, control);
  try {
    const token = findSessionToken(store, 'alice', (bucket) => bucket < 50);
    const cookie = `gurach_session=${token}`;
    await new Promise((resolve) => setTimeout(resolve, 45));
    check('worker-active-before-freeze', () => {
      assert.ok(store.readDb().workerTicks >= 2);
    });
    const candidateNotReady = await request(candidate.url, 'GET', '/health/ready', { headers: { cookie } });
    check('candidate-v2-refuses-v1-schema', () => {
      assert.equal(candidateNotReady.status, 503);
      assert.equal(JSON.parse(candidateNotReady.bodyText).error, 'schema_mismatch');
    });

    control.writersStopped = true;
    control.workersStopped = true;
    worker.stop();
    const ticksAtFreeze = store.readDb().workerTicks;
    const frozenWrite = await request(proxy.url, 'POST', '/api/queue', {
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ trackId: 'track-2' }),
    });
    await new Promise((resolve) => setTimeout(resolve, 35));
    check('freeze-stops-writers-and-workers', () => {
      assert.equal(frozenWrite.status, 503);
      assert.equal(JSON.parse(frozenWrite.bodyText).error, 'writes_frozen');
      assert.equal(store.readDb().workerTicks, ticksAtFreeze);
    });

    const snapshotDir = path.join(scenarioRoot, 'snapshot-before-v2');
    const manifest = snapshotData(store, snapshotDir);
    const baselineAtFreeze = store.checksum();
    check('consistent-snapshot-taken', () => {
      assert.equal(manifest.checksum, baselineAtFreeze);
      assert.ok(manifest.files.some((item) => item.file === 'db.json'));
      assert.ok(manifest.files.some((item) => item.file === 'static/audio/audio-1.bin'));
      assert.ok(manifest.files.some((item) => item.file === 'staging/originals/original-1.bin'));
    });

    const migrated = store.readDb();
    migrated.schemaVersion = 2;
    migrated.migration = { from: 1, to: 2, appliedAt: new Date().toISOString() };
    store.writeDb(migrated);
    const candidateReady = await request(candidate.url, 'GET', '/health/ready');
    const previousReady = await request(previous.url, 'GET', '/health/ready');
    check('schema-migration-invalidates-previous-version', () => {
      assert.equal(candidateReady.status, 200);
      assert.equal(previousReady.status, 503);
    });

    control.candidatePercent = 100;
    const candidateMe = await request(proxy.url, 'GET', '/api/me', { headers: { cookie } });
    const candidateLegacy = await request(proxy.url, 'GET', '/api/playlists/pl-1', {
      headers: { cookie, 'x-gurach-client': 'legacy' },
    });
    const candidateAudio = await request(proxy.url, 'GET', '/api/tracks/track-1/audio', {
      headers: { cookie, range: 'bytes=10-29' },
    });
    check('candidate-live-session-legacy-audio', () => {
      assert.equal(candidateMe.status, 200);
      assert.equal(candidateMe.headers['x-gurach-backend'], 'candidate');
      assert.equal(JSON.parse(candidateMe.bodyText).user.displayName, 'Alice');
      assert.equal(candidateLegacy.status, 200);
      assert.equal(JSON.parse(candidateLegacy.bodyText).legacyFields, true);
      assert.equal(candidateAudio.status, 206);
      assert.deepEqual(candidateAudio.body, Buffer.from(Array.from({ length: 20 }, (_, index) => index + 10)));
    });

    control.failV2 = true;
    control.stopOnErrorRate = 0.2;
    control.minMonitorRequests = 1;
    const failedMe = await request(proxy.url, 'GET', '/api/me', { headers: { cookie } });
    check('candidate-failure-triggers-stop', () => {
      assert.equal(failedMe.status, 500);
      assert.equal(failedMe.headers['x-gurach-backend'], 'candidate');
      assert.equal(control.autoStopped, true);
      assert.equal(control.candidatePercent, 0);
      assert.match(control.autoStopReason, /error rate/);
    });

    await candidate.close();
    const restored = restoreSnapshot(store, snapshotDir);
    control.failV2 = false;
    const previousAfterRestore = await request(previous.url, 'GET', '/health/ready');
    const candidateClosedReady = await request(candidate.url, 'GET', '/health/ready').catch(() => ({ status: 502 }));
    check('rollback-restores-schema-and-previous-version', () => {
      assert.equal(store.readDb().schemaVersion, 1);
      assert.equal(restored.checksum, baselineAtFreeze);
      assert.equal(store.checksum(), baselineAtFreeze);
      assert.equal(previousAfterRestore.status, 200);
      assert.notEqual(candidateClosedReady.status, 200);
    });

    control.writersStopped = false;
    control.workersStopped = false;
    const restoredMe = await request(proxy.url, 'GET', '/api/me', { headers: { cookie } });
    const restoredLegacy = await request(proxy.url, 'GET', '/api/playlists/pl-1', {
      headers: { cookie, 'x-gurach-client': 'legacy' },
    });
    const restoredAudio = await request(proxy.url, 'GET', '/api/tracks/track-1/audio', {
      headers: { cookie, range: 'bytes=10-29' },
    });
    check('rollback-keeps-live-session-old-client-and-audio', () => {
      assert.equal(restoredMe.status, 200);
      assert.equal(restoredMe.headers['x-gurach-backend'], 'previous');
      assert.equal(JSON.parse(restoredMe.bodyText).user.displayName, 'Alice');
      assert.equal(restoredLegacy.status, 200);
      assert.deepEqual(JSON.parse(restoredLegacy.bodyText).trackTitles, ['Existing Track One']);
      assert.equal(restoredAudio.status, 206);
      assert.deepEqual(restoredAudio.body, Buffer.from(Array.from({ length: 20 }, (_, index) => index + 10)));
    });
    const writeAfterRollback = await request(proxy.url, 'POST', '/api/queue', {
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ trackId: 'track-2' }),
    });
    check('writes-resume-after-rollback', () => {
      assert.equal(writeAfterRollback.status, 201);
      assert.equal(writeAfterRollback.headers['x-gurach-backend'], 'previous');
      assert.deepEqual(JSON.parse(writeAfterRollback.bodyText).queue, ['track-1', 'track-2']);
      const db = store.readDb();
      assert.equal(db.schemaVersion, 1);
      assert.equal(db.writes, 1);
    });
    const metricsValue = await request(proxy.url, 'GET', '/__stand/metrics');
    const snapshot = JSON.parse(metricsValue.bodyText);
    check('incompatible-rollback-metrics', () => {
      assert.ok(snapshot.candidate.errors >= 1);
      assert.ok(snapshot.previous.requests >= 3);
      assert.ok(snapshot.previous.p95Ms >= 0);
    });
    return {
      name: 'incompatible-schema-rollback',
      checks: checks.filter((item) => item.scenario === currentScenario),
      metrics: snapshot,
      checksums: { snapshot: manifest.checksum, restored: store.checksum() },
    };
  } finally {
    worker.stop();
    await proxy.close();
    await Promise.all([previous.close(), candidate.close().catch(() => {})]);
  }
}

async function main() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'gurach-release-stand-'));
  const results = [];
  let failure = null;
  try {
    results.push(await scenarioCompatibleCanary(root));
    results.push(await scenarioBadCanary(root));
    results.push(await scenarioIncompatibleRollback(root));
  } catch (error) {
    failure = error;
  } finally {
    if (!keep) rmSync(root, { recursive: true, force: true });
  }
  const report = {
    status: failure ? 'fail' : 'pass',
    safeLocalOnly: true,
    hostChanges: false,
    realDataUsed: false,
    scenarios: results,
    checks,
    ...(failure ? { error: failure.message } : {}),
  };
  if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  if (jsonOutput) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const item of checks) {
      console.log(`${item.status.toUpperCase().padEnd(4)} [${item.scenario}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
    }
    if (failure) console.error(`release-stand: FAIL ${failure.message}`);
    else console.log(`release-stand: PASS ${checks.filter((item) => item.status === 'pass').length} checks in 3 safe local scenarios`);
    if (keep) console.log(`Kept sandbox: ${root}`);
  }
  if (failure) process.exitCode = 1;
}

main();
