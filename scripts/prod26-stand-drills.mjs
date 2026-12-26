#!/usr/bin/env node
// Real, isolated local PROD-26 drills on a unique PROD-04 stand.
// Safety boundaries:
//  - creates and destroys only the uniquely named stand via scripts/stand.mjs;
//  - stops/starts only that stand's own verified mongodb/api containers;
//  - never touches foreign containers, volumes, images, host services or DNS;
//  - no external traffic, notifications, human-role claims or disk-filling work;
//  - synthetic data only; credentials and tokens are never written to the report.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const keepStand = args.includes('--keep-stand');
const reportIndex = args.indexOf('--report');
const reportPath = reportIndex >= 0 ? args[reportIndex + 1] : null;
const nameIndex = args.indexOf('--name');
const requestedName = nameIndex >= 0 ? args[nameIndex + 1] : null;
const modeIndex = args.indexOf('--mode');
const requestedMode = modeIndex >= 0 ? args[modeIndex + 1] : 'direct';

function parseArgs() {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--keep-stand' || arg === '--json') continue;
    if (!['--report', '--name', '--mode'].includes(arg)) throw new Error('Usage: node scripts/prod26-stand-drills.mjs [--name <unique>] [--mode direct] [--report <path>] [--keep-stand] [--json]; --json is the default output');
    if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`${arg} requires a value`);
    index += 1;
  }
  if (requestedMode !== 'direct') throw new Error('PROD-26 stand drills run in direct loopback mode (--mode direct); no ingress mutation is needed');
}

const standName = requestedName ?? `prod26-${randomBytes(4).toString('hex')}`;
if (!/^[a-z0-9](?:[a-z0-9-]{1,22})[a-z0-9]$/.test(standName) || !standName.startsWith('prod26-')) {
  throw new Error('Stand name must start with prod26- and match the PROD-04 stand name pattern');
}
parseArgs();

const startedAt = new Date().toISOString();
const phases = [];
const scenarios = [];
const alertEnvelopes = [];
const touchedContainers = [];
let activeSecrets = [];
let standState = null;
let standCreated = false;
let temporaryNodeBaseTag = null;
let standStateDir = path.join(root, '.local', 'stand', standName);
let preexistingContainerIds = [];
let report = null;
let failure = null;

function round(ms) {
  return Math.round(ms * 100) / 100;
}

function redact(value) {
  let text = String(value ?? '');
  for (const secret of activeSecrets) {
    if (secret.length >= 8) text = text.split(secret).join('[REDACTED]');
  }
  return text;
}

function log(message) {
  process.stderr.write(`[prod26-drills] ${redact(message)}\n`);
}

function run(command, commandArgs, { timeoutMs = 120_000, allowFailure = false, input = undefined } = {}) {
  const started = performance.now();
  const result = spawnSync(command, commandArgs, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: timeoutMs,
    maxBuffer: 32 * 1024 * 1024,
    input,
  });
  const durationMs = round(performance.now() - started);
  if (result.error && !allowFailure) {
    throw new Error(`${command} ${commandArgs[0] ?? ''} failed: ${result.error.code ?? result.error.message}`);
  }
  if (result.status !== 0 && !allowFailure) {
    const detail = redact((result.stderr || result.stdout || '').trim().slice(-1500));
    throw new Error(`${command} ${commandArgs[0] ?? ''} exited ${result.status}: ${detail}`);
  }
  return { ...result, durationMs };
}

function runNode(script, scriptArgs, options = {}) {
  return run(process.execPath, [path.join(root, script), ...scriptArgs], options);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function httpRequest(url, { method = 'GET', headers = {}, body = undefined, timeoutMs = 2500 } = {}) {
  const started = performance.now();
  try {
    const response = await fetch(url, {
      method,
      headers: {
        accept: 'application/json',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...headers,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* non-JSON is expected for some routes */ }
    return {
      reachable: true,
      status: response.status,
      text,
      json,
      contentType: response.headers.get('content-type') ?? '',
      cacheControl: response.headers.get('cache-control') ?? '',
      durationMs: round(performance.now() - started),
    };
  } catch (error) {
    const code = error?.name === 'TimeoutError' ? 'timeout'
      : error?.cause?.code ?? error?.code ?? 'network_error';
    return { reachable: false, status: 0, error: code, text: '', json: null, durationMs: round(performance.now() - started) };
  }
}

function statusSummary(response) {
  if (!response.reachable) return { reachable: false, status: 0, error: response.error };
  return { reachable: true, status: response.status };
}

function healthOk(response) {
  return response.reachable && response.status === 200 && response.json?.status === 'ok';
}

async function waitUntil(check, { timeoutMs = 60_000, intervalMs = 200, label } = {}) {
  const started = performance.now();
  let last = null;
  let attempts = 0;
  while (performance.now() - started <= timeoutMs) {
    attempts += 1;
    last = await check();
    if (last?.ok) {
      return { ok: true, elapsedMs: round(performance.now() - started), attempts, detail: last.detail ?? null };
    }
    await sleep(intervalMs);
  }
  return {
    ok: false,
    elapsedMs: round(performance.now() - started),
    attempts,
    detail: last?.detail ?? null,
    error: `${label} not observed within ${timeoutMs} ms`,
  };
}

function parseEnv(source) {
  const values = {};
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const index = trimmed.indexOf('=');
    if (index <= 0) continue;
    const key = trimmed.slice(0, index);
    let value = trimmed.slice(index + 1);
    if (value.startsWith('"')) {
      try { value = JSON.parse(value); } catch { /* keep raw */ }
    }
    values[key] = value;
  }
  return values;
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

function ensureExactNodeBaseImage() {
  const version = readFileSync(path.join(root, '.node-version'), 'utf8').trim();
  const exact = `node:${version}-bookworm-slim`;
  const present = run('docker', ['image', 'inspect', exact], { allowFailure: true, timeoutMs: 30_000 });
  if (present.status === 0) return { tag: exact, tagCreated: false };
  // Do not pull from a registry. Reuse an already-local Node image with the exact version.
  const images = run('docker', ['image', 'ls', '-aq', '--no-trunc'], { timeoutMs: 30_000 }).stdout
    .trim().split(/\s+/).filter(Boolean);
  const unique = [...new Set(images)];
  for (const imageId of unique) {
    const inspected = run('docker', ['image', 'inspect', imageId, '--format', '{{json .Config.Env}}\n{{json .Config.Cmd}}'], { allowFailure: true, timeoutMs: 15_000 });
    if (inspected.status !== 0) continue;
    const [envLine = '', cmdLine = ''] = inspected.stdout.trim().split(/\r?\n/);
    let envValues = [];
    let command = [];
    try { envValues = JSON.parse(envLine); } catch { continue; }
    try { command = JSON.parse(cmdLine); } catch { continue; }
    if (Array.isArray(envValues) && envValues.includes(`NODE_VERSION=${version}`) &&
        Array.isArray(command) && command.length === 1 && command[0] === 'node') {
      run('docker', ['tag', imageId, exact], { timeoutMs: 30_000 });
      temporaryNodeBaseTag = { tag: exact, imageId };
      log(`created temporary local tag ${exact} from local Node base image ${imageId.slice(0, 12)} (no registry access)`);
      return { tag: exact, tagCreated: true, sourceImageId: imageId.slice(0, 12) };
    }
  }
  throw new Error(`Local base image ${exact} is unavailable and no matching local Node image was found; refusing network pull`);
}

function cleanupTemporaryNodeTag() {
  if (!temporaryNodeBaseTag) return { removed: false };
  const { tag, imageId } = temporaryNodeBaseTag;
  const current = run('docker', ['image', 'inspect', tag, '--format', '{{.Id}}'], { allowFailure: true, timeoutMs: 15_000 });
  if (current.status !== 0) return { removed: false, reason: 'tag already absent' };
  // The tag is only safe to remove while it still points at the exact image we tagged.
  if (current.stdout.trim() !== imageId && !imageId.startsWith(current.stdout.trim())) {
    return { removed: false, reason: 'tag no longer points at the temporary image' };
  }
  const removed = run('docker', ['rmi', tag], { allowFailure: true, timeoutMs: 30_000 });
  temporaryNodeBaseTag = null;
  return removed.status === 0 ? { removed: true } : { removed: false, reason: 'docker rmi failed' };
}

function readState() {
  const result = runNode('scripts/stand.mjs', ['state', '--name', standName, '--json'], { timeoutMs: 30_000 });
  const state = JSON.parse(result.stdout);
  assert.equal(state.name, standName);
  assert.equal(state.version, 2);
  assert.equal(state.mode, 'direct');
  assert.match(state.id, /^[a-z0-9-]+$/);
  assert.ok(Number.isInteger(state.ports?.api) && Number.isInteger(state.ports?.web));
  return state;
}

function ownedContainer(service) {
  const roles = { api: 'api', mongodb: 'database', client: 'web', setup: 'setup' };
  const expectedRole = roles[service];
  assert.ok(expectedRole, `unexpected service ${service}`);
  const listed = run('docker', ['ps', '-aq', '--filter', `label=com.docker.compose.project=${standState.project}`], { timeoutMs: 30_000 });
  const ids = listed.stdout.trim().split(/\s+/).filter(Boolean);
  const matches = [];
  for (const id of ids) {
    const inspected = run('docker', ['inspect', id], { timeoutMs: 30_000 });
    let parsed;
    try { parsed = JSON.parse(inspected.stdout)[0]; } catch { throw new Error('Unexpected docker inspect response'); }
    const labels = parsed?.Config?.Labels ?? {};
    if (labels['com.docker.compose.service'] !== service) continue;
    if (labels['com.docker.compose.project'] !== standState.project ||
        labels['gurach.stand.name'] !== standName ||
        labels['gurach.stand.id'] !== standState.id ||
        labels['gurach.stand.managed'] !== 'true' ||
        labels['gurach.stand.role'] !== expectedRole) {
      throw new Error(`Refusing to operate on container for ${service}: ownership labels do not match stand ${standName}`);
    }
    matches.push({ id: parsed.Id, name: parsed.Name, status: parsed.State?.Status ?? 'unknown', health: parsed.State?.Health?.Status ?? null, labels });
  }
  assert.equal(matches.length, 1, `expected exactly one owned ${service} container, got ${matches.length}`);
  return matches[0];
}

function containerStatus(service) {
  const container = ownedContainer(service);
  return { id: container.id.slice(0, 12), status: container.status, health: container.health };
}

function stopOwn(service) {
  const container = ownedContainer(service);
  touchedContainers.push({ service, action: 'stop', id: container.id.slice(0, 12) });
  const result = run('docker', ['stop', '-t', '30', container.id], { timeoutMs: 45_000 });
  return { service, durationMs: result.durationMs, containerId: container.id.slice(0, 12) };
}

function startOwn(service) {
  const container = ownedContainer(service);
  touchedContainers.push({ service, action: 'start', id: container.id.slice(0, 12) });
  const result = run('docker', ['start', container.id], { timeoutMs: 30_000 });
  return { service, durationMs: result.durationMs, containerId: container.id.slice(0, 12) };
}

function mongoEval(script) {
  const container = ownedContainer('mongodb');
  assert.equal(container.status, 'running', 'mongodb container is not running');
  const full = `
    const admin = db.getSiblingDB('admin');
    const auth = admin.auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
    if (auth !== 1 && auth?.ok !== 1) quit(31);
    ${script}
  `;
  const result = run('docker', ['exec', container.id, 'mongosh', '--quiet', '--eval', full], { timeoutMs: 20_000 });
  const lines = result.stdout.trim().split(/\r?\n/).filter(Boolean);
  assert.ok(lines.length > 0, 'mongosh returned no output');
  return JSON.parse(lines.at(-1));
}

function loadAlertContract() {
  const schemaRef = '9933dec9:docs/operations/alert-envelope.schema.json';
  const runbookRef = '9933dec9:docs/operations/incident-response.md';
  const schemaResult = run('git', ['show', schemaRef], { timeoutMs: 15_000 });
  const runbookResult = run('git', ['show', runbookRef], { timeoutMs: 15_000 });
  return {
    schemaRef,
    runbookRef,
    schema: JSON.parse(schemaResult.stdout),
    runbookText: runbookResult.stdout,
  };
}

function validateAlertEnvelope(alert, schema, runbookText) {
  const errors = [];
  function check(value, node, fieldPath) {
    if (node.const !== undefined && value !== node.const) errors.push(`${fieldPath}: const mismatch`);
    if (node.enum && !node.enum.includes(value)) errors.push(`${fieldPath}: not in enum`);
    if (node.type === 'object') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) { errors.push(`${fieldPath}: expected object`); return; }
      for (const required of node.required ?? []) {
        if (!Object.hasOwn(value, required)) errors.push(`${fieldPath}: missing ${required}`);
      }
      for (const [key, item] of Object.entries(value)) {
        if (node.properties && Object.hasOwn(node.properties, key)) check(item, node.properties[key], `${fieldPath}.${key}`);
        else if (node.additionalProperties === false) errors.push(`${fieldPath}: additional property ${key}`);
      }
    } else if (node.type === 'string') {
      if (typeof value !== 'string') { errors.push(`${fieldPath}: expected string`); return; }
      if (node.minLength !== undefined && value.length < node.minLength) errors.push(`${fieldPath}: too short`);
      if (node.maxLength !== undefined && value.length > node.maxLength) errors.push(`${fieldPath}: too long`);
      if (node.pattern && !(new RegExp(node.pattern)).test(value)) errors.push(`${fieldPath}: pattern mismatch`);
      if (node.format === 'date-time' && Number.isNaN(new Date(value).getTime())) errors.push(`${fieldPath}: invalid date-time`);
    }
  }
  check(alert, schema, '$');
  if (errors.length) throw new Error(`Alert envelope invalid against ${schema.$id}: ${errors.join('; ')}`);
  for (const field of ['ownerRole', 'communicationRole', 'escalationRole']) {
    if (alert[field] !== undefined && !/^role-[a-z-]+$/.test(alert[field])) throw new Error(`${field} must be a role key`);
  }
  const anchor = alert.runbook.split('#')[1];
  if (!runbookText.includes(`<a id="${anchor}"></a>`)) throw new Error(`Runbook anchor missing in reference contract: ${anchor}`);
  for (const key of ['impact', 'closingCondition']) {
    if (typeof alert[key] !== 'string' || alert[key].trim().length === 0) throw new Error(`Alert ${key} is empty`);
  }
  const serialized = JSON.stringify(alert);
  for (const secret of activeSecrets) {
    if (secret.length >= 8 && serialized.includes(secret)) throw new Error('Alert envelope leaked a stand secret');
  }
  return true;
}

function makeAlert({
  scenario, phase, service, rule, severity = 'high', ownerRole = 'role-infrastructure',
  communicationRole = 'role-support', escalationRole = 'role-service', component,
  errorCode, impact, closingCondition, labels = {}, detectedAt,
}) {
  const runbook = 'docs/operations/incident-response.md#mongo-unavailable';
  const alertId = `drill-${standName}-${scenario}`;
  const envelope = {
    schemaVersion: 1,
    alertId,
    status: phase,
    severity,
    rule,
    detectedAt,
    service,
    environment: 'local-synthetic',
    impact,
    ownerRole,
    communicationRole,
    escalationRole,
    runbook,
    closingCondition,
    labels: {
      scenario,
      component,
      routePattern: '/health/ready',
      method: 'GET',
      statusClass: '5xx',
      errorCode,
      backend: service === 'mongodb' ? 'stand-mongodb' : service === 'api' ? 'stand-api' : 'stand-operations',
      ...labels,
    },
    annotations: {
      summary: `${rule} local stand drill (${phase})`,
      description: `Synthetic local PROD-26 drill on isolated stand ${standName}; no human authority or external notification was used.`,
      runbookUrl: runbook,
      statusRef: `local-drill:${standName}:${scenario}:${phase}`,
    },
  };
  return envelope;
}

async function httpProbe(url, options) {
  return httpRequest(url, options);
}

async function apiBase() {
  return standState.urls.apiPublic;
}

async function webBase() {
  return standState.urls.webOrigin;
}

async function loginAndSeed() {
  const envText = readFileSync(standState.envFile, 'utf8');
  assert.equal(statSync(standState.envFile).mode & 0o777, 0o600, 'stand.env must be 0600');
  const env = parseEnv(envText);
  const password = env.GURACH_INITIAL_PASSWORD;
  assert.ok(password, 'stand.env missing GURACH_INITIAL_PASSWORD');
  const login = await httpRequest(`${await apiBase()}/auth/login`, {
    method: 'POST', body: { username: 'gurach', password }, timeoutMs: 10_000,
  });
  assert.equal(login.status, 200, `synthetic stand login failed (${login.status})`);
  assert.ok(login.json?.token && login.json?.user?.id, 'login response missing token/user');
  const token = login.json.token;
  const userId = login.json.user.id;
  const trackId = randomBytes(12).toString('hex');
  const syntheticTrack = 'Prod26 synthetic stand drill track';
  const syntheticNote = 'Prod26 synthetic stand drill note';
  const inserted = mongoEval(`
    const app = db.getSiblingDB('gurach');
    const id = ObjectId('${trackId}');
    const result = app.tracks.updateOne(
      { _id: id },
      { $set: {
          name: ${JSON.stringify(syntheticTrack)}, artist: 'Synthetic Drill', album: null,
          genres: [], duration: 30, lifecycle: 'active', audio: 'prod26-synthetic-drill.mp3',
          picture: null, listens: 0, text: null, timestamp: new Date()
      } },
      { upsert: true }
    );
    const track = app.tracks.findOne({ _id: id });
    print(JSON.stringify({ ok: Boolean(track && result.acknowledged), trackId: String(id), name: track?.name ?? null }));
  `);
  assert.equal(inserted.ok, true);
  const authHeader = { authorization: `Bearer ${token}` };
  const favoritePut = await httpRequest(`${await apiBase()}/account/favorites/${trackId}`, {
    method: 'PUT', headers: authHeader, timeoutMs: 10_000,
  });
  assert.equal(favoritePut.status, 204, `synthetic favorite write failed (${favoritePut.status})`);
  const findingPut = await httpRequest(`${await apiBase()}/account/music-findings/${userId}/${trackId}`, {
    method: 'PUT', headers: authHeader, body: { note: syntheticNote, stamps: ['rediscovered'] }, timeoutMs: 10_000,
  });
  assert.equal(findingPut.status, 200, `synthetic note write failed (${findingPut.status})`);
  const findingRead = await httpRequest(`${await apiBase()}/account/music-findings/${userId}/${trackId}`, {
    headers: authHeader, timeoutMs: 10_000,
  });
  assert.equal(findingRead.status, 200);
  assert.equal(findingRead.json?.note, syntheticNote);
  return {
    envText, env, password, token, userId, trackId, syntheticTrack, syntheticNote, authHeader,
    envHash: sha256(envText),
    secretValues: Object.entries(env)
      .filter(([key]) => /(PASSWORD|SECRET|MONGO_KEY|INITIAL_PASSWORD|FIELD_KEYRING)/.test(key))
      .map(([, value]) => value).filter((value) => typeof value === 'string' && value.length >= 8),
  };
}

async function probeData(seed) {
  const api = await apiBase();
  const web = await webBase();
  const [apiLive, apiReady, webLive, webReady, webHome, track, me, favorites, finding] = await Promise.all([
    httpRequest(`${api}/health/live`, { timeoutMs: 3000 }),
    httpRequest(`${api}/health/ready`, { timeoutMs: 4000 }),
    httpRequest(`${web}/health/live`, { timeoutMs: 3000 }),
    httpRequest(`${web}/health/ready`, { timeoutMs: 5000 }),
    httpRequest(`${web}/`, { timeoutMs: 5000 }),
    httpRequest(`${api}/tracks/${seed.trackId}`, { timeoutMs: 4000 }),
    httpRequest(`${api}/auth/me`, { headers: seed.authHeader, timeoutMs: 4000 }),
    httpRequest(`${api}/account/favorite-ids`, { headers: seed.authHeader, timeoutMs: 4000 }),
    httpRequest(`${api}/account/music-findings/${seed.userId}/${seed.trackId}`, { headers: seed.authHeader, timeoutMs: 4000 }),
  ]);
  let mongo = { available: false };
  try {
    mongo = mongoEval(`
      const app = db.getSiblingDB('gurach');
      const id = ObjectId('${seed.trackId}');
      const track = app.tracks.findOne({ _id: id }, { _id: 1, name: 1, lifecycle: 1 });
      const favorite = app.accountfavorites.findOne({ trackId: id });
      const finding = app.musicfindingentries.findOne({ _id: ${JSON.stringify(`${seed.userId}:${seed.trackId}`)} });
      print(JSON.stringify({
        available: true,
        track: track ? 1 : 0,
        trackName: track?.name ?? null,
        lifecycle: track?.lifecycle ?? null,
        favorite: favorite ? 1 : 0,
        favoriteCount: app.accountfavorites.countDocuments({ trackId: id }),
        finding: finding ? 1 : 0
      }));
    `);
  } catch (error) {
    mongo = { available: false, error: error.message.slice(0, 120) };
  }
  return {
    raw: { apiLive, apiReady, webLive, webReady, webHome, track, me, favorites, finding },
    summary: {
      health: {
        apiLive: { ok: healthOk(apiLive), ...statusSummary(apiLive) },
        apiReady: { ok: healthOk(apiReady), ...statusSummary(apiReady) },
        webLive: { ok: healthOk(webLive), ...statusSummary(webLive) },
        webReady: { ok: healthOk(webReady), ...statusSummary(webReady) },
        webHome: { ok: webHome.status === 200 && /<html/i.test(webHome.text), ...statusSummary(webHome) },
      },
      session: { ok: me.status === 200 && me.json?.user?.username === 'gurach', ...statusSummary(me) },
      track: { ok: track.status === 200 && track.json?.name === seed.syntheticTrack, ...statusSummary(track) },
      favorite: { ok: favorites.status === 200 && Array.isArray(favorites.json) && favorites.json.includes(seed.trackId), ...statusSummary(favorites) },
      finding: {
        ok: finding.status === 200 && finding.json?.note === seed.syntheticNote &&
          Array.isArray(finding.json?.stamps) && finding.json.stamps.includes('rediscovered'),
        ...statusSummary(finding),
      },
      mongo: {
        ok: mongo.available === true && mongo.track === 1 && mongo.trackName === seed.syntheticTrack &&
          mongo.lifecycle === 'active' && mongo.favorite === 1 && mongo.favoriteCount === 1 && mongo.finding === 1,
        available: mongo.available === true,
        trackNameMatches: mongo.trackName === seed.syntheticTrack,
        lifecycle: mongo.lifecycle ?? null,
        favoriteCount: mongo.favoriteCount ?? null,
        finding: mongo.finding === 1,
      },
    },
  };
}

function assertHealthy(summary, label) {
  for (const [section, value] of Object.entries(summary)) {
    if (section === 'mongo') {
      assert.equal(value.ok, true, `${label}: Mongo synthetic data check failed`);
    } else if (typeof value === 'object' && value && Object.hasOwn(value, 'ok')) {
      assert.equal(value.ok, true, `${label}: ${section} check failed`);
    } else {
      for (const [key, check] of Object.entries(value)) {
        assert.equal(check.ok, true, `${label}: ${section}.${key} check failed`);
      }
    }
  }
}

function assertDataEqual(baseline, current, label) {
  for (const section of ['session', 'track', 'favorite', 'finding', 'mongo']) {
    assert.deepEqual(current[section], baseline[section], `${label}: synthetic data changed in ${section}`);
  }
}

async function waitForHealthy({ timeoutMs = 90_000, label = 'healthy baseline' } = {}) {
  return waitUntil(async () => {
    const api = await apiBase();
    const web = await webBase();
    const [apiLive, apiReady, webLive, webReady] = await Promise.all([
      httpRequest(`${api}/health/live`, { timeoutMs: 2500 }),
      httpRequest(`${api}/health/ready`, { timeoutMs: 3500 }),
      httpRequest(`${web}/health/live`, { timeoutMs: 2500 }),
      httpRequest(`${web}/health/ready`, { timeoutMs: 3500 }),
    ]);
    return {
      ok: healthOk(apiLive) && healthOk(apiReady) && healthOk(webLive) && healthOk(webReady),
      detail: { apiLive: statusSummary(apiLive), apiReady: statusSummary(apiReady), webLive: statusSummary(webLive), webReady: statusSummary(webReady) },
    };
  }, { timeoutMs, intervalMs: 200, label });
}

async function waitForContainerHealthy(service, timeoutMs = 30_000) {
  return waitUntil(async () => {
    const container = ownedContainer(service);
    return {
      ok: container.status === 'running' && container.health === 'healthy',
      detail: { service, status: container.status, health: container.health },
    };
  }, { timeoutMs, intervalMs: 200, label: `${service} container healthy` });
}

function addAlertPair(contract, seed, { scenario, service, rule, severity, component, errorCode, impact, closingCondition, detectedAt, resolvedAt, labels = {} }) {
  const base = { scenario, service, rule, severity, component, errorCode, impact, closingCondition, labels };
  const firing = makeAlert({ ...base, phase: 'firing', detectedAt });
  const resolved = makeAlert({ ...base, phase: 'resolved', detectedAt: resolvedAt, annotations: {} });
  for (const envelope of [firing, resolved]) {
    validateAlertEnvelope(envelope, contract.schema, contract.runbookText);
    alertEnvelopes.push(envelope);
  }
  return [firing.alertId, resolved.alertId];
}

async function scenarioApiStop(seed, contract) {
  const started = new Date().toISOString();
  const t0 = performance.now();
  const stop = stopOwn('api');
  const api = await apiBase();
  const web = await webBase();
  const apiDown = await waitUntil(async () => {
    const response = await httpRequest(`${api}/health/ready`, { timeoutMs: 2500 });
    return { ok: !response.reachable, detail: statusSummary(response) };
  }, { timeoutMs: 20_000, intervalMs: 100, label: 'API failure observation' });
  const webReadyDown = await waitUntil(async () => {
    const response = await httpRequest(`${web}/health/ready`, { timeoutMs: 3500 });
    return { ok: response.status !== 200, detail: statusSummary(response) };
  }, { timeoutMs: 15_000, intervalMs: 100, label: 'web readiness failure observation' });
  assert.equal(apiDown.ok, true, apiDown.error);
  assert.equal(webReadyDown.ok, true, webReadyDown.error);
  const failureObservedAt = new Date().toISOString();
  const failureObservedMs = round(performance.now() - t0);
  const duringFailure = {
    apiLive: statusSummary(await httpRequest(`${api}/health/live`, { timeoutMs: 2000 })),
    apiReady: statusSummary(await httpRequest(`${api}/health/ready`, { timeoutMs: 2000 })),
    webLive: statusSummary(await httpRequest(`${web}/health/live`, { timeoutMs: 2000 })),
    webReady: statusSummary(await httpRequest(`${web}/health/ready`, { timeoutMs: 3000 })),
    webHome: statusSummary(await httpRequest(`${web}/`, { timeoutMs: 3000 })),
    apiContainer: containerStatus('api'),
  };
  assert.equal(duringFailure.apiContainer.status, 'exited', 'API container was not stopped');
  assert.equal(duringFailure.webLive.status, 200, 'web liveness should remain available during API outage');
  assert.notEqual(duringFailure.webReady.status, 200, 'web readiness should fail during API outage');
  assert.equal(duringFailure.apiReady.reachable, false, 'API should be unreachable while stopped');

  const recoveryStart = performance.now();
  const start = startOwn('api');
  const ready = await waitForHealthy({ timeoutMs: 90_000, label: 'API recovery readiness' });
  assert.equal(ready.ok, true, ready.error);
  const apiHealthy = await waitForContainerHealthy('api', 30_000);
  assert.equal(apiHealthy.ok, true, apiHealthy.error);
  const recoveredAt = new Date().toISOString();
  const probe = await probeData(seed);
  assertHealthy(probe.summary, 'api-stop recovery');
  assertDataEqual(seed.baselineSummary, probe.summary, 'api-stop recovery');
  const recoveryMs = round(performance.now() - recoveryStart);
  const alerts = addAlertPair(contract, seed, {
    scenario: 'api-unavailable', service: 'api', rule: 'gurach.api.unavailable', severity: 'critical',
    component: 'api', errorCode: 'api_process_stopped',
    impact: 'API process stopped in the isolated stand; API availability and web readiness failed during the drill.',
    closingCondition: 'API process restarted, readiness 200 restored, synthetic data/session verified unchanged.',
    detectedAt: failureObservedAt, resolvedAt: recoveredAt,
  });
  return {
    name: 'api-stop', status: 'pass', startedAt, completedAt: new Date().toISOString(),
    measures: {
      stopCommandMs: stop.durationMs,
      failureObservedMs,
      startCommandMs: start.durationMs,
      recoveryToReadyMs: ready.elapsedMs,
      containerHealthyMs: apiHealthy.elapsedMs,
      recoveryToDataVerifiedMs: recoveryMs,
      totalMs: round(performance.now() - t0),
    },
    duringFailure,
    recovery: { status: probe.summary, readyAttempts: ready.attempts },
    alerts,
  };
}

async function scenarioMongoStop(seed, contract) {
  const started = new Date().toISOString();
  const t0 = performance.now();
  const stop = stopOwn('mongodb');
  const api = await apiBase();
  const web = await webBase();
  const failure = await waitUntil(async () => {
    const [apiLive, apiReady, webReady] = await Promise.all([
      httpRequest(`${api}/health/live`, { timeoutMs: 2000 }),
      httpRequest(`${api}/health/ready`, { timeoutMs: 3500 }),
      httpRequest(`${web}/health/ready`, { timeoutMs: 3500 }),
    ]);
    return {
      ok: healthOk(apiLive) && !healthOk(apiReady) && !healthOk(webReady),
      detail: { apiLive: statusSummary(apiLive), apiReady: statusSummary(apiReady), webReady: statusSummary(webReady) },
    };
  }, { timeoutMs: 30_000, intervalMs: 200, label: 'Mongo outage observation' });
  assert.equal(failure.ok, true, failure.error);
  const failureObservedAt = new Date().toISOString();
  const failureObservedMs = round(performance.now() - t0);
  const duringFailure = {
    detail: failure.detail,
    apiLive: statusSummary(await httpRequest(`${api}/health/live`, { timeoutMs: 2000 })),
    apiReady: statusSummary(await httpRequest(`${api}/health/ready`, { timeoutMs: 3000 })),
    webLive: statusSummary(await httpRequest(`${web}/health/live`, { timeoutMs: 2000 })),
    webReady: statusSummary(await httpRequest(`${web}/health/ready`, { timeoutMs: 3000 })),
    tracks: statusSummary(await httpRequest(`${api}/tracks/${seed.trackId}`, { timeoutMs: 3000 })),
    mongoContainer: containerStatus('mongodb'),
  };
  assert.equal(duringFailure.mongoContainer.status, 'exited', 'MongoDB container was not stopped');
  assert.equal(duringFailure.apiLive.status, 200, 'API liveness should remain available while MongoDB is stopped');
  assert.notEqual(duringFailure.apiReady.status, 200, 'API readiness should fail while MongoDB is stopped');

  const recoveryStart = performance.now();
  const startMongo = startOwn('mongodb');
  const mongoHealthy = await waitUntil(async () => {
    const status = containerStatus('mongodb');
    return { ok: status.status === 'running' && (status.health === 'healthy' || status.health === null), detail: status };
  }, { timeoutMs: 60_000, intervalMs: 250, label: 'MongoDB container healthy' });
  assert.equal(mongoHealthy.ok, true, mongoHealthy.error);
  const apiReady = await waitForHealthy({ timeoutMs: 90_000, label: 'API readiness after Mongo recovery' });
  assert.equal(apiReady.ok, true, apiReady.error);
  const apiHealthyAfterMongo = await waitForContainerHealthy('api', 30_000);
  assert.equal(apiHealthyAfterMongo.ok, true, apiHealthyAfterMongo.error);
  const recoveredAt = new Date().toISOString();
  const probe = await probeData(seed);
  assertHealthy(probe.summary, 'mongo-stop recovery');
  assertDataEqual(seed.baselineSummary, probe.summary, 'mongo-stop recovery');
  const recoveryMs = round(performance.now() - recoveryStart);
  const alerts = addAlertPair(contract, seed, {
    scenario: 'mongo-unavailable', service: 'mongodb', rule: 'gurach.mongo.unavailable', severity: 'critical',
    component: 'mongodb', errorCode: 'mongo_process_stopped',
    impact: 'MongoDB process stopped in the isolated stand; API readiness and web readiness failed while liveness stayed up.',
    closingCondition: 'MongoDB restarted and healthy, API readiness 200 restored, synthetic data/session/keyring fields verified unchanged.',
    detectedAt: failureObservedAt, resolvedAt: recoveredAt,
  });
  return {
    name: 'mongo-stop', status: 'pass', startedAt, completedAt: new Date().toISOString(),
    measures: {
      stopCommandMs: stop.durationMs,
      failureObservedMs,
      startCommandMs: startMongo.durationMs,
      mongoContainerHealthyMs: mongoHealthy.elapsedMs,
      recoveryToReadyMs: apiReady.elapsedMs,
      apiContainerHealthyMs: apiHealthyAfterMongo.elapsedMs,
      recoveryToDataVerifiedMs: recoveryMs,
      totalMs: round(performance.now() - t0),
    },
    duringFailure,
    recovery: { status: probe.summary, readonlyProbe: statusSummary(await httpRequest(`${await apiBase()}/tracks/${seed.trackId}`, { timeoutMs: 3000 })) },
    alerts,
  };
}

async function scenarioCombinedStop(seed, contract) {
  const started = new Date().toISOString();
  const t0 = performance.now();
  const stopApi = stopOwn('api');
  const stopMongo = stopOwn('mongodb');
  const api = await apiBase();
  const web = await webBase();
  const combinedDown = await waitUntil(async () => {
    const [webLive, webReady, apiReady] = await Promise.all([
      httpRequest(`${web}/health/live`, { timeoutMs: 2000 }),
      httpRequest(`${web}/health/ready`, { timeoutMs: 3000 }),
      httpRequest(`${api}/health/ready`, { timeoutMs: 2000 }),
    ]);
    return {
      ok: healthOk(webLive) && !healthOk(webReady) && !apiReady.reachable,
      detail: { webLive: statusSummary(webLive), webReady: statusSummary(webReady), apiReady: statusSummary(apiReady) },
    };
  }, { timeoutMs: 20_000, intervalMs: 150, label: 'combined Mongo/API outage observation' });
  assert.equal(combinedDown.ok, true, combinedDown.error);
  const failureObservedAt = new Date().toISOString();
  const failureObservedMs = round(performance.now() - t0);
  const duringFailure = {
    detail: combinedDown.detail,
    apiContainer: containerStatus('api'),
    mongoContainer: containerStatus('mongodb'),
    webLive: statusSummary(await httpRequest(`${web}/health/live`, { timeoutMs: 2000 })),
    webReady: statusSummary(await httpRequest(`${web}/health/ready`, { timeoutMs: 3000 })),
  };
  assert.equal(duringFailure.apiContainer.status, 'exited');
  assert.equal(duringFailure.mongoContainer.status, 'exited');

  const recoveryStart = performance.now();
  const startMongo = startOwn('mongodb');
  const mongoHealthy = await waitUntil(async () => {
    const status = containerStatus('mongodb');
    return { ok: status.status === 'running' && (status.health === 'healthy' || status.health === null), detail: status };
  }, { timeoutMs: 60_000, intervalMs: 250, label: 'MongoDB healthy during combined recovery' });
  assert.equal(mongoHealthy.ok, true, mongoHealthy.error);
  const startApi = startOwn('api');
  const ready = await waitForHealthy({ timeoutMs: 90_000, label: 'combined recovery readiness' });
  assert.equal(ready.ok, true, ready.error);
  const apiHealthyCombined = await waitForContainerHealthy('api', 30_000);
  assert.equal(apiHealthyCombined.ok, true, apiHealthyCombined.error);
  const recoveredAt = new Date().toISOString();
  const probe = await probeData(seed);
  assertHealthy(probe.summary, 'combined recovery');
  assertDataEqual(seed.baselineSummary, probe.summary, 'combined recovery');
  const recoveryMs = round(performance.now() - recoveryStart);
  const alerts = addAlertPair(contract, seed, {
    scenario: 'coordinated-unavailable', service: 'operations', rule: 'gurach.operations.coordinated-unavailable', severity: 'critical',
    component: 'stand', errorCode: 'api_and_mongo_processes_stopped',
    impact: 'Both own API and MongoDB processes were stopped together; web liveness stayed up while readiness and API failed.',
    closingCondition: 'MongoDB then API restarted, both readiness endpoints 200, synthetic data/session/keyring fields verified unchanged.',
    detectedAt: failureObservedAt, resolvedAt: recoveredAt,
  });
  return {
    name: 'combined-api-mongo-stop', status: 'pass', startedAt, completedAt: new Date().toISOString(),
    measures: {
      stopApiCommandMs: stopApi.durationMs,
      stopMongoCommandMs: stopMongo.durationMs,
      failureObservedMs,
      startMongoCommandMs: startMongo.durationMs,
      mongoHealthyMs: mongoHealthy.elapsedMs,
      startApiCommandMs: startApi.durationMs,
      recoveryToReadyMs: ready.elapsedMs,
      apiContainerHealthyMs: apiHealthyCombined.elapsedMs,
      recoveryToDataVerifiedMs: recoveryMs,
      totalMs: round(performance.now() - t0),
    },
    duringFailure,
    recovery: { status: probe.summary, readyAttempts: ready.attempts },
    alerts,
  };
}

async function main() {
  if (existsSync(standStateDir)) throw new Error(`Stand ${standName} already exists; refusing to reuse or overwrite it`);
  assert.equal(run('docker', ['info'], { timeoutMs: 20_000 }).status, 0);
  run('docker', ['compose', 'version'], { timeoutMs: 20_000 });
  preexistingContainerIds = run('docker', ['ps', '-aq'], { timeoutMs: 30_000 }).stdout.trim().split(/\s+/).filter(Boolean);
  const contract = loadAlertContract();
  log(`unique stand ${standName} (direct loopback mode); loading PROD-26 alert contract from ${contract.schemaRef}`);

  ensureExactNodeBaseImage();
  log('starting isolated stand (own unique images/volumes/network only)');
  standCreated = true;
  const up = runNode('scripts/stand.mjs', ['up', '--name', standName], { timeoutMs: 15 * 60_000 });
  phases.push({ phase: 'stand-up', durationMs: up.durationMs, status: 'pass' });
  standState = readState();
  assert.equal(standState.mode, 'direct');
  assert.equal(standState.project, `gurach-stand-${standName}`);
  assert.equal(standState.network, `gurach-stand-${standName}_stand`);

  const envText = readFileSync(standState.envFile, 'utf8');
  assert.equal(statSync(standState.envFile).mode & 0o777, 0o600);
  const envValues = parseEnv(envText);
  activeSecrets = Object.entries(envValues)
    .filter(([key]) => /(PASSWORD|SECRET|MONGO_KEY|INITIAL_PASSWORD|FIELD_KEYRING)/.test(key))
    .map(([, value]) => value).filter((value) => typeof value === 'string' && value.length >= 8);

  const verifyBefore = runNode('scripts/stand.mjs', ['verify', '--name', standName, '--json'], { timeoutMs: 120_000, allowFailure: true });
  let verifyBeforeJson;
  try { verifyBeforeJson = JSON.parse(verifyBefore.stdout); } catch { throw new Error(`stand verify before drill returned invalid JSON (exit=${verifyBefore.status})`); }
  assert.equal(verifyBeforeJson.ok, true, `stand verify failed before drill: ${verifyBeforeJson.checks.filter((c) => !c.ok).map((c) => c.name).join('; ')}`);
  phases.push({ phase: 'stand-verify-before', durationMs: verifyBefore.durationMs, checks: verifyBeforeJson.checks.length, failed: verifyBeforeJson.checks.filter((c) => !c.ok).length });
  log(`stand verified (${verifyBeforeJson.checks.length} checks); seeding synthetic data`);

  const seed = await loginAndSeed();
  activeSecrets.push(seed.token);
  const baselineProbe = await probeData(seed);
  assertHealthy(baselineProbe.summary, 'baseline');
  seed.baselineSummary = baselineProbe.summary;
  const baselineContainerIds = {
    api: ownedContainer('api').id.slice(0, 12),
    mongodb: ownedContainer('mongodb').id.slice(0, 12),
    client: ownedContainer('client').id.slice(0, 12),
  };
  log(`baseline synthetic data verified (track ${seed.trackId.slice(0, 8)}…, session, favorite, encrypted note)`);

  const results = [];
  log('drill 1/3: stopping own API container');
  results.push(await scenarioApiStop(seed, contract));
  log('drill 2/3: stopping own MongoDB container');
  results.push(await scenarioMongoStop(seed, contract));
  log('drill 3/3: stopping own API and MongoDB together, restoring Mongo then API');
  results.push(await scenarioCombinedStop(seed, contract));
  scenarios.push(...results);

  const envAfter = readFileSync(standState.envFile, 'utf8');
  assert.equal(sha256(envAfter), seed.envHash, 'stand.env changed during drill');
  const verifyAfter = runNode('scripts/stand.mjs', ['verify', '--name', standName, '--json'], { timeoutMs: 120_000, allowFailure: true });
  let verifyAfterJson;
  try { verifyAfterJson = JSON.parse(verifyAfter.stdout); } catch { throw new Error(`stand verify after drill returned invalid JSON (exit=${verifyAfter.status})`); }
  assert.equal(verifyAfterJson.ok, true, `stand verify failed after drill recovery: ${verifyAfterJson.checks.filter((c) => !c.ok).map((c) => c.name).join('; ')}`);
  phases.push({ phase: 'stand-verify-after', durationMs: verifyAfter.durationMs, checks: verifyAfterJson.checks.length, failed: verifyAfterJson.checks.filter((c) => !c.ok).length });
  const finalProbe = await probeData(seed);
  assertHealthy(finalProbe.summary, 'final recovery');
  assertDataEqual(seed.baselineSummary, finalProbe.summary, 'final recovery');

  report = {
    status: 'pass',
    task: 'PROD-26',
    localSynthetic: true,
    realStand: true,
    externalTraffic: false,
    notificationsSent: false,
    humanResponseTimingMeasured: false,
    authoritySimulated: false,
    rpoRtoMeasured: false,
    note: 'Timings are actual wall-clock measurements of local isolated stand stop/start operations. They are not human reaction times, SLO targets, or backup/restore RPO/RTO measurements.',
    startedAt,
    completedAt: new Date().toISOString(),
    stand: {
      name: standState.name,
      id: standState.id,
      project: standState.project,
      network: standState.network,
      mode: standState.mode,
      envFileMode: statSync(standState.envFile).mode & 0o777,
      envUnchanged: true,
      containerIds: baselineContainerIds,
    },
    data: {
      syntheticTrackId: seed.trackId,
      baseline: seed.baselineSummary,
      final: finalProbe.summary,
      verifiedAfterEveryRecovery: true,
    },
    phases,
    scenarios,
    alerts: alertEnvelopes,
    alertContract: {
      schemaRef: contract.schemaRef,
      runbookRef: contract.runbookRef,
      schemaId: contract.schema.$id,
      schemaVersion: 1,
      validatedEnvelopes: alertEnvelopes.length,
      firingResolvedOnly: true,
      humanAcknowledgedSimulated: false,
    },
    cleanup: null,
  };
  assert.ok(report.alertContract.validatedEnvelopes >= 4);
  const reportWithoutCleanup = JSON.stringify(report);
  for (const secret of activeSecrets) {
    assert.ok(!reportWithoutCleanup.includes(secret), 'Drill report would leak a stand secret or session token');
  }
}

function cleanupStand() {
  const result = { attempted: false, destroyed: false, stateRemoved: null, ownContainers: null, ownVolumes: null, ownNetworks: null, ownImages: null, foreignContainersStillPresent: null, temporaryNodeTag: null };
  const stateFile = path.join(standStateDir, 'state.json');
  let cleanupState = standState;
  if (!cleanupState && existsSync(stateFile)) {
    try { cleanupState = JSON.parse(readFileSync(stateFile, 'utf8')); } catch { cleanupState = null; }
  }
  if ((standCreated || existsSync(stateFile)) && cleanupState?.name === standName && !keepStand) {
    result.attempted = true;
    log(`safe cleanup: destroying only stand ${standName}`);
    const destroy = runNode('scripts/stand.mjs', ['destroy', '--name', standName], { timeoutMs: 180_000, allowFailure: true });
    result.destroyExitStatus = destroy.status;
    result.destroyDurationMs = destroy.durationMs;
    result.destroyed = destroy.status === 0;
    result.stateRemoved = !existsSync(standStateDir);
    if (cleanupState?.id) {
      const filter = `label=gurach.stand.id=${cleanupState.id}`;
      result.ownContainers = run('docker', ['ps', '-aq', '--filter', filter], { allowFailure: true, timeoutMs: 30_000 }).stdout.trim().split(/\s+/).filter(Boolean).length;
      result.ownVolumes = run('docker', ['volume', 'ls', '-q', '--filter', filter], { allowFailure: true, timeoutMs: 30_000 }).stdout.trim().split(/\s+/).filter(Boolean).length;
      result.ownNetworks = run('docker', ['network', 'ls', '-q', '--filter', filter], { allowFailure: true, timeoutMs: 30_000 }).stdout.trim().split(/\s+/).filter(Boolean).length;
      result.ownImages = run('docker', ['image', 'ls', '-aq', '--filter', filter], { allowFailure: true, timeoutMs: 30_000 }).stdout.trim().split(/\s+/).filter(Boolean).length;
    }
    if (!result.destroyed || !result.stateRemoved || [result.ownContainers, result.ownVolumes, result.ownNetworks, result.ownImages].some((count) => count > 0)) {
      throw new Error(`Safe cleanup did not remove all owned stand resources (exit=${destroy.status}, stateRemoved=${result.stateRemoved})`);
    }
  } else if (keepStand && cleanupState) {
    result.skippedForInspection = true;
  }
  if (preexistingContainerIds.length > 0) {
    const after = new Set(run('docker', ['ps', '-aq'], { allowFailure: true, timeoutMs: 30_000 }).stdout.trim().split(/\s+/).filter(Boolean));
    result.foreignContainersStillPresent = preexistingContainerIds.every((id) => after.has(id));
  } else {
    result.foreignContainersStillPresent = true;
  }
  result.temporaryNodeTag = cleanupTemporaryNodeTag();
  return result;
}

try {
  await main();
} catch (error) {
  failure = error instanceof Error ? error.message : String(error);
  log(`FAIL: ${failure}`);
  process.exitCode = 1;
} finally {
  try {
    const cleanup = cleanupStand();
    if (report) report.cleanup = cleanup;
  } catch (error) {
    failure = `${failure ?? ''}${failure ? '; ' : ''}cleanup: ${error instanceof Error ? error.message : String(error)}`;
    process.exitCode = 1;
  }
}

if (report) {
  report.status = failure ? 'fail' : 'pass';
  if (failure) report.failure = redact(failure);
  report.completedAt = new Date().toISOString();
  const reportText = `${JSON.stringify(report, null, 2)}\n`;
  for (const secret of activeSecrets) {
    if (secret.length >= 8 && reportText.includes(secret)) {
      process.stderr.write('[prod26-drills] refusing to write report: secret value detected\n');
      process.exitCode = 1;
      break;
    }
  }
  if (reportPath) {
    const absolute = path.resolve(reportPath);
    writeFileSync(absolute, reportText, { mode: 0o600 });
    process.stderr.write(`[prod26-drills] report written to ${absolute} (mode 0600)\n`);
  }
  process.stdout.write(reportText);
} else {
  process.stdout.write(`${JSON.stringify({ status: failure ? 'fail' : 'pass', failure: failure ? redact(failure) : null })}\n`);
}
if (failure) process.exitCode = 1;
