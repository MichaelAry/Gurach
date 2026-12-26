import assert from 'node:assert/strict';
import test from 'node:test';
import {
  allocateStandPorts,
  assertStandEnv,
  createStandEnv,
  formatEnv,
  parseEnv,
  parseFieldKeyringBase64,
  publicStandState,
  validateStandEnv,
} from './lib/stand-config.mjs';

const name = 'staging-test01';
const nodeImage = 'node:24.21.0-bookworm-slim@sha256:' + 'a'.repeat(64);
const mongoImage = 'mongo@sha256:' + 'b'.repeat(64);
const sourceRevision = 'c'.repeat(40);

async function validEnv(overrides = {}) {
  const ports = await allocateStandPorts();
  return createStandEnv(name, { nodeImage, mongoImage, sourceRevision, ...ports, overrides });
}

test('generates a valid, self-consistent stand configuration with independent keys', async () => {
  const env = await validEnv();
  assert.deepEqual(validateStandEnv(env), []);
  const secrets = [
    env.GURACH_MONGO_KEY,
    env.GURACH_MONGO_ROOT_PASSWORD,
    env.GURACH_MONGO_APP_PASSWORD,
    env.GURACH_MONGO_MIGRATOR_PASSWORD,
    env.GURACH_INITIAL_PASSWORD,
    env.GURACH_CACHE_SECRET,
    env.GURACH_BFF_PROXY_SECRET,
    env.GURACH_EDGE_PROXY_SECRET,
    env.GURACH_FIELD_KEYRING_B64,
  ];
  assert.equal(new Set(secrets).size, secrets.length);
  assert.match(env.GURACH_WEB_ORIGIN, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(env.GURACH_API_PUBLIC_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.match(env.GURACH_STAND_ID, /^[a-f0-9]{32}$/);
  assert.equal(parseFieldKeyringBase64(env.GURACH_FIELD_KEYRING_B64).active, 'v1');
  assert.deepEqual(parseEnv(formatEnv(env)), env);
  const state = publicStandState(name, env, { stateDir: '/tmp/state', envFile: '/tmp/state/stand.env', stateFile: '/tmp/state/state.json' });
  assert.equal(state.id, env.GURACH_STAND_ID);
  assert.equal(state.version, 2);
});

test('rejects mismatched or incomplete addresses before startup', async () => {
  const env = await validEnv();
  assert.ok(validateStandEnv({ ...env, GURACH_API_PUBLIC_URL: 'http://127.0.0.1:1' }).some((e) => e.includes('GURACH_API_PUBLIC_URL')));
  assert.ok(validateStandEnv({ ...env, GURACH_WEB_ORIGIN: 'http://0.0.0.0:1' }).some((e) => e.includes('GURACH_WEB_ORIGIN')));
  assert.ok(validateStandEnv({ ...env, GURACH_CORS_ORIGINS: 'http://localhost:3000' }).some((e) => e.includes('GURACH_CORS_ORIGINS')));
  assert.ok(validateStandEnv({ ...env, GURACH_API_INTERNAL_URL: 'http://127.0.0.1:5000' }).some((e) => e.includes('GURACH_API_INTERNAL_URL')));
  assert.ok(validateStandEnv({ ...env, GURACH_WEB_PORT: env.GURACH_API_PORT }).some((e) => e.includes('must differ')));
  assert.ok(validateStandEnv({ ...env, GURACH_API_PORT: '5000', GURACH_API_PUBLIC_URL: 'http://127.0.0.1:5000' }).some((e) => e.includes('reserved')));
  const { GURACH_CACHE_SECRET: _, ...withoutSecret } = env;
  assert.ok(validateStandEnv(withoutSecret).some((e) => e.includes('GURACH_CACHE_SECRET is required')));
  const { GURACH_FIELD_KEYRING_B64: __, ...withoutKeyring } = env;
  assert.ok(validateStandEnv(withoutKeyring).some((e) => e.includes('GURACH_FIELD_KEYRING_B64 is required')));
  const { GURACH_MONGO_MIGRATOR_PASSWORD: ___, ...withoutMigrator } = env;
  assert.ok(validateStandEnv(withoutMigrator).some((e) => e.includes('GURACH_MONGO_MIGRATOR_PASSWORD is required')));
  assert.ok(validateStandEnv({ ...env, GURACH_NODE_IMAGE: 'node:24-bookworm-slim' }).some((e) => e.includes('GURACH_NODE_IMAGE')));
  assert.ok(validateStandEnv({ ...env, GURACH_MONGO_IMAGE: 'mongo:latest' }).some((e) => e.includes('GURACH_MONGO_IMAGE')));
  assert.ok(validateStandEnv({ ...env, GURACH_SOURCE_REVISION: 'short' }).some((e) => e.includes('GURACH_SOURCE_REVISION')));
  assert.ok(validateStandEnv({ ...env, GURACH_MONGO_MIGRATOR_PASSWORD: env.GURACH_MONGO_APP_PASSWORD }).some((e) => e.includes('independent')));
});

test('rejects shared keys, weak secrets, external integrations and unsafe resources', async () => {
  const env = await validEnv();
  assert.ok(validateStandEnv({ ...env, GURACH_BFF_PROXY_SECRET: env.GURACH_CACHE_SECRET }).some((e) => e.includes('independent')));
  assert.ok(validateStandEnv({ ...env, GURACH_MONGO_KEY: 'short' }).some((e) => e.includes('GURACH_MONGO_KEY')));
  assert.ok(validateStandEnv({ ...env, GURACH_INITIAL_PASSWORD: 'short' }).some((e) => e.includes('GURACH_INITIAL_PASSWORD')));
  for (const key of ['LASTFM_API_KEY', 'THEAUDIODB_API_KEY', 'DISCOGS_TOKEN', 'RECOVERY_DELIVERY_URL', 'RECOVERY_DELIVERY_SECRET']) {
    assert.ok(validateStandEnv({ ...env, [key]: 'configured' }).some((e) => e.includes(key)));
  }
  assert.ok(validateStandEnv({ ...env, PUBLIC_REGISTRATION_ENABLED: 'true' }).some((e) => e.includes('PUBLIC_REGISTRATION_ENABLED')));
  assert.ok(validateStandEnv({ ...env, GURACH_STAND_API_CPUS: '0' }).some((e) => e.includes('GURACH_STAND_API_CPUS')));
  assert.ok(validateStandEnv({ ...env, GURACH_STAND_API_MEM: '32m' }).some((e) => e.includes('GURACH_STAND_API_MEM')));
  assert.ok(validateStandEnv({ ...env, GURACH_STAND_API_PIDS: '8' }).some((e) => e.includes('GURACH_STAND_API_PIDS')));
  assert.ok(validateStandEnv({ ...env, GURACH_SHUTDOWN_DRAIN_DELAY_MS: '20000' }).some((e) => e.includes('SHUTDOWN_DRAIN_DELAY_MS')));
  assert.ok(validateStandEnv({ ...env, GURACH_FIELD_KEYRING_B64: Buffer.from('{}').toString('base64') }).some((e) => e.includes('GURACH_FIELD_KEYRING_B64')));
  assert.ok(validateStandEnv({ ...env, GURACH_STAND_ID: 'not-hex' }).some((e) => e.includes('GURACH_STAND_ID')));
  assert.ok(validateStandEnv({ ...env, GURACH_FIELD_KEYRING_B64: env.GURACH_CACHE_SECRET }).some((e) => e.includes('GURACH_FIELD_KEYRING_B64')));
  assert.throws(() => assertStandEnv({ ...env, GURACH_STAND_PROJECT: 'gurach' }), /invalid/);
});

test('rejects unsafe names and non-unique resources', async () => {
  const env = await validEnv();
  for (const badName of ['ab', 'BadName', '-leading', 'two_words', 'a'.repeat(25)]) {
    const ports = await allocateStandPorts();
    const candidate = createStandEnv('valid-name', { nodeImage, mongoImage, sourceRevision, ...ports });
    assert.ok(validateStandEnv({ ...candidate, GURACH_STAND_NAME: badName }).some((e) => e.includes('GURACH_STAND_NAME')));
  }
  const ports = await allocateStandPorts();
  assert.equal(ports.apiPort !== ports.webPort, true);
  const renamed = createStandEnv(name, { nodeImage, mongoImage, sourceRevision, ...ports, overrides: {
    GURACH_API_IMAGE: 'gurach-api:local',
  } });
  assert.ok(validateStandEnv(renamed).some((e) => e.includes('GURACH_API_IMAGE')));
  assert.ok(validateStandEnv({ ...env, GURACH_STAND_NETWORK: 'default' }).some((e) => e.includes('GURACH_STAND_NETWORK')));
});

test('builds opt-in TLS mode with separate ingress ports and strict origins', async () => {
  const ports = await allocateStandPorts([], true);
  const env = createStandEnv(name, {
    nodeImage, mongoImage, sourceRevision, ...ports, mode: 'tls', ingressUid: 1001, ingressGid: 1001,
  });
  assert.deepEqual(validateStandEnv(env), []);
  const origin = `https://app.${name}.gurach.test:${ports.httpsPort}`;
  assert.equal(env.GURACH_STAND_MODE, 'tls');
  assert.equal(env.GURACH_WEB_ORIGIN, origin);
  assert.equal(env.GURACH_API_PUBLIC_URL, origin);
  assert.equal(env.GURACH_CORS_ORIGINS, origin);
  assert.equal(env.GURACH_INGRESS_PORT, String(ports.httpsPort));
  assert.equal(env.GURACH_INGRESS_HTTP_PORT, String(ports.httpPort));
  const state = publicStandState(name, env, {
    stateDir: '/tmp/state', envFile: '/tmp/state/stand.env', stateFile: '/tmp/state/state.json',
    ingressDir: '/tmp/ingress',
  });
  assert.equal(state.mode, 'tls');
  assert.equal(state.ingress.publicHost, `app.${name}.gurach.test`);
  assert.equal(state.ingress.httpsPort, ports.httpsPort);
  assert.equal(state.urls.apiLive, 'http://api:5000/health/live');
  assert.ok(validateStandEnv({ ...env, GURACH_CORS_ORIGINS: `http://127.0.0.1:${ports.webPort}` })
    .some((e) => e.includes('GURACH_CORS_ORIGINS')));
  assert.ok(validateStandEnv({ ...env, GURACH_INGRESS_PORT: env.GURACH_API_PORT })
    .some((e) => e.includes('must differ')));
  assert.ok(validateStandEnv({ ...env, GURACH_INGRESS_UID: '0' })
    .some((e) => e.includes('GURACH_INGRESS_UID')));
  assert.ok(validateStandEnv({ ...env, GURACH_INGRESS_PUBLIC_HOST: 'prod04.example.com' })
    .some((e) => e.includes('.test')));
});
