#!/usr/bin/env node
// Minimal streaming HTTPS reverse proxy used ONLY by isolated local media
// verification. It never serves files from disk and forwards every method,
// path, query, Range/HEAD header and body to one loopback upstream.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { request as upstreamRequest } from 'node:http';

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) return fallback;
  const value = process.argv[index + 1];
  if (!value) throw new Error(`--${name} requires a value`);
  return value;
}

const port = Number(arg('port', process.env.PROD16_PROXY_PORT ?? '5717'));
const host = arg('host', '127.0.0.1');
const upstream = arg('upstream', process.env.GURACH_API_UPSTREAM ?? 'http://127.0.0.1:5716');
const certPath = arg('cert', process.env.PROD16_PROXY_CERT);
const keyPath = arg('key', process.env.PROD16_PROXY_KEY);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid proxy port');
if (!certPath || !keyPath) throw new Error('--cert and --key are required');
const target = new URL(upstream);
if (target.protocol !== 'http:' || !['127.0.0.1', 'localhost', '::1'].includes(target.hostname)) {
  throw new Error('Local verification proxy upstream must be loopback HTTP');
}

const server = createServer({
  key: readFileSync(keyPath),
  cert: readFileSync(certPath),
}, (incoming, outgoing) => {
  const headers = { ...incoming.headers, host: `${target.hostname}:${target.port || 80}` };
  const forwarded = upstreamRequest({
    hostname: target.hostname,
    port: target.port || 80,
    method: incoming.method,
    path: incoming.url,
    headers,
  }, (response) => {
    // Preserve status and headers as-is; stream bytes without buffering so
    // Range, HEAD and long audio bodies keep their semantics.
    outgoing.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(outgoing);
  });
  forwarded.on('error', () => {
    if (!outgoing.headersSent) outgoing.writeHead(502, { 'content-type': 'text/plain' });
    outgoing.end();
  });
  incoming.on('aborted', () => forwarded.destroy());
  incoming.pipe(forwarded);
});

server.listen(port, host, () => {
  const address = server.address();
  process.stdout.write(`local-https-proxy listening https://${address.address}:${address.port} -> ${target.origin}\n`);
});
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => server.close(() => process.exit(0)));
}
