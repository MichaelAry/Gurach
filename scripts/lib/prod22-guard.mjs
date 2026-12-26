// Pure validation guards for attaching the PROD-22 harness to an isolated
// PROD-04/05 stand. Kept separate from the CLI so the ownership and empty-target
// checks can be covered by `node --test` without creating Docker resources.

const STAND_NAME = /^[a-z0-9](?:[a-z0-9-]{1,22})[a-z0-9]$/;
const ATTACH_HOST = /^app\.([a-z0-9](?:[a-z0-9-]{1,22})[a-z0-9])\.gurach\.test$/;
const EXPECTED_ROLES = { mongodb: 'database', roles: 'roles', setup: 'setup', api: 'api', client: 'web', ingress: 'ingress' };
export const PREPARE_EMPTY_COLLECTIONS = [
  'tracks', 'comments', 'playlists', 'queues', 'notifications', 'social_relations',
  'accountfavorites', 'accountlistens', 'musicfindingentries', 'trackreports', 'mediaoperations',
];

export function isLocalTestHost(hostname) {
  return hostname === 'app.gurach.test' || ATTACH_HOST.test(hostname);
}

export function validateLocalAttachOrigin(raw) {
  const errors = [];
  let url;
  try {
    url = new URL(raw);
  } catch {
    return { errors: ['Attach web origin is not a valid URL'], url: null };
  }
  if (url.protocol !== 'https:') errors.push('Attach web origin must use HTTPS (PROD-05 ingress)');
  if (url.username || url.password) errors.push('Attach web origin must not contain credentials');
  if (url.pathname !== '/' || url.search || url.hash) errors.push('Attach web origin must be an origin without a path, query or fragment');
  if (!isLocalTestHost(url.hostname)) errors.push(`Attach web origin host must be a local .gurach.test test host, got ${url.hostname}`);
  return { errors, url };
}

function same(label, actual, expected, errors) {
  if (actual !== expected) errors.push(`${label} must be ${expected}`);
}

function stringValue(value) {
  return typeof value === 'string' && value.length > 0;
}

export function validateStandTarget(state, env, { root, name, expectedRevision }) {
  const errors = [];
  if (!state || typeof state !== 'object') return ['Stand state is missing or invalid'];
  if (!STAND_NAME.test(name ?? '')) errors.push('Stand name is invalid');
  same('state.name', state.name, name, errors);
  same('state.version', state.version, 2, errors);
  same('state.mode', state.mode, 'tls', errors);
  if (!/^[a-f0-9]{32}$/.test(state.id ?? '')) errors.push('state.id must be a 32-character lowercase hex stand id');
  if (!/^[a-f0-9]{40}$/.test(expectedRevision ?? '')) errors.push('Current checkout revision must be a 40-character git SHA');
  same('state.sourceRevision', state.sourceRevision, expectedRevision, errors);
  const project = `gurach-stand-${name}`;
  same('state.project', state.project, project, errors);
  same('state.network', state.network, `${project}_stand`, errors);
  same('state.stateDir', state.stateDir, pathJoin(root, '.local', 'stand', name), errors);
  same('state.envFile', state.envFile, pathJoin(root, '.local', 'stand', name, 'stand.env'), errors);
  same('state.stateFile', state.stateFile, pathJoin(root, '.local', 'stand', name, 'state.json'), errors);
  same('state.volumes.database', state.volumes?.database, `${project}_database`, errors);
  same('state.volumes.media', state.volumes?.media, `${project}_media`, errors);

  const expectedHost = `app.${name}.gurach.test`;
  const ingress = state.ingress ?? {};
  const expectedIngressDir = pathJoin(root, '.local', 'ingress', name);
  same('state.ingress.publicHost', ingress.publicHost, expectedHost, errors);
  same('state.ingress.ingressDir', ingress.ingressDir, expectedIngressDir, errors);
  same('state.ingress.configFile', ingress.configFile, `${expectedIngressDir}/ingress.config.json`, errors);
  same('state.ingress.edgeSecretFile', ingress.edgeSecretFile, `${expectedIngressDir}/edge.secret`, errors);
  same('state.ingress.caCertFile', ingress.caCertFile, `${expectedIngressDir}/pki/ca/ca.crt`, errors);
  same('state.ingress.certFile', ingress.certFile, `${expectedIngressDir}/pki/public-app/leaf.crt`, errors);
  same('state.ingress.keyFile', ingress.keyFile, `${expectedIngressDir}/pki/public-app/leaf.key`, errors);
  if (!Number.isInteger(ingress.httpsPort) || !Number.isInteger(ingress.httpPort)
      || ingress.httpsPort < 1 || ingress.httpsPort > 65535 || ingress.httpPort < 1 || ingress.httpPort > 65535
      || ingress.httpsPort === ingress.httpPort) {
    errors.push('state.ingress ports must be distinct valid TCP ports');
  }
  const expectedOrigin = `https://${expectedHost}:${ingress.httpsPort}`;
  same('state.urls.webOrigin', state.urls?.webOrigin, expectedOrigin, errors);
  same('state.urls.apiPublic', state.urls?.apiPublic, expectedOrigin, errors);
  same('state.ingress.publicOrigin', ingress.publicOrigin, expectedOrigin, errors);
  same('state.urls.apiInternal', state.urls?.apiInternal, 'http://api:5000', errors);
  same('state.urls.cacheEvent', state.urls?.cacheEvent, 'http://client:3000/api/internal/cache-events', errors);
  const originResult = validateLocalAttachOrigin(state.urls?.webOrigin ?? '');
  errors.push(...originResult.errors.map((message) => `state: ${message}`));
  if (!Number.isInteger(state.ports?.api) || !Number.isInteger(state.ports?.web)) errors.push('state.ports must contain API/web ports');
  for (const key of ['api', 'client']) {
    if (!stringValue(state.images?.[key])) errors.push(`state.images.${key} is missing`);
  }

  if (!env || typeof env !== 'object') {
    errors.push('Stand env is missing or invalid');
    return errors;
  }
  const expectedEnv = {
    GURACH_STAND_NAME: name,
    GURACH_STAND_ID: state.id,
    GURACH_STAND_PROJECT: state.project,
    GURACH_STAND_MODE: 'tls',
    GURACH_STAND_NETWORK: state.network,
    GURACH_SOURCE_REVISION: state.sourceRevision,
    GURACH_WEB_ORIGIN: state.urls?.webOrigin,
    GURACH_API_PUBLIC_URL: state.urls?.apiPublic,
    GURACH_CORS_ORIGINS: state.urls?.webOrigin,
    GURACH_INGRESS_PUBLIC_HOST: ingress.publicHost,
    GURACH_INGRESS_PORT: String(ingress.httpsPort),
    GURACH_INGRESS_HTTP_PORT: String(ingress.httpPort),
    GURACH_API_IMAGE: state.images?.api,
    GURACH_CLIENT_IMAGE: state.images?.client,
    PUBLIC_REGISTRATION_ENABLED: 'false',
  };
  for (const [key, value] of Object.entries(expectedEnv)) same(`env.${key}`, env[key], value, errors);
  if (!stringValue(env.GURACH_FIELD_KEYRING_B64)) errors.push('env.GURACH_FIELD_KEYRING_B64 is required for an isolated stand');
  return errors;
}

function pathJoin(root, ...parts) {
  return `${String(root).replace(/\/+$/, '')}/${parts.join('/')}`;
}

function labelsOf(container) {
  return container?.Config?.Labels ?? {};
}

export function validatePrepareSnapshot({ state, containers, volumes, network, users, counts, mediaEntries }) {
  const errors = [];
  if (!Array.isArray(containers) || containers.length === 0) {
    errors.push('No owned containers were found for the stand project');
  } else {
    const seen = new Set();
    for (const container of containers) {
      const labels = labelsOf(container);
      const service = labels['com.docker.compose.service'];
      if (!service || !(service in EXPECTED_ROLES)) {
        errors.push('Stand project contains an unexpected container without an owned service role');
        continue;
      }
      if (seen.has(service)) errors.push(`Duplicate container for stand service ${service}`);
      seen.add(service);
      const prefix = `container ${service}`;
      same(`${prefix} compose project`, labels['com.docker.compose.project'], state.project, errors);
      same(`${prefix} stand name`, labels['gurach.stand.name'], state.name, errors);
      same(`${prefix} stand id`, labels['gurach.stand.id'], state.id, errors);
      same(`${prefix} managed label`, labels['gurach.stand.managed'], 'true', errors);
      same(`${prefix} stand role`, labels['gurach.stand.role'], EXPECTED_ROLES[service], errors);
      const expectedNamePrefix = `/${state.project}-${service}-`;
      if (typeof container.Name !== 'string' || !container.Name.startsWith(expectedNamePrefix)) {
        errors.push(`${prefix} name must belong to project ${state.project}`);
      }
      const status = container.State?.Status;
      if (service === 'setup' || service === 'roles') {
        if (status !== 'exited' || container.State?.ExitCode !== 0) {
          errors.push(`${prefix} must have completed successfully`);
        }
      } else if (service === 'ingress') {
        if (status !== 'running') errors.push(`${prefix} must be running`);
      } else if (status !== 'running' || container.State?.Health?.Status !== 'healthy') {
        errors.push(`${prefix} must be running and healthy`);
      }
    }
    for (const service of Object.keys(EXPECTED_ROLES)) {
      if (!seen.has(service)) errors.push(`Stand is missing container service ${service}`);
    }
  }

  if (!Array.isArray(volumes)) {
    errors.push('Stand volume ownership could not be inspected');
  } else {
    const expectedVolumes = new Set([state.volumes?.database, state.volumes?.media]);
    const seen = new Set();
    for (const volume of volumes) {
      const name = volume?.Name;
      const labels = volume?.Labels ?? {};
      if (!expectedVolumes.has(name)) {
        errors.push(`Stand project has an unexpected volume ${String(name ?? '')}`);
        continue;
      }
      if (seen.has(name)) errors.push(`Duplicate stand volume ${name}`);
      seen.add(name);
      same(`volume ${name} stand name`, labels['gurach.stand.name'], state.name, errors);
      same(`volume ${name} stand id`, labels['gurach.stand.id'], state.id, errors);
      same(`volume ${name} managed label`, labels['gurach.stand.managed'], 'true', errors);
      if (labels['com.docker.compose.project'] !== state.project) {
        errors.push(`volume ${name} compose project label does not match stand ${state.name}`);
      }
    }
    for (const name of expectedVolumes) if (!seen.has(name)) errors.push(`Stand is missing owned volume ${name}`);
  }

  const networkLabels = network?.Labels ?? {};
  same('network name', network?.Name, state.network, errors);
  same('network stand name', networkLabels['gurach.stand.name'], state.name, errors);
  same('network stand id', networkLabels['gurach.stand.id'], state.id, errors);
  same('network managed label', networkLabels['gurach.stand.managed'], 'true', errors);

  if (!Array.isArray(users)) {
    errors.push('Stand user baseline could not be inspected');
  } else if (users.length > 1) {
    errors.push('Target stand database is not empty: expected at most the initial stand administrator');
  } else if (users.length === 1) {
    const [user] = users;
    if (user?.username !== 'gurach' || user?.role !== 'admin') {
      errors.push('Target stand database has an unexpected user; refusing to prepare a foreign or non-empty database');
    }
  }
  if (!counts || typeof counts !== 'object') {
    errors.push('Stand collection baseline could not be inspected');
  } else {
    for (const collection of PREPARE_EMPTY_COLLECTIONS) {
      if (!Number.isInteger(counts[collection]) || counts[collection] !== 0) {
        errors.push(`Target stand collection ${collection} is not empty`);
      }
    }
  }
  if (typeof mediaEntries !== 'string') {
    errors.push('Stand media/staging baseline could not be inspected');
  } else if (mediaEntries.trim().length > 0) {
    errors.push('Target stand media or staging directories are not empty');
  }
  return errors;
}
