import { randomBytes } from 'node:crypto';
import net from 'node:net';

export const STAND_NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{1,22})[a-z0-9]$/;
export const RESERVED_LOCAL_PORTS = new Set([3000, 3200, 3443, 5000, 5300, 5301, 27017, 27028]);

const SECRET_PATTERN = /^[A-Za-z0-9._~-]{32,256}$/;
const STAND_ID_PATTERN = /^[a-f0-9]{32}$/;
const KEY_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const FIELD_KEY_HEX_PATTERN = /^[a-f0-9]{64}$/i;
const FIELD_KEY_BASE64URL_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const PASSWORD_PATTERN = /^[A-Za-z0-9._~-]{24,128}$/;
const MONGO_KEY_PATTERN = /^[A-Za-z0-9+/_-]{512,2048}$/;
const PINNED_IMAGE_PATTERN = /^[^\s@]+(?::[^\s@]+)?@sha256:[a-f0-9]{64}$/;
const SOURCE_REVISION_PATTERN = /^[a-f0-9]{40}$/;
const MEMORY_PATTERN = /^(\d+)([mg])$/;
const CPU_PATTERN = /^(?:0\.\d+|[1-9]\d*(?:\.\d+)?)$/;
const EXTERNAL_KEYS = [
  'LASTFM_API_KEY',
  'THEAUDIODB_API_KEY',
  'DISCOGS_TOKEN',
  'RECOVERY_DELIVERY_URL',
  'RECOVERY_DELIVERY_SECRET',
];
const RESOURCE_KEYS = [
  'GURACH_STAND_MONGO_CPUS', 'GURACH_STAND_MONGO_MEM', 'GURACH_STAND_MONGO_PIDS',
  'GURACH_STAND_API_CPUS', 'GURACH_STAND_API_MEM', 'GURACH_STAND_API_PIDS',
  'GURACH_STAND_CLIENT_CPUS', 'GURACH_STAND_CLIENT_MEM', 'GURACH_STAND_CLIENT_PIDS',
  'GURACH_STAND_SETUP_CPUS', 'GURACH_STAND_SETUP_MEM', 'GURACH_STAND_SETUP_PIDS',
];

export function parseEnv(source) {
  const values = {};
  for (const line of source.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(trimmed);
    if (!match) throw new Error('Malformed stand environment line');
    let value = match[2];
    if (value.startsWith('"')) {
      try {
        value = JSON.parse(value);
      } catch {
        throw new Error(`Invalid quoted value for ${match[1]}`);
      }
    }
    values[match[1]] = value;
  }
  return values;
}

export function formatEnv(values) {
  return `${Object.entries(values).map(([key, value]) => `${key}=${value}`).join('\n')}\n`;
}

export function projectFor(name) {
  return `gurach-stand-${name}`;
}

export function networkFor(name) {
  return `gurach-stand-${name}_stand`;
}

export function volumeFor(name, kind) {
  return `gurach-stand-${name}_${kind}`;
}

export function imageFor(name, service) {
  return `gurach-stand-${name}-${service}:local`;
}

export function sizeToBytes(value) {
  const match = MEMORY_PATTERN.exec(value);
  if (!match) return null;
  const amount = Number(match[1]);
  return amount * (match[2] === 'g' ? 1024 ** 3 : 1024 ** 2);
}

export function parseFieldKeyringBase64(encoded) {
  if (typeof encoded !== 'string' || encoded.length === 0 || encoded.length > 5464 ||
      encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('Field encryption keyring must be URL-safe base64 JSON');
  }
  let raw;
  try {
    raw = Buffer.from(encoded, 'base64').toString('utf8');
  } catch {
    throw new Error('Field encryption keyring encoding is invalid');
  }
  if (Buffer.byteLength(raw, 'utf8') > 4096) throw new Error('Field encryption keyring is too large');
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('Field encryption keyring is not valid JSON');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
      Object.keys(parsed).some((key) => key !== 'active' && key !== 'keys') ||
      typeof parsed.active !== 'string' || !KEY_ID_PATTERN.test(parsed.active) ||
      !parsed.keys || typeof parsed.keys !== 'object' || Array.isArray(parsed.keys)) {
    throw new Error('Field encryption keyring has an invalid shape');
  }
  const entries = Object.entries(parsed.keys);
  if (entries.length < 1 || entries.length > 8) throw new Error('Field encryption keyring must contain 1..8 keys');
  for (const [id, value] of entries) {
    if (!KEY_ID_PATTERN.test(id)) throw new Error('Field encryption keyring key id is invalid');
    if (typeof value !== 'string' || !(FIELD_KEY_HEX_PATTERN.test(value) || FIELD_KEY_BASE64URL_PATTERN.test(value))) {
      throw new Error('Field encryption keyring key is invalid');
    }
  }
  if (!Object.hasOwn(parsed.keys, parsed.active)) throw new Error('Field encryption active key is missing');
  return parsed;
}

function validatePort(name, raw, errors) {
  if (!/^\d+$/.test(raw)) {
    errors.push(`${name} must be a decimal port`);
    return null;
  }
  const port = Number(raw);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    errors.push(`${name} must be an unprivileged port in 1024..65535`);
    return null;
  }
  if (RESERVED_LOCAL_PORTS.has(port)) {
    errors.push(`${name} uses a reserved local development or CI port`);
  }
  return port;
}

function validateResources(values, errors) {
  for (const key of RESOURCE_KEYS) {
    const raw = values[key];
    if (!raw) {
      errors.push(`${key} is required`);
      continue;
    }
    if (key.endsWith('_CPUS')) {
      if (!CPU_PATTERN.test(raw) || Number(raw) <= 0 || Number(raw) > 64) {
        errors.push(`${key} must be a positive CPU quota up to 64`);
      }
    } else if (key.endsWith('_MEM')) {
      const bytes = sizeToBytes(raw);
      if (bytes === null || bytes < 64 * 1024 ** 2 || bytes > 64 * 1024 ** 3) {
        errors.push(`${key} must be a memory limit between 64m and 64g`);
      }
    } else {
      if (!/^\d+$/.test(raw) || Number(raw) < 16 || Number(raw) > 4096) {
        errors.push(`${key} must be a process limit between 16 and 4096`);
      }
    }
  }
}

export function validateStandEnv(values) {
  const errors = [];
  const required = [
    'GURACH_STAND_ID', 'GURACH_STAND_MODE', 'GURACH_STAND_NAME', 'GURACH_STAND_PROJECT', 'GURACH_STAND_NETWORK',
    'GURACH_NODE_IMAGE', 'GURACH_MONGO_IMAGE', 'GURACH_SOURCE_REVISION',
    'GURACH_API_IMAGE', 'GURACH_CLIENT_IMAGE',
    'GURACH_API_PORT', 'GURACH_WEB_PORT', 'GURACH_API_PUBLIC_URL', 'GURACH_WEB_ORIGIN',
    'GURACH_CORS_ORIGINS', 'GURACH_API_INTERNAL_URL', 'GURACH_CACHE_EVENT_URL',
    'GURACH_MONGO_KEY', 'GURACH_MONGO_ROOT_PASSWORD', 'GURACH_MONGO_APP_PASSWORD',
    'GURACH_MONGO_MIGRATOR_PASSWORD',
    'GURACH_CACHE_SECRET', 'GURACH_BFF_PROXY_SECRET', 'GURACH_EDGE_PROXY_SECRET',
    'GURACH_FIELD_KEYRING_B64', 'GURACH_INITIAL_PASSWORD',
    'GURACH_SHUTDOWN_DRAIN_MS', 'GURACH_SHUTDOWN_DRAIN_DELAY_MS',
    'PUBLIC_REGISTRATION_ENABLED',
  ];
  for (const key of required) {
    if (typeof values[key] !== 'string' || values[key].length === 0) errors.push(`${key} is required`);
  }
  if (values.GURACH_STAND_ID && !STAND_ID_PATTERN.test(values.GURACH_STAND_ID)) {
    errors.push('GURACH_STAND_ID must be 32 lowercase hex characters');
  }
  const name = values.GURACH_STAND_NAME;
  if (name && !STAND_NAME_PATTERN.test(name)) errors.push('GURACH_STAND_NAME has an invalid format');
  if (name && STAND_NAME_PATTERN.test(name)) {
    if (values.GURACH_STAND_PROJECT !== projectFor(name)) errors.push('GURACH_STAND_PROJECT does not match the stand name');
    if (values.GURACH_STAND_NETWORK !== networkFor(name)) errors.push('GURACH_STAND_NETWORK does not match the stand name');
    if (values.GURACH_API_IMAGE !== imageFor(name, 'api')) errors.push('GURACH_API_IMAGE must be a stand-unique local image');
    if (values.GURACH_CLIENT_IMAGE !== imageFor(name, 'client')) errors.push('GURACH_CLIENT_IMAGE must be a stand-unique local image');
  }
  for (const key of ['GURACH_NODE_IMAGE', 'GURACH_MONGO_IMAGE']) {
    if (values[key] && !PINNED_IMAGE_PATTERN.test(values[key])) {
      errors.push(`${key} must be an immutable image reference pinned by sha256 digest`);
    }
  }
  if (values.GURACH_SOURCE_REVISION && !SOURCE_REVISION_PATTERN.test(values.GURACH_SOURCE_REVISION)) {
    errors.push('GURACH_SOURCE_REVISION must be a 40-character lowercase git revision');
  }

  const mode = values.GURACH_STAND_MODE;
  if (mode && mode !== 'direct' && mode !== 'tls') errors.push('GURACH_STAND_MODE must be direct or tls');
  const apiPort = validatePort('GURACH_API_PORT', values.GURACH_API_PORT ?? '', errors);
  const webPort = validatePort('GURACH_WEB_PORT', values.GURACH_WEB_PORT ?? '', errors);
  if (apiPort !== null && webPort !== null && apiPort === webPort) errors.push('GURACH_API_PORT and GURACH_WEB_PORT must differ');
  if (mode === 'direct') {
    if (apiPort !== null && values.GURACH_API_PUBLIC_URL !== `http://127.0.0.1:${apiPort}`) {
      errors.push('GURACH_API_PUBLIC_URL does not match GURACH_API_PORT in direct mode');
    }
    if (webPort !== null && values.GURACH_WEB_ORIGIN !== `http://127.0.0.1:${webPort}`) {
      errors.push('GURACH_WEB_ORIGIN does not match GURACH_WEB_PORT in direct mode');
    }
    if (values.GURACH_WEB_ORIGIN && values.GURACH_CORS_ORIGINS !== values.GURACH_WEB_ORIGIN) {
      errors.push('GURACH_CORS_ORIGINS must match GURACH_WEB_ORIGIN');
    }
  } else if (mode === 'tls') {
    const host = values.GURACH_INGRESS_PUBLIC_HOST ?? '';
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host) ||
        !host.endsWith('.test') || host.length > 253) {
      errors.push('GURACH_INGRESS_PUBLIC_HOST must be a lowercase .test hostname');
    }
    const httpsPort = validatePort('GURACH_INGRESS_PORT', values.GURACH_INGRESS_PORT ?? '', errors);
    const httpPort = validatePort('GURACH_INGRESS_HTTP_PORT', values.GURACH_INGRESS_HTTP_PORT ?? '', errors);
    if (httpsPort !== null && httpPort !== null && httpsPort === httpPort) {
      errors.push('GURACH_INGRESS_PORT and GURACH_INGRESS_HTTP_PORT must differ');
    }
    for (const [label, ingressPort] of [['HTTPS', httpsPort], ['HTTP', httpPort]]) {
      if (ingressPort !== null && [apiPort, webPort].includes(ingressPort)) {
        errors.push(`${label === 'HTTPS' ? 'GURACH_INGRESS_PORT' : 'GURACH_INGRESS_HTTP_PORT'} must differ from GURACH_API_PORT and GURACH_WEB_PORT`);
      }
    }
    const origin = host && httpsPort !== null ? `https://${host}:${httpsPort}` : null;
    if (origin && values.GURACH_API_PUBLIC_URL !== origin) errors.push('GURACH_API_PUBLIC_URL must match the TLS ingress origin');
    if (origin && values.GURACH_WEB_ORIGIN !== origin) errors.push('GURACH_WEB_ORIGIN must match the TLS ingress origin');
    if (origin && values.GURACH_CORS_ORIGINS !== origin) errors.push('GURACH_CORS_ORIGINS must match the TLS ingress origin');
    for (const key of ['GURACH_INGRESS_UID', 'GURACH_INGRESS_GID']) {
      const raw = values[key] ?? '';
      if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
        errors.push(`${key} must be a non-root numeric id in 1..65535`);
      }
    }
  }
  if (values.GURACH_API_INTERNAL_URL !== 'http://api:5000') {
    errors.push('GURACH_API_INTERNAL_URL must point to the internal API service');
  }
  if (values.GURACH_CACHE_EVENT_URL !== 'http://client:3000/api/internal/cache-events') {
    errors.push('GURACH_CACHE_EVENT_URL must point to the internal Next service');
  }
  if (values.PUBLIC_REGISTRATION_ENABLED !== 'false') {
    errors.push('PUBLIC_REGISTRATION_ENABLED must remain false on the stand');
  }

  const passwords = [
    ['GURACH_MONGO_ROOT_PASSWORD', values.GURACH_MONGO_ROOT_PASSWORD],
    ['GURACH_MONGO_APP_PASSWORD', values.GURACH_MONGO_APP_PASSWORD],
    ['GURACH_MONGO_MIGRATOR_PASSWORD', values.GURACH_MONGO_MIGRATOR_PASSWORD],
    ['GURACH_INITIAL_PASSWORD', values.GURACH_INITIAL_PASSWORD],
  ];
  for (const [key, value] of passwords) {
    if (value && !PASSWORD_PATTERN.test(value)) errors.push(`${key} must be 24..128 URL-safe characters`);
  }
  const secrets = [
    ['GURACH_CACHE_SECRET', values.GURACH_CACHE_SECRET],
    ['GURACH_BFF_PROXY_SECRET', values.GURACH_BFF_PROXY_SECRET],
    ['GURACH_EDGE_PROXY_SECRET', values.GURACH_EDGE_PROXY_SECRET],
  ];
  for (const [key, value] of secrets) {
    if (value && !SECRET_PATTERN.test(value)) errors.push(`${key} must be 32..256 URL-safe characters`);
  }
  if (values.GURACH_MONGO_KEY && !MONGO_KEY_PATTERN.test(values.GURACH_MONGO_KEY)) {
    errors.push('GURACH_MONGO_KEY must be URL-safe key material for the replica set');
  }
  if (values.GURACH_FIELD_KEYRING_B64) {
    try {
      parseFieldKeyringBase64(values.GURACH_FIELD_KEYRING_B64);
    } catch (error) {
      errors.push(`GURACH_FIELD_KEYRING_B64 is invalid: ${error.message}`);
    }
  }
  const secretValues = [
    values.GURACH_MONGO_KEY, values.GURACH_MONGO_ROOT_PASSWORD, values.GURACH_MONGO_APP_PASSWORD,
    values.GURACH_MONGO_MIGRATOR_PASSWORD, values.GURACH_INITIAL_PASSWORD,
    values.GURACH_CACHE_SECRET, values.GURACH_BFF_PROXY_SECRET,
    values.GURACH_EDGE_PROXY_SECRET, values.GURACH_FIELD_KEYRING_B64,
  ].filter(Boolean);
  if (new Set(secretValues).size !== secretValues.length) {
    errors.push('Stand credentials and key material must be independent values');
  }
  for (const key of EXTERNAL_KEYS) {
    if (values[key]) errors.push(`${key} must stay unset on the synthetic stand`);
  }

  validateResources(values, errors);

  const drainMs = values.GURACH_SHUTDOWN_DRAIN_MS ?? '';
  const drainDelayMs = values.GURACH_SHUTDOWN_DRAIN_DELAY_MS ?? '';
  if (!/^\d+$/.test(drainMs) || Number(drainMs) > 120000) errors.push('GURACH_SHUTDOWN_DRAIN_MS must be 0..120000');
  if (!/^\d+$/.test(drainDelayMs) || Number(drainDelayMs) > 60000) errors.push('GURACH_SHUTDOWN_DRAIN_DELAY_MS must be 0..60000');
  if (/^\d+$/.test(drainMs) && /^\d+$/.test(drainDelayMs) && Number(drainDelayMs) > Number(drainMs)) {
    errors.push('GURACH_SHUTDOWN_DRAIN_DELAY_MS must not exceed GURACH_SHUTDOWN_DRAIN_MS');
  }
  return errors;
}

export function assertStandEnv(values) {
  const errors = validateStandEnv(values);
  if (errors.length) throw new Error(`Stand configuration is invalid: ${errors.join('; ')}`);
  return values;
}

function randomPort() {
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

export async function allocateStandPorts(taken = [], extraIngressPorts = false) {
  const used = new Set([...RESERVED_LOCAL_PORTS, ...taken]);
  const ports = [];
  const count = extraIngressPorts ? 4 : 2;
  while (ports.length < count) {
    const port = await randomPort();
    if (used.has(port)) continue;
    used.add(port);
    ports.push(port);
  }
  return extraIngressPorts
    ? { apiPort: ports[0], webPort: ports[1], httpsPort: ports[2], httpPort: ports[3] }
    : { apiPort: ports[0], webPort: ports[1] };
}

export function generateStandSecrets() {
  const token = (bytes) => randomBytes(bytes).toString('base64url');
  const keyring = JSON.stringify({
    active: 'v1',
    keys: { v1: randomBytes(32).toString('hex') },
  });
  return {
    GURACH_STAND_ID: randomBytes(16).toString('hex'),
    GURACH_MONGO_KEY: randomBytes(768).toString('base64').replace(/=+$/, ''),
    GURACH_MONGO_ROOT_PASSWORD: token(32),
    GURACH_MONGO_APP_PASSWORD: token(32),
    GURACH_MONGO_MIGRATOR_PASSWORD: token(32),
    GURACH_INITIAL_PASSWORD: token(32),
    GURACH_CACHE_SECRET: token(32),
    GURACH_BFF_PROXY_SECRET: token(32),
    GURACH_EDGE_PROXY_SECRET: token(32),
    GURACH_FIELD_KEYRING_B64: Buffer.from(keyring, 'utf8').toString('base64'),
  };
}

export function createStandEnv(name, {
  nodeImage,
  mongoImage,
  sourceRevision,
  apiPort,
  webPort,
  mode = 'direct',
  ingressHost = `app.${name}.gurach.test`,
  httpsPort,
  httpPort,
  ingressUid = typeof process.getuid === 'function' ? process.getuid() : 1000,
  ingressGid = typeof process.getgid === 'function' ? process.getgid() : 1000,
  overrides = {},
} = {}) {
  if (!STAND_NAME_PATTERN.test(name)) throw new Error('Invalid stand name');
  if (mode !== 'direct' && mode !== 'tls') throw new Error('Stand mode must be direct or tls');
  const publicOrigin = mode === 'tls' ? `https://${ingressHost}:${httpsPort}` : `http://127.0.0.1:${webPort}`;
  const apiPublicUrl = mode === 'tls' ? publicOrigin : `http://127.0.0.1:${apiPort}`;
  const values = {
    GURACH_STAND_MODE: mode,
    GURACH_STAND_NAME: name,
    GURACH_STAND_PROJECT: projectFor(name),
    GURACH_STAND_NETWORK: networkFor(name),
    GURACH_NODE_IMAGE: nodeImage,
    GURACH_MONGO_IMAGE: mongoImage,
    GURACH_SOURCE_REVISION: sourceRevision,
    GURACH_API_IMAGE: imageFor(name, 'api'),
    GURACH_CLIENT_IMAGE: imageFor(name, 'client'),
    GURACH_API_PORT: String(apiPort),
    GURACH_WEB_PORT: String(webPort),
    GURACH_API_PUBLIC_URL: apiPublicUrl,
    GURACH_WEB_ORIGIN: publicOrigin,
    GURACH_CORS_ORIGINS: publicOrigin,
    GURACH_API_INTERNAL_URL: 'http://api:5000',
    GURACH_CACHE_EVENT_URL: 'http://client:3000/api/internal/cache-events',
    ...(mode === 'tls' ? {
      GURACH_INGRESS_PUBLIC_HOST: ingressHost,
      GURACH_INGRESS_PORT: String(httpsPort),
      GURACH_INGRESS_HTTP_PORT: String(httpPort),
      GURACH_INGRESS_UID: String(ingressUid),
      GURACH_INGRESS_GID: String(ingressGid),
    } : {}),
    ...generateStandSecrets(),
    GURACH_STAND_MONGO_CPUS: '1.0',
    GURACH_STAND_MONGO_MEM: '512m',
    GURACH_STAND_MONGO_PIDS: '512',
    GURACH_STAND_API_CPUS: '1.0',
    GURACH_STAND_API_MEM: '512m',
    GURACH_STAND_API_PIDS: '256',
    GURACH_STAND_CLIENT_CPUS: '1.0',
    GURACH_STAND_CLIENT_MEM: '384m',
    GURACH_STAND_CLIENT_PIDS: '256',
    GURACH_STAND_SETUP_CPUS: '0.5',
    GURACH_STAND_SETUP_MEM: '256m',
    GURACH_STAND_SETUP_PIDS: '128',
    GURACH_SHUTDOWN_DRAIN_MS: '10000',
    GURACH_SHUTDOWN_DRAIN_DELAY_MS: '1000',
    PUBLIC_REGISTRATION_ENABLED: 'false',
    ...overrides,
  };
  return values;
}

export function publicStandState(name, env, paths) {
  const mode = env.GURACH_STAND_MODE ?? 'direct';
  const tls = mode === 'tls';
  const healthBase = (base, prefix) => `${base}/health/${prefix}`;
  const urls = tls ? {
    apiPublic: env.GURACH_API_PUBLIC_URL,
    apiInternal: env.GURACH_API_INTERNAL_URL,
    webOrigin: env.GURACH_WEB_ORIGIN,
    cacheEvent: env.GURACH_CACHE_EVENT_URL,
    // Health endpoints stay internal under TLS ingress; verify/ready probe them in containers.
    apiLive: 'http://api:5000/health/live',
    apiReady: 'http://api:5000/health/ready',
    webLive: 'http://client:3000/health/live',
    webReady: 'http://client:3000/health/ready',
  } : {
    apiPublic: env.GURACH_API_PUBLIC_URL,
    apiInternal: env.GURACH_API_INTERNAL_URL,
    webOrigin: env.GURACH_WEB_ORIGIN,
    cacheEvent: env.GURACH_CACHE_EVENT_URL,
    apiLive: healthBase(env.GURACH_API_PUBLIC_URL, 'live'),
    apiReady: healthBase(env.GURACH_API_PUBLIC_URL, 'ready'),
    webLive: healthBase(env.GURACH_WEB_ORIGIN, 'live'),
    webReady: healthBase(env.GURACH_WEB_ORIGIN, 'ready'),
  };
  const state = {
    version: 2,
    id: env.GURACH_STAND_ID,
    mode,
    name,
    project: env.GURACH_STAND_PROJECT,
    network: env.GURACH_STAND_NETWORK,
    ports: { api: Number(env.GURACH_API_PORT), web: Number(env.GURACH_WEB_PORT) },
    urls,
    images: { api: env.GURACH_API_IMAGE, client: env.GURACH_CLIENT_IMAGE },
    baseImages: { node: env.GURACH_NODE_IMAGE, mongo: env.GURACH_MONGO_IMAGE },
    sourceRevision: env.GURACH_SOURCE_REVISION,
    volumes: { database: volumeFor(name, 'database'), media: volumeFor(name, 'media') },
    stateDir: paths.stateDir,
    envFile: paths.envFile,
    stateFile: paths.stateFile,
  };
  if (tls) {
    const ingressDir = paths.ingressDir;
    state.ingress = {
      publicHost: env.GURACH_INGRESS_PUBLIC_HOST,
      publicOrigin: env.GURACH_WEB_ORIGIN,
      httpsPort: Number(env.GURACH_INGRESS_PORT),
      httpPort: Number(env.GURACH_INGRESS_HTTP_PORT),
      ingressDir,
      configFile: ingressDir ? `${ingressDir}/ingress.config.json` : null,
      edgeSecretFile: ingressDir ? `${ingressDir}/edge.secret` : null,
      caCertFile: ingressDir ? `${ingressDir}/pki/ca/ca.crt` : null,
      certFile: ingressDir ? `${ingressDir}/pki/public-app/leaf.crt` : null,
      keyFile: ingressDir ? `${ingressDir}/pki/public-app/leaf.key` : null,
    };
  }
  return state;
}
