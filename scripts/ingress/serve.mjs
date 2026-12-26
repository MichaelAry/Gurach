#!/usr/bin/env node
// CLI wrapper for the standalone ingress proxy interface. Run only with a
// reviewed local-stand or production config; never prints secrets or headers.
import { loadIngressConfig } from './config.mjs';
import { createIngressProxy } from './proxy.mjs';

function parseArguments(argv) {
  if (argv.length !== 2 || argv[0] !== '--config' || !argv[1]) {
    throw new Error('Usage: node scripts/ingress/serve.mjs --config <path>');
  }
  return { configPath: argv[1] };
}

const log = (event, fields = {}) => {
  process.stderr.write(`${JSON.stringify({ event, ...fields })}\n`);
};
const logger = {
  info(event, fields = {}) { log(event, fields); },
  warn(event, fields = {}) { log(event, fields); },
  error(event, fields = {}) { log(event, fields); },
};

try {
  const { configPath } = parseArguments(process.argv.slice(2));
  const config = loadIngressConfig(configPath);
  const proxy = await createIngressProxy(config, { logger });
  const certificateStatus = proxy.certificateStatus();
  process.stdout.write(`${JSON.stringify({
    event: 'ingress.started',
    environment: config.environment,
    addresses: proxy.addresses,
    exposure: proxy.exposure,
    certificates: certificateStatus.certificates.map((item) => ({
      host: item.host,
      serialNumber: item.serialNumber,
      validTo: item.validTo,
      alerts: item.alerts,
    })),
  })}\n`);

  process.on('SIGHUP', () => {
    const result = proxy.reloadCertificates();
    let routes = { ok: false };
    let routeError = null;
    try {
      const nextConfig = loadIngressConfig(configPath);
      routes = proxy.reloadConfig(nextConfig);
    } catch (error) {
      routeError = error?.name === 'IngressConfigError' ? error.message : 'ROUTE_CONFIG_RELOAD_FAILED';
    }
    log('ingress.reload_requested', {
      ok: result.ok && routes.ok,
      changed: result.changed,
      routes: routes.ok,
      ...(routes.ok ? { routeCount: routes.routes, upstreamCount: routes.upstreams } : {}),
      error: result.ok ? routeError : result.error?.code ?? 'unknown',
    });
  });
  let closing = false;
  const shutdown = async (signal) => {
    if (closing) return;
    closing = true;
    log('ingress.stopping', { signal });
    try {
      await proxy.close();
      process.exitCode = 0;
    } catch {
      process.exitCode = 1;
    }
  };
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
} catch (error) {
  const safeCode = error?.name === 'IngressConfigError' || error?.name === 'CertificateError'
    ? error.message
    : 'ingress startup failed';
  process.stderr.write(`${JSON.stringify({ event: 'ingress.failed', error: safeCode })}\n`);
  process.exitCode = 1;
}
