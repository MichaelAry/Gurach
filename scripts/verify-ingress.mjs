#!/usr/bin/env node
// Isolated local verification for the PROD-05 ingress proxy. It only binds
// loopback ports, uses temporary synthetic certificates/secrets under 0700/0600,
// never edits DNS/hosts/firewall/trust stores and never calls external services.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { fileURLToPath } from 'node:url';
import { createIngressProxy } from './ingress/proxy.mjs';
import {
  describeExposure,
  loadIngressConfig,
  readPrivateSecretFile,
  validateIngressConfig,
} from './ingress/config.mjs';
import { CertificateManager } from './ingress/certificates.mjs';
import { generateStandPki, issueCertificate } from './ingress/stand-pki.mjs';
import {
  adaptStandEnvForIngress,
  checkStandCompatibility,
  prepareStandIngressConfig,
  readStandEnvFile,
} from './ingress/stand-adapter.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const json = process.argv.includes('--json');
const results = [];
const cleanupTasks = [];
const host = 'app.gurach.test';
const upstreamHost = 'next.internal.test';
const secretValue = 'synthetic-ingress-edge-secret-0123456789abcdef';

function test(name, fn) {
  return (async () => {
    try {
      const detail = await fn();
      results.push({ name, status: 'pass', detail: detail ?? '' });
    } catch (error) {
      results.push({ name, status: 'fail', detail: error?.message ?? String(error) });
    }
  })();
}

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const address = server.address();
      resolve(address.port);
    });
  });
}

async function freePort() {
  const server = http.createServer();
  const port = await listen(server);
  await closeServer(server);
  return port;
}

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('exit', (code) => resolve({ code, stdout, stderr }));
  });
}

async function closeServer(server) {
  if (!server) return;
  await new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function requestRaw({ port, servername = host, ca, path: requestPath = '/', method = 'GET', headers = {}, body = null, timeoutMs = 5000, agent = false, minVersion, maxVersion }) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1',
      port,
      servername,
      ca,
      rejectUnauthorized: true,
      path: requestPath,
      method,
      headers: { host: `${host}:${port}`, ...headers },
      agent,
      minVersion,
      maxVersion,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve({
          status: response.statusCode,
          headers: response.headers,
          body: buffer,
          text: buffer.toString('utf8'),
          socket: response.socket,
        });
      });
    });
    request.setTimeout(timeoutMs, () => request.destroy(new Error('client timeout')));
    request.on('error', (error) => reject(new Error(`${method} ${requestPath}: ${error.message}`)));
    if (body !== null) request.end(body);
    else request.end();
  });
}

function requestHttp({ port, path: requestPath = '/', method = 'GET', headers = {} }) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      host: '127.0.0.1',
      port,
      path: requestPath,
      method,
      headers: { host: `${host}:${port}`, ...headers },
      agent: false,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, text: Buffer.concat(chunks).toString('utf8') }));
    });
    request.on('error', reject);
    request.end();
  });
}

function tlsConnect({ port, servername = host, ca, minVersion, maxVersion, timeoutMs = 4000 }) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({
      host: '127.0.0.1',
      port,
      servername,
      ca,
      rejectUnauthorized: true,
      minVersion,
      maxVersion,
    });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('TLS connect timeout'));
    }, timeoutMs);
    socket.once('secureConnect', () => {
      clearTimeout(timer);
      const peer = socket.getPeerCertificate();
      socket.end();
      resolve({ protocol: socket.getProtocol(), serialNumber: peer.serialNumber, subject: peer.subject });
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function rawTlsExchange(port, text, ca) {
  return new Promise((resolve, reject) => {
    const socket = tls.connect({ host: '127.0.0.1', port, servername: host, ca, rejectUnauthorized: true });
    let data = '';
    const timer = setTimeout(() => { socket.destroy(); resolve(data); }, 3000);
    socket.once('secureConnect', () => socket.write(text));
    socket.on('data', (chunk) => { data += chunk.toString('utf8'); });
    socket.on('end', () => { clearTimeout(timer); resolve(data); });
    socket.on('close', () => { clearTimeout(timer); resolve(data); });
    socket.on('error', (error) => { clearTimeout(timer); reject(error); });
  });
}

const tempParent = process.env.GURACH_VERIFY_INGRESS_TMP || os.tmpdir();
const tempRoot = await mkdtemp(path.join(tempParent, 'gurach-ingress-'));
await chmod(tempRoot, 0o700);
cleanupTasks.push(async () => {
  if (!keep) await rm(tempRoot, { recursive: true, force: true });
});

let pki;
let secretFile;
let publicCaFile;
let upstreamCaFile;
let publicCa;
let upstreamCa;

const pkiRoot = path.join(tempRoot, 'pki');
await mkdir(pkiRoot, { recursive: true, mode: 0o700 });
pki = generateStandPki(pkiRoot, { publicHost: host, upstreamHost });
publicCaFile = pki.publicCa.certFile;
upstreamCaFile = pki.upstreamCa.certFile;
publicCa = await readFile(publicCaFile);
upstreamCa = await readFile(upstreamCaFile);
secretFile = path.join(tempRoot, 'edge.secret');
await mkdir(path.dirname(secretFile), { recursive: true, mode: 0o700 });
await writeFile(secretFile, `${secretValue}\n`, { mode: 0o600 });
await chmod(secretFile, 0o600);

// Synthetic Next-like process.
const nextState = {
  requests: [],
  internalHits: 0,
  uploads: [],
  slowStarted: 0,
  slowActive: 0,
  slowAborted: 0,
  hangStarted: 0,
  hangAborted: 0,
  delayedStarted: 0,
  delayedAborted: 0,
  delayedCompleted: 0,
  uploadAborted: 0,
};
const nextServer = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const pathname = url.pathname;
  if (pathname.startsWith('/api/internal')) {
    nextState.internalHits += 1;
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('internal-callback');
    return;
  }
  if (pathname === '/api/hang') {
    nextState.hangStarted += 1;
    request.on('close', () => { nextState.hangAborted += 1; });
    return;
  }
  if (pathname === '/api/delayed') {
    nextState.delayedStarted += 1;
    let completed = false;
    const timer = setTimeout(() => {
      if (completed || response.destroyed) return;
      completed = true;
      nextState.delayedCompleted += 1;
      response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
      response.end('{"delayed":true}');
    }, 120);
    response.once('close', () => {
      if (!completed && !response.writableEnded) nextState.delayedAborted += 1;
      completed = true;
      clearTimeout(timer);
    });
    return;
  }
  if (pathname === '/api/slow') {
    nextState.slowStarted += 1;
    nextState.slowActive += 1;
    let completed = false;
    const finish = () => {
      if (completed) return;
      completed = true;
      nextState.slowActive -= 1;
    };
    response.once('close', () => {
      if (!response.writableEnded) nextState.slowAborted += 1;
      finish();
    });
    response.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'private, no-store' });
    response.write('one');
    setTimeout(() => {
      if (response.destroyed) return;
      response.write('two');
      setTimeout(() => {
        if (response.destroyed) return;
        response.end('three');
        finish();
      }, 40);
    }, 40);
    return;
  }
  const chunks = [];
  let requestEnded = false;
  request.on('close', () => {
    if (!requestEnded && pathname === '/api/tracks' && request.method === 'POST') nextState.uploadAborted += 1;
  });
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    requestEnded = true;
    const body = Buffer.concat(chunks);
    nextState.requests.push({ method: request.method, url: request.url, headers: request.headers, bytes: body.length });
    if (pathname === '/api/tracks' && request.method === 'POST') nextState.uploads.push(body.length);
    if (pathname === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      response.end('<h1>next fixture</h1>');
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'private, no-store' });
    response.end(JSON.stringify({
      method: request.method,
      url: request.url,
      headers: request.headers,
      bytes: body.length,
    }));
  });
});
const nextPort = await listen(nextServer);
cleanupTasks.push(() => closeServer(nextServer));

// Synthetic Nest-like process.
const audioBody = Buffer.alloc(256 * 1024);
for (let index = 0; index < audioBody.length; index += 1) audioBody[index] = index % 251;
const nestState = { mediaHits: 0, staticOtherHits: 0, healthHits: 0, metricsHits: 0 };
const nestServer = http.createServer((request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  const pathname = url.pathname;
  if (pathname === '/static/audio/track.mp3') {
    nestState.mediaHits += 1;
    const headers = {
      'content-type': 'audio/mpeg',
      'accept-ranges': 'bytes',
      'cache-control': 'private, no-store',
    };
    const range = /^bytes=(\d+)-(\d+)$/.exec(String(request.headers.range ?? ''));
    let body = audioBody;
    let status = 200;
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(Number(range[2]), audioBody.length - 1);
      body = audioBody.subarray(start, end + 1);
      status = 206;
      headers['content-range'] = `bytes ${start}-${end}/${audioBody.length}`;
    }
    headers['content-length'] = String(body.length);
    response.writeHead(status, headers);
    response.end(request.method === 'HEAD' ? undefined : body);
    return;
  }
  if (pathname === '/static/picture/cover.png') {
    nestState.mediaHits += 1;
    const body = Buffer.from('synthetic-cover-bytes');
    response.writeHead(200, { 'content-type': 'image/png', 'content-length': String(body.length), 'cache-control': 'private, no-store' });
    response.end(request.method === 'HEAD' ? undefined : body);
    return;
  }
  if (pathname === '/static/not-allowed.txt') {
    nestState.staticOtherHits += 1;
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('must-not-be-reached');
    return;
  }
  if (pathname.startsWith('/health')) {
    nestState.healthHits += 1;
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"status":"ok"}');
    return;
  }
  if (pathname.startsWith('/metrics')) {
    nestState.metricsHits += 1;
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('internal-metrics');
    return;
  }
  response.writeHead(404, { 'content-type': 'text/plain' });
  response.end('nest-not-found');
});
const nestPort = await listen(nestServer);
cleanupTasks.push(() => closeServer(nestServer));

// Synthetic TLS internal upstream requiring a client certificate (mTLS).
const tlsUpstreamState = { requests: 0, clientErrors: 0 };
const tlsUpstreamServer = https.createServer({
  key: await readFile(pki.upstreamServer.keyFile),
  cert: await readFile(pki.upstreamServer.certFile),
  ca: await readFile(pki.upstreamCa.certFile),
  requestCert: true,
  rejectUnauthorized: true,
  minVersion: 'TLSv1.3',
}, (request, response) => {
  tlsUpstreamState.requests += 1;
  const peer = request.socket.getPeerCertificate();
  response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify({ authorized: request.socket.authorized, client: peer.subject?.CN ?? null, url: request.url }));
});
tlsUpstreamServer.on('tlsClientError', () => { tlsUpstreamState.clientErrors += 1; });
const tlsUpstreamPort = await listen(tlsUpstreamServer);
cleanupTasks.push(() => closeServer(tlsUpstreamServer));

function baseConfig() {
  return {
    version: 1,
    environment: 'local-stand',
    listeners: {
      https: { host: '127.0.0.1', port: 0 },
      http: { host: '127.0.0.1', port: 0 },
    },
    tls: {
      minVersion: 'TLSv1.3',
      maxVersion: 'TLSv1.3',
      certificates: [{ host, certFile: pki.app.certFile, keyFile: pki.app.keyFile, renewBeforeDays: 14 }],
      hsts: { enabled: true, maxAgeSeconds: 31536000, includeSubDomains: false, preload: false },
      renewalCheckIntervalMs: 0,
    },
    edgeSecretFile: secretFile,
    upstreams: {
      next: { protocol: 'http', host: '127.0.0.1', port: nextPort },
      nest: { protocol: 'http', host: '127.0.0.1', port: nestPort },
    },
    internalPolicy: { allowInsecureLoopback: true },
    routes: [
      { id: 'media-audio', action: 'proxy', pathPrefix: '/static/audio/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
      { id: 'media-picture', action: 'proxy', pathPrefix: '/static/picture/', methods: ['GET', 'HEAD'], upstream: 'nest', streaming: true, maxRequestBodyBytes: 0 },
      { id: 'deny-internal', action: 'reject', pathPrefix: '/api/internal', status: 404 },
      { id: 'deny-health', action: 'reject', pathPrefix: '/health', status: 404 },
      { id: 'deny-metrics', action: 'reject', pathPrefix: '/metrics', status: 404 },
      { id: 'deny-other-static', action: 'reject', pathPrefix: '/static/', status: 404 },
      { id: 'bff-upload', action: 'proxy', pathPrefix: '/api/tracks', methods: ['POST'], upstream: 'next', streaming: true, maxRequestBodyBytes: 1024 * 1024 },
      { id: 'bff', action: 'proxy', pathPrefix: '/api/', methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], upstream: 'next', streaming: true, maxRequestBodyBytes: 64 * 1024 },
      { id: 'web', action: 'proxy', pathPrefix: '/', methods: ['GET', 'HEAD'], upstream: 'next', streaming: true, maxRequestBodyBytes: 0 },
    ],
    limits: {
      maxConnections: 16,
      maxConcurrentRequests: 2,
      maxHeaderBytes: 8192,
      upstreamTimeoutMs: 200,
      requestTimeoutMs: 5000,
      shutdownTimeoutMs: 1000,
    },
  };
}

const logEvents = [];
const logger = {
  info(event, fields = {}) { logEvents.push({ level: 'info', event, fields }); },
  warn(event, fields = {}) { logEvents.push({ level: 'warn', event, fields }); },
  error(event, fields = {}) { logEvents.push({ level: 'error', event, fields }); },
};

let proxy;
let httpsPort;
let httpPort;

try {
  proxy = await createIngressProxy(baseConfig(), { logger });
  httpsPort = proxy.addresses.https.port;
  httpPort = proxy.addresses.http.port;
  cleanupTasks.push(() => proxy?.close());
} catch (error) {
  console.error(`Ingress stand setup failed: ${error?.message ?? error}`);
  for (const task of cleanupTasks.reverse()) await task().catch(() => undefined);
  process.exit(1);
}

await test('config-validation-and-exposure', async () => {
  const template = loadIngressConfig(path.join(root, 'deploy/ingress/stand.config.json'), { env: { GURACH_INGRESS_STATE: tempRoot } });
  const exposure = describeExposure(template);
  assert.deepEqual(exposure.publicListeners.map((item) => item.protocol), ['https', 'http']);
  assert.ok(exposure.publicListeners.every((item) => item.host === '127.0.0.1'));
  assert.ok(exposure.internalOnly.every((item) => item.host === '127.0.0.1' && item.purpose === 'internal upstream'));
  assert.ok(exposure.deniedPublicPaths.includes('/api/internal'));

  const production = baseConfig();
  production.environment = 'production';
  production.listeners.https = { host: '0.0.0.0', port: 443 };
  production.listeners.http = { host: '0.0.0.0', port: 80 };
  production.internalPolicy.allowInsecureLoopback = false;
  production.tls.certificates[0].host = 'app.example.com';
  production.upstreams = {
    next: { protocol: 'https', host: 'next.internal', port: 443, serverName: 'next.internal', caFile: path.join(tempRoot, 'next-ca.crt') },
    nest: { protocol: 'https', host: 'nest.internal', port: 443, serverName: 'nest.internal', caFile: path.join(tempRoot, 'nest-ca.crt') },
  };
  for (const route of production.routes) {
    route.hosts = ['app.example.com'];
  }
  const productionOk = validateIngressConfig(production);
  assert.equal(productionOk.environment, 'production');
  assert.equal(productionOk.internalPolicy.allowInsecureLoopback, false);

  const noReject = baseConfig();
  noReject.routes = noReject.routes.filter((route) => route.id !== 'deny-internal');
  assert.throws(() => validateIngressConfig(noReject), /Reserved public path/);

  const httpInProduction = structuredClone(production);
  httpInProduction.upstreams.next = { protocol: 'http', host: '127.0.0.1', port: nextPort };
  assert.throws(() => validateIngressConfig(httpInProduction), /HTTP/);

  const insecureLoopbackProduction = structuredClone(production);
  insecureLoopbackProduction.internalPolicy.allowInsecureLoopback = true;
  assert.throws(() => validateIngressConfig(insecureLoopbackProduction), /production internalPolicy/);

  const insecureHostsProduction = structuredClone(production);
  insecureHostsProduction.internalPolicy.allowedInsecureHosts = ['client', 'api'];
  assert.throws(() => validateIngressConfig(insecureHostsProduction), /production internalPolicy/);

  const standNetwork = baseConfig();
  standNetwork.upstreams = {
    next: { protocol: 'http', host: 'client', port: 3000 },
    nest: { protocol: 'http', host: 'api', port: 5000 },
  };
  standNetwork.internalPolicy = { allowInsecureLoopback: false, allowedInsecureHosts: ['client', 'api'] };
  assert.equal(validateIngressConfig(standNetwork).internalPolicy.allowedInsecureHosts.length, 2);

  const nonLoopbackStand = baseConfig();
  nonLoopbackStand.upstreams.next.host = '10.0.0.5';
  assert.throws(() => validateIngressConfig(nonLoopbackStand), /loopback/);

  const weighted = baseConfig();
  weighted.routes[weighted.routes.length - 1].backends = [
    { upstream: 'next', weight: 75 }, { upstream: 'nest', weight: 25 },
  ];
  delete weighted.routes[weighted.routes.length - 1].upstream;
  assert.equal(validateIngressConfig(weighted).routes.at(-1).backends.length, 2);
  for (const mutate of [
    (value) => { value.routes.at(-1).backends = [{ upstream: 'next', weight: 1 }]; },
    (value) => { value.routes.at(-1).backends = [
      { upstream: 'next', weight: 1 }, { upstream: 'next', weight: 1 },
    ]; },
    (value) => { value.routes.at(-1).backends = [
      { upstream: 'next', weight: 0 }, { upstream: 'nest', weight: 0 },
    ]; },
    (value) => { value.routes.at(-1).backends = [
      { upstream: 'next', weight: 600 }, { upstream: 'nest', weight: 401 },
    ]; },
    (value) => { value.routes.at(-1).backends = [
      { upstream: 'next', weight: 50 }, { upstream: 'nest', weight: 50 },
    ]; value.routes.at(-1).upstream = 'next'; },
  ]) {
    const invalid = structuredClone(weighted);
    mutate(invalid);
    assert.throws(() => validateIngressConfig(invalid), /backends|exactly one/);
  }

  const realNameInStand = baseConfig();
  realNameInStand.tls.certificates[0].host = 'app.example.com';
  for (const route of realNameInStand.routes) route.hosts = ['app.example.com'];
  assert.throws(() => validateIngressConfig(realNameInStand), /\.test/);

  const badTls = baseConfig();
  badTls.tls.minVersion = 'TLSv1.1';
  assert.throws(() => validateIngressConfig(badTls), /TLSv1\.2 or TLSv1\.3/);

  const badHsts = baseConfig();
  badHsts.tls.hsts.preload = true;
  assert.throws(() => validateIngressConfig(badHsts), /preload requires includeSubDomains/);

  const unknownRejectAuth = baseConfig();
  unknownRejectAuth.upstreams.tls = {
    protocol: 'https', host: '127.0.0.1', port: tlsUpstreamPort,
    serverName: upstreamHost, caFile: publicCaFile, rejectUnauthorized: false,
  };
  assert.throws(() => validateIngressConfig(unknownRejectAuth), /unknown field/);

  await chmod(secretFile, 0o644);
  assert.throws(() => readPrivateSecretFile(secretFile), /group or other/);
  await chmod(secretFile, 0o600);
  return 'template, exposure matrix, production fail-closed policy and reserved-path guards validated';
});

publicCaFile = pki.publicCa.certFile;
upstreamCaFile = pki.upstreamCa.certFile;
publicCa = publicCa;
upstreamCa = upstreamCa;

await test('tls-versions-certs-and-hsts', async () => {
  const modern = await requestRaw({ port: httpsPort, ca: publicCa, path: '/', headers: { host: `${host}:${httpsPort}` } });
  assert.equal(modern.status, 200);
  assert.match(modern.text, /next fixture/);
  assert.equal(modern.headers['strict-transport-security'], 'max-age=31536000');

  await assert.rejects(
    tlsConnect({ port: httpsPort, ca: publicCa, maxVersion: 'TLSv1.2' }),
    /protocol|version|handshake/i,
  );
  const tolerantConfig = baseConfig();
  tolerantConfig.tls.minVersion = 'TLSv1.2';
  const tolerant = await createIngressProxy(tolerantConfig, { logger });
  try {
    const tls12 = await tlsConnect({ port: tolerant.addresses.https.port, ca: publicCa, maxVersion: 'TLSv1.2' });
    assert.equal(tls12.protocol, 'TLSv1.2');
    const tls13 = await tlsConnect({ port: tolerant.addresses.https.port, ca: publicCa });
    assert.equal(tls13.protocol, 'TLSv1.3');
  } finally {
    await tolerant.close();
  }

  await assert.rejects(
    tlsConnect({ port: httpsPort, servername: 'unknown.gurach.test', ca: publicCa }),
    /unknown|TLS|handshake|ECONNRESET/i,
  );
  await assert.rejects(
    tlsConnect({ port: httpsPort, ca: upstreamCa }),
    /self.signed|unable to verify|unable to get local issuer|self signed/i,
  );
  const wrongHost = await requestRaw({ port: httpsPort, ca: publicCa, path: '/', headers: { host: `wrong.gurach.test:${httpsPort}` } });
  assert.equal(wrongHost.status, 421);
  assert.equal(wrongHost.headers['strict-transport-security'], 'max-age=31536000');
  const badPath = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo', method: 'GET', headers: { host: `${host}:${httpsPort}`, 'x-real-ip': '203.0.113.77' } });
  assert.equal(badPath.status, 200);
  assert.equal(badPath.headers['strict-transport-security'], 'max-age=31536000');
  return 'TLS 1.3 default, explicit TLS 1.2 compatibility, unknown CA/SNI/host rejection and HSTS verified';
});

await test('http-redirect-and-route-policy', async () => {
  const beforeNext = nextState.requests.length;
  const redirect = await requestHttp({ port: httpPort, path: '/tracks?count=2', method: 'GET' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.location, `https://${host}:${httpsPort}/tracks?count=2`);
  assert.equal(redirect.headers['strict-transport-security'], undefined);
  const redirectPost = await requestHttp({ port: httpPort, path: '/api/queue', method: 'POST', headers: { 'content-length': '0' } });
  assert.equal(redirectPost.status, 308);
  const badRedirectHost = await requestHttp({ port: httpPort, path: '/', method: 'GET', headers: { host: `evil.gurach.test:${httpPort}` } });
  assert.equal(badRedirectHost.status, 421);
  assert.equal(nextState.requests.length, beforeNext, 'HTTP redirect reached upstream');

  const echo = await requestRaw({
    port: httpsPort, ca: publicCa, path: '/api/echo?secret=query-not-logged', method: 'POST',
    headers: {
      host: `${host}:${httpsPort}`,
      'content-type': 'text/plain',
      'x-real-ip': '203.0.113.90',
      'x-forwarded-for': '203.0.113.91',
      'x-forwarded-proto': 'http',
      forwarded: 'for=203.0.113.92',
      'x-gurach-edge-secret': 'spoofed',
      'x-gurach-boundary': 'spoofed-boundary',
      'x-gurach-cache-secret': 'spoofed-cache',
      'x-gurach-request': '1',
      cookie: 'gurach_session=synthetic-cookie',
    },
    body: 'payload',
  });
  assert.equal(echo.status, 200);
  const echoed = JSON.parse(echo.text);
  assert.equal(echoed.method, 'POST');
  assert.equal(echoed.bytes, 7);
  assert.equal(echoed.headers['x-gurach-edge-secret'], secretValue);
  assert.equal(echoed.headers['x-real-ip'], '127.0.0.1');
  assert.equal(echoed.headers['x-forwarded-for'], '127.0.0.1');
  assert.equal(echoed.headers['x-forwarded-proto'], 'https');
  assert.equal(echoed.headers['x-gurach-boundary'], undefined);
  assert.equal(echoed.headers['x-gurach-cache-secret'], undefined);
  assert.equal(echoed.headers['x-gurach-request'], '1');
  assert.equal(echoed.headers.cookie, 'gurach_session=synthetic-cookie');
  assert.equal(echoed.headers.forwarded, undefined);
  assert.equal(echoed.headers.host, `${host}:${httpsPort}`);

  const denied = [
    ['POST', '/api/internal/cache-events', 404],
    ['GET', '/api/internal', 404],
    ['GET', '/health', 404],
    ['GET', '/health/live', 404],
    ['GET', '/health/ready', 404],
    ['GET', '/metrics', 404],
    ['GET', '/static/not-allowed.txt', 404],
    ['GET', '/static/foo.png', 404],
  ];
  for (const [method, requestPath, status] of denied) {
    const response = await requestRaw({ port: httpsPort, ca: publicCa, path: requestPath, method });
    assert.equal(response.status, status, `${method} ${requestPath}`);
  }
  assert.equal(nextState.internalHits, 0, 'internal cache callback was exposed');
  assert.equal(nestState.staticOtherHits, 0, 'non-media static path was exposed');
  assert.equal(nestState.healthHits, 0, 'health endpoint was exposed');
  assert.equal(nestState.metricsHits, 0, 'metrics endpoint was exposed');

  for (const [method, requestPath] of [['POST', '/'], ['TRACE', '/']]) {
    const response = await requestRaw({ port: httpsPort, ca: publicCa, path: requestPath, method });
    assert.equal(response.status, 405, `${method} ${requestPath}`);
  }
  const connectRaw = await rawTlsExchange(httpsPort, `CONNECT ${host}:${httpsPort} HTTP/1.1\r\nHost: ${host}:${httpsPort}\r\n\r\n`, publicCa);
  assert.match(connectRaw, /^HTTP\/1\.1 405 /);
  const upgradeRaw = await rawTlsExchange(httpsPort, `GET / HTTP/1.1\r\nHost: ${host}:${httpsPort}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`, publicCa);
  assert.match(upgradeRaw, /^HTTP\/1\.1 501 /);
  const beforeEarly = nextState.requests.length;
  const early = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo', method: 'POST', headers: { 'early-data': '1' }, body: 'x' });
  assert.equal(early.status, 425);
  assert.equal(nextState.requests.length, beforeEarly, 'early-data request reached upstream');
  for (const traversal of ['/static/audio/../not-allowed.txt', '/static/audio/%2e%2e/not-allowed.txt', '/static%2faudio%2ftrack.mp3']) {
    const response = await requestRaw({ port: httpsPort, ca: publicCa, path: traversal });
    assert.ok([400, 404].includes(response.status), `traversal ${traversal}`);
  }
  return 'HTTP 308 redirect, edge IP rewrite, credential header stripping, allowlist and early-data rejection verified';
});

await test('media-range-streaming-and-body-limits', async () => {
  const beforeMedia = nestState.mediaHits;
  const full = await requestRaw({ port: httpsPort, ca: publicCa, path: '/static/audio/track.mp3', method: 'GET' });
  assert.equal(full.status, 200);
  assert.equal(full.headers['content-type'], 'audio/mpeg');
  assert.equal(full.headers['accept-ranges'], 'bytes');
  assert.equal(full.headers['cache-control'], 'private, no-store');
  assert.equal(full.headers['content-length'], String(audioBody.length));
  assert.ok(full.body.equals(audioBody));

  const head = await requestRaw({ port: httpsPort, ca: publicCa, path: '/static/audio/track.mp3', method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers['content-length'], String(audioBody.length));

  const range = await requestRaw({ port: httpsPort, ca: publicCa, path: '/static/audio/track.mp3', method: 'GET', headers: { range: 'bytes=100-199' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers['content-range'], `bytes 100-199/${audioBody.length}`);
  assert.equal(range.headers['content-length'], '100');
  assert.ok(range.body.equals(audioBody.subarray(100, 200)));
  assert.ok(nestState.mediaHits > beforeMedia);

  const deniedWrite = await requestRaw({ port: httpsPort, ca: publicCa, path: '/static/audio/track.mp3', method: 'POST', headers: { 'content-length': '0' } });
  assert.ok([404, 405].includes(deniedWrite.status));

  const slowChunks = [];
  await new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1', port: httpsPort, servername: host, ca: publicCa,
      path: '/api/slow', method: 'GET', headers: { host: `${host}:${httpsPort}` }, agent: false,
    }, (response) => {
      response.on('data', (chunk) => slowChunks.push({ at: Date.now(), text: chunk.toString() }));
      response.on('end', resolve);
    });
    request.on('error', reject);
    request.end();
  });
  assert.equal(slowChunks.map((chunk) => chunk.text).join(''), 'onetwothree');
  assert.ok(slowChunks.length >= 2, 'streaming response was buffered');
  assert.ok(slowChunks.at(-1).at - slowChunks[0].at >= 50, 'streaming chunks arrived together');

  const uploadsBefore = nextState.uploads.length;
  const uploadSmall = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/tracks', method: 'POST', body: Buffer.alloc(512, 7) });
  assert.equal(uploadSmall.status, 200);
  assert.equal(JSON.parse(uploadSmall.text).bytes, 512);
  const uploadAlsoGeneric = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/tracks', method: 'GET' });
  assert.equal(uploadAlsoGeneric.status, 200);
  assert.equal(nextState.uploads.length, uploadsBefore + 1);

  const beforeTooLarge = nextState.requests.length;
  const tooLarge = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/upload', method: 'POST', body: Buffer.alloc(70 * 1024, 1) });
  assert.equal(tooLarge.status, 413);
  assert.equal(nextState.requests.length, beforeTooLarge, 'oversized content-length reached upstream');

  const chunkedResult = await new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1', port: httpsPort, servername: host, ca: publicCa,
      path: '/api/upload', method: 'POST', headers: { host: `${host}:${httpsPort}`, 'transfer-encoding': 'chunked' }, agent: false,
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString() }));
    });
    request.on('error', reject);
    request.write(Buffer.alloc(40 * 1024, 2));
    request.write(Buffer.alloc(40 * 1024, 3));
    request.end();
  });
  assert.equal(chunkedResult.status, 413);
  assert.equal(nextState.requests.length, beforeTooLarge, 'oversized chunked body completed upstream');

  // Client abort closes the upstream stream; the next request still works.
  const abortedBefore = nextState.slowAborted;
  await new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1', port: httpsPort, servername: host, ca: publicCa,
      path: '/api/slow', method: 'GET', headers: { host: `${host}:${httpsPort}` }, agent: false,
    }, (response) => {
      response.once('data', () => {
        request.destroy();
        resolve();
      });
    });
    request.on('error', (error) => {
      if (error.code !== 'ECONNRESET') reject(error);
    });
    request.end();
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.ok(nextState.slowAborted > abortedBefore, 'client abort did not close upstream response');
  const afterAbort = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo' });
  assert.equal(afterAbort.status, 200);
  return 'GET/HEAD/206 Range, chunked streaming, client abort cleanup and content-length/chunked 413 limits verified';
});

await test('client-abort-before-headers-lifecycle', async () => {
  const waitFor = async (predicate, timeoutMs = 1000) => {
    const deadline = Date.now() + timeoutMs;
    while (!predicate() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
    return predicate();
  };
  const abortGetBeforeHeaders = (requestPath, delayMs) => new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const request = https.request({
      host: '127.0.0.1', port: httpsPort, servername: host, ca: publicCa,
      path: requestPath, method: 'GET', headers: { host: `${host}:${httpsPort}` }, agent: false,
    }, (response) => {
      response.resume();
      finish(new Error(`${requestPath} unexpectedly responded before client abort`));
    });
    request.on('error', (error) => {
      if (request.destroyed || error.code === 'ECONNRESET' || error.code === 'EPIPE') finish();
      else finish(error);
    });
    request.on('close', () => finish());
    request.end();
    setTimeout(() => request.destroy(), delayMs);
  });
  const abortUploadBeforeHeaders = () => new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const request = https.request({
      host: '127.0.0.1', port: httpsPort, servername: host, ca: publicCa,
      path: '/api/tracks', method: 'POST', agent: false,
      headers: { host: `${host}:${httpsPort}`, 'content-type': 'application/octet-stream', 'content-length': '4096' },
    }, (response) => {
      response.resume();
      finish(new Error('aborted upload unexpectedly received a response'));
    });
    request.on('error', (error) => {
      if (request.destroyed || error.code === 'ECONNRESET' || error.code === 'EPIPE') finish();
      else finish(error);
    });
    request.on('close', () => finish());
    request.write(Buffer.alloc(512, 3));
    setTimeout(() => request.destroy(), 20);
  });

  const delayedBefore = nextState.delayedAborted;
  const delayedCompletedBefore = nextState.delayedCompleted;
  for (let index = 0; index < 3; index += 1) {
    await abortGetBeforeHeaders('/api/delayed', 15);
  }
  assert.ok(await waitFor(() => nextState.delayedAborted >= delayedBefore + 3),
    'aborted client did not close delayed upstream requests promptly');

  const uploadAbortedBefore = nextState.uploadAborted;
  await abortUploadBeforeHeaders();
  assert.ok(await waitFor(() => nextState.uploadAborted >= uploadAbortedBefore + 1),
    'aborted upload did not close the upstream request');

  // Let the delayed upstream timer fire if an aborted request was not cleaned up.
  await new Promise((resolve) => setTimeout(resolve, 150));
  assert.equal(nextState.delayedCompleted, delayedCompletedBefore, 'aborted upstream response was still completed');

  // The failed aborts must release both concurrent request slots and leave the proxy healthy.
  const [echoA, echoB] = await Promise.all([
    requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo?after-abort=1' }),
    requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo?after-abort=2' }),
  ]);
  assert.equal(echoA.status, 200);
  assert.equal(echoB.status, 200);
  const after = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo?after-abort=3' });
  assert.equal(after.status, 200);
  return 'client abort before response headers and mid-upload closes upstream promptly, releases slots and keeps proxy alive';
});

await test('timeouts-concurrency-and-logs', async () => {
  const started = Date.now();
  const timedOut = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/hang', method: 'GET' });
  const elapsed = Date.now() - started;
  assert.equal(timedOut.status, 504);
  assert.ok(elapsed >= 150 && elapsed < 1500, `timeout elapsed ${elapsed}ms`);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(nextState.hangAborted >= 1, 'timed out upstream request was not closed');

  const first = requestRaw({ port: httpsPort, ca: publicCa, path: '/api/slow' });
  const second = requestRaw({ port: httpsPort, ca: publicCa, path: '/api/slow' });
  const deadline = Date.now() + 1000;
  while (nextState.slowActive < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(nextState.slowActive >= 2, 'slow requests did not start');
  const busy = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo' });
  assert.equal(busy.status, 503);
  assert.equal(busy.headers['retry-after'], '1');
  const [firstResult, secondResult] = await Promise.all([first, second]);
  assert.equal(firstResult.status, 200);
  assert.equal(secondResult.status, 200);
  const after = await requestRaw({ port: httpsPort, ca: publicCa, path: '/api/echo' });
  assert.equal(after.status, 200);

  const serializedLogs = JSON.stringify(logEvents);
  assert.ok(!serializedLogs.includes(secretValue), 'edge secret leaked into ingress logs');
  assert.ok(!serializedLogs.includes('synthetic-cookie'), 'cookie leaked into ingress logs');
  assert.ok(!serializedLogs.includes('query-not-logged'), 'query leaked into ingress logs');
  assert.ok(logEvents.some((entry) => entry.event === 'ingress.upstream_timeout'));
  assert.ok(logEvents.some((entry) => entry.event === 'ingress.busy'));
  return 'upstream timeout 504, concurrent request limit 503/Retry-After and safe structured logs verified';
});

await test('certificate-renewal-failure-and-expiry', async () => {
  const statusBefore = proxy.certificateStatus();
  const serialBefore = statusBefore.certificates[0].serialNumber;
  assert.equal(statusBefore.alerts.length, 0);

  const validTo = new Date(statusBefore.certificates[0].validTo);
  const renewalWindow = proxy.certificateStatus(new Date(validTo.getTime() - 5 * 86_400_000));
  assert.ok(renewalWindow.alerts.some((alert) => alert.code === 'certificate_renewal_due'));
  const expiredWindow = proxy.certificateStatus(new Date(validTo.getTime() + 1000));
  assert.ok(expiredWindow.alerts.some((alert) => alert.code === 'certificate_expired'));

  const targetCert = path.join(tempRoot, 'live.crt');
  const targetKey = path.join(tempRoot, 'live.key');
  const liveConfig = baseConfig();
  liveConfig.limits.maxConcurrentRequests = 16;
  liveConfig.tls.certificates[0].certFile = targetCert;
  liveConfig.tls.certificates[0].keyFile = targetKey;
  await copyFile(pki.app.certFile, targetCert);
  await copyFile(pki.app.keyFile, targetKey);
  await chmod(targetKey, 0o600);
  const live = await createIngressProxy(liveConfig, { logger });
  try {
    const initial = await tlsConnect({ port: live.addresses.https.port, ca: publicCa });
    assert.equal(initial.serialNumber, serialBefore);

    const agent = new https.Agent({ keepAlive: true, maxSockets: 1, ca: publicCa });
    const keepAliveRequest = () => new Promise((resolve, reject) => {
      const request = https.request({
        host: '127.0.0.1', port: live.addresses.https.port, servername: host, agent,
        path: '/api/echo', headers: { host: `${host}:${live.addresses.https.port}` },
      }, (response) => {
        response.resume();
        response.on('end', () => resolve(response.statusCode));
      });
      request.on('error', reject);
      request.end();
    });
    assert.equal(await keepAliveRequest(), 200);

    const pending = [];
    for (let index = 0; index < 8; index += 1) pending.push(requestRaw({ port: live.addresses.https.port, ca: publicCa, path: '/api/echo' }));
    await copyFile(pki.renewed.certFile, `${targetCert}.new`);
    await copyFile(pki.renewed.keyFile, `${targetKey}.new`);
    await chmod(`${targetKey}.new`, 0o600);
    await import('node:fs/promises').then(({ rename }) => Promise.all([rename(`${targetCert}.new`, targetCert), rename(`${targetKey}.new`, targetKey)]));
    const reloaded = live.reloadCertificates();
    assert.equal(reloaded.ok, true);
    assert.equal(reloaded.changed, true);
    const responses = await Promise.all(pending);
    assert.ok(responses.every((response) => response.status === 200), 'request failed during certificate reload');
    assert.equal(await keepAliveRequest(), 200, 'existing keep-alive connection failed after reload');
    agent.destroy();
    const renewed = await tlsConnect({ port: live.addresses.https.port, ca: publicCa });
    assert.notEqual(renewed.serialNumber, serialBefore);
    const serialRenewed = renewed.serialNumber;

    await copyFile(pki.expired.certFile, targetCert);
    const failedExpired = live.reloadCertificates();
    assert.equal(failedExpired.ok, false);
    assert.equal(failedExpired.error.code, 'CERTIFICATE_EXPIRED');
    assert.equal(live.certificateStatus().certificates[0].serialNumber, serialRenewed);
    assert.equal((await requestRaw({ port: live.addresses.https.port, ca: publicCa, path: '/' })).status, 200);

    await copyFile(pki.renewed.certFile, targetCert);
    await copyFile(pki.app.keyFile, targetKey);
    await chmod(targetKey, 0o600);
    const mismatched = live.reloadCertificates();
    assert.equal(mismatched.ok, false);
    assert.ok(['PRIVATE_KEY_MISMATCH', 'SECURE_CONTEXT_FAILED'].includes(mismatched.error.code));
    assert.equal(live.certificateStatus().certificates[0].serialNumber, serialRenewed);
    assert.equal((await requestRaw({ port: live.addresses.https.port, ca: publicCa, path: '/' })).status, 200);

    await copyFile(pki.renewed.certFile, targetCert);
    await copyFile(pki.renewed.keyFile, targetKey);
    await chmod(targetKey, 0o600);
    assert.equal(live.reloadCertificates().ok, true);
  } finally {
    await live.close();
  }

  const expiredStartup = baseConfig();
  expiredStartup.tls.certificates[0].certFile = pki.expired.certFile;
  expiredStartup.tls.certificates[0].keyFile = pki.expired.keyFile;
  await assert.rejects(createIngressProxy(expiredStartup, { logger }), /CERTIFICATE_EXPIRED/);

  // Automatic polling reloads only after files change and keeps old cert on failure.
  const watchCert = path.join(tempRoot, 'watch.crt');
  const watchKey = path.join(tempRoot, 'watch.key');
  await copyFile(pki.app.certFile, watchCert);
  await copyFile(pki.app.keyFile, watchKey);
  await chmod(watchKey, 0o600);
  const watchConfig = baseConfig();
  watchConfig.tls.certificates[0].certFile = watchCert;
  watchConfig.tls.certificates[0].keyFile = watchKey;
  watchConfig.tls.renewalCheckIntervalMs = 30;
  const watched = await createIngressProxy(watchConfig, { logger });
  try {
    const before = watched.certificateStatus().certificates[0].serialNumber;
    await copyFile(pki.renewed.certFile, `${watchCert}.new`);
    await copyFile(pki.renewed.keyFile, `${watchKey}.new`);
    await chmod(`${watchKey}.new`, 0o600);
    await import('node:fs/promises').then(({ rename }) => Promise.all([rename(`${watchCert}.new`, watchCert), rename(`${watchKey}.new`, watchKey)]));
    const deadline = Date.now() + 2000;
    while (watched.certificateStatus().certificates[0].serialNumber === before && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.notEqual(watched.certificateStatus().certificates[0].serialNumber, before, 'watcher did not reload');
  } finally {
    await watched.close();
  }
  return 'hot reload without request failure, keep-alive survival, expiry alerts, rejection of expired/mismatched certs and polling renew verified';
});

await test('internal-upstream-tls-mtls-policy', async () => {
  const tlsConfig = baseConfig();
  tlsConfig.upstreams = {
    'tls-next': {
      protocol: 'https',
      host: '127.0.0.1',
      port: tlsUpstreamPort,
      serverName: upstreamHost,
      caFile: upstreamCaFile,
      clientCertFile: pki.upstreamClient.certFile,
      clientKeyFile: pki.upstreamClient.keyFile,
    },
  };
  tlsConfig.routes = [
    { id: 'deny-internal', action: 'reject', pathPrefix: '/api/internal', status: 404 },
    { id: 'deny-health', action: 'reject', pathPrefix: '/health', status: 404 },
    { id: 'deny-metrics', action: 'reject', pathPrefix: '/metrics', status: 404 },
    { id: 'deny-other-static', action: 'reject', pathPrefix: '/static/', status: 404 },
    { id: 'tls-api', action: 'proxy', pathPrefix: '/api/tls', methods: ['GET'], upstream: 'tls-next', streaming: true, maxRequestBodyBytes: 0 },
    { id: 'web', action: 'proxy', pathPrefix: '/', methods: ['GET', 'HEAD'], upstream: 'tls-next', streaming: true, maxRequestBodyBytes: 0 },
  ];
  const tlsProxy = await createIngressProxy(tlsConfig, { logger });
  try {
    const ok = await requestRaw({ port: tlsProxy.addresses.https.port, ca: publicCa, path: '/api/tls' });
    assert.equal(ok.status, 200);
    const payload = JSON.parse(ok.text);
    assert.equal(payload.authorized, true);
    assert.equal(payload.client, 'ingress.internal.test');
  } finally {
    await tlsProxy.close();
  }

  const failingVariants = [
    ['wrong-ca', { caFile: publicCaFile }],
    ['wrong-server-name', { serverName: 'wrong.internal.test' }],
    ['missing-client-cert', { clientCertFile: undefined, clientKeyFile: undefined }],
  ];
  for (const [label, patch] of failingVariants) {
    const config = structuredClone(tlsConfig);
    Object.assign(config.upstreams['tls-next'], patch);
    if (patch.clientCertFile === undefined) {
      delete config.upstreams['tls-next'].clientCertFile;
      delete config.upstreams['tls-next'].clientKeyFile;
    }
    const candidate = await createIngressProxy(config, { logger });
    try {
      const response = await requestRaw({ port: candidate.addresses.https.port, ca: publicCa, path: '/api/tls' });
      assert.equal(response.status, 502, label);
    } finally {
      await candidate.close();
    }
  }
  assert.ok(tlsUpstreamState.clientErrors > 0, 'mTLS failures did not reach upstream TLS rejection');
  return 'trusted upstream CA/name/mTLS accepted; wrong CA, wrong name and missing client certificate fail closed with 502';
});

await test('weighted-backends-and-config-reload', async () => {
  const makeUpstream = (label) => http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    response.end(JSON.stringify({ backend: label, path: request.url }));
  });
  const servers = [makeUpstream('wa'), makeUpstream('wb'), makeUpstream('wc')];
  const ports = [];
  for (const server of servers) ports.push(await listen(server));
  cleanupTasks.push(async () => { for (const server of servers) await closeServer(server); });

  const weighted = baseConfig();
  weighted.listeners.https.port = 0;
  weighted.listeners.http.port = 0;
  weighted.upstreams = {
    next: { protocol: 'http', host: '127.0.0.1', port: nextPort },
    nest: { protocol: 'http', host: '127.0.0.1', port: nestPort },
    wa: { protocol: 'http', host: '127.0.0.1', port: ports[0] },
    wb: { protocol: 'http', host: '127.0.0.1', port: ports[1] },
  };
  for (const route of weighted.routes) {
    if (['bff', 'web'].includes(route.id)) {
      delete route.upstream;
      route.backends = [{ upstream: 'wa', weight: 50 }, { upstream: 'wb', weight: 50 }];
    }
  }
  const weightedProxy = await createIngressProxy(weighted, { logger });
  cleanupTasks.push(() => weightedProxy.close());
  const port = weightedProxy.addresses.https.port;
  const cookies = [];
  for (let index = 0; cookies.length < 2 && index < 500; index += 1) {
    const token = `weighted-session-${index}`;
    const bucket = createHash('sha256').update(token).digest().readUInt32BE(0) % 100;
    const side = bucket < 50 ? 'wa' : 'wb';
    if (!cookies.some((item) => item.side !== side)) cookies.push({ token, side });
    else if (!cookies.some((item) => item.token === token)) cookies.push({ token, side });
  }
  assert.equal(cookies.length, 2, 'could not find tokens on both weighted buckets');
  assert.notEqual(cookies[0].side, cookies[1].side);
  const seenSides = new Set();
  for (const cookie of cookies) {
    const requestId = `weighted-${cookie.side}-${Date.now()}`;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const response = await requestRaw({
        port, ca: publicCa, path: '/api/echo?token=not-logged', headers: {
          host: `${host}:${port}`,
          cookie: `__Host-gurach_session=${cookie.token}`,
          'x-request-id': requestId,
        },
      });
      assert.equal(response.status, 200);
      assert.equal(JSON.parse(response.text).backend, cookie.side === 'wa' ? 'wa' : 'wb');
      seenSides.add(JSON.parse(response.text).backend);
    }
    const logged = logEvents.find((entry) => entry.event === 'ingress.request' && entry.fields.requestId === requestId);
    assert.equal(logged?.fields.upstream, cookie.side);
    assert.equal(logged?.fields.route, 'bff');
    assert.equal(typeof logged?.fields.durationMs, 'number');
  }
  assert.deepEqual([...seenSides].sort(), ['wa', 'wb']);

  const reloaded = structuredClone(weighted);
  reloaded.upstreams.wc = { protocol: 'http', host: '127.0.0.1', port: ports[2] };
  const reloadRoute = { id: 'reload-wc', action: 'proxy', hosts: [host], pathPrefix: '/api/reload/', methods: ['GET'], upstream: 'wc', streaming: true, maxRequestBodyBytes: 0 };
  reloaded.routes.splice(reloaded.routes.findIndex((route) => route.id === 'bff'), 0, reloadRoute);
  const reloadResult = weightedProxy.reloadConfig(reloaded);
  assert.equal(reloadResult.ok, true);
  assert.equal(reloadResult.upstreams, 5);
  const viaReload = await requestRaw({ port, ca: publicCa, path: '/api/reload/test', headers: { host: `${host}:${port}` } });
  assert.equal(viaReload.status, 200);
  assert.equal(JSON.parse(viaReload.text).backend, 'wc');

  const immutableChange = structuredClone(reloaded);
  immutableChange.limits.maxConcurrentRequests += 1;
  assert.throws(() => weightedProxy.reloadConfig(immutableChange), /cannot change limits/);
  const policyChange = structuredClone(reloaded);
  policyChange.internalPolicy.allowedInsecureHosts = ['api'];
  assert.throws(() => weightedProxy.reloadConfig(policyChange), /cannot change internalPolicy/);
  assert.equal(weightedProxy.config.internalPolicy.allowInsecureLoopback, true);
  assert.deepEqual(weightedProxy.config.internalPolicy.allowedInsecureHosts, []);
  const missingUpstream = structuredClone(reloaded);
  missingUpstream.upstreams.wc.host = '127.0.0.1';
  missingUpstream.routes.find((route) => route.id === 'reload-wc').upstream = 'missing';
  assert.throws(() => weightedProxy.reloadConfig(missingUpstream), /unknown upstream/);
  const afterFailure = await requestRaw({ port, ca: publicCa, path: '/api/reload/test', headers: { host: `${host}:${port}` } });
  assert.equal(afterFailure.status, 200, 'failed reload must keep previous routes');
  assert.equal(JSON.parse(afterFailure.text).backend, 'wc');

  const restored = weightedProxy.reloadConfig(weighted);
  assert.equal(restored.ok, true);
  assert.equal(restored.upstreams, 4);
  const afterRestore = await requestRaw({ port, ca: publicCa, path: '/api/reload/test', headers: { host: `${host}:${port}` } });
  assert.equal(afterRestore.status, 200);
  assert.equal(JSON.parse(afterRestore.text).backend, 'wa');
  const logsText = JSON.stringify(logEvents);
  assert.ok(!logsText.includes('not-logged'), 'query leaked into weighted routing logs');
  assert.ok(!logsText.includes('weighted-session-0'), 'session cookie leaked into weighted routing logs');
  await weightedProxy.close();
  return 'weighted backends route by session bucket, logs record upstream/latency, hot config reload adds/removes upstreams and rejects immutable network policy and settings';
});

await test('manual-and-manual-graceful-close', async () => {
  // Start an in-flight slow response, request shutdown, and confirm it drains.
  const drainingConfig = baseConfig();
  const draining = await createIngressProxy(drainingConfig, { logger });
  const port = draining.addresses.https.port;
  const slow = requestRaw({ port, ca: publicCa, path: '/api/slow', timeoutMs: 3000 });
  await new Promise((resolve) => setTimeout(resolve, 10));
  const closing = draining.close();
  const response = await slow;
  assert.equal(response.status, 200);
  assert.equal(response.text, 'onetwothree');
  await closing;
  await assert.rejects(tlsConnect({ port, ca: publicCa, timeoutMs: 500 }), /ECONNREFUSED|timeout|handshake/i);
  return 'graceful close drains active streaming request and stops accepting new connections';
});



await test('stand-interface-compatibility', async () => {
  const standName = 'prod05-a';
  const standProject = `gurach-stand-${standName}`;
  const standNetwork = `${standProject}_stand`;
  const standDir = path.join(tempRoot, 'stand-fixture');
  await mkdir(standDir, { recursive: true, mode: 0o700 });
  const directEnvFile = path.join(standDir, 'stand.env');
  const edgeSecret = 'e'.repeat(43);
  const bffSecret = 'b'.repeat(43);
  const cacheSecret = 'c'.repeat(43);
  const envValues = {
    GURACH_STAND_NAME: standName,
    GURACH_STAND_PROJECT: standProject,
    GURACH_STAND_NETWORK: standNetwork,
    GURACH_NODE_VERSION: '24.21.0',
    GURACH_API_IMAGE: `gurach-stand-${standName}-api:local`,
    GURACH_CLIENT_IMAGE: `gurach-stand-${standName}-client:local`,
    GURACH_API_PORT: String(nestPort),
    GURACH_WEB_PORT: String(nextPort),
    GURACH_API_PUBLIC_URL: `http://127.0.0.1:${nestPort}`,
    GURACH_WEB_ORIGIN: `http://127.0.0.1:${nextPort}`,
    GURACH_CORS_ORIGINS: `http://127.0.0.1:${nextPort}`,
    GURACH_API_INTERNAL_URL: 'http://api:5000',
    GURACH_CACHE_EVENT_URL: 'http://client:3000/api/internal/cache-events',
    GURACH_MONGO_KEY: 'A'.repeat(700),
    GURACH_MONGO_ROOT_PASSWORD: 'root-stand-password-0123456789abcdef',
    GURACH_MONGO_APP_PASSWORD: 'app-stand-password-0123456789abcdefg',
    GURACH_INITIAL_PASSWORD: 'initial-stand-password-0123456789abcd',
    GURACH_CACHE_SECRET: cacheSecret,
    GURACH_BFF_PROXY_SECRET: bffSecret,
    GURACH_EDGE_PROXY_SECRET: edgeSecret,
    PUBLIC_REGISTRATION_ENABLED: 'false',
  };
  await writeFile(directEnvFile, `${Object.entries(envValues).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, { mode: 0o600 });
  await chmod(directEnvFile, 0o600);
  const stateDir = path.join(standDir, 'state');
  const stateFile = path.join(stateDir, 'state.json');
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
  const directState = {
    version: 1,
    name: standName,
    project: standProject,
    network: standNetwork,
    ports: { api: nestPort, web: nextPort },
    urls: {
      apiPublic: envValues.GURACH_API_PUBLIC_URL,
      apiInternal: envValues.GURACH_API_INTERNAL_URL,
      webOrigin: envValues.GURACH_WEB_ORIGIN,
      cacheEvent: envValues.GURACH_CACHE_EVENT_URL,
      apiLive: `${envValues.GURACH_API_PUBLIC_URL}/health/live`,
      apiReady: `${envValues.GURACH_API_PUBLIC_URL}/health/ready`,
      webLive: `${envValues.GURACH_WEB_ORIGIN}/health/live`,
      webReady: `${envValues.GURACH_WEB_ORIGIN}/health/ready`,
    },
    images: { api: envValues.GURACH_API_IMAGE, client: envValues.GURACH_CLIENT_IMAGE },
    volumes: { database: `gurach-stand-${standName}_database`, media: `gurach-stand-${standName}_media` },
    stateDir,
    envFile: directEnvFile,
    stateFile,
  };
  await writeFile(stateFile, JSON.stringify(directState, null, 2), { mode: 0o600 });
  const directEnv = readStandEnvFile(directEnvFile);
  const standHost = `app.${standName}.gurach.test`;
  const standHttpsPort = await freePort();
  const publicOrigin = `https://${standHost}:${standHttpsPort}`;

  const directCompatibility = checkStandCompatibility({ state: directState, env: directEnv, publicOrigin });
  assert.equal(directCompatibility.compatible, false);
  assert.equal(directCompatibility.mode, 'direct-loopback');
  assert.deepEqual(directCompatibility.secrets, { edgePresent: true, bffPresent: true, cachePresent: true, distinct: true });
  assert.ok(directCompatibility.requiredChanges.includes(`GURACH_WEB_ORIGIN=${publicOrigin}`));
  assert.ok(directCompatibility.requiredChanges.includes(`GURACH_API_PUBLIC_URL=${publicOrigin}`));
  assert.ok(directCompatibility.requiredChanges.includes(`GURACH_CORS_ORIGINS=${publicOrigin}`));
  const compatibilityText = JSON.stringify(directCompatibility);
  for (const secret of [edgeSecret, bffSecret, cacheSecret, envValues.GURACH_INITIAL_PASSWORD]) {
    assert.ok(!compatibilityText.includes(secret), 'compatibility output leaked a stand secret');
  }

  const adapted = adaptStandEnvForIngress({ state: directState, env: directEnv, publicOrigin });
  assert.equal(adapted.compatibility.compatible, true);
  assert.equal(adapted.compatibility.mode, 'ingress-tls');
  assert.equal(directEnv.GURACH_WEB_ORIGIN, `http://127.0.0.1:${nextPort}`);
  assert.equal(adapted.env.GURACH_WEB_ORIGIN, publicOrigin);
  assert.equal(adapted.env.GURACH_BFF_PROXY_SECRET, bffSecret);
  assert.equal(adapted.env.GURACH_EDGE_PROXY_SECRET, edgeSecret);
  const adaptedEnvFile = path.join(standDir, 'stand.adapted.env');
  await writeFile(adaptedEnvFile, `${Object.entries(adapted.env).map(([key, value]) => `${key}=${value}`).join('\n')}\n`, { mode: 0o600 });
  await chmod(adaptedEnvFile, 0o600);
  const adaptedState = { ...adapted.state, envFile: adaptedEnvFile };
  const adaptedStateFile = path.join(stateDir, 'adapted-state.json');
  await writeFile(adaptedStateFile, JSON.stringify(adaptedState, null, 2), { mode: 0o600 });

  await chmod(directEnvFile, 0o644);
  assert.throws(() => readStandEnvFile(directEnvFile), /group or other/);
  await chmod(directEnvFile, 0o600);

  const standPkiDir = path.join(tempRoot, 'stand-cert');
  const standCert = issueCertificate(pki.publicCa, { host: standHost, outputDirectory: standPkiDir });
  const loopbackIngressDir = path.join(tempRoot, 'stand-ingress-loopback');
  await mkdir(loopbackIngressDir, { mode: 0o700 });
  const prepared = await prepareStandIngressConfig({
    state: adaptedState,
    env: adapted.env,
    publicHost: standHost,
    publicOrigin,
    httpsPort: standHttpsPort,
    httpPort: await freePort(),
    mode: 'loopback',
    ingressDir: loopbackIngressDir,
    certificates: [{ host: standHost, certFile: standCert.certFile, keyFile: standCert.keyFile }],
    limits: { maxConcurrentRequests: 2, upstreamTimeoutMs: 200 },
  });
  assert.equal((await stat(prepared.edgeSecretHostFile)).mode & 0o777, 0o600);
  assert.equal((await stat(prepared.configFile)).mode & 0o777, 0o600);
  const preparedText = JSON.stringify(prepared.config);
  for (const secret of [edgeSecret, bffSecret, cacheSecret]) {
    assert.ok(!preparedText.includes(secret), 'generated ingress config contains a stand secret');
  }
  const standProxy = await createIngressProxy(prepared.config, { logger });
  try {
    const capabilities = await requestRaw({ port: prepared.config.listeners.https.port, servername: standHost, ca: publicCa, path: '/', headers: { host: `${standHost}:${prepared.config.listeners.https.port}` } });
    assert.equal(capabilities.status, 200);
    const echo = await requestRaw({
      port: prepared.config.listeners.https.port,
      servername: standHost,
      ca: publicCa,
      path: '/api/echo',
      method: 'POST',
      headers: { host: `${standHost}:${prepared.config.listeners.https.port}`, origin: publicOrigin, 'content-type': 'text/plain' },
      body: 'stand-payload',
    });
    assert.equal(echo.status, 200);
    const echoed = JSON.parse(echo.text);
    assert.equal(echoed.headers['x-gurach-edge-secret'], edgeSecret);
    assert.equal(echoed.headers.origin, publicOrigin);
    assert.notEqual(echoed.headers['x-gurach-edge-secret'], bffSecret);
  } finally {
    await standProxy.close();
  }

  const networkIngressDir = path.join(tempRoot, 'stand-ingress-network');
  await mkdir(networkIngressDir, { mode: 0o700 });
  const networkPkiDir = path.join(networkIngressDir, 'pki');
  const networkCert = issueCertificate(pki.publicCa, { host: standHost, outputDirectory: networkPkiDir });
  const preparedNetwork = await prepareStandIngressConfig({
    state: adaptedState,
    env: adapted.env,
    publicHost: standHost,
    publicOrigin,
    httpsPort: standHttpsPort,
    httpPort: 18080,
    mode: 'stand-network',
    ingressDir: networkIngressDir,
    certificates: [{ host: standHost, certFile: networkCert.certFile, keyFile: networkCert.keyFile }],
    configPathPrefix: '/run/ingress',
  });
  assert.equal(preparedNetwork.config.upstreams.next.host, 'client');
  assert.equal(preparedNetwork.config.upstreams.next.port, 3000);
  assert.equal(preparedNetwork.config.upstreams.nest.host, 'api');
  assert.equal(preparedNetwork.config.upstreams.nest.port, 5000);
  assert.deepEqual(preparedNetwork.config.internalPolicy.allowedInsecureHosts, ['api', 'client']);
  assert.equal(preparedNetwork.config.edgeSecretFile, '/run/ingress/edge.secret');
  assert.equal(preparedNetwork.config.listeners.https.host, '0.0.0.0');
  assert.ok(preparedNetwork.config.tls.certificates[0].certFile.startsWith('/run/ingress/pki/'));
  const preparedExtraNetwork = await prepareStandIngressConfig({
    state: adaptedState,
    env: adapted.env,
    publicHost: standHost,
    publicOrigin,
    httpsPort: standHttpsPort,
    httpPort: 18080,
    mode: 'stand-network',
    ingressDir: networkIngressDir,
    certificates: [{ host: standHost, certFile: networkCert.certFile, keyFile: networkCert.keyFile }],
    configPathPrefix: '/run/ingress',
    additionalAllowedInsecureHosts: ['api-candidate', 'client-candidate'],
  });
  assert.deepEqual(preparedExtraNetwork.config.internalPolicy.allowedInsecureHosts, ['api', 'client', 'api-candidate', 'client-candidate']);

  const checkCli = await runNode([
    path.join(root, 'scripts/ingress/stand-config.mjs'),
    '--state-file', stateFile,
    '--public-host', standHost,
    '--https-port', String(standHttpsPort),
    '--check',
  ]);
  assert.equal(checkCli.code, 1);
  const checkPayload = JSON.parse(checkCli.stdout);
  assert.equal(checkPayload.mode, 'direct-loopback');
  assert.equal(checkPayload.compatible, false);
  assert.ok(!`${checkCli.stdout}${checkCli.stderr}`.includes(edgeSecret));

  const generateCliDir = path.join(tempRoot, 'stand-ingress-cli');
  const generateCli = await runNode([
    path.join(root, 'scripts/ingress/stand-config.mjs'),
    '--state-file', adaptedStateFile,
    '--ingress-dir', generateCliDir,
    '--public-host', standHost,
    '--https-port', String(standHttpsPort),
    '--http-port', String(await freePort()),
    '--mode', 'loopback',
    '--generate-local-pki',
  ]);
  assert.equal(generateCli.code, 0, generateCli.stderr);
  const generated = JSON.parse(generateCli.stdout);
  assert.equal(generated.generated, true);
  assert.equal(generated.compatibility.compatible, true);
  assert.equal(generated.state.network, standNetwork);
  assert.equal((await stat(path.join(generateCliDir, 'edge.secret'))).mode & 0o777, 0o600);
  assert.equal((await stat(path.join(generateCliDir, 'ingress.config.json'))).mode & 0o777, 0o600);
  assert.ok(!`${generateCli.stdout}${generateCli.stderr}`.includes(edgeSecret));
  assert.ok(!`${generateCli.stdout}${generateCli.stderr}`.includes(bffSecret));

  const override = await readFile(path.join(root, 'deploy/stand/compose.override.yml'), 'utf8');
  assert.ok(override.includes('role: ingress'));
  assert.ok(override.includes('gurach.stand.managed: "true"'));
  assert.ok(override.includes('127.0.0.1:${GURACH_INGRESS_PORT:-18443}:18443'));
  assert.ok(override.includes('read_only: true'));
  assert.ok(override.includes('cap_drop:\n      - ALL'));
  assert.ok(override.includes('/run/ingress/ingress.config.json'));
  assert.ok(override.includes('networks:\n      - stand'));
  return 'PROD-04 state/env interface checked: direct origins reported with exact changes, adapted origins generate loopback and stand-network configs, secrets stay private, CLI and override match';
});

await test('cli-entrypoint-and-signals', async () => {
  const configPath = path.join(tempRoot, 'cli-config.json');
  await writeFile(configPath, JSON.stringify(baseConfig(), null, 2), { mode: 0o600 });
  const child = spawn(process.execPath, [path.join(root, 'scripts/ingress/serve.mjs'), '--config', configPath], {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  try {
    const deadline = Date.now() + 5000;
    while (!stdout.includes('\n') && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(stdout.includes('\n'), `CLI did not start: ${stderr}`);
    const started = JSON.parse(stdout.split('\n')[0]);
    assert.equal(started.event, 'ingress.started');
    assert.equal(started.environment, 'local-stand');
    assert.ok(started.addresses.https.port > 0);
    assert.equal(started.exposure.publicListeners.length, 2);
    assert.ok(!stdout.includes(secretValue) && !stderr.includes(secretValue));
    const changedPolicy = baseConfig();
    changedPolicy.internalPolicy = { allowInsecureLoopback: true, allowedInsecureHosts: ['api'] };
    await writeFile(configPath, JSON.stringify(changedPolicy, null, 2), { mode: 0o600 });
    child.kill('SIGHUP');
    let reloadEvent = null;
    const reloadDeadline = Date.now() + 5000;
    while (Date.now() < reloadDeadline && !reloadEvent) {
      for (const line of stderr.split(/\r?\n/)) {
        if (!line.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.event === 'ingress.reload_requested') reloadEvent = parsed;
        } catch { /* ignore partial log lines */ }
      }
      if (!reloadEvent) await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.ok(reloadEvent, 'CLI did not report SIGHUP reload');
    assert.equal(reloadEvent.ok, false, 'SIGHUP reload must reject policy changes');
    assert.match(reloadEvent.error ?? '', /cannot change internalPolicy/);
    assert.ok(!child.exitCode, 'CLI exited on rejected SIGHUP reload');
    assert.match(stderr, /ingress.reload_requested/);
    child.kill('SIGTERM');
    const code = await new Promise((resolve) => child.once('exit', (exitCode) => resolve(exitCode)));
    assert.equal(code, 0);
    assert.match(stderr, /ingress.stopping/);
    assert.ok(!stderr.includes(secretValue), 'CLI leaked secret');
  } finally {
    if (!child.exitCode) child.kill('SIGKILL');
  }
  return 'CLI starts, emits only safe exposure/certificate info, rejects SIGHUP network-policy changes and drains on SIGTERM';
});

let failed = 0;
for (const result of results) if (result.status === 'fail') failed += 1;
for (const task of cleanupTasks.reverse()) {
  try { await task(); } catch { /* cleanup best effort */ }
}
if (keep) console.log(`Keeping sandbox: ${tempRoot}`);
else if (process.env.GURACH_VERIFY_INGRESS_TMP) console.log(`Sandbox removed: ${tempRoot}`);
const summary = { status: failed ? 'fail' : 'pass', passed: results.filter((item) => item.status === 'pass').length, failed, checks: results };
if (json) {
  console.log(JSON.stringify(summary, null, 2));
} else {
  for (const result of results) console.log(`${result.status.toUpperCase().padEnd(4)} ${result.name} — ${result.detail}`);
  console.log(`\n${summary.status.toUpperCase()}: ${summary.passed} passed, ${failed} failed (${results.length} checks)`);
}
process.exitCode = failed ? 1 : 0;
