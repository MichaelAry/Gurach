// Standalone local ingress proxy for Next/Nest (PROD-05). Uses only Node.js
// standard modules; no host firewall, DNS or trust-store changes are made.
import http from 'node:http';
import https from 'node:https';
import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { Transform, pipeline } from 'node:stream';
import { CertificateManager } from './certificates.mjs';
import {
  describeExposure,
  IngressConfigError,
  matchRoute,
  readPrivateSecretFile,
  validateIngressConfig,
} from './config.mjs';

const HOP_BY_HOP = new Set([
  'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
  'te', 'trailer', 'trailers', 'transfer-encoding', 'upgrade',
]);
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_URL_LENGTH = 8192;
const STANDARD_METHODS = 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS';

function readMaterial(filePath, { isPrivate = false, label = 'TLS file' } = {}) {
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    throw new IngressConfigError(`${label} is unavailable`);
  }
  if (!stats.isFile() || stats.isSymbolicLink()) throw new IngressConfigError(`${label} must be a regular file, not a symlink`);
  if (stats.size === 0 || stats.size > 64 * 1024) throw new IngressConfigError(`${label} has an invalid size`);
  if (isPrivate) {
    if (typeof process.getuid === 'function' && stats.uid !== process.getuid()) throw new IngressConfigError(`${label} must be owned by the service user`);
    if ((stats.mode & 0o077) !== 0) throw new IngressConfigError(`${label} must not be accessible to group or other users`);
  }
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    throw new IngressConfigError(`${label} is unreadable`);
  }
}

function peerAddress(socket) {
  const raw = typeof socket?.remoteAddress === 'string' ? socket.remoteAddress : 'unknown';
  return raw.startsWith('::ffff:') ? raw.slice(7) : raw;
}

function parseHostHeader(rawHost) {
  if (typeof rawHost !== 'string' || rawHost.length === 0 || rawHost.length > 255) return null;
  const value = rawHost.trim();
  if (/[\s/@\\?#]/.test(value)) return null;
  const match = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(value);
  if (!match) return null;
  let port = null;
  if (match[2] !== undefined) {
    port = Number(match[2]);
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) return null;
  }
  const hostname = match[1].toLowerCase();
  if (!hostname || hostname.length > 253) return null;
  return { hostname, port };
}

function parseRequestTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0 || rawUrl.length > MAX_URL_LENGTH) return null;
  if (!rawUrl.startsWith('/') || rawUrl.startsWith('//')) return null;
  if (/[\u0000-\u001f\u007f\\#]/.test(rawUrl)) return null;
  if (/%2f|%5c/i.test(rawUrl)) return null;
  const queryIndex = rawUrl.indexOf('?');
  const rawPath = queryIndex < 0 ? rawUrl : rawUrl.slice(0, queryIndex);
  let pathname;
  try {
    pathname = decodeURIComponent(rawPath);
  } catch {
    return null;
  }
  if (!pathname.startsWith('/') || pathname.startsWith('//')) return null;
  if (/[\u0000-\u001f\u007f\\]/.test(pathname)) return null;
  const segments = pathname.split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;
  return { pathname, rawTarget: rawUrl };
}

function selectUpstreamName(route, request) {
  if (!Array.isArray(route.backends) || route.backends.length === 0) return route.upstream;
  const totalWeight = route.backends.reduce((sum, item) => sum + item.weight, 0);
  if (totalWeight < 1) return route.backends[0].upstream;
  const cookie = String(request.headers.cookie ?? '');
  const session = /(?:^|;\s*)(?:__Host-)?gurach_session=([^;]+)/.exec(cookie)?.[1];
  const key = session || String(request.headers['x-gurach-request'] ?? '') || peerAddress(request.socket);
  const digest = createHash('sha256').update(key).digest();
  let bucket = digest.readUInt32BE(0) % totalWeight;
  for (const backend of route.backends) {
    if (bucket < backend.weight) return backend.upstream;
    bucket -= backend.weight;
  }
  return route.backends[route.backends.length - 1].upstream;
}

function requestHasBody(request) {
  const length = request.headers['content-length'];
  const transfer = request.headers['transfer-encoding'];
  if (transfer !== undefined) return true;
  if (length === undefined) return false;
  if (!/^\d+$/.test(String(length))) return true;
  return Number(length) > 0;
}

export async function createIngressProxy(rawConfig, options = {}) {
  const config = validateIngressConfig(rawConfig);
  const logger = options.logger ?? { info() {}, warn() {}, error() {} };
  const now = options.now ?? (() => new Date());
  const edgeSecret = readPrivateSecretFile(config.edgeSecretFile, 'ingress edge secret');
  const certificates = new CertificateManager({
    certificates: config.tls.certificates,
    renewalCheckIntervalMs: config.tls.renewalCheckIntervalMs,
    now,
    logger,
  });
  const hstsHeader = config.tls.hsts.enabled
    ? `max-age=${config.tls.hsts.maxAgeSeconds}${config.tls.hsts.includeSubDomains ? '; includeSubDomains' : ''}${config.tls.hsts.preload ? '; preload' : ''}`
    : null;
  const hosts = new Set(config.tls.certificates.map((entry) => entry.host));
  const agents = [];
  const buildUpstream = (name, upstream) => {
    const requestOptions = {
      protocol: `${upstream.protocol}:`,
      hostname: upstream.host,
      port: upstream.port,
      rejectUnauthorized: true,
    };
    if (upstream.protocol === 'https') {
      requestOptions.ca = readMaterial(upstream.caFile, { label: `upstream ${name} CA` });
      requestOptions.servername = upstream.serverName;
      if (upstream.clientCertFile) {
        requestOptions.cert = readMaterial(upstream.clientCertFile, { label: `upstream ${name} client certificate` });
        requestOptions.key = readMaterial(upstream.clientKeyFile, { isPrivate: true, label: `upstream ${name} client key` });
      }
    }
    const Agent = upstream.protocol === 'https' ? https.Agent : http.Agent;
    const agent = new Agent({
      keepAlive: true,
      maxSockets: config.limits.maxConcurrentRequests,
      maxFreeSockets: config.limits.maxConcurrentRequests,
    });
    return {
      agent,
      entry: {
        protocol: upstream.protocol,
        request: upstream.protocol === 'https' ? https.request : http.request,
        options: { ...requestOptions, agent },
        host: upstream.host,
        port: upstream.port,
        serverName: upstream.serverName,
        clientCertificate: Boolean(upstream.clientCertFile),
        configKey: JSON.stringify(upstream),
      },
    };
  };
  let upstreams = new Map();
  for (const [name, upstream] of Object.entries(config.upstreams)) {
    const built = buildUpstream(name, upstream);
    agents.push(built.agent);
    upstreams.set(name, built.entry);
  }

  let activeRequests = 0;

  const baseHeaders = (secure) => ({
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(secure && hstsHeader ? { 'strict-transport-security': hstsHeader } : {}),
  });

  const sendJson = (response, secure, status, code, extraHeaders = {}, method = 'GET') => {
    if (response.writableEnded || response.destroyed) return;
    const body = JSON.stringify({ error: { code } });
    const headers = {
      ...baseHeaders(secure),
      'content-type': 'application/json; charset=utf-8',
      'content-length': String(Buffer.byteLength(body)),
      ...extraHeaders,
    };
    if (response.headersSent) {
      response.destroy();
      return;
    }
    response.writeHead(status, headers);
    response.end(method === 'HEAD' ? undefined : body);
  };

  const requestIdFor = (request) => {
    const supplied = request.headers['x-request-id'];
    return typeof supplied === 'string' && REQUEST_ID.test(supplied) ? supplied : randomUUID();
  };

  const handleRequest = (request, response, secure) => {
    const method = String(request.method ?? 'GET').toUpperCase();
    const requestId = requestIdFor(request);
    response.setHeader('x-request-id', requestId);
    const release = () => {
      activeRequests = Math.max(0, activeRequests - 1);
    };
    if (activeRequests >= config.limits.maxConcurrentRequests) {
      sendJson(response, secure, 503, 'INGRESS_BUSY', { 'retry-after': '1' }, method);
      logger.warn?.('ingress.busy', { requestId });
      return;
    }
    activeRequests += 1;
    response.once('close', release);

    const rejectMethod = () => {
      sendJson(response, secure, 405, 'METHOD_NOT_ALLOWED', { allow: STANDARD_METHODS }, method);
    };
    if (method === 'CONNECT' || method === 'TRACE') return rejectMethod();
    if (request.headers.upgrade !== undefined) {
      sendJson(response, secure, 501, 'UPGRADE_NOT_SUPPORTED', {}, method);
      return;
    }
    if (String(request.headers['early-data'] ?? '').trim() === '1') {
      sendJson(response, secure, 425, 'TOO_EARLY', {}, method);
      logger.warn?.('ingress.early_data_rejected', { requestId });
      return;
    }
    const target = parseRequestTarget(request.url);
    if (!target) {
      sendJson(response, secure, 400, 'BAD_REQUEST', {}, method);
      return;
    }
    const host = parseHostHeader(request.headers.host);
    if (!host || !hosts.has(host.hostname)) {
      sendJson(response, secure, 421, 'MISDIRECTED_REQUEST', {}, method);
      return;
    }
    if (secure) {
      const sni = typeof request.socket?.servername === 'string' ? request.socket.servername.toLowerCase() : null;
      if (!sni || sni !== host.hostname) {
        sendJson(response, secure, 421, 'MISDIRECTED_REQUEST', {}, method);
        return;
      }
    }
    const match = matchRoute(config, { host: host.hostname, pathname: target.pathname, method });
    if (!match.pathMatched) {
      sendJson(response, secure, 404, 'NOT_FOUND', {}, method);
      return;
    }
    if (!match.methodAllowed || !match.route) {
      sendJson(response, secure, 405, 'METHOD_NOT_ALLOWED', { allow: match.allowedMethods.join(', ') }, method);
      return;
    }
    const route = match.route;
    if (route.action === 'reject') {
      sendJson(response, secure, route.status, 'NOT_FOUND', {}, method);
      return;
    }
    const maxBody = route.maxRequestBodyBytes;
    const declaredLength = request.headers['content-length'];
    if (declaredLength !== undefined && !/^\d+$/.test(String(declaredLength))) {
      sendJson(response, secure, 400, 'BAD_REQUEST', {}, method);
      return;
    }
    if (declaredLength !== undefined && Number(declaredLength) > maxBody) {
      sendJson(response, secure, 413, 'PAYLOAD_TOO_LARGE', { connection: 'close' }, method);
      logger.warn?.('ingress.body_limit', { requestId, route: route.id });
      return;
    }
    if (maxBody === 0 && requestHasBody(request)) {
      sendJson(response, secure, 413, 'PAYLOAD_TOO_LARGE', { connection: 'close' }, method);
      logger.warn?.('ingress.body_limit', { requestId, route: route.id });
      return;
    }

    const connectionTokens = new Set(
      String(request.headers.connection ?? '')
        .split(',')
        .map((token) => token.trim().toLowerCase())
        .filter(Boolean),
    );
    const dropped = new Set([
      ...HOP_BY_HOP,
      ...connectionTokens,
      'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-forwarded-port',
      'x-real-ip', 'x-gurach-edge-secret', 'x-gurach-boundary', 'x-gurach-cache-secret',
    ]);
    const outgoingHeaders = {};
    for (const [rawName, rawValue] of Object.entries(request.headers)) {
      if (rawValue === undefined) continue;
      const name = rawName.toLowerCase();
      if (name === 'host' || dropped.has(name)) continue;
      if (name.startsWith('x-gurach-') && name !== 'x-gurach-request') continue;
      outgoingHeaders[name] = Array.isArray(rawValue) ? rawValue.join(', ') : String(rawValue);
    }
    const peer = peerAddress(request.socket);
    outgoingHeaders.host = request.headers.host;
    outgoingHeaders['x-real-ip'] = peer;
    outgoingHeaders['x-forwarded-for'] = peer;
    outgoingHeaders['x-forwarded-proto'] = 'https';
    outgoingHeaders['x-gurach-edge-secret'] = edgeSecret;
    outgoingHeaders['x-request-id'] = requestId;

    const upstreamName = selectUpstreamName(route, request);
    const upstream = upstreams.get(upstreamName);
    if (!upstream) {
      sendJson(response, secure, 502, 'BAD_GATEWAY', { connection: 'close' }, method);
      logger.warn?.('ingress.upstream_missing', { requestId, route: route.id, upstream: upstreamName });
      return;
    }
    const startedAt = process.hrtime.bigint();
    let requestLogged = false;
    const logProxiedRequest = (status) => {
      if (requestLogged) return;
      requestLogged = true;
      logger.info?.('ingress.request', {
        requestId,
        method,
        route: route.id,
        upstream: upstreamName,
        status,
        durationMs: Number(((Number(process.hrtime.bigint() - startedAt)) / 1e6).toFixed(2)),
      });
    };
    let upstreamResponse = null;
    let upstreamRequest = null;
    let idleTimer = null;
    let timedOut = false;
    let responded = false;
    let clientClosed = false;
    let receivedBytes = 0;
    let bodyLimitReached = false;
    let bodyLimitHandled = false;

    const clearTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
    };
    // A client can disconnect before upstream headers arrive. pipeline() throws
    // ERR_STREAM_UNABLE_TO_PIPE synchronously if its destination is destroyed,
    // so close both stream directions per request and guard the response pipe.
    const abortUpstream = () => {
      clearTimer();
      if (upstreamResponse && !upstreamResponse.destroyed) upstreamResponse.destroy();
      if (upstreamRequest && !upstreamRequest.destroyed) upstreamRequest.destroy();
    };
    const noteClientClosed = () => {
      if (clientClosed) return;
      clientClosed = true;
      abortUpstream();
    };
    const noteClientError = () => {
      if (!response.writableFinished) noteClientClosed();
    };
    response.on('error', noteClientError);
    response.once('close', () => {
      clearTimer();
      if (!response.writableFinished) noteClientClosed();
    });
    request.on('error', noteClientError);
    request.on('aborted', noteClientClosed);
    request.on('close', () => {
      if (!request.complete) noteClientClosed();
    });
    const armTimer = () => {
      clearTimer();
      idleTimer = setTimeout(() => {
        timedOut = true;
        if (upstreamRequest && !upstreamRequest.destroyed) upstreamRequest.destroy();
        if (!response.headersSent) {
          responded = true;
          sendJson(response, secure, 504, 'GATEWAY_TIMEOUT', { connection: 'close' }, method);
        } else if (!response.writableEnded) {
          response.destroy();
        }
        logger.warn?.('ingress.upstream_timeout', { requestId, route: route.id });
      }, config.limits.upstreamTimeoutMs);
      idleTimer.unref?.();
    };
    const failUpstream = (status, code) => {
      if (responded) return;
      responded = true;
      if (!response.headersSent) {
        sendJson(response, secure, status, code, status >= 500 ? { connection: 'close' } : {}, method);
      } else if (!response.writableEnded) {
        response.destroy();
      }
    };
    const handleBodyLimit = () => {
      if (bodyLimitHandled) return;
      bodyLimitHandled = true;
      clearTimer();
      responded = true;
      if (!response.headersSent) {
        sendJson(response, secure, 413, 'PAYLOAD_TOO_LARGE', { connection: 'close' }, method);
      }
      upstreamRequest?.destroy();
      logger.warn?.('ingress.body_limit', { requestId, route: route.id });
    };

    armTimer();
    upstreamRequest = upstream.request({
      ...upstream.options,
      method,
      path: target.rawTarget,
      headers: outgoingHeaders,
    });
    upstreamRequest.on('response', (incoming) => {
      if (responded || clientClosed || response.destroyed || response.writableEnded) {
        clearTimer();
        incoming.destroy();
        return;
      }
      upstreamResponse = incoming;
      responded = true;
      armTimer();
      const responseConnection = new Set(
        String(incoming.headers.connection ?? '')
          .split(',')
          .map((token) => token.trim().toLowerCase())
          .filter(Boolean),
      );
      const responseHeaders = {};
      for (const [rawName, rawValue] of Object.entries(incoming.headers)) {
        if (rawValue === undefined) continue;
        const name = rawName.toLowerCase();
        if (HOP_BY_HOP.has(name) || responseConnection.has(name) || name === 'strict-transport-security') continue;
        responseHeaders[name] = rawValue;
      }
      if (hstsHeader && secure) responseHeaders['strict-transport-security'] = hstsHeader;
      if (!responseHeaders['x-content-type-options']) responseHeaders['x-content-type-options'] = 'nosniff';
      if (!responseHeaders['x-request-id']) responseHeaders['x-request-id'] = requestId;
      if (clientClosed || response.destroyed || response.writableEnded) {
        clearTimer();
        incoming.destroy();
        return;
      }
      const upstreamStatus = incoming.statusCode ?? 502;
      response.writeHead(upstreamStatus, responseHeaders);
      response.once('finish', () => logProxiedRequest(upstreamStatus));
      incoming.on('data', armTimer);
      incoming.on('end', clearTimer);
      incoming.on('error', clearTimer);
      try {
        pipeline(incoming, response, (error) => {
          clearTimer();
          if (error && !response.writableEnded && !response.destroyed) response.destroy();
        });
      } catch {
        clearTimer();
        incoming.destroy();
        upstreamRequest.destroy();
        if (!response.destroyed) response.destroy();
      }
    });
    upstreamRequest.on('error', (error) => {
      if (bodyLimitReached || error?.code === 'BODY_LIMIT') {
        handleBodyLimit();
        return;
      }
      clearTimer();
      if (clientClosed || timedOut || responded) return;
      failUpstream(502, 'BAD_GATEWAY');
      logger.warn?.('ingress.upstream_error', { requestId, route: route.id });
    });
    upstreamRequest.on('close', () => {
      if (!upstreamResponse) clearTimer();
    });

    if (maxBody === 0) {
      request.resume();
      upstreamRequest.end();
      return;
    }
    const limiter = new Transform({
      transform(chunk, _encoding, callback) {
        receivedBytes += chunk.length;
        if (receivedBytes > maxBody) {
          bodyLimitReached = true;
          const error = new Error('Request body exceeds route limit');
          error.code = 'BODY_LIMIT';
          callback(error);
          return;
        }
        callback(null, chunk);
      },
    });
    try {
      pipeline(request, limiter, upstreamRequest, (error) => {
        if (!error) return;
        if (error.code === 'BODY_LIMIT' || bodyLimitReached) {
          handleBodyLimit();
        } else if (!clientClosed && !upstreamResponse && !response.headersSent && !request.aborted && !response.destroyed) {
          failUpstream(502, 'BAD_GATEWAY');
        }
      });
    } catch {
      clearTimer();
      limiter.destroy();
      upstreamRequest.destroy();
      if (!clientClosed && !response.destroyed && !response.headersSent) failUpstream(502, 'BAD_GATEWAY');
    }
  };

  const rejectRaw = (socket, status, reason) => {
    if (!socket || socket.destroyed) return;
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  };
  const httpsServer = https.createServer({
    SNICallback(servername, callback) {
      const context = certificates.getContext(servername);
      if (!context) {
        callback(new Error('Unknown TLS server name'));
        return;
      }
      callback(null, context);
    },
    minVersion: config.tls.minVersion,
    maxVersion: config.tls.maxVersion,
    ALPNProtocols: ['http/1.1'],
    maxHeaderSize: config.limits.maxHeaderBytes,
    requestTimeout: config.limits.requestTimeoutMs,
    headersTimeout: Math.min(config.limits.requestTimeoutMs, 30_000),
    keepAliveTimeout: 5_000,
  }, (request, response) => handleRequest(request, response, true));
  httpsServer.maxConnections = config.limits.maxConnections;
  httpsServer.on('tlsClientError', () => {
    logger.warn?.('ingress.tls_client_error');
  });
  httpsServer.on('connect', (_request, socket) => rejectRaw(socket, 405, 'Method Not Allowed'));
  httpsServer.on('upgrade', (_request, socket) => rejectRaw(socket, 501, 'Upgrade Not Supported'));

  const listen = (server, host, port) => new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      if (!address || typeof address === 'string') reject(new Error('Listener did not expose a TCP address'));
      else resolve({ host, port: address.port });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  let httpServer = null;
  let httpsAddress;
  let httpAddress = null;
  try {
    httpsAddress = await listen(httpsServer, config.listeners.https.host, config.listeners.https.port);
    if (config.listeners.http) {
      const httpsPublicPort = httpsAddress.port;
      httpServer = http.createServer((request, response) => {
        const method = String(request.method ?? 'GET').toUpperCase();
        const requestId = requestIdFor(request);
        response.setHeader('x-request-id', requestId);
        if (method === 'CONNECT' || method === 'TRACE') {
          sendJson(response, false, 405, 'METHOD_NOT_ALLOWED', { allow: STANDARD_METHODS }, method);
          return;
        }
        if (request.headers.upgrade !== undefined) {
          sendJson(response, false, 501, 'UPGRADE_NOT_SUPPORTED', {}, method);
          return;
        }
        const target = parseRequestTarget(request.url);
        if (!target) {
          sendJson(response, false, 400, 'BAD_REQUEST', {}, method);
          return;
        }
        const host = parseHostHeader(request.headers.host);
        if (!host || !hosts.has(host.hostname)) {
          sendJson(response, false, 421, 'MISDIRECTED_REQUEST', {}, method);
          return;
        }
        const portSuffix = httpsPublicPort === 443 ? '' : `:${httpsPublicPort}`;
        response.writeHead(308, {
          ...baseHeaders(false),
          location: `https://${host.hostname}${portSuffix}${target.rawTarget}`,
          'content-length': '0',
          connection: 'close',
        });
        response.end();
        request.resume();
      });
      httpServer.maxConnections = config.limits.maxConnections;
      httpServer.on('connect', (_request, socket) => rejectRaw(socket, 405, 'Method Not Allowed'));
      httpServer.on('upgrade', (_request, socket) => rejectRaw(socket, 501, 'Upgrade Not Supported'));
      httpAddress = await listen(httpServer, config.listeners.http.host, config.listeners.http.port);
    }
    certificates.startWatching();
  } catch (error) {
    certificates.stopWatching();
    httpsServer.close();
    httpServer?.close();
    for (const agent of agents) agent.destroy();
    throw error;
  }

  const closeServer = (server) => new Promise((resolve) => {
    if (!server || !server.listening) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      server.closeAllConnections?.();
      finish();
    }, config.limits.shutdownTimeoutMs);
    timer.unref?.();
    server.close(finish);
    server.closeIdleConnections?.();
  });

  return {
    config,
    addresses: { https: httpsAddress, http: httpAddress },
    exposure: describeExposure(config),
    reloadCertificates: () => certificates.reload(),
    reloadConfig: (nextRawConfig) => {
      const updated = validateIngressConfig(nextRawConfig);
      for (const key of ['version', 'environment', 'listeners', 'tls', 'edgeSecretFile', 'internalPolicy', 'limits']) {
        if (JSON.stringify(updated[key]) !== JSON.stringify(config[key])) {
          throw new IngressConfigError(`Ingress reload cannot change ${key}`);
        }
      }
      const nextUpstreams = new Map();
      const newAgents = [];
      try {
        for (const [name, upstream] of Object.entries(updated.upstreams)) {
          const existing = upstreams.get(name);
          if (existing && existing.configKey === JSON.stringify(upstream)) {
            nextUpstreams.set(name, existing);
            continue;
          }
          const built = buildUpstream(name, upstream);
          newAgents.push(built.agent);
          nextUpstreams.set(name, built.entry);
        }
      } catch (error) {
        for (const agent of newAgents) agent.destroy();
        throw error;
      }
      const retainedEntries = new Set(nextUpstreams.values());
      const retiredAgents = [];
      for (const entry of upstreams.values()) {
        if (!retainedEntries.has(entry)) retiredAgents.push(entry.agent);
      }
      for (const agent of newAgents) agents.push(agent);
      upstreams = nextUpstreams;
      config.upstreams = updated.upstreams;
      config.routes = updated.routes;
      if (retiredAgents.length) {
        const graceMs = Math.min(120_000, Math.max(config.limits.upstreamTimeoutMs, config.limits.requestTimeoutMs) + 1000);
        const timer = setTimeout(() => {
          for (const agent of retiredAgents) agent.destroy();
        }, graceMs);
        timer.unref?.();
      }
      return { ok: true, routes: config.routes.length, upstreams: upstreams.size };
    },
    certificateStatus: (at) => certificates.status(at ?? now()),
    async close() {
      certificates.stopWatching();
      await Promise.all([closeServer(httpsServer), closeServer(httpServer)]);
      for (const agent of agents) agent.destroy();
    },
  };
}
