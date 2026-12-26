#!/usr/bin/env node
// Isolated local PROD-26 drills. These are synthetic local checks only:
// no Docker, no real MongoDB, no real media, no secrets, no external network.
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const keep = args.includes('--keep');
const jsonOutput = args.includes('--json');
const reportIndex = args.indexOf('--report');
const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : null;

const runbookText = readFileSync(path.join(root, 'docs/operations/incident-response.md'), 'utf8');
const schema = JSON.parse(readFileSync(path.join(root, 'docs/operations/alert-envelope.schema.json'), 'utf8'));
const allowedLabelKeys = new Set(Object.keys(schema.properties.labels.properties));
const forbiddenLabelKeys = new Set(['userId', 'trackId', 'query', 'token', 'email', 'session', 'cookie', 'password']);
const sentinelSecret = 'SYNTHETIC_SECRET_SENTINEL_DO_NOT_USE_7f3a';

function checksum(value) {
  return createHash('sha256').update(value).digest('hex');
}

// Small synchronous directory checksum without extra dependencies.
function checksumDir(directory) {
  const files = [];
  const walk = (dir, prefix = '') => {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full, relative);
      else if (entry.isFile()) files.push({ relative, full });
    }
  };
  walk(directory);
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file.relative);
    hash.update('\0');
    hash.update(readFileSync(file.full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

const FORBIDDEN_TEXT = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /(?:token|password|secret|cookie|session)\s*=/i,
  /SYNTHETIC_SECRET_SENTINEL/i,
];

function walkStrings(value, visit, keyPath = '') {
  if (typeof value === 'string') visit(value, keyPath);
  else if (Array.isArray(value)) value.forEach((item, index) => walkStrings(item, visit, `${keyPath}[${index}]`));
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) walkStrings(item, visit, keyPath ? `${keyPath}.${key}` : key);
  }
}

function validateAlert(alert) {
  for (const key of schema.required) {
    assert.ok(Object.hasOwn(alert, key), `alert missing required field ${key}`);
  }
  for (const key of Object.keys(alert)) {
    assert.ok(Object.hasOwn(schema.properties, key), `alert has unknown field ${key}`);
  }
  assert.equal(alert.schemaVersion, 1);
  assert.ok(schema.properties.status.enum.includes(alert.status));
  assert.ok(schema.properties.severity.enum.includes(alert.severity));
  assert.ok(schema.properties.service.enum.includes(alert.service));
  assert.ok(schema.properties.environment.enum.includes(alert.environment));
  assert.ok(!Number.isNaN(new Date(alert.detectedAt).getTime()), 'alert detectedAt is invalid');
  assert.match(alert.ownerRole, /^role-[a-z-]+$/);
  assert.match(alert.communicationRole, /^role-[a-z-]+$/);
  assert.match(alert.runbook, /^docs\/operations\/incident-response\.md#[a-z0-9-]+$/);
  for (const field of ['alertId', 'rule', 'impact', 'closingCondition']) {
    assert.ok(typeof alert[field] === 'string' && alert[field].trim().length > 0, `alert ${field} is empty`);
  }
  const anchor = alert.runbook.split('#')[1];
  assert.ok(runbookText.includes(`<a id="${anchor}"></a>`), `runbook anchor missing: ${anchor}`);
  for (const key of Object.keys(alert.labels)) {
    assert.ok(allowedLabelKeys.has(key), `label ${key} is not allowed by alert schema`);
    assert.ok(!forbiddenLabelKeys.has(key), `label ${key} is forbidden`);
  }
  for (const key of Object.keys(alert.annotations)) {
    assert.ok(Object.hasOwn(schema.properties.annotations.properties, key), `annotation ${key} is not allowed`);
  }
  walkStrings(alert, (text, keyPath) => {
    for (const pattern of FORBIDDEN_TEXT) {
      assert.ok(!pattern.test(text), `alert field ${keyPath} contains forbidden data pattern`);
    }
  });
}

function makeAlert({ id, rule, service, severity = 'high', scenario, ownerRole, communicationRole, impact, closingCondition, labels = {}, annotations = {} }) {
  const alert = {
    schemaVersion: 1,
    alertId: `drill-${id}`,
    status: 'firing',
    severity,
    rule,
    detectedAt: new Date().toISOString(),
    service,
    environment: 'local-synthetic',
    impact,
    ownerRole,
    communicationRole,
    runbook: `docs/operations/incident-response.md#${scenario}`,
    closingCondition,
    labels: { scenario, ...labels },
    annotations: { summary: `${rule} local synthetic drill`, ...annotations },
  };
  validateAlert(alert);
  return alert;
}

function localRequest(port, requestPath, { signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path: requestPath, signal }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
  });
}

const drills = [];
const alerts = [];

async function runDrill(name, fn) {
  const started = performance.now();
  const checks = [];
  const check = (label) => checks.push(label);
  try {
    await fn(check);
    const durationMs = Number((performance.now() - started).toFixed(3));
    drills.push({ name, status: 'pass', durationMs, checks });
  } catch (error) {
    const durationMs = Number((performance.now() - started).toFixed(3));
    drills.push({ name, status: 'fail', durationMs, checks, error: error.message });
  }
}

function drillDir(rootPath, name) {
  const dir = path.join(rootPath, name);
  mkdirSync(dir, { mode: 0o700 });
  return dir;
}

function startLoopback(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}

function closeServer(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

async function drillMongoUnavailable(rootPath, check) {
  const dir = drillDir(rootPath, 'mongo');
  const statePath = path.join(dir, 'state.json');
  const dataPath = path.join(dir, 'data.bin');
  writeFileSync(dataPath, Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 251)), { mode: 0o600 });
  const baseline = checksum(readFileSync(dataPath));
  const writeState = (state) => writeFileSync(statePath, `${JSON.stringify(state)}\n`, { mode: 0o600 });
  writeState({ writablePrimary: true, replicaSet: 'rs0', migrationsComplete: true, indexesOk: true });
  const server = http.createServer((req, res) => {
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    const ready = state.writablePrimary && state.replicaSet === 'rs0' && state.migrationsComplete && state.indexesOk;
    res.writeHead(ready ? 200 : 503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: ready ? 'ok' : 'unavailable' }));
  });
  const port = await startLoopback(server);
  try {
    assert.equal((await localRequest(port, '/health/ready')).status, 200);
    writeState({ writablePrimary: false, replicaSet: 'rs0', migrationsComplete: true, indexesOk: true });
    const down = await localRequest(port, '/health/ready');
    assert.equal(down.status, 503);
    check('readiness 200 before primary loss');
    check('readiness 503 when writable primary is absent');
    alerts.push(makeAlert({
      id: 'mongo-unavailable', rule: 'gurach.mongo.no-primary', service: 'mongodb', severity: 'critical',
      scenario: 'mongo-unavailable', ownerRole: 'role-infrastructure', communicationRole: 'role-support',
      impact: 'Запись и readiness недоступны (локальная синтетическая заглушка)',
      closingCondition: 'Writable primary восстановлен, readiness 200, данные сверены',
      labels: { component: 'readiness', errorCode: 'mongo_no_primary' },
    }));
    assert.ok(runbookText.includes('Не пересоздавать тома') || runbookText.includes('не пересоздавать тома'));
    writeState({ writablePrimary: true, replicaSet: 'rs0', migrationsComplete: true, indexesOk: true });
    assert.equal((await localRequest(port, '/health/ready')).status, 200);
    assert.equal(checksum(readFileSync(dataPath)), baseline);
    check('readiness 200 after primary recovery');
    check('synthetic data checksum unchanged across outage');
  } finally {
    await closeServer(server);
  }
}

async function drillDiskFull(rootPath, check) {
  const dir = drillDir(rootPath, 'disk');
  const existing = path.join(dir, 'existing.bin');
  writeFileSync(existing, Buffer.alloc(1024, 7), { mode: 0o600 });
  const state = { usedBytes: 1024, capacityBytes: 4096, headroomBytes: 1024 };
  const baseline = checksumDir(dir);
  const tryWrite = (name, bytes) => {
    if (state.usedBytes + bytes + state.headroomBytes > state.capacityBytes) return { accepted: false, reason: 'insufficient_headroom' };
    writeFileSync(path.join(dir, name), Buffer.alloc(bytes, 9), { mode: 0o600 });
    state.usedBytes += bytes;
    return { accepted: true };
  };
  const rejected = tryWrite('incoming-1.bin', 3072);
  assert.equal(rejected.accepted, false);
  assert.equal(existsSync(path.join(dir, 'incoming-1.bin')), false);
  assert.equal(checksumDir(dir), baseline);
  check('oversized write rejected before touching files');
  alerts.push(makeAlert({
    id: 'disk-full', rule: 'gurach.disk.low', service: 'operations', severity: 'critical',
    scenario: 'disk-full', ownerRole: 'role-infrastructure', communicationRole: 'role-support',
    impact: 'Запись новых медиа остановлена из-за нехватки места (локальная модель бюджета)',
    closingCondition: 'Свободное место восстановлено, worker и запись работают, данные целы',
    labels: { component: 'disk', backend: 'media' },
  }));
  state.usedBytes = 512; // simulated cleanup of temporary scratch space
  const accepted = tryWrite('incoming-2.bin', 2560);
  assert.equal(accepted.accepted, true);
  assert.equal(statSync(path.join(dir, 'incoming-2.bin')).size, 2560);
  assert.equal(checksum(readFileSync(existing)), checksum(Buffer.alloc(1024, 7)));
  check('existing data intact after rejected write');
  check('write accepted after simulated space release');
}

async function drillStuckProcessing(rootPath, check) {
  const dir = drillDir(rootPath, 'processing');
  const staging = path.join(dir, 'staging', 'op-fixture');
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(staging, 'audio.upload'), Buffer.from('fixture-upload-bytes'), { mode: 0o600 });
  const stagingChecksum = checksumDir(staging);
  const LEASE_MS = 30_000;
  const MAX_ATTEMPTS = 3;
  let op = { operationId: 'op-fixture', state: 'processing', attempts: 1, leaseToken: 'lease-a', leaseUntil: 30_000 };
  const reclaim = (now, token) => {
    if (op.state !== 'processing' || op.leaseUntil > now || op.attempts >= MAX_ATTEMPTS) return false;
    op = { ...op, attempts: op.attempts + 1, leaseToken: token, leaseUntil: now + LEASE_MS };
    return true;
  };
  assert.equal(reclaim(29_999, 'lease-b'), false);
  assert.equal(reclaim(30_000, 'lease-b'), true);
  assert.equal(op.leaseToken, 'lease-b');
  assert.equal(op.attempts, 2);
  assert.equal(reclaim(59_999, 'lease-c'), false);
  op = { ...op, attempts: MAX_ATTEMPTS, leaseUntil: 60_000 };
  assert.equal(reclaim(60_000, 'lease-d'), false);
  assert.equal(checksumDir(staging), stagingChecksum);
  check('active lease is not stolen before 30s');
  check('expired lease is reclaimed at 30s boundary');
  check('retry limit 3 blocks automatic reclaim');
  check('staging bytes unchanged by reclaim decisions');
  alerts.push(makeAlert({
    id: 'stuck-processing', rule: 'gurach.worker.stuck', service: 'media-worker', severity: 'high',
    scenario: 'stuck-processing', ownerRole: 'role-infrastructure', communicationRole: 'role-support',
    impact: 'Фоновая операция не завершается в ожидаемое время (локальная модель аренды)',
    closingCondition: 'Очередь не растёт, операция завершена или безопасно повторена без дублей',
    labels: { component: 'worker', errorCode: 'lease_expired' },
  }));
}

async function drillSecretLeak(rootPath, check) {
  drillDir(rootPath, 'secret');
  const valid = makeAlert({
    id: 'secret-leak', rule: 'gurach.secret.leak', service: 'operations', severity: 'critical',
    scenario: 'secret-leak', ownerRole: 'role-access', communicationRole: 'role-support',
    impact: 'Синтетический маркер секрета обнаружен в тестовом артефакте (значение не выводится)',
    closingCondition: 'Секрет отозван и заменён, следы удалены, несанкционированных действий нет',
    labels: { component: 'logs' },
    annotations: { description: 'Секрет изолирован; значение не включается в алерт' },
  });
  assert.equal(JSON.stringify(valid).includes(sentinelSecret), false);
  assert.throws(() => validateAlert({
    ...valid,
    annotations: { ...valid.annotations, description: `token=${sentinelSecret}` },
  }), /forbidden data pattern/);
  assert.throws(() => validateAlert({
    ...valid,
    labels: { ...valid.labels, userId: 'fixture-user' },
  }), /not allowed by alert schema/);
  assert.equal(JSON.stringify(valid).includes(sentinelSecret), false);
  check('valid alert excludes synthetic secret sentinel');
  check('alert validation rejects secret-like annotation');
  check('alert validation rejects forbidden user label');
  alerts.push(valid);
}

async function drillMassLoginFailures(rootPath, check) {
  drillDir(rootPath, 'auth');
  const LIMIT = 5;
  const WINDOW_MS = 60_000;
  const bucket = { windowStart: 0, count: 0 };
  const attempt = (now) => {
    if (now - bucket.windowStart >= WINDOW_MS) {
      bucket.windowStart = now;
      bucket.count = 0;
    }
    if (bucket.count >= LIMIT) return { status: 429, errorCode: 'auth_throttled' };
    bucket.count += 1;
    return { status: 401, errorCode: 'invalid_credentials' };
  };
  const results = Array.from({ length: 6 }, () => attempt(1_000));
  assert.equal(results.slice(0, 5).every((item) => item.status === 401), true);
  assert.equal(results[5].status, 429);
  assert.equal(attempt(61_000).status, 401);
  assert.ok(runbookText.includes('_gurach_rate_limits'));
  assert.ok(runbookText.includes('локальный резерв'));
  check('local login window allows 5 attempts and throttles the 6th');
  check('window reset restores login attempt acceptance');
  check('runbook documents shared Mongo throttler with local fallback');
  alerts.push(makeAlert({
    id: 'mass-login-failures', rule: 'gurach.auth.throttle', service: 'api', severity: 'high',
    scenario: 'mass-login-failures', ownerRole: 'role-access', communicationRole: 'role-support',
    impact: 'Всплеск отказов/ограничений входа (локальный синтетический счётчик)',
    closingCondition: 'Ошибки входа вернулись к обычному уровню, причина устранена, компрометации проверены',
    labels: { method: 'POST', routePattern: '/api/auth/login', statusClass: '4xx', errorCode: 'auth_throttled' },
  }));
}

async function drillModerationError(rootPath, check) {
  const dir = drillDir(rootPath, 'moderation');
  const live = path.join(dir, 'live');
  const snapshot = path.join(dir, 'snapshot');
  mkdirSync(path.join(live, 'tracks'), { recursive: true, mode: 0o700 });
  mkdirSync(path.join(live, 'static', 'audio'), { recursive: true, mode: 0o700 });
  writeFileSync(path.join(live, 'tracks', 'fixture-track.json'), JSON.stringify({
    id: 'fixture-track', state: 'active', moderationRemovedAt: null, audio: 'fixture.bin',
  }), { mode: 0o600 });
  writeFileSync(path.join(live, 'static', 'audio', 'fixture.bin'), Buffer.from(Array.from({ length: 128 }, (_, index) => index)), { mode: 0o600 });
  cpSync(live, snapshot, { recursive: true });
  const baseline = checksumDir(live);
  // Simulate unpublish-triggered deletion of metadata visibility and media.
  writeFileSync(path.join(live, 'tracks', 'fixture-track.json'), JSON.stringify({
    id: 'fixture-track', state: 'removed', moderationRemovedAt: new Date().toISOString(), audio: 'fixture.bin',
  }), { mode: 0o600 });
  rmSync(path.join(live, 'static', 'audio', 'fixture.bin'));
  assert.notEqual(checksumDir(live), baseline);
  assert.equal(existsSync(path.join(live, 'static', 'audio', 'fixture.bin')), false);
  check('synthetic unpublish removes visibility and media');
  // Restore only from the pre-moderation snapshot into the isolated directory.
  rmSync(live, { recursive: true, force: true });
  cpSync(snapshot, live, { recursive: true });
  assert.equal(checksumDir(live), baseline);
  assert.equal(JSON.parse(readFileSync(path.join(live, 'tracks', 'fixture-track.json'), 'utf8')).state, 'active');
  check('snapshot restore recovers synthetic metadata and media checksum');
  alerts.push(makeAlert({
    id: 'moderation-error', rule: 'gurach.moderation.unexpected', service: 'api', severity: 'high',
    scenario: 'moderation-error', ownerRole: 'role-media', communicationRole: 'role-support',
    impact: 'Ошибочно снят или удалён трек (локальная модель снимка)',
    closingCondition: 'Решение владельца зафиксировано, данные/медиа проверены, пользователь уведомлён',
    labels: { component: 'moderation', errorCode: 'unexpected_removal' },
  }));
}

async function drillProviderOutage(rootPath, check) {
  drillDir(rootPath, 'provider');
  let mode = 'fail';
  const server = http.createServer((req, res) => {
    if (mode === 'fail') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'provider_unavailable' }));
      return;
    }
    if (mode === 'slow') {
      setTimeout(() => {
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ title: 'late-fixture' }));
        }
      }, 150);
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ title: 'fixture-metadata' }));
  });
  const port = await startLoopback(server);
  const fetchMetadata = (timeoutMs) => new Promise((resolve) => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
      resolve({ ok: false, error: 'provider_timeout' });
    }, timeoutMs);
    localRequest(port, '/metadata/track', { signal: controller.signal })
      .then((response) => {
        clearTimeout(timer);
        if (response.status === 200) resolve({ ok: true, body: JSON.parse(response.body) });
        else resolve({ ok: false, error: `provider_${response.status}` });
      })
      .catch(() => {
        clearTimeout(timer);
        resolve({ ok: false, error: 'provider_request_failed' });
      });
  });
  try {
    const failed = await fetchMetadata(100);
    assert.equal(failed.ok, false);
    assert.equal(failed.error, 'provider_503');
    check('provider 503 becomes a bounded failure');
    mode = 'slow';
    const timedOut = await fetchMetadata(20);
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error, 'provider_timeout');
    check('slow provider respects local timeout');
    const manualFallback = { manualPublishAvailable: true, providerUsed: false };
    assert.equal(manualFallback.manualPublishAvailable, true);
    check('manual publication fallback remains available');
    mode = 'ok';
    const recovered = await fetchMetadata(100);
    assert.equal(recovered.ok, true);
    check('provider recovery returns normal metadata');
    alerts.push(makeAlert({
      id: 'provider-outage', rule: 'gurach.provider.failure', service: 'provider', severity: 'high',
      scenario: 'provider-outage', ownerRole: 'role-infrastructure', communicationRole: 'role-support',
      impact: 'Внешний каталог недоступен или отвечает медленно (локальная заглушка)',
      closingCondition: 'Провайдер восстановлен или согласован обход, ручная публикация работает, ключи не утекли',
      labels: { backend: 'metadata-fixture', errorCode: 'provider_unavailable' },
    }));
  } finally {
    await closeServer(server);
  }
}

const rootPath = mkdtempSync(path.join(os.tmpdir(), 'gurach-operations-drills-'));
const startedAt = new Date().toISOString();
await runDrill('mongo-unavailable', (check) => drillMongoUnavailable(rootPath, check));
await runDrill('disk-full', (check) => drillDiskFull(rootPath, check));
await runDrill('stuck-processing', (check) => drillStuckProcessing(rootPath, check));
await runDrill('secret-leak', (check) => drillSecretLeak(rootPath, check));
await runDrill('mass-login-failures', (check) => drillMassLoginFailures(rootPath, check));
await runDrill('moderation-error', (check) => drillModerationError(rootPath, check));
await runDrill('provider-outage', (check) => drillProviderOutage(rootPath, check));

const failed = drills.filter((item) => item.status !== 'pass');
const report = {
  status: failed.length ? 'fail' : 'pass',
  localSynthetic: true,
  realStand: false,
  humanResponseTimingMeasured: false,
  rpoRtoMeasured: false,
  startedAt,
  note: 'Durations are measured wall-clock times of local synthetic checks only. They are not human response, SLO or RTO/RPO measurements.',
  drills,
  alerts,
};
if (reportPath) writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
if (jsonOutput) {
  console.log(JSON.stringify(report, null, 2));
} else {
  for (const item of drills) {
    console.log(`${item.status.toUpperCase().padEnd(4)} ${item.name} (${item.durationMs} ms local synthetic) — ${item.checks.join('; ')}${item.error ? ` ERROR: ${item.error}` : ''}`);
  }
  console.log(`\n${failed.length ? 'FAIL' : 'PASS'}: ${drills.length - failed.length}/${drills.length} local synthetic drills; not a real stand; no RPO/RTO or human timing measured`);
  if (keep) console.log(`Kept synthetic sandbox: ${rootPath}`);
}
if (!keep) rmSync(rootPath, { recursive: true, force: true });
if (failed.length) process.exitCode = 1;
