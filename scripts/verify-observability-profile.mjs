#!/usr/bin/env node
// Isolated local verification for the optional PROD-18 observability profile.
// Uses pinned Docker images, synthetic values and an internal-only network with no
// published ports; no real data, external notifications or host network exposure.
// Cleans up by default.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const project = `gurach-obs-verify-${randomBytes(4).toString('hex')}`;
const distPath = path.join(root, 'server/dist');
if (!existsSync(path.join(distPath, 'observability/metrics.js'))) {
  throw new Error('server/dist is missing. Run `npm run build --prefix server` first.');
}
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'gurach-prod18-observe-'));
chmodSync(tempRoot, 0o700);
const controlDir = path.join(tempRoot, 'control');
const fixtureDir = path.join(tempRoot, 'fixture');
mkdirSync(controlDir, { mode: 0o700 });
mkdirSync(fixtureDir, { mode: 0o700 });
writeFileSync(path.join(controlDir, 'mode'), 'ok\n', { mode: 0o600 });

const checks = [];
const observed = {};
function pass(name, detail = '') {
  checks.push({ name, detail });
  console.log(`PASS ${name}${detail ? `: ${detail}` : ''}`);
}
function fail(name, error) {
  console.error(`FAIL ${name}: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}

const composeFiles = {
  base: path.join(root, 'deploy/compose.yml'),
  observability: path.join(root, 'deploy/compose.observability.yml'),
  fixture: path.join(tempRoot, 'compose.fixture.yml'),
};

const synthetic = {
  GURACH_MONGO_KEY: randomBytes(32).toString('base64url'),
  GURACH_MONGO_ROOT_PASSWORD: randomBytes(24).toString('base64url'),
  GURACH_MONGO_APP_PASSWORD: randomBytes(24).toString('base64url'),
  GURACH_CACHE_SECRET: randomBytes(32).toString('base64url'),
  GURACH_INITIAL_PASSWORD: randomBytes(24).toString('base64url'),
  GURACH_METRICS_TOKEN: randomBytes(32).toString('base64url'),
};
const env = {
  ...process.env,
  ...synthetic,
  GURACH_OBSERVABILITY_TARGET: 'metrics-fixture:8080',
  GURACH_OBSERVABILITY_SCRAPE_INTERVAL: '1s',
  GURACH_OBSERVABILITY_SCRAPE_TIMEOUT: '900ms',
};
delete env.COMPOSE_PROFILES;

const fixtureSource = `import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, statfsSync } from 'node:fs';
import { MetricsRegistry, recordHttpRequest } from '/opt/gurach/server-dist/observability/metrics.js';

const token = process.env.METRICS_TOKEN ?? '';
if (!/^[A-Za-z0-9._~-]{32,256}$/.test(token)) throw new Error('fixture requires a synthetic metrics token');
const registry = new MetricsRegistry();
mkdirSync('/tmp/static', { recursive: true, mode: 0o700 });
mkdirSync('/tmp/staging', { recursive: true, mode: 0o700 });
let mode = 'ok';
let expected = Date.now() + 1000;

function readMode() {
  try {
    const value = readFileSync('/control/mode', 'utf8').trim();
    if (value === 'ok' || value === 'fail') mode = value;
  } catch { /* Keep the last known phase. */ }
}

function collectRuntime() {
  const memory = process.memoryUsage();
  registry.setGauge('gurach_process_resident_memory_bytes', {}, memory.rss);
  registry.setGauge('gurach_process_heap_used_bytes', {}, memory.heapUsed);
  registry.setGauge('gurach_process_heap_total_bytes', {}, memory.heapTotal);
  const cpu = process.cpuUsage();
  registry.setGauge('gurach_process_cpu_seconds', { mode: 'user' }, cpu.user / 1_000_000);
  registry.setGauge('gurach_process_cpu_seconds', { mode: 'system' }, cpu.system / 1_000_000);
  try { registry.setGauge('gurach_process_open_fds', {}, readdirSync('/proc/self/fd').length); } catch {}
  for (const [volume, directory] of [['static', '/tmp/static'], ['staging', '/tmp/staging']]) {
    try {
      const stats = statfsSync(directory);
      registry.setGauge('gurach_disk_available_bytes', { volume }, Number(stats.bavail) * Number(stats.bsize));
      registry.setGauge('gurach_disk_available_inodes', { volume }, Number(stats.ffree));
    } catch {}
  }
  registry.setGauge('gurach_maintenance_queue_jobs', { queue: 'mediaoperations', state: 'pending' }, 0);
  registry.setGauge('gurach_maintenance_queue_jobs', { queue: 'cacheevents', state: 'pending' }, 0);
  registry.setGauge('gurach_maintenance_queue_oldest_due_age_seconds', { queue: 'mediaoperations' }, 0);
  registry.setGauge('gurach_maintenance_queue_oldest_due_age_seconds', { queue: 'cacheevents' }, 0);
  registry.increment('gurach_background_jobs_total', { kind: 'upload', outcome: 'completed' }, 1);
}
collectRuntime();
setInterval(() => {
  const now = Date.now();
  const lag = Math.max(0, now - expected) / 1000;
  expected = now + 1000;
  registry.setGauge('gurach_nodejs_eventloop_lag_seconds', {}, lag);
  collectRuntime();
}, 1000).unref();
setInterval(() => {
  readMode();
  recordHttpRequest(registry, 'GET', '/tracks', mode === 'fail' ? 500 : 200, 0.02);
}, 100).unref();

const server = createServer((request, response) => {
  if (request.method === 'GET' && request.url === '/internal/metrics') {
    const supplied = createHash('sha256').update(request.headers.authorization ?? '').digest();
    const expectedDigest = createHash('sha256').update(\`Bearer \${token}\`).digest();
    if (!timingSafeEqual(supplied, expectedDigest)) {
      response.writeHead(401).end();
      return;
    }
    collectRuntime();
    response.writeHead(200, {
      'content-type': 'text/plain; version=0.0.4; charset=utf-8',
      'cache-control': 'no-store',
    });
    response.end(registry.render());
    return;
  }
  response.writeHead(404).end();
});
server.listen(8080, '0.0.0.0', () => console.log('fixture metrics endpoint ready'));
`;
writeFileSync(path.join(fixtureDir, 'server.mjs'), fixtureSource, { mode: 0o600 });

writeFileSync(composeFiles.fixture, `services:
  metrics-fixture:
    image: node:24.21.0-bookworm-slim@sha256:d6aa754f16b3197301076f047b5def2f02ea1dbbc2ca920407d46d7ec7f87b20
    profiles: ["observability"]
    entrypoint: ["node"]
    command: ["/opt/fixture/server.mjs"]
    user: "${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}"
    read_only: true
    tmpfs:
      - /tmp:rw,noexec,nosuid,size=32m
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    mem_limit: 128m
    cpus: 0.5
    pids_limit: 128
    environment:
      METRICS_TOKEN: ${'${GURACH_METRICS_TOKEN}'}
      NODE_ENV: test
    volumes:
      - ${path.join(fixtureDir, 'server.mjs')}:/opt/fixture/server.mjs:ro
      - ${distPath}:/opt/gurach/server-dist:ro
      - ${path.join(root, 'server/package.json')}:/opt/gurach/package.json:ro
      - ${controlDir}:/control:rw
    networks:
      - observability
`, { mode: 0o600 });

function composeArgs(extra = []) {
  return [
    'compose', '--project-name', project,
    '-f', composeFiles.base,
    '-f', composeFiles.observability,
    '-f', composeFiles.fixture,
    '--profile', 'observability',
    ...extra,
  ];
}
function runDocker(args, { allowFailure = false, timeout = 120_000 } = {}) {
  const result = spawnSync('docker', args, { cwd: root, env, encoding: 'utf8', timeout });
  if (!allowFailure && (result.error || result.status !== 0)) {
    const detail = result.error?.message ?? `exit=${result.status}; ${result.stderr?.trim().split('\n').slice(-3).join(' | ')}`;
    throw new Error(`docker ${args.slice(0, 2).join(' ')} failed: ${detail}`);
  }
  return result;
}
let prometheusContainer = '';
function promGet(requestPath, { allowFailure = false } = {}) {
  assert.ok(prometheusContainer, 'Prometheus container is not running');
  return runDocker(['exec', prometheusContainer, '/bin/wget', '-q', '-O', '-', `http://127.0.0.1:9090${requestPath}`], {
    allowFailure,
    timeout: 10_000,
  });
}
function promJson(requestPath) {
  const result = promGet(requestPath);
  return JSON.parse(result.stdout);
}
function prometheusQuery(query) {
  const body = promJson(`/api/v1/query?query=${encodeURIComponent(query)}`);
  assert.equal(body.status, 'success', `Prometheus query failed: ${query}`);
  return body.data.result;
}
async function waitFor(label, timeoutMs, probe) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`${label} timed out after ${timeoutMs} ms${lastError ? `: ${lastError.message}` : ''}`);
}

function loadProd26Contract() {
  for (const file of ['docs/operations/alert-envelope.schema.json', 'docs/operations/incident-response.md']) {
    if (existsSync(path.join(root, file))) {
      return {
        schema: JSON.parse(readFileSync(path.join(root, 'docs/operations/alert-envelope.schema.json'), 'utf8')),
        runbook: readFileSync(path.join(root, 'docs/operations/incident-response.md'), 'utf8'),
        source: 'worktree',
      };
    }
  }
  const schema = spawnSync('git', ['-C', root, 'show', '9933dec9:docs/operations/alert-envelope.schema.json'], { encoding: 'utf8' });
  const runbook = spawnSync('git', ['-C', root, 'show', '9933dec9:docs/operations/incident-response.md'], { encoding: 'utf8' });
  if (schema.status !== 0 || runbook.status !== 0) {
    throw new Error('PROD-26 alert contract is unavailable (expected files or git object 9933dec9)');
  }
  return { schema: JSON.parse(schema.stdout), runbook: runbook.stdout, source: 'git-show-9933dec9' };
}

const FORBIDDEN_TEXT = [
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /(?:token|password|secret|cookie|session)\s*=/i,
  /SYNTHETIC_SECRET_SENTINEL/i,
];
const FORBIDDEN_LABELS = new Set(['userId', 'trackId', 'query', 'token', 'email', 'session', 'cookie', 'password']);
function assertSafeStrings(value, label, pathPrefix = '') {
  if (typeof value === 'string') {
    for (const pattern of FORBIDDEN_TEXT) assert.ok(!pattern.test(value), `${label}${pathPrefix} contains forbidden data`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertSafeStrings(item, label, `${pathPrefix}[${index}]`));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) assertSafeStrings(item, label, `${pathPrefix}.${key}`);
  }
}

function validateRuleContract(rule, contract) {
  const schema = contract.schema;
  const allowedTechnical = new Set(Object.keys(schema.properties.labels.properties));
  const allowedRuleLabels = new Set(['severity', 'service', ...allowedTechnical]);
  for (const key of Object.keys(rule.labels)) {
    assert.ok(allowedRuleLabels.has(key), `rule ${rule.name} has unexpected label ${key}`);
    assert.ok(!FORBIDDEN_LABELS.has(key), `rule ${rule.name} has forbidden label ${key}`);
  }
  assert.ok(schema.properties.severity.enum.includes(rule.labels.severity), `bad severity in ${rule.name}`);
  assert.ok(schema.properties.service.enum.includes(rule.labels.service), `bad service in ${rule.name}`);
  for (const [key, value] of Object.entries(rule.labels)) {
    const pattern = schema.properties.labels.properties[key]?.pattern;
    if (pattern) assert.match(String(value), new RegExp(pattern), `rule ${rule.name} label ${key}`);
    assertSafeStrings(String(value), `rule ${rule.name}.labels.${key}`);
  }
  for (const key of ['alertId', 'rule', 'summary', 'description', 'impact', 'ownerRole', 'communicationRole', 'runbook', 'closingCondition']) {
    assert.ok(typeof rule.annotations[key] === 'string' && rule.annotations[key].trim(), `rule ${rule.name} missing annotation ${key}`);
  }
  assert.match(rule.annotations.alertId, /^[a-z0-9-]+$/);
  assert.match(rule.annotations.ownerRole, /^role-[a-z-]+$/);
  assert.match(rule.annotations.communicationRole, /^role-[a-z-]+$/);
  if (rule.annotations.escalationRole) assert.match(rule.annotations.escalationRole, /^role-[a-z-]+$/);
  assert.match(rule.annotations.runbook, /^docs\/operations\/incident-response\.md#[a-z0-9-]+$/);
  const anchor = rule.annotations.runbook.split('#')[1];
  assert.ok(contract.runbook.includes(`<a id="${anchor}"></a>`), `runbook anchor missing: ${anchor}`);
  assert.ok(!/userId|trackId|email|token|password|secret|session|cookie|query\s*=/i.test(rule.query), `rule ${rule.name} query uses identity labels`);
  assertSafeStrings(rule.labels, `rule ${rule.name}.labels`);
  assertSafeStrings(rule.annotations, `rule ${rule.name}.annotations`);
}

let cleanupNeeded = false;

try {
  // 1. Static profile/config contract checks.
  const contract = loadProd26Contract();
  const configResult = runDocker(composeArgs(['config', '--format', 'json']));
  const config = JSON.parse(configResult.stdout);
  const expectedRules = [
    'gurach_http_5xx_rate', 'gurach_http_429_rate', 'gurach_http_p95_latency',
    'gurach_worker_stuck', 'gurach_queue_age_media', 'gurach_cache_event_backlog', 'gurach_event_loop_lag',
  ];
  const rulesText = readFileSync(path.join(root, 'deploy/observability/rules/gurach-alerts.yml'), 'utf8');
  for (const name of expectedRules) assert.ok(rulesText.includes(`alert: ${name}`), `missing rule ${name}`);
  const collector = config.services['otel-collector'];
  const prometheus = config.services.prometheus;
  const fixture = config.services['metrics-fixture'];
  assert.ok(collector.image.includes('@sha256:') && /@sha256:[0-9a-f]{64}$/.test(collector.image), 'collector image digest not pinned');
  assert.ok(prometheus.image.includes('@sha256:') && /@sha256:[0-9a-f]{64}$/.test(prometheus.image), 'prometheus image digest not pinned');
  assert.ok(fixture.image.includes('@sha256:') && /@sha256:[0-9a-f]{64}$/.test(fixture.image), 'fixture image digest not pinned');
  assert.ok(!collector.ports || collector.ports.length === 0, 'collector must not publish ports');
  assert.ok(!fixture.ports || fixture.ports.length === 0, 'fixture must not publish ports');
  assert.ok(!prometheus.ports || prometheus.ports.length === 0, 'Prometheus must not publish ports');
  assert.equal(config.networks.observability.internal, true, 'observability network must be internal');
  assert.ok(collector.read_only && prometheus.read_only, 'observability containers must be read-only');
  assert.ok(collector.profiles.includes('observability') && prometheus.profiles.includes('observability'), 'profile observability missing');
  const promCommand = prometheus.command.join(' ');
  assert.match(promCommand, /--storage\.tsdb\.retention\.time=24h/);
  assert.match(promCommand, /--storage\.tsdb\.retention\.size=256MB/);
  assert.match(promCommand, /--web\.enable-remote-write-receiver/);
  assert.ok(config.volumes['prometheus-data'], 'Prometheus data volume missing');
  assert.equal(collector.logging?.options?.['max-size'], '10m');
  assert.equal(collector.logging?.options?.['max-file'], '2');
  assert.equal(prometheus.logging?.options?.['max-size'], '10m');
  assert.equal(prometheus.logging?.options?.['max-file'], '2');
  assert.ok(!JSON.stringify(config.services).includes('alertmanager'), 'external alertmanager must not be configured');
  const docs = readFileSync(path.join(root, 'docs/operations/observability.md'), 'utf8');
  for (const marker of ['deploy/compose.observability.yml', 'docker compose', '24h', '256MB', 'METRICS_TOKEN', 'нет опубликованных портов']) {
    assert.ok(docs.includes(marker), `observability docs missing marker: ${marker}`);
  }
  pass('static-profile-contract', 'pinned digests, internal network, no published ports, retention, logs and docs');

  // 2. Start isolated profile with a synthetic runtime fixture.
  cleanupNeeded = true;
  runDocker(composeArgs(['up', '-d', '--no-build', '--remove-orphans', 'otel-collector', 'prometheus', 'metrics-fixture']), { timeout: 120_000 });
  pass('profile-started');
  prometheusContainer = runDocker(composeArgs(['ps', '-q', 'prometheus'])).stdout.trim();
  assert.match(prometheusContainer, /^[0-9a-f]{12,64}$/, 'Prometheus container ID unavailable');

  await waitFor('Prometheus ready', 45_000, async () => promGet('/-/ready', { allowFailure: true }).status === 0);
  pass('prometheus-ready', 'exec over internal-only network');
  const publishedPorts = JSON.parse(runDocker(['inspect', prometheusContainer, '--format', '{{json .NetworkSettings.Ports}}']).stdout);
  const publishedBindings = Object.values(publishedPorts).flat().filter(Boolean);
  assert.equal(publishedBindings.length, 0, 'Prometheus unexpectedly has published ports');

  const networkName = config.networks.observability.name ?? `${project}_observability`;
  const networkState = await waitFor('internal network created', 15_000, async () => {
    const result = runDocker(['network', 'inspect', networkName, '--format', '{{json .Internal}}'], { allowFailure: true });
    return result.status === 0 && result.stdout.trim() === 'true' ? true : false;
  });
  assert.equal(networkState, true);
  pass('isolated-internal-network', networkName);

  // 3. Real reception through OTel Collector into Prometheus remote-write receiver.
  const runtimeSamples = await waitFor('metrics delivered through collector', 45_000, async () => {
    const [rss, cpu, fds, lag, httpOk, histCount, disk] = [
      prometheusQuery('gurach_process_resident_memory_bytes'),
      prometheusQuery('gurach_process_cpu_seconds'),
      prometheusQuery('gurach_process_open_fds'),
      prometheusQuery('gurach_nodejs_eventloop_lag_seconds'),
      prometheusQuery('gurach_http_requests_total{status="200"}'),
      prometheusQuery('gurach_http_request_duration_seconds_count'),
      prometheusQuery('gurach_disk_available_bytes{volume="static"}'),
    ];
    if (!rss.length || !cpu.length || !fds.length || !lag.length || !httpOk.length || !histCount.length || !disk.length) return null;
    const values = {
      rssBytes: Number(rss[0].value[1]),
      cpuSeconds: Number(cpu[0].value[1]),
      openFds: Number(fds[0].value[1]),
      eventLoopLagSeconds: Number(lag[0].value[1]),
      http200Samples: Number(httpOk[0].value[1]),
      histogramCount: Number(histCount[0].value[1]),
      diskAvailableBytes: Number(disk[0].value[1]),
    };
    for (const [key, value] of Object.entries(values)) {
      assert.ok(Number.isFinite(value), `runtime sample ${key} is not finite`);
      if (key !== 'eventLoopLagSeconds') assert.ok(value > 0, `runtime sample ${key} is not positive`);
    }
    return values;
  });
  observed.runtime = runtimeSamples;
  pass('real-collector-ingestion', `RSS=${Math.round(runtimeSamples.rssBytes / 1024 / 1024)}MiB fds=${runtimeSamples.openFds} lag=${runtimeSamples.eventLoopLagSeconds}s`);

  const metricSeries = prometheusQuery('gurach_http_requests_total');
  assert.ok(metricSeries.length > 0);
  for (const sample of metricSeries) {
    assert.ok(!Object.hasOwn(sample.metric, 'userId') && !Object.hasOwn(sample.metric, 'token'));
    assert.equal(sample.metric.route, '/tracks');
    assertSafeStrings(sample.metric, 'metric labels');
  }
  pass('safe-metric-labels', `series=${metricSeries.length}`);

  const flags = promJson('/api/v1/status/flags');
  assert.equal(flags.data['web.enable-remote-write-receiver'], 'true');
  assert.match(String(flags.data['storage.tsdb.retention.time']), /^(24h|1d)$/);
  assert.match(String(flags.data['storage.tsdb.retention.size']), /^(256MiB|256MB|268435456)$/);
  observed.retention = {
    time: flags.data['storage.tsdb.retention.time'],
    size: flags.data['storage.tsdb.retention.size'],
  };
  pass('retention-flags', `time=${flags.data['storage.tsdb.retention.time']} size=${flags.data['storage.tsdb.retention.size']}`);

  const rulesPayload = promJson('/api/v1/rules?type=alert');
  const rules = rulesPayload.data.groups.flatMap((group) => group.rules);
  const loadedNames = rules.map((rule) => rule.name).sort();
  assert.deepEqual(loadedNames, [...expectedRules].sort());
  for (const rule of rules) validateRuleContract(rule, contract);
  pass('prometheus-rules-contract', `${rules.length} safe rules checked against PROD-26 contract (${contract.source})`);

  // 4. Signal transition: inactive -> firing -> resolved.
  const fireStarted = Date.now();
  writeFileSync(path.join(controlDir, 'mode'), 'fail\n');
  const firingAlert = await waitFor('gurach_http_5xx_rate firing', 75_000, async () => {
    const payload = promJson('/api/v1/alerts');
    const alert = payload.data.alerts.find((item) => item.labels.alertname === 'gurach_http_5xx_rate' && item.state === 'firing');
    return alert ?? null;
  });
  const firedAt = Date.now();
  assert.ok(firingAlert.annotations.alertId && firingAlert.annotations.rule && firingAlert.annotations.impact && firingAlert.annotations.ownerRole && firingAlert.annotations.runbook && firingAlert.annotations.closingCondition);
  assert.match(firingAlert.annotations.alertId, /^[a-z0-9-]+$/);
  assert.match(firingAlert.annotations.ownerRole, /^role-[a-z-]+$/);
  assert.match(firingAlert.annotations.communicationRole, /^role-[a-z-]+$/);
  assert.match(firingAlert.annotations.runbook, /^docs\/operations\/incident-response\.md#[a-z0-9-]+$/);
  assert.ok(contract.runbook.includes(`<a id="${firingAlert.annotations.runbook.split('#')[1]}"></a>`));
  for (const key of Object.keys(firingAlert.labels)) {
    assert.ok(['alertname', 'severity', 'service', 'scenario', 'component', 'statusClass', 'errorCode'].includes(key), `unexpected alert label ${key}`);
  }
  assertSafeStrings(firingAlert.labels, 'alert labels');
  assertSafeStrings(firingAlert.annotations, 'alert annotations');
  observed.firing = {
    alertname: firingAlert.labels.alertname,
    severity: firingAlert.labels.severity,
    service: firingAlert.labels.service,
    activeAt: firingAlert.activeAt,
    value: firingAlert.value,
    transitionMs: firedAt - fireStarted,
  };
  pass('signal-firing', `gurach_http_5xx_rate fired after ${firedAt - fireStarted} ms`);

  writeFileSync(path.join(controlDir, 'mode'), 'ok\n');
  const resolveStarted = Date.now();
  await waitFor('gurach_http_5xx_rate resolved', 75_000, async () => {
    const payload = promJson('/api/v1/alerts');
    const stillActive = payload.data.alerts.some((item) => item.labels.alertname === 'gurach_http_5xx_rate');
    if (stillActive) return false;
    const rulesNow = promJson('/api/v1/rules?type=alert');
    const rule = rulesNow.data.groups.flatMap((group) => group.rules).find((item) => item.name === 'gurach_http_5xx_rate');
    return rule && rule.state !== 'firing' && rule.state !== 'pending' ? true : false;
  });
  const resolvedAt = Date.now();
  assert.ok(resolvedAt > firedAt);
  observed.resolved = {
    alertname: 'gurach_http_5xx_rate',
    state: 'inactive',
    transitionMs: resolvedAt - resolveStarted,
  };
  pass('signal-resolved', `gurach_http_5xx_rate cleared after ${resolvedAt - resolveStarted} ms`);

  const after = prometheusQuery('gurach_http_requests_total{status="500"}');
  observed.afterRecovery = { counterSamples: after.length };
  pass('runtime-transition-complete');

  if (!keep) {
    runDocker(composeArgs(['down', '-v', '--remove-orphans']), { allowFailure: true, timeout: 60_000 });
    cleanupNeeded = false;
    pass('cleanup');
  } else {
    console.log(`KEEP containers under project ${project}; query with docker exec ${prometheusContainer} /bin/wget -qO- http://127.0.0.1:9090/-/ready`);
  }

  console.log(JSON.stringify({ ok: true, checks: checks.length, observed, contract: contract.source, project }, null, 2));
} catch (error) {
  fail('observability-profile-verification', error);
  if (cleanupNeeded && !keep) {
    runDocker(composeArgs(['down', '-v', '--remove-orphans']), { allowFailure: true, timeout: 60_000 });
  }
  process.exitCode = 1;
} finally {
  if (!keep) rmSync(tempRoot, { recursive: true, force: true });
}
