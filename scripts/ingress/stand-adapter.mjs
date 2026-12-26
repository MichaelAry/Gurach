// Adapter between the PROD-04 isolated stand interface (`scripts/stand.mjs
// state --name <id> --json` + private stand.env) and the standalone PROD-05
// ingress config. It does not copy or replace PROD-04 stand logic.
import { spawnSync } from 'node:child_process';
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { validateIngressConfig } from './config.mjs';

const STAND_NAME = /^[a-z0-9](?:[a-z0-9-]{1,22})[a-z0-9]$/;
const SECRET = /^[A-Za-z0-9._~-]{32,256}$/;
const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const EXTERNAL_KEYS = [
  'LASTFM_API_KEY', 'THEAUDIODB_API_KEY', 'DISCOGS_TOKEN',
  'RECOVERY_DELIVERY_URL', 'RECOVERY_DELIVERY_SECRET',
];

export class StandCompatibilityError extends Error {
  constructor(message, details = null) {
    super(message);
    this.name = 'StandCompatibilityError';
    this.details = details;
  }
}

export function parseStandEnv(source) {
  const values = {};
  for (const line of String(source).split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(trimmed);
    if (!match) throw new StandCompatibilityError('stand.env contains a malformed line');
    let value = match[2];
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        throw new StandCompatibilityError(`stand.env has an invalid quoted value for ${match[1]}`);
      }
    }
    values[match[1]] = value;
  }
  return values;
}

export function readStandEnvFile(filePath) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) {
    throw new StandCompatibilityError('stand.env path must be absolute');
  }
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    throw new StandCompatibilityError('stand.env is unavailable');
  }
  if (!stats.isFile() || stats.isSymbolicLink()) throw new StandCompatibilityError('stand.env must be a regular file, not a symlink');
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) {
    throw new StandCompatibilityError('stand.env must be owned by the current service user');
  }
  if ((stats.mode & 0o077) !== 0) throw new StandCompatibilityError('stand.env must not be accessible to group or other users');
  if (stats.size === 0 || stats.size > 256 * 1024) throw new StandCompatibilityError('stand.env has an invalid size');
  return parseStandEnv(readFileSync(filePath, 'utf8'));
}

function normalizeState(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new StandCompatibilityError('Stand state must be an object');
  if (![1, 2].includes(raw.version)) throw new StandCompatibilityError('Stand state version must be 1 or 2');
  if (raw.version >= 2 && (typeof raw.id !== 'string' || !/^[a-f0-9]{32}$/.test(raw.id))) {
    throw new StandCompatibilityError('Stand state id is invalid');
  }
  if (raw.mode !== undefined && raw.mode !== 'direct' && raw.mode !== 'tls') {
    throw new StandCompatibilityError('Stand state mode is invalid');
  }
  if (typeof raw.name !== 'string' || !STAND_NAME.test(raw.name)) throw new StandCompatibilityError('Stand state name is invalid');
  if (raw.project !== `gurach-stand-${raw.name}`) throw new StandCompatibilityError('Stand state project does not match its name');
  if (raw.network !== `${raw.project}_stand`) throw new StandCompatibilityError('Stand state network does not match its project');
  const ports = raw.ports;
  if (!ports || !Number.isInteger(ports.api) || !Number.isInteger(ports.web)
    || ports.api < 1024 || ports.api > 65535 || ports.web < 1024 || ports.web > 65535 || ports.api === ports.web) {
    throw new StandCompatibilityError('Stand state ports are invalid');
  }
  const urls = raw.urls;
  if (!urls || typeof urls !== 'object') throw new StandCompatibilityError('Stand state URLs are missing');
  for (const key of ['apiPublic', 'apiInternal', 'webOrigin', 'cacheEvent']) {
    if (typeof urls[key] !== 'string' || !urls[key]) throw new StandCompatibilityError(`Stand state urls.${key} is missing`);
    try { new URL(urls[key]); } catch { throw new StandCompatibilityError(`Stand state urls.${key} is not a URL`); }
  }
  if (typeof raw.envFile !== 'string' || !path.isAbsolute(raw.envFile)) {
    throw new StandCompatibilityError('Stand state envFile must be an absolute path');
  }
  return { ...raw, ports: { ...ports }, urls: { ...urls } };
}

export function readStandStateFile(filePath) {
  if (typeof filePath !== 'string' || !path.isAbsolute(filePath)) throw new StandCompatibilityError('Stand state path must be absolute');
  let raw;
  try {
    raw = JSON.parse(readFileSync(filePath, 'utf8'));
  } catch {
    throw new StandCompatibilityError('Stand state file is not valid JSON');
  }
  return normalizeState(raw);
}

export function readStandStateFromCli(name, { root }) {
  if (typeof name !== 'string' || !STAND_NAME.test(name)) throw new StandCompatibilityError('Stand name is invalid');
  const script = path.join(root, 'scripts', 'stand.mjs');
  const result = spawnSync(process.execPath, [script, 'state', '--name', name, '--json'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 15_000,
  });
  if (result.error) throw new StandCompatibilityError('Could not execute scripts/stand.mjs state');
  if (result.status !== 0) throw new StandCompatibilityError('PROD-04 stand state command failed; check that the stand exists');
  try {
    return normalizeState(JSON.parse(result.stdout));
  } catch (error) {
    if (error instanceof StandCompatibilityError) throw error;
    throw new StandCompatibilityError('PROD-04 stand state command returned invalid JSON');
  }
}

export function publicOriginFor(publicHost, httpsPort = 443) {
  const host = String(publicHost).toLowerCase();
  if (!HOSTNAME.test(host) || !host.endsWith('.test')) {
    throw new StandCompatibilityError('Stand ingress publicHost must be a local .test hostname');
  }
  if (!Number.isInteger(httpsPort) || httpsPort < 1 || httpsPort > 65535) {
    throw new StandCompatibilityError('Stand ingress httpsPort must be an integer from 1 to 65535');
  }
  return `https://${host}${httpsPort === 443 ? '' : `:${httpsPort}`}`;
}

export function checkStandCompatibility({ state: rawState, env, publicOrigin }) {
  const state = normalizeState(rawState);
  if (!env || typeof env !== 'object') throw new StandCompatibilityError('Stand environment is required');
  const errors = [];
  const expected = [
    ['GURACH_STAND_NAME', state.name],
    ['GURACH_STAND_PROJECT', state.project],
    ['GURACH_STAND_NETWORK', state.network],
    ['GURACH_API_PORT', String(state.ports.api)],
    ['GURACH_WEB_PORT', String(state.ports.web)],
    ['GURACH_API_PUBLIC_URL', state.urls.apiPublic],
    ['GURACH_WEB_ORIGIN', state.urls.webOrigin],
    ['GURACH_CORS_ORIGINS', state.urls.webOrigin],
    ['GURACH_API_INTERNAL_URL', state.urls.apiInternal],
    ['GURACH_CACHE_EVENT_URL', state.urls.cacheEvent],
  ];
  for (const [key, value] of expected) {
    if (env[key] !== value) errors.push(`stand.env ${key} does not match stand state`);
  }
  for (const key of ['GURACH_EDGE_PROXY_SECRET', 'GURACH_BFF_PROXY_SECRET', 'GURACH_CACHE_SECRET']) {
    if (typeof env[key] !== 'string' || !SECRET.test(env[key])) errors.push(`stand.env ${key} is missing or invalid`);
  }
  const edge = env.GURACH_EDGE_PROXY_SECRET;
  const bff = env.GURACH_BFF_PROXY_SECRET;
  const cache = env.GURACH_CACHE_SECRET;
  if (edge && bff && edge === bff) errors.push('stand.env EDGE_PROXY_SECRET and BFF_PROXY_SECRET must be distinct');
  if (edge && cache && edge === cache) errors.push('stand.env EDGE_PROXY_SECRET and CACHE_EVENT_SECRET must be distinct');
  if (bff && cache && bff === cache) errors.push('stand.env BFF_PROXY_SECRET and CACHE_EVENT_SECRET must be distinct');
  if (env.PUBLIC_REGISTRATION_ENABLED !== 'false') errors.push('stand.env PUBLIC_REGISTRATION_ENABLED must remain false');
  for (const key of EXTERNAL_KEYS) if (env[key]) errors.push(`stand.env ${key} must stay unset on the synthetic stand`);

  let origin = null;
  try { origin = new URL(publicOrigin); } catch { errors.push('Ingress publicOrigin must be a valid URL'); }
  if (origin && (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash)) {
    errors.push('Ingress publicOrigin must be a bare HTTPS origin');
  }
  const directOrigin = `http://127.0.0.1:${state.ports.web}`;
  const directApi = `http://127.0.0.1:${state.ports.api}`;
  const directMode = state.urls.webOrigin === directOrigin && state.urls.apiPublic === directApi
    && env.GURACH_WEB_ORIGIN === directOrigin && env.GURACH_API_PUBLIC_URL === directApi
    && env.GURACH_CORS_ORIGINS === directOrigin;
  const ingressMode = publicOrigin !== undefined && state.urls.webOrigin === publicOrigin
    && state.urls.apiPublic === publicOrigin && env.GURACH_WEB_ORIGIN === publicOrigin
    && env.GURACH_API_PUBLIC_URL === publicOrigin && env.GURACH_CORS_ORIGINS === publicOrigin;
  if (!directMode && !ingressMode) {
    errors.push('Stand origins do not match the direct loopback stand or the requested ingress publicOrigin');
  }
  const mode = ingressMode ? 'ingress-tls' : directMode ? 'direct-loopback' : 'mismatch';
  const requiredChanges = mode === 'direct-loopback' && typeof publicOrigin === 'string'
    ? [
        `GURACH_WEB_ORIGIN=${publicOrigin}`,
        `GURACH_API_PUBLIC_URL=${publicOrigin}`,
        `GURACH_CORS_ORIGINS=${publicOrigin}`,
        'regenerate stand state after adapting origins (state --json must match)',
        'close direct api/client port bindings in stand compose/network policy and route them only through ingress',
        'extend PROD-04 verify expectations for the ingress service/role and port matrix',
      ]
    : [];
  return {
    compatible: errors.length === 0 && mode === 'ingress-tls',
    mode,
    publicOrigin: publicOrigin ?? null,
    errors,
    requiredChanges,
    state: {
      name: state.name,
      project: state.project,
      network: state.network,
      ports: { api: state.ports.api, web: state.ports.web },
      envFile: state.envFile,
    },
    secrets: {
      edgePresent: Boolean(edge),
      bffPresent: Boolean(bff),
      cachePresent: Boolean(cache),
      distinct: Boolean(edge && bff && cache && new Set([edge, bff, cache]).size === 3),
    },
  };
}

export function adaptStandEnvForIngress({ state: rawState, env, publicOrigin }) {
  const state = normalizeState(rawState);
  const adaptedEnv = { ...env };
  for (const key of ['GURACH_WEB_ORIGIN', 'GURACH_API_PUBLIC_URL', 'GURACH_CORS_ORIGINS']) adaptedEnv[key] = publicOrigin;
  const adaptedState = normalizeState({
    ...state,
    urls: {
      ...state.urls,
      apiPublic: publicOrigin,
      webOrigin: publicOrigin,
      apiLive: `${publicOrigin}/health/live`,
      apiReady: `${publicOrigin}/health/ready`,
      webLive: `${publicOrigin}/health/live`,
      webReady: `${publicOrigin}/health/ready`,
    },
  });
  const compatibility = checkStandCompatibility({ state: adaptedState, env: adaptedEnv, publicOrigin });
  return { env: adaptedEnv, state: adaptedState, compatibility };
}

function assertPrivateDirectory(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const stats = lstatSync(directory);
  if (!stats.isDirectory() || stats.isSymbolicLink()) throw new StandCompatibilityError('Ingress state directory must be a real directory');
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) throw new StandCompatibilityError('Ingress state directory must be owned by the service user');
  if ((stats.mode & 0o077) !== 0) throw new StandCompatibilityError('Ingress state directory must be private (0700)');
}

function writePrivateFile(target, content) {
  const temporary = `${target}.tmp-${process.pid}`;
  writeFileSync(temporary, content, { mode: 0o600, flag: 'wx' });
  chmodSync(temporary, 0o600);
  renameSync(temporary, target);
  chmodSync(target, 0o600);
}

export function defaultStandRoutes() {
  return [
    { id: 'media-audio', action: 'proxy', pathPrefix: '/static/audio/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
    { id: 'media-picture', action: 'proxy', pathPrefix: '/static/picture/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
    { id: 'deny-internal', action: 'reject', pathPrefix: '/api/internal', status: 404 },
    { id: 'deny-health', action: 'reject', pathPrefix: '/health', status: 404 },
    { id: 'deny-metrics', action: 'reject', pathPrefix: '/metrics', status: 404 },
    { id: 'deny-other-static', action: 'reject', pathPrefix: '/static/', status: 404 },
    { id: 'bff-upload', action: 'proxy', pathPrefix: '/api/tracks', methods: ['POST'], upstream: 'next', streaming: true, maxRequestBodyBytes: 65 * 1024 * 1024 },
    { id: 'bff', action: 'proxy', pathPrefix: '/api/', methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], upstream: 'next', streaming: true, maxRequestBodyBytes: 1024 * 1024 },
    { id: 'web', action: 'proxy', pathPrefix: '/', methods: ['GET', 'HEAD'], upstream: 'next', streaming: true, maxRequestBodyBytes: 0 },
  ];
}

export function prepareStandIngressConfig({
  state: rawState,
  env,
  publicHost,
  publicOrigin,
  httpsPort = 18443,
  httpPort = 18080,
  mode = 'stand-network',
  ingressDir,
  certificates,
  configPathPrefix = null,
  limits,
  additionalAllowedInsecureHosts = [],
}) {
  const state = normalizeState(rawState);
  const origin = publicOrigin ?? publicOriginFor(publicHost, httpsPort);
  const compatibility = checkStandCompatibility({ state, env, publicOrigin: origin });
  if (!compatibility.compatible) {
    throw new StandCompatibilityError(
      `Stand is not compatible with TLS ingress (${compatibility.mode}): ${compatibility.errors.concat(compatibility.requiredChanges).join('; ')}`,
      compatibility,
    );
  }
  if (!['stand-network', 'loopback'].includes(mode)) throw new StandCompatibilityError('Stand ingress mode must be stand-network or loopback');
  if (!Array.isArray(additionalAllowedInsecureHosts)) {
    throw new StandCompatibilityError('additionalAllowedInsecureHosts must be an array');
  }
  const baseAllowedInsecureHosts = mode === 'stand-network' ? ['api', 'client'] : [];
  const allowedInsecureHosts = [...new Set([...baseAllowedInsecureHosts, ...additionalAllowedInsecureHosts])];
  if (!ingressDir || !path.isAbsolute(ingressDir)) throw new StandCompatibilityError('ingressDir must be an absolute path');
  assertPrivateDirectory(ingressDir);
  const edgeSecretHostFile = path.join(ingressDir, 'edge.secret');
  writePrivateFile(edgeSecretHostFile, `${env.GURACH_EDGE_PROXY_SECRET}\n`);

  const certificatesInput = certificates ?? [];
  if (!Array.isArray(certificatesInput) || certificatesInput.length === 0) {
    throw new StandCompatibilityError('At least one TLS certificate/key pair is required for stand ingress');
  }
  for (const entry of certificatesInput) {
    if (!entry || entry.host !== (publicHost ?? new URL(origin).hostname)) {
      throw new StandCompatibilityError('Stand ingress certificate host must match publicHost');
    }
  }
  const mapPath = (hostPath) => {
    if (!configPathPrefix) return hostPath;
    const relative = path.relative(ingressDir, hostPath).split(path.sep).join('/');
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new StandCompatibilityError('Stand ingress certificate paths must be inside ingressDir when using container paths');
    }
    return path.posix.join(configPathPrefix, relative);
  };
  const listeners = {
    https: { host: mode === 'stand-network' ? '0.0.0.0' : '127.0.0.1', port: httpsPort },
    http: { host: mode === 'stand-network' ? '0.0.0.0' : '127.0.0.1', port: httpPort },
  };
  const upstreams = mode === 'stand-network'
    ? {
        next: { protocol: 'http', host: 'client', port: 3000 },
        nest: { protocol: 'http', host: 'api', port: 5000 },
      }
    : {
        next: { protocol: 'http', host: '127.0.0.1', port: state.ports.web },
        nest: { protocol: 'http', host: '127.0.0.1', port: state.ports.api },
      };
  const config = validateIngressConfig({
    version: 1,
    environment: 'local-stand',
    listeners,
    tls: {
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      certificates: certificatesInput.map((entry) => ({
        host: entry.host,
        certFile: mapPath(entry.certFile),
        keyFile: mapPath(entry.keyFile),
        ...(entry.renewBeforeDays === undefined ? {} : { renewBeforeDays: entry.renewBeforeDays }),
      })),
      hsts: { enabled: true, maxAgeSeconds: 31536000, includeSubDomains: false, preload: false },
      renewalCheckIntervalMs: 60000,
    },
    edgeSecretFile: mapPath(edgeSecretHostFile),
    upstreams,
    internalPolicy: mode === 'stand-network'
      ? { allowInsecureLoopback: false, allowedInsecureHosts }
      : { allowInsecureLoopback: true, allowedInsecureHosts },
    routes: defaultStandRoutes(),
    limits: {
      maxConnections: 256,
      maxConcurrentRequests: 128,
      maxHeaderBytes: 16384,
      upstreamTimeoutMs: 30000,
      requestTimeoutMs: 30000,
      shutdownTimeoutMs: 10000,
      ...limits,
    },
  });
  const configFile = path.join(ingressDir, 'ingress.config.json');
  writeFileSync(configFile, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(configFile, 0o600);
  return {
    config,
    configFile,
    edgeSecretHostFile,
    summary: {
      state: compatibility.state,
      publicOrigin: origin,
      publicHost: publicHost ?? new URL(origin).hostname,
      mode,
      compatibility,
      configFile,
      edgeSecretHostFile,
      listeners,
      upstreams,
      configPathPrefix,
    },
  };
}

export function describeStandCompatibility({ state, env, publicOrigin }) {
  const result = checkStandCompatibility({ state, env, publicOrigin });
  return {
    compatible: result.compatible,
    mode: result.mode,
    publicOrigin: result.publicOrigin,
    state: result.state,
    secrets: result.secrets,
    errors: result.errors,
    requiredChanges: result.requiredChanges,
  };
}
