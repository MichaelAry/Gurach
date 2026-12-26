import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  isLocalTestHost, validateLocalAttachOrigin, validatePrepareSnapshot, validateStandTarget,
} from './lib/prod22-guard.mjs';

const root = '/workspace/gurach';
const name = 'prod22-stand';
const project = `gurach-stand-${name}`;
const revision = 'a'.repeat(40);

function fixture() {
  const stateDir = `${root}/.local/stand/${name}`;
  const ingressDir = `${root}/.local/ingress/${name}`;
  const state = {
    version: 2,
    id: '0123456789abcdef0123456789abcdef',
    mode: 'tls',
    name,
    project,
    network: `${project}_stand`,
    ports: { api: 45195, web: 39235 },
    urls: {
      apiPublic: 'https://app.prod22-stand.gurach.test:46093',
      apiInternal: 'http://api:5000',
      webOrigin: 'https://app.prod22-stand.gurach.test:46093',
      cacheEvent: 'http://client:3000/api/internal/cache-events',
    },
    images: { api: `${project}-api:local`, client: `${project}-client:local` },
    sourceRevision: revision,
    volumes: { database: `${project}_database`, media: `${project}_media` },
    stateDir,
    envFile: `${stateDir}/stand.env`,
    stateFile: `${stateDir}/state.json`,
    ingress: {
      publicHost: `app.${name}.gurach.test`,
      publicOrigin: 'https://app.prod22-stand.gurach.test:46093',
      httpsPort: 46093,
      httpPort: 43549,
      ingressDir,
      configFile: `${ingressDir}/ingress.config.json`,
      edgeSecretFile: `${ingressDir}/edge.secret`,
      caCertFile: `${ingressDir}/pki/ca/ca.crt`,
      certFile: `${ingressDir}/pki/public-app/leaf.crt`,
      keyFile: `${ingressDir}/pki/public-app/leaf.key`,
    },
  };
  const env = {
    GURACH_STAND_NAME: name,
    GURACH_STAND_ID: state.id,
    GURACH_STAND_PROJECT: project,
    GURACH_STAND_MODE: 'tls',
    GURACH_STAND_NETWORK: `${project}_stand`,
    GURACH_SOURCE_REVISION: revision,
    GURACH_WEB_ORIGIN: state.urls.webOrigin,
    GURACH_API_PUBLIC_URL: state.urls.apiPublic,
    GURACH_CORS_ORIGINS: state.urls.webOrigin,
    GURACH_INGRESS_PUBLIC_HOST: state.ingress.publicHost,
    GURACH_INGRESS_PORT: '46093',
    GURACH_INGRESS_HTTP_PORT: '43549',
    GURACH_API_IMAGE: state.images.api,
    GURACH_CLIENT_IMAGE: state.images.client,
    GURACH_FIELD_KEYRING_B64: 'synthetic-keyring',
    PUBLIC_REGISTRATION_ENABLED: 'false',
  };
  const containers = [
    { service: 'mongodb', role: 'database', status: 'running', health: 'healthy', exit: 0 },
    { service: 'roles', role: 'roles', status: 'exited', health: 'none', exit: 0 },
    { service: 'setup', role: 'setup', status: 'exited', health: 'none', exit: 0 },
    { service: 'api', role: 'api', status: 'running', health: 'healthy', exit: 0 },
    { service: 'client', role: 'web', status: 'running', health: 'healthy', exit: 0 },
    { service: 'ingress', role: 'ingress', status: 'running', health: 'none', exit: 0 },
  ].map((entry) => ({
    Name: `/${project}-${entry.service}-1`,
    State: {
      Status: entry.status,
      Running: entry.status === 'running',
      ExitCode: entry.exit,
      Health: { Status: entry.health },
    },
    Config: {
      Labels: {
        'com.docker.compose.project': project,
        'com.docker.compose.service': entry.service,
        'gurach.stand.name': name,
        'gurach.stand.id': state.id,
        'gurach.stand.managed': 'true',
        'gurach.stand.role': entry.role,
      },
    },
  }));
  const volumes = ['database', 'media'].map((kind) => ({
    Name: `${project}_${kind}`,
    Labels: {
      'com.docker.compose.project': project,
      'gurach.stand.name': name,
      'gurach.stand.id': state.id,
      'gurach.stand.managed': 'true',
    },
  }));
  const network = {
    Name: `${project}_stand`,
    Labels: {
      'gurach.stand.name': name,
      'gurach.stand.id': state.id,
      'gurach.stand.managed': 'true',
    },
  };
  const snapshot = {
    state,
    containers,
    volumes,
    network,
    users: [{ username: 'gurach', role: 'admin' }],
    counts: {
      tracks: 0, comments: 0, playlists: 0, queues: 0, notifications: 0, social_relations: 0,
      accountfavorites: 0, accountlistens: 0, musicfindingentries: 0, trackreports: 0, mediaoperations: 0,
    },
    mediaEntries: '',
  };
  return { state, env, snapshot };
}

test('local test host and origin validation only accepts HTTPS .gurach.test origins', () => {
  assert.equal(isLocalTestHost('app.prod22-stand.gurach.test'), true);
  assert.equal(isLocalTestHost('app.gurach.test'), true);
  assert.equal(isLocalTestHost('example.com'), false);
  assert.equal(isLocalTestHost('app.prod22.gurach.test.evil.example'), false);
  assert.deepEqual(validateLocalAttachOrigin('https://app.prod22-stand.gurach.test:46093').errors, []);
  assert.ok(validateLocalAttachOrigin('http://app.prod22-stand.gurach.test:46093').errors.some((error) => /HTTPS/.test(error)));
  assert.ok(validateLocalAttachOrigin('https://example.com').errors.some((error) => /local \.gurach\.test/.test(error)));
  assert.ok(validateLocalAttachOrigin('https://user:pass@app.gurach.test').errors.some((error) => /credentials/.test(error)));
  assert.ok(validateLocalAttachOrigin('https://app.gurach.test/path').errors.some((error) => /without a path/.test(error)));
});

test('stand target validation accepts the canonical owned TLS stand and revision', () => {
  const { state, env } = fixture();
  assert.deepEqual(validateStandTarget(state, env, { root, name, expectedRevision: revision }), []);
  const errors = validateStandTarget({ ...state, sourceRevision: 'b'.repeat(40) }, env, { root, name, expectedRevision: revision });
  assert.ok(errors.some((error) => error.includes('state.sourceRevision')));
  const wrongHost = { ...state, ingress: { ...state.ingress, publicHost: 'example.com' } };
  assert.ok(validateStandTarget(wrongHost, env, { root, name, expectedRevision: revision }).length > 0);
  const wrongEnv = { ...env, GURACH_STAND_ID: 'f'.repeat(32), PUBLIC_REGISTRATION_ENABLED: 'true' };
  assert.ok(validateStandTarget(state, wrongEnv, { root, name, expectedRevision: revision }).some((error) => error.includes('GURACH_STAND_ID')));
  assert.ok(validateStandTarget(state, { ...env, GURACH_FIELD_KEYRING_B64: '' }, { root, name, expectedRevision: revision }).some((error) => error.includes('KEYRING')));
});

test('prepare accepts only an empty, healthy stand with matching ownership labels', () => {
  const { snapshot } = fixture();
  assert.deepEqual(validatePrepareSnapshot(snapshot), []);

  const foreignContainer = structuredClone(snapshot);
  foreignContainer.containers[0].Config.Labels['gurach.stand.id'] = 'f'.repeat(32);
  assert.ok(validatePrepareSnapshot(foreignContainer).some((error) => /stand id/.test(error)));

  const missingRole = structuredClone(snapshot);
  missingRole.containers.pop();
  assert.ok(validatePrepareSnapshot(missingRole).some((error) => /missing container service ingress/.test(error)));

  const unexpectedContainer = structuredClone(snapshot);
  unexpectedContainer.containers.push({
    Name: `/${project}-foreign-1`,
    State: { Status: 'running' },
    Config: { Labels: { 'com.docker.compose.project': project } },
  });
  assert.ok(validatePrepareSnapshot(unexpectedContainer).some((error) => /unexpected container/.test(error)));

  const foreignVolume = structuredClone(snapshot);
  foreignVolume.volumes[0].Labels['gurach.stand.name'] = 'other-stand';
  assert.ok(validatePrepareSnapshot(foreignVolume).some((error) => /volume .* stand name/.test(error)));

  const extraVolume = structuredClone(snapshot);
  extraVolume.volumes.push({ Name: `${project}_foreign`, Labels: {} });
  assert.ok(validatePrepareSnapshot(extraVolume).some((error) => /unexpected volume/.test(error)));

  const foreignNetwork = structuredClone(snapshot);
  foreignNetwork.network.Labels['gurach.stand.managed'] = 'false';
  assert.ok(validatePrepareSnapshot(foreignNetwork).some((error) => /network managed label/.test(error)));
});

test('prepare refuses a non-empty database, foreign user or non-empty media/staging', () => {
  const { snapshot } = fixture();
  for (const [label, mutate] of [
    ['track', (value) => { value.counts.tracks = 1; }],
    ['comment', (value) => { value.counts.comments = 2; }],
    ['mediaoperation', (value) => { value.counts.mediaoperations = 1; }],
  ]) {
    const dirty = structuredClone(snapshot);
    mutate(dirty);
    assert.ok(validatePrepareSnapshot(dirty).some((error) => /not empty/.test(error)), label);
  }
  const foreignUser = structuredClone(snapshot);
  foreignUser.users.push({ username: 'prod22_a_deadbeef', role: 'user' });
  assert.ok(validatePrepareSnapshot(foreignUser).some((error) => /not empty/.test(error)));
  const otherAdmin = structuredClone(snapshot);
  otherAdmin.users = [{ username: 'other', role: 'admin' }];
  assert.ok(validatePrepareSnapshot(otherAdmin).some((error) => /unexpected user/.test(error)));
  const files = structuredClone(snapshot);
  files.mediaEntries = '/data/static/audio/existing.mp3\n';
  assert.ok(validatePrepareSnapshot(files).some((error) => /media or staging directories are not empty/.test(error)));
  const failedSetup = structuredClone(snapshot);
  failedSetup.containers.find((entry) => entry.Name.endsWith('-setup-1')).State.ExitCode = 1;
  assert.ok(validatePrepareSnapshot(failedSetup).some((error) => /setup must have completed successfully/.test(error)));
});

for (const fileName of ['prod22-ci-result.json', 'prod22-attach-result.json']) {
  test(`committed ${fileName} contains no credentials, private paths or session material`, () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const report = readFileSync(path.join(here, '..', 'docs', 'execution', fileName), 'utf8');
    for (const pattern of [
      /mongodb(?:\+srv)?:\/\/[^\s"'<>]*@/i,
      /__Host-gurach_session=/,
      /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/,
      new RegExp('/tmp/' + 'opencode' + '(?![a-z0-9])'),
      new RegExp(['gurach', 'gur', '01', 'checks'].join('-')),
      /Set-Cookie\s*:/i,
      /\/(?:tmp|home|Users|workspace)\/[^\s"'`),;\\]+/,
    ]) {
      assert.equal(pattern.test(report), false, `report matched forbidden pattern ${pattern}`);
    }
    const parsed = JSON.parse(report);
    assert.equal(parsed.task, 'PROD-22');
    assert.equal(parsed.syntheticDataOnly, true);
    assert.equal(parsed.status, 'passed');
  });
}
