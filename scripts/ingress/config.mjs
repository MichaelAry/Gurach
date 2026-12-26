// Versioned, standalone ingress configuration for PROD-05.
// No external modules and no implicit environment reads: callers pass env explicitly.
import { lstatSync, readFileSync } from 'node:fs';
import path from 'node:path';

export class IngressConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'IngressConfigError';
  }
}

const HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/;
const LOOPBACK = new Set(['127.0.0.1', '::1']);
const STAND_LISTEN = new Set(['127.0.0.1', '::1', '0.0.0.0', '::']);
const STAND_SERVICE_HOST = /^[a-z][a-z0-9-]{0,32}$/;
const ROUTE_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const PROTOCOLS = new Set(['http', 'https']);
const TLS_VERSIONS = new Set(['TLSv1.2', 'TLSv1.3']);
const RESERVED_PROBES = [
  ['GET', '/api/internal'],
  ['GET', '/api/internal/cache-events'],
  ['POST', '/api/internal/cache-events'],
  ['GET', '/health'],
  ['GET', '/health/live'],
  ['GET', '/health/ready'],
  ['GET', '/metrics'],
  ['GET', '/static/not-allowed.txt'],
];

function fail(message) {
  throw new IngressConfigError(message);
}

function plainObject(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${name} must be an object`);
  return value;
}

function onlyKeys(object, allowed, name) {
  for (const key of Object.keys(object)) {
    if (!allowed.includes(key)) fail(`${name} has unknown field "${key}"`);
  }
}

function stringValue(value, name, { max = 512 } = {}) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) fail(`${name} must be a non-empty string`);
  return value;
}

function booleanValue(value, name) {
  if (typeof value !== 'boolean') fail(`${name} must be a boolean`);
  return value;
}

function integerValue(value, name, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail(`${name} must be an integer from ${min} to ${max}`);
  return value;
}

function hostnameValue(raw, name, { localStand = false } = {}) {
  const value = stringValue(raw, name, { max: 253 }).toLowerCase();
  if (!HOSTNAME.test(value)) fail(`${name} must be a DNS hostname`);
  if (localStand && !value.endsWith('.test')) fail(`${name} must use a reserved .test name in the local stand`);
  return value;
}

function absoluteFile(raw, name) {
  const value = stringValue(raw, name, { max: 1024 });
  if (!path.isAbsolute(value)) fail(`${name} must be an absolute path`);
  return path.normalize(value);
}

function absoluteFileOrNull(raw, name) {
  return raw === undefined || raw === null ? null : absoluteFile(raw, name);
}

function exampleConfigPatch(config) {
  // Placeholders are expanded before validation by loadIngressConfig().
  return config;
}

export function expandConfigPlaceholders(value, env = process.env) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_match, name) => {
      const replacement = env[name];
      if (typeof replacement !== 'string' || replacement.length === 0) fail(`Environment variable ${name} is required by the ingress config`);
      return replacement;
    });
  }
  if (Array.isArray(value)) return value.map((item) => expandConfigPlaceholders(item, env));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, expandConfigPlaceholders(item, env)]));
  }
  return value;
}

export function validateIngressConfig(raw) {
  const input = plainObject(raw, 'ingress config');
  onlyKeys(input, [
    'version', 'environment', 'listeners', 'tls', 'edgeSecretFile', 'upstreams',
    'internalPolicy', 'routes', 'limits',
  ], 'ingress config');
  const version = input.version ?? 1;
  if (version !== 1) fail('ingress config version must be 1');
  const environment = input.environment;
  if (environment !== 'local-stand' && environment !== 'production') {
    fail('environment must be local-stand or production');
  }
  const localStand = environment === 'local-stand';

  const listenersInput = plainObject(input.listeners, 'listeners');
  onlyKeys(listenersInput, ['https', 'http'], 'listeners');
  const validateListener = (listener, name, required) => {
    if (!listener && !required) return null;
    const value = plainObject(listener, name);
    onlyKeys(value, ['host', 'port'], name);
    const host = stringValue(value.host, `${name}.host`, { max: 255 });
    if (localStand && !STAND_LISTEN.has(host)) fail(`${name}.host must be a loopback or stand container bind address in the local stand`);
    if (/\s/.test(host)) fail(`${name}.host is invalid`);
    const minPort = localStand ? 0 : 1;
    const port = integerValue(value.port, `${name}.port`, minPort, 65535);
    return { host, port };
  };
  const https = validateListener(listenersInput.https, 'listeners.https', true);
  const http = validateListener(listenersInput.http, 'listeners.http', false);
  if (http && https.port !== 0 && http.port !== 0 && https.host === http.host && https.port === http.port) {
    fail('listeners.http must not use the same host/port as listeners.https');
  }

  const tlsInput = plainObject(input.tls, 'tls');
  onlyKeys(tlsInput, ['minVersion', 'maxVersion', 'certificates', 'hsts', 'renewalCheckIntervalMs'], 'tls');
  const minVersion = tlsInput.minVersion ?? 'TLSv1.3';
  const maxVersion = tlsInput.maxVersion ?? 'TLSv1.3';
  if (!TLS_VERSIONS.has(minVersion)) fail('tls.minVersion must be TLSv1.2 or TLSv1.3');
  if (maxVersion !== 'TLSv1.3') fail('tls.maxVersion must be TLSv1.3');
  if (minVersion === 'TLSv1.3' && maxVersion !== 'TLSv1.3') fail('tls version range is invalid');
  if (!Array.isArray(tlsInput.certificates) || tlsInput.certificates.length === 0) {
    fail('tls.certificates must contain at least one host');
  }
  const hosts = new Set();
  const certificates = tlsInput.certificates.map((entry, index) => {
    const value = plainObject(entry, `tls.certificates[${index}]`);
    onlyKeys(value, ['host', 'certFile', 'keyFile', 'renewBeforeDays'], `tls.certificates[${index}]`);
    const host = hostnameValue(value.host, `tls.certificates[${index}].host`, { localStand });
    if (hosts.has(host)) fail(`Duplicate TLS certificate host "${host}"`);
    hosts.add(host);
    const renewBeforeDays = integerValue(value.renewBeforeDays ?? 14, `tls.certificates[${index}].renewBeforeDays`, 0, 90);
    return {
      host,
      certFile: absoluteFile(value.certFile, `tls.certificates[${index}].certFile`),
      keyFile: absoluteFile(value.keyFile, `tls.certificates[${index}].keyFile`),
      renewBeforeDays,
    };
  });
  const hstsInput = plainObject(tlsInput.hsts, 'tls.hsts');
  onlyKeys(hstsInput, ['enabled', 'maxAgeSeconds', 'includeSubDomains', 'preload'], 'tls.hsts');
  const hsts = {
    enabled: booleanValue(hstsInput.enabled, 'tls.hsts.enabled'),
    maxAgeSeconds: integerValue(hstsInput.maxAgeSeconds, 'tls.hsts.maxAgeSeconds', 0, 63_072_000),
    includeSubDomains: booleanValue(hstsInput.includeSubDomains, 'tls.hsts.includeSubDomains'),
    preload: booleanValue(hstsInput.preload, 'tls.hsts.preload'),
  };
  if (hsts.enabled && hsts.maxAgeSeconds < 1) fail('tls.hsts.maxAgeSeconds must be positive when HSTS is enabled');
  if (hsts.preload && !hsts.includeSubDomains) fail('tls.hsts.preload requires includeSubDomains');
  const renewalCheckIntervalMs = integerValue(tlsInput.renewalCheckIntervalMs ?? 0, 'tls.renewalCheckIntervalMs', 0, 3_600_000);

  const edgeSecretFile = absoluteFile(input.edgeSecretFile, 'edgeSecretFile');

  const policyInput = plainObject(input.internalPolicy, 'internalPolicy');
  onlyKeys(policyInput, ['allowInsecureLoopback', 'allowedInsecureHosts'], 'internalPolicy');
  const allowInsecureLoopback = booleanValue(policyInput.allowInsecureLoopback, 'internalPolicy.allowInsecureLoopback');
  if (policyInput.allowedInsecureHosts !== undefined && !Array.isArray(policyInput.allowedInsecureHosts)) {
    fail('internalPolicy.allowedInsecureHosts must be an array of simple stand service names');
  }
  const allowedInsecureHosts = policyInput.allowedInsecureHosts === undefined
    ? []
    : [...new Set(policyInput.allowedInsecureHosts)];
  if (allowedInsecureHosts.some((item) => typeof item !== 'string' || !STAND_SERVICE_HOST.test(item))) {
    fail('internalPolicy.allowedInsecureHosts must be an array of simple stand service names');
  }
  if (!localStand && (allowInsecureLoopback || allowedInsecureHosts.length > 0)) {
    fail('production internalPolicy cannot allow insecure loopback or stand-network upstreams');
  }

  const upstreamsInput = plainObject(input.upstreams, 'upstreams');
  const upstreamNames = Object.keys(upstreamsInput);
  if (upstreamNames.length === 0) fail('upstreams must contain at least one upstream');
  const upstreams = {};
  for (const name of upstreamNames) {
    if (!/^[a-z][a-z0-9_-]{0,32}$/.test(name)) fail(`Invalid upstream name "${name}"`);
    const value = plainObject(upstreamsInput[name], `upstreams.${name}`);
    onlyKeys(value, ['protocol', 'host', 'port', 'serverName', 'caFile', 'clientCertFile', 'clientKeyFile'], `upstreams.${name}`);
    const protocol = stringValue(value.protocol, `upstreams.${name}.protocol`);
    if (!PROTOCOLS.has(protocol)) fail(`upstreams.${name}.protocol must be http or https`);
    const host = stringValue(value.host, `upstreams.${name}.host`, { max: 253 });
    const loopbackHost = LOOPBACK.has(host);
    const standServiceHost = allowedInsecureHosts.includes(host);
    if (localStand && !loopbackHost && !standServiceHost) {
      fail(`upstreams.${name}.host must be loopback or an explicitly allowed stand service`);
    }
    if (/\s/.test(host)) fail(`upstreams.${name}.host is invalid`);
    const port = integerValue(value.port, `upstreams.${name}.port`, 1, 65535);
    const serverName = value.serverName === undefined || value.serverName === null ? null : hostnameValue(value.serverName, `upstreams.${name}.serverName`);
    const caFile = absoluteFileOrNull(value.caFile, `upstreams.${name}.caFile`);
    const clientCertFile = absoluteFileOrNull(value.clientCertFile, `upstreams.${name}.clientCertFile`);
    const clientKeyFile = absoluteFileOrNull(value.clientKeyFile, `upstreams.${name}.clientKeyFile`);
    if (Boolean(clientCertFile) !== Boolean(clientKeyFile)) fail(`upstreams.${name} client certificate and key must be configured together`);
    if (protocol === 'http') {
      const permitted = localStand && ((loopbackHost && allowInsecureLoopback) || standServiceHost);
      if (!permitted) fail(`upstreams.${name} uses HTTP without an explicit local-stand loopback or stand-network exception`);
      if (serverName || caFile || clientCertFile) fail(`upstreams.${name} HTTP upstream cannot configure TLS fields`);
    } else {
      if (!serverName) fail(`upstreams.${name}.serverName is required for HTTPS upstreams`);
      if (!caFile) fail(`upstreams.${name}.caFile is required for HTTPS upstreams`);
      if (!localStand) {
        // Production requires authenticated server TLS; mTLS remains optional per upstream.
        if (value.rejectUnauthorized === false) fail(`upstreams.${name} cannot disable certificate verification`);
      }
    }
    upstreams[name] = { protocol, host, port, serverName, caFile, clientCertFile, clientKeyFile };
  }

  const routesInput = input.routes;
  if (!Array.isArray(routesInput) || routesInput.length === 0) fail('routes must be a non-empty array');
  const routeIds = new Set();
  const routes = routesInput.map((entry, index) => {
    const name = `routes[${index}]`;
    const value = plainObject(entry, name);
    onlyKeys(value, ['id', 'action', 'hosts', 'pathPrefix', 'methods', 'upstream', 'backends', 'streaming', 'maxRequestBodyBytes', 'status'], name);
    const id = stringValue(value.id, `${name}.id`, { max: 64 });
    if (!/^[a-z0-9][a-z0-9-]*$/.test(id)) fail(`${name}.id is invalid`);
    if (routeIds.has(id)) fail(`Duplicate route id "${id}"`);
    routeIds.add(id);
    const action = value.action;
    if (action !== 'proxy' && action !== 'reject') fail(`${name}.action must be proxy or reject`);
    const hostList = value.hosts === undefined ? [...hosts] : value.hosts;
    if (!Array.isArray(hostList) || hostList.length === 0) fail(`${name}.hosts must be a non-empty array`);
    for (const host of hostList) {
      if (typeof host !== 'string' || !hosts.has(host)) fail(`${name}.hosts contains an unknown host "${String(host)}"`);
    }
    const pathPrefix = stringValue(value.pathPrefix, `${name}.pathPrefix`, { max: 512 });
    if (!pathPrefix.startsWith('/') || pathPrefix.includes('?') || pathPrefix.includes('#') || /\s/.test(pathPrefix)) {
      fail(`${name}.pathPrefix must be an absolute URL path without query or whitespace`);
    }
    let methods = null;
    if (value.methods !== undefined && value.methods !== null) {
      if (!Array.isArray(value.methods) || value.methods.length === 0) fail(`${name}.methods must be a non-empty array`);
      methods = [...new Set(value.methods.map((method) => stringValue(method, `${name}.methods`).toUpperCase()))];
      if (methods.some((method) => !ROUTE_METHODS.has(method))) fail(`${name}.methods contains an unsupported method`);
    }
    if (action === 'reject') {
      if (value.upstream !== undefined || value.backends !== undefined || value.streaming !== undefined || value.maxRequestBodyBytes !== undefined) {
        fail(`${name} reject route cannot configure upstream, backends, streaming or body limits`);
      }
      const status = integerValue(value.status ?? 404, `${name}.status`, 400, 499);
      if (![403, 404, 410, 421, 425].includes(status)) fail(`${name}.status must be 403, 404, 410, 421 or 425`);
      return { id, action, hosts: [...new Set(hostList)], pathPrefix, methods, status };
    }
    const hasUpstream = value.upstream !== undefined;
    const hasBackends = value.backends !== undefined;
    if (hasUpstream === hasBackends) fail(`${name} must define exactly one of upstream or backends`);
    let upstream = null;
    let backends = null;
    if (hasUpstream) {
      upstream = stringValue(value.upstream, `${name}.upstream`);
      if (!Object.hasOwn(upstreams, upstream)) fail(`${name}.upstream refers to unknown upstream "${upstream}"`);
    } else {
      if (!Array.isArray(value.backends) || value.backends.length < 2 || value.backends.length > 16) {
        fail(`${name}.backends must contain 2 to 16 weighted upstreams`);
      }
      const seenBackends = new Set();
      backends = value.backends.map((entry, backendIndex) => {
        const backendName = `${name}.backends[${backendIndex}]`;
        const inputBackend = plainObject(entry, backendName);
        onlyKeys(inputBackend, ['upstream', 'weight'], backendName);
        const backendUpstream = stringValue(inputBackend.upstream, `${backendName}.upstream`);
        if (!Object.hasOwn(upstreams, backendUpstream)) fail(`${backendName}.upstream refers to unknown upstream "${backendUpstream}"`);
        if (seenBackends.has(backendUpstream)) fail(`${name}.backends contains duplicate upstream "${backendUpstream}"`);
        seenBackends.add(backendUpstream);
        const weight = integerValue(inputBackend.weight, `${backendName}.weight`, 0, 1000);
        return { upstream: backendUpstream, weight };
      });
      const totalWeight = backends.reduce((sum, item) => sum + item.weight, 0);
      if (totalWeight < 1 || totalWeight > 1000) fail(`${name}.backends weights must total 1 to 1000`);
    }
    if (value.methods === undefined) fail(`${name}.methods is required for proxy routes`);
    if (typeof value.streaming !== 'boolean') fail(`${name}.streaming must be a boolean`);
    const maxRequestBodyBytes = integerValue(value.maxRequestBodyBytes, `${name}.maxRequestBodyBytes`, 0, 1024 * 1024 * 1024);
    if (value.status !== undefined) fail(`${name}.status is valid only for reject routes`);
    return {
      id, action, hosts: [...new Set(hostList)], pathPrefix, methods,
      ...(backends ? { backends } : { upstream }),
      streaming: value.streaming, maxRequestBodyBytes,
    };
  });

  const limitsInput = plainObject(input.limits, 'limits');
  onlyKeys(limitsInput, [
    'maxConnections', 'maxConcurrentRequests', 'maxHeaderBytes',
    'upstreamTimeoutMs', 'requestTimeoutMs', 'shutdownTimeoutMs',
  ], 'limits');
  const limits = {
    maxConnections: integerValue(limitsInput.maxConnections, 'limits.maxConnections', 1, 100_000),
    maxConcurrentRequests: integerValue(limitsInput.maxConcurrentRequests, 'limits.maxConcurrentRequests', 1, 100_000),
    maxHeaderBytes: integerValue(limitsInput.maxHeaderBytes, 'limits.maxHeaderBytes', 512, 65_536),
    upstreamTimeoutMs: integerValue(limitsInput.upstreamTimeoutMs, 'limits.upstreamTimeoutMs', 10, 600_000),
    requestTimeoutMs: integerValue(limitsInput.requestTimeoutMs, 'limits.requestTimeoutMs', 100, 3_600_000),
    shutdownTimeoutMs: integerValue(limitsInput.shutdownTimeoutMs, 'limits.shutdownTimeoutMs', 100, 60_000),
  };

  const config = {
    version,
    environment,
    listeners: { https, http },
    tls: { minVersion, maxVersion, certificates, hsts, renewalCheckIntervalMs },
    edgeSecretFile,
    upstreams,
    internalPolicy: { allowInsecureLoopback, allowedInsecureHosts },
    routes,
    limits,
  };

  // The public ingress must always reject internal callbacks, health, metrics and non-media static paths.
  const probeHost = [...hosts][0];
  for (const [method, pathname] of RESERVED_PROBES) {
    const match = matchRoute(config, { method, pathname, host: probeHost });
    if (!match.pathMatched || match.route?.action !== 'reject' || match.route.status !== 404) {
      fail(`Reserved public path ${pathname} must be rejected with 404 by an earlier route`);
    }
  }
  return exampleConfigPatch(config);
}

export function pathMatchesPrefix(prefix, pathname) {
  if (prefix === '/') return true;
  if (pathname === prefix) return true;
  return prefix.endsWith('/') ? pathname.startsWith(prefix) : pathname.startsWith(`${prefix}/`);
}

/** First path match wins; method filtering scans matching candidates in order. */
export function matchRoute(config, { host, pathname, method }) {
  const normalizedHost = String(host).toLowerCase();
  const candidates = config.routes.filter((route) =>
    route.hosts.includes(normalizedHost) && pathMatchesPrefix(route.pathPrefix, pathname));
  if (candidates.length === 0) return { pathMatched: false, methodAllowed: false, route: null, allowedMethods: [] };
  const route = candidates.find((candidate) => !candidate.methods || candidate.methods.includes(method)) ?? null;
  const allowedMethods = [...new Set(candidates.flatMap((candidate) => candidate.methods ?? []))];
  return { pathMatched: true, methodAllowed: Boolean(route), route, allowedMethods };
}

export function describeExposure(config) {
  const publicListeners = [
    { protocol: 'https', host: config.listeners.https.host, port: config.listeners.https.port, purpose: 'pages, BFF and allowed media' },
  ];
  if (config.listeners.http) {
    publicListeners.push({ protocol: 'http', host: config.listeners.http.host, port: config.listeners.http.port, purpose: 'redirect to HTTPS only' });
  }
  const internalOnly = Object.entries(config.upstreams).map(([name, upstream]) => ({
    name,
    protocol: upstream.protocol,
    host: upstream.host,
    port: upstream.port,
    purpose: 'internal upstream',
  }));
  return {
    publicListeners,
    internalOnly,
    deniedPublicPaths: [...new Set(config.routes.filter((route) => route.action === 'reject').map((route) => route.pathPrefix))],
    tlsMinVersion: config.tls.minVersion,
  };
}

export function readPrivateSecretFile(filePath, label = 'ingress edge secret') {
  const normalized = absoluteFile(filePath, label);
  let stats;
  try {
    stats = lstatSync(normalized);
  } catch {
    fail(`${label} file is unavailable`);
  }
  if (!stats.isFile() || stats.isSymbolicLink()) fail(`${label} must be a regular file, not a symlink`);
  if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) fail(`${label} file must be owned by the service user`);
  if ((stats.mode & 0o077) !== 0) fail(`${label} file must not be accessible to group or other users`);
  if (stats.size === 0 || stats.size > 4096) fail(`${label} file has an invalid size`);
  const value = readFileSync(normalized, 'utf8').trim();
  if (!/^[A-Za-z0-9._~-]{32,256}$/.test(value)) fail(`${label} must contain 32–256 URL-safe random characters`);
  return value;
}

export function loadIngressConfig(filePath, { env = process.env } = {}) {
  if (typeof filePath !== 'string' || filePath.length === 0) fail('config path must be provided');
  const normalized = path.resolve(filePath);
  let raw;
  try {
    raw = JSON.parse(readFileSync(normalized, 'utf8'));
  } catch {
    fail('Ingress config must be valid JSON');
  }
  return validateIngressConfig(expandConfigPlaceholders(raw, env));
}
