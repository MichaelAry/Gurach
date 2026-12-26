import { chmod, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STAND_NAME_PATTERN,
  allocateStandPorts,
  assertStandEnv,
  createStandEnv,
  formatEnv,
  imageFor,
  parseEnv,
  parseFieldKeyringBase64,
  publicStandState,
  validateStandEnv,
  volumeFor,
} from './lib/stand-config.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const standsRoot = path.join(root, '.local', 'stand');
const composeFile = path.join(root, 'deploy', 'stand', 'compose.yml');
const composeBuildFile = path.join(root, 'deploy', 'stand', 'compose.build.yml');
const composeOverrideFile = path.join(root, 'deploy', 'stand', 'compose.override.yml');
const SECRET_KEY = /(PASSWORD|SECRET|MONGO_KEY|INITIAL_PASSWORD|FIELD_KEYRING)/;
const MIGRATION_SERVICES = ['mongodb', 'setup', 'api', 'client'];

let activeSecrets = [];

function redact(value) {
  let result = String(value ?? '')
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '[REDACTED_MONGODB_URI]')
    .replace(/((?:password|passwd|pwd|secret|token)\s*[=:]\s*)[^\s&,;]+/gi, '$1[REDACTED]');
  for (const secret of activeSecrets) {
    if (secret.length >= 8) result = result.split(secret).join('[REDACTED]');
  }
  return result;
}

function fail(message) {
  throw new Error(redact(message));
}

function logsHint(stand) {
  return `Inspect with: node scripts/stand.mjs logs --name ${stand.name}`;
}

function docker(args, { capture = true, allowFailure = false, input } = {}) {
  const result = spawnSync('docker', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: capture ? ['pipe', 'pipe', 'pipe'] : 'inherit',
    input,
  });
  if (result.error) fail(`docker ${args[0]} could not run: ${result.error.code ?? result.error.message}`);
  if (!allowFailure && result.status !== 0) {
    const detail = capture ? `${result.stdout ?? ''}\n${result.stderr ?? ''}` : '';
    fail(`docker ${args[0]} exited with status ${result.status ?? 'unknown'}${detail.trim() ? `: ${detail.trim().slice(0, 1200)}` : ''}`);
  }
  return result;
}

function dockerJson(args) {
  const result = docker(args);
  try {
    return JSON.parse(result.stdout);
  } catch {
    fail(`docker ${args[0]} returned invalid JSON`);
  }
}

function dockerAvailable() {
  return docker(['info'], { allowFailure: true }).status === 0;
}

function composeAvailable() {
  return docker(['compose', 'version'], { allowFailure: true }).status === 0;
}

function composeArgs(stand, args, { withBuild = false } = {}) {
  const result = [
    'compose',
    '--project-name', stand.state.project,
    '--env-file', stand.paths.envFile,
    '-f', composeFile,
  ];
  if (withBuild) result.push('-f', composeBuildFile);
  if (existsSync(composeOverrideFile)) result.push('-f', composeOverrideFile);
  result.push(...args);
  return result;
}

function compose(stand, args, options = {}) {
  return docker(composeArgs(stand, args, options), options);
}

function statePaths(name) {
  const stateDir = path.join(standsRoot, name);
  return {
    stateDir,
    envFile: path.join(stateDir, 'stand.env'),
    stateFile: path.join(stateDir, 'state.json'),
  };
}

async function loadStand(name) {
  if (!name) fail('Stand name is required');
  if (!STAND_NAME_PATTERN.test(name)) fail(`Invalid stand name "${name}"`);
  const paths = statePaths(name);
  let stateText;
  let envText;
  try {
    [stateText, envText] = await Promise.all([
      readFile(paths.stateFile, 'utf8'),
      readFile(paths.envFile, 'utf8'),
    ]);
  } catch (error) {
    if (error.code === 'ENOENT') fail(`Stand "${name}" does not exist under .local/stand`);
    throw error;
  }
  if ((await stat(paths.envFile)).mode & 0o077) fail(`Stand env file for "${name}" is not private`);
  const env = parseEnv(envText);
  const errors = validateStandEnv(env);
  if (errors.length) fail(`Stand configuration "${name}" is invalid: ${errors.join('; ')}`);
  const state = JSON.parse(stateText);
  if (state.name !== name || state.id !== env.GURACH_STAND_ID ||
      state.project !== env.GURACH_STAND_PROJECT || state.network !== env.GURACH_STAND_NETWORK) {
    fail(`Stand state for "${name}" does not match its configuration`);
  }
  activeSecrets = Object.entries(env)
    .filter(([key]) => SECRET_KEY.test(key))
    .map(([, value]) => value);
  return { name, paths, env, state };
}

async function usedStandPorts() {
  const used = [];
  try {
    for (const entry of await readdir(standsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      try {
        const state = JSON.parse(await readFile(path.join(standsRoot, entry.name, 'state.json'), 'utf8'));
        if (Number.isInteger(state.ports?.api)) used.push(state.ports.api);
        if (Number.isInteger(state.ports?.web)) used.push(state.ports.web);
      } catch { /* ignore incomplete states */ }
    }
  } catch { /* no existing stands */ }
  return used;
}

async function createStand(name) {
  if (!isValidStandName(name)) fail('Invalid stand name');
  const paths = statePaths(name);
  if (existsSync(paths.stateDir)) fail(`Stand "${name}" already exists`);
  const nodeVersion = (await readFile(path.join(root, '.node-version'), 'utf8')).trim();
  const ports = await allocateStandPorts(await usedStandPorts());
  const env = createStandEnv(name, { nodeVersion, ...ports });
  assertStandEnv(env);
  activeSecrets = Object.entries(env).filter(([key]) => SECRET_KEY.test(key)).map(([, value]) => value);
  await mkdir(standsRoot, { recursive: true, mode: 0o700 });
  await chmod(standsRoot, 0o700);
  const state = publicStandState(name, env, paths);
  await mkdir(paths.stateDir, { mode: 0o700 });
  try {
    await chmod(paths.stateDir, 0o700);
    await writeFile(paths.envFile, formatEnv(env), { flag: 'wx', mode: 0o600 });
    await writeFile(paths.stateFile, `${JSON.stringify(state, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    await rm(paths.stateDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
  return { name, paths, env, state };
}

function isValidStandName(name) {
  return typeof name === 'string' && STAND_NAME_PATTERN.test(name);
}

function newStandName() {
  return `staging-${randomBytes(4).toString('hex')}`;
}

function imageExists(image) {
  return docker(['image', 'inspect', image], { allowFailure: true }).status === 0;
}

function projectContainerIds(project) {
  const output = docker(['ps', '-aq', '--filter', `label=com.docker.compose.project=${project}`]).stdout.trim();
  return output ? output.split(/\s+/).filter(Boolean) : [];
}

function inspectContainer(id) {
  const parsed = dockerJson(['inspect', id]);
  if (!Array.isArray(parsed) || parsed.length !== 1) fail('Unexpected docker inspect response');
  return parsed[0];
}

function labelsOf(container) {
  return container.Config?.Labels ?? {};
}

const LABEL_NAME = 'gurach.stand.name';
const LABEL_ID = 'gurach.stand.id';
const LABEL_MANAGED = 'gurach.stand.managed';
const LABEL_ROLE = 'gurach.stand.role';

function assertStandLabels(labels, state, kind, name, role) {
  if (labels?.[LABEL_NAME] !== state.name || labels?.[LABEL_ID] !== state.id ||
      labels?.[LABEL_MANAGED] !== 'true' || (role && labels?.[LABEL_ROLE] !== role)) {
    fail(`Refusing to touch ${kind} ${name}: ownership labels do not match stand "${state.name}"`);
  }
}

function inspectOptional(kind, name) {
  const result = docker([kind, 'inspect', name], { allowFailure: true });
  if (result.status !== 0) return null;
  try {
    const parsed = JSON.parse(result.stdout);
    return Array.isArray(parsed) ? parsed[0] : parsed;
  } catch {
    fail(`Unexpected docker ${kind} inspect response for ${name}`);
  }
}

function expectedContainerName(state, service) {
  return `${state.project}-${service}-1`;
}

function assertOwnedContainer(container, state, expectedRole) {
  const labels = labelsOf(container);
  if (labels['com.docker.compose.project'] !== state.project) {
    fail(`Refusing to touch container ${container.Name ?? container.Id}: compose project does not match stand "${state.name}"`);
  }
  const service = labels['com.docker.compose.service'];
  const role = expectedRole ?? labels[LABEL_ROLE];
  assertStandLabels(labels, state, 'container', container.Name ?? container.Id, role);
  if (!service) fail(`Refusing to touch container ${container.Name ?? container.Id}: compose service label is missing`);
}

function assertOwnedImage(imageName, state, role) {
  const image = inspectOptional('image', imageName);
  if (!image) return null;
  assertStandLabels(image.Config?.Labels ?? {}, state, 'image', imageName, role);
  return image;
}

function assertOwnership(stand) {
  const containers = projectContainerIds(stand.state.project).map(inspectContainer);
  for (const container of containers) assertOwnedContainer(container, stand.state);

  for (const service of MIGRATION_SERVICES) {
    const expected = expectedContainerName(stand.state, service);
    const exact = inspectOptional('container', expected);
    if (exact) {
      const expectedRole = { mongodb: 'database', setup: 'setup', api: 'api', client: 'web' }[service];
      assertOwnedContainer(exact, stand.state, expectedRole);
      if (labelsOf(exact)['com.docker.compose.service'] !== service) {
        fail(`Refusing to touch container ${expected}: expected compose service ${service}`);
      }
    }
  }

  const networkIds = docker(['network', 'ls', '-q', '--filter', `label=${LABEL_NAME}=${stand.name}`]).stdout.trim();
  for (const id of networkIds ? networkIds.split(/\s+/) : []) {
    const network = inspectOptional('network', id);
    if (network) {
      if (network.Name !== stand.state.network) {
        fail(`Refusing to touch network ${network.Name}: expected stand network ${stand.state.network}`);
      }
      assertStandLabels(network.Labels, stand.state, 'network', network.Name);
    }
  }
  const projectNetworks = docker(['network', 'ls', '-q', '--filter', `label=com.docker.compose.project=${stand.state.project}`]).stdout.trim();
  for (const id of projectNetworks ? projectNetworks.split(/\s+/) : []) {
    const network = inspectOptional('network', id);
    if (network) {
      if (network.Name !== stand.state.network) {
        fail(`Refusing to touch network ${network.Name}: another stand or unmanaged network uses project ${stand.state.project}`);
      }
      assertStandLabels(network.Labels, stand.state, 'network', network.Name);
    }
  }
  const exactNetwork = inspectOptional('network', stand.state.network);
  if (exactNetwork) assertStandLabels(exactNetwork.Labels, stand.state, 'network', exactNetwork.Name);

  const allowedVolumes = new Set(Object.values(stand.state.volumes));
  const volumeNames = new Set();
  for (const filter of [`label=${LABEL_NAME}=${stand.name}`, `label=com.docker.compose.project=${stand.state.project}`]) {
    const found = docker(['volume', 'ls', '-q', '--filter', filter]).stdout.trim();
    for (const volumeName of found ? found.split(/\s+/) : []) volumeNames.add(volumeName);
  }
  for (const volumeName of volumeNames) {
    if (!allowedVolumes.has(volumeName)) {
      fail(`Refusing to touch volume ${volumeName}: unexpected volume for stand "${stand.name}"`);
    }
    const volume = inspectOptional('volume', volumeName);
    if (volume) assertStandLabels(volume.Labels, stand.state, 'volume', volume.Name);
  }
  for (const volumeName of allowedVolumes) {
    const volume = inspectOptional('volume', volumeName);
    if (volume) assertStandLabels(volume.Labels, stand.state, 'volume', volume.Name);
  }

  assertOwnedImage(stand.env.GURACH_API_IMAGE, stand.state, 'api');
  assertOwnedImage(stand.env.GURACH_CLIENT_IMAGE, stand.state, 'web');
  return containers;
}

function assertNewStandCollisions(stand) {
  for (const volumeName of Object.values(stand.state.volumes)) {
    const volume = inspectOptional('volume', volumeName);
    if (!volume) continue;
    assertStandLabels(volume.Labels, stand.state, 'volume', volume.Name);
  }
  const network = inspectOptional('network', stand.state.network);
  if (network) assertStandLabels(network.Labels, stand.state, 'network', network.Name);
  for (const service of MIGRATION_SERVICES) {
    const existing = inspectOptional('container', expectedContainerName(stand.state, service));
    if (existing) {
      const expectedRole = { mongodb: 'database', setup: 'setup', api: 'api', client: 'web' }[service];
      assertOwnedContainer(existing, stand.state, expectedRole);
      if (labelsOf(existing)['com.docker.compose.service'] !== service) {
        fail(`Refusing to touch container ${expectedContainerName(stand.state, service)}: unexpected service label`);
      }
    }
  }
  assertOwnedImage(stand.env.GURACH_API_IMAGE, stand.state, 'api');
  assertOwnedImage(stand.env.GURACH_CLIENT_IMAGE, stand.state, 'web');
}

async function assertPortsFree(stand) {
  for (const [label, port] of [['API', stand.state.ports.api], ['web', stand.state.ports.web]]) {
    const free = await new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => resolve(false));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
    });
    if (!free) fail(`${label} loopback port ${port} is already in use; destroy and recreate the stand or inspect the listener`);
  }
}

function containerMap(stand) {
  const result = {};
  for (const container of projectContainerIds(stand.state.project).map(inspectContainer)) {
    assertOwnedContainer(container, stand.state);
    const service = labelsOf(container)['com.docker.compose.service'];
    if (service) result[service] = container;
  }
  return result;
}

async function ensureImages(stand, { build = false, rebuild = false } = {}) {
  const images = [
    [stand.env.GURACH_API_IMAGE, 'api'],
    [stand.env.GURACH_CLIENT_IMAGE, 'web'],
  ];
  if (rebuild) {
    for (const [image, role] of images) {
      if (assertOwnedImage(image, stand.state, role)) docker(['image', 'rm', image], { capture: false });
    }
  }
  const needBuild = build || rebuild || images.some(([image]) => !imageExists(image));
  if (!needBuild) {
    for (const [image, role] of images) assertOwnedImage(image, stand.state, role);
    return;
  }
  console.log(`[stand] building unique images for ${stand.name}`);
  compose(stand, ['build', 'api', 'client'], { withBuild: true, capture: false });
  for (const [image, role] of images) {
    if (!assertOwnedImage(image, stand.state, role)) fail(`Expected stand image ${image} was not built`);
  }
}

async function httpStatus(url, timeoutMs = 3000) {
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text().catch(() => '');
    return { status: response.status, headers: response.headers, text };
  } catch (error) {
    return { status: 0, error: error.code ?? error.name ?? 'fetch failed' };
  }
}

async function waitForReady(stand, timeoutMs = 150_000) {
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    const containers = containerMap(stand);
    const setup = containers.setup;
    if (setup && setup.State?.Status === 'exited' && setup.State.ExitCode !== 0) {
      const logs = compose(stand, ['logs', '--no-color', '--tail', '80', 'setup'], { allowFailure: true }).stdout ?? '';
      fail(`Stand setup failed with exit code ${setup.State.ExitCode}:\n${redact(logs)}`);
    }
    for (const service of ['mongodb', 'api', 'client']) {
      const container = containers[service];
      if (container && container.State?.Status === 'exited' && container.State.ExitCode !== 0) {
        const logs = compose(stand, ['logs', '--no-color', '--tail', '80', service], { allowFailure: true }).stdout ?? '';
        fail(`Stand ${service} exited with code ${container.State.ExitCode}:\n${redact(logs)}`);
      }
    }
    const probes = await Promise.all([
      httpStatus(stand.state.urls.apiLive),
      httpStatus(stand.state.urls.apiReady),
      httpStatus(stand.state.urls.webLive),
      httpStatus(stand.state.urls.webReady),
    ]);
    const statuses = probes.map((probe) => probe.status);
    const fresh = containerMap(stand);
    const health = ['mongodb', 'api', 'client'].map((service) => fresh[service]?.State?.Health?.Status ?? 'missing');
    last = JSON.stringify({ statuses, health });
    const servicesReady = ['mongodb', 'api', 'client'].every((service) =>
      fresh[service]?.State?.Running && fresh[service]?.State?.Health?.Status === 'healthy');
    if (servicesReady && statuses.every((status) => status === 200)) return;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  fail(`Stand ${stand.name} did not become ready within ${Math.round(timeoutMs / 1000)}s (${last}). ${logsHint(stand)}`);
}

async function up(stand, options = {}) {
  const errors = validateStandEnv(stand.env);
  if (errors.length) fail(`Stand configuration is invalid: ${errors.join('; ')}`);
  if (!composeAvailable()) fail('Docker Compose v2 is required');
  assertOwnership(stand);
  assertNewStandCollisions(stand);
  await ensureImages(stand, options);
  const existing = containerMap(stand);
  const running = ['mongodb', 'api', 'client'].some((service) => existing[service]?.State?.Running);
  if (!running) await assertPortsFree(stand);
  console.log(`[stand] starting ${stand.name} (${stand.state.project}) on ${stand.state.urls.webOrigin} -> ${stand.state.urls.apiPublic}`);
  const result = compose(stand, ['up', '-d'], { capture: false });
  if (result.status !== 0) {
    for (const service of ['setup', 'api', 'client', 'mongodb']) {
      const logs = compose(stand, ['logs', '--no-color', '--tail', '40', service], { allowFailure: true });
      const text = `${logs.stdout ?? ''}${logs.stderr ?? ''}`.trim();
      if (text) console.error(redact(`[stand] recent logs (${service}):\n${text}`));
    }
    fail(`docker compose up failed; ${logsHint(stand)}`);
  }
  await waitForReady(stand);
  const verification = await verifyStand(stand);
  if (!verification.ok) {
    fail(`Stand started but failed verification:\n${formatVerify(verification)}`);
  }
  console.log(`[stand] ready name=${stand.name} web=${stand.state.urls.webOrigin} api=${stand.state.urls.apiPublic}`);
  console.log(`[stand] state file: ${path.relative(root, stand.paths.stateFile)}`);
  console.log(`[stand] verification: ${verification.checks.filter((check) => check.ok).length} checks passed`);
}

async function verifyStand(stand) {
  const checks = [];
  const add = (name, ok, detail) => {
    checks.push({ name, ok: Boolean(ok), ...(detail ? { detail } : {}) });
  };
  const envErrors = validateStandEnv(stand.env);
  add('configuration valid and addresses consistent', envErrors.length === 0, envErrors.join('; ') || undefined);

  const set = (label, ok, detail) => add(label, ok, detail);
  let containers = {};
  try {
    containers = containerMap(stand);
  } catch (error) {
    add('owned containers inspectable', false, error.message);
  }
  const unexpectedContainers = Object.keys(containers).filter((service) => !MIGRATION_SERVICES.includes(service));
  add('no unexpected containers in stand project', unexpectedContainers.length === 0, unexpectedContainers.join(',') || undefined);
  for (const service of MIGRATION_SERVICES) {
    set(`container ${service} present`, Boolean(containers[service]));
  }
  if (!MIGRATION_SERVICES.every((service) => containers[service])) {
    return { ok: false, checks };
  }

  const expectedRoles = { api: 'api', client: 'web', setup: 'setup', mongodb: 'database' };
  for (const [service, container] of Object.entries(containers)) {
    const host = container.HostConfig ?? {};
    const labels = labelsOf(container);
    const prefix = `${service}:`;
    if (service === 'setup') {
      set(`${prefix} completed successfully`, container.State?.Status === 'exited' && container.State?.ExitCode === 0,
        `status=${container.State?.Status} exit=${container.State?.ExitCode}`);
    } else {
      set(`${prefix} running`, container.State?.Status === 'running');
      set(`${prefix} healthy`, container.State?.Health?.Status === 'healthy',
        container.State?.Health?.Status ?? 'missing healthcheck');
    }
    set(`${prefix} ownership label`, labels['gurach.stand.name'] === stand.name &&
      labels['gurach.stand.id'] === stand.state.id && labels['gurach.stand.managed'] === 'true' &&
      labels['gurach.stand.role'] === expectedRoles[service]);
    set(`${prefix} root filesystem read-only`, host.ReadonlyRootfs === true);
    set(`${prefix} not privileged`, host.Privileged !== true);
    const capDrop = new Set((host.CapDrop ?? []).map((cap) => String(cap).toUpperCase()));
    set(`${prefix} drops all capabilities`, capDrop.has('ALL'));
    if (service === 'mongodb') {
      const capAdd = (host.CapAdd ?? []).map((cap) => String(cap).toUpperCase());
      const forbidden = capAdd.filter((cap) => ['SYS_ADMIN', 'NET_ADMIN', 'SYS_PTRACE', 'DAC_READ_SEARCH', 'SYS_MODULE'].includes(cap));
      set(`${prefix} no dangerous capabilities added`, forbidden.length === 0, forbidden.join(',') || undefined);
    } else {
      set(`${prefix} no capabilities added`, (host.CapAdd ?? []).length === 0);
    }
    const securityOpt = (host.SecurityOpt ?? []).map(String);
    set(`${prefix} no-new-privileges`, securityOpt.some((option) => option.startsWith('no-new-privileges')));
    const cpuLimit = host.NanoCpus > 0 || host.CpuQuota > 0;
    set(`${prefix} CPU limited`, cpuLimit, `nanoCpus=${host.NanoCpus ?? 0} quota=${host.CpuQuota ?? 0}`);
    set(`${prefix} memory limited without swap`, host.Memory > 0 && host.MemorySwap === host.Memory,
      `memory=${host.Memory ?? 0} swap=${host.MemorySwap ?? 0}`);
    set(`${prefix} pids limited`, Number.isInteger(host.PidsLimit) && host.PidsLimit > 0, `pids=${host.PidsLimit}`);

    const tmpfs = host.Tmpfs ?? {};
    const expectedTmpfs = service === 'client' ? ['/tmp', '/app/.next/cache'] : service === 'api' || service === 'setup' ? ['/tmp'] : ['/run', '/tmp'];
    set(`${prefix} bounded tmpfs`, expectedTmpfs.every((target) => {
      const options = tmpfs[target];
      return typeof options === 'string' && /(?:^|,)size=\d+[kmg](?:,|$)/i.test(options);
    }), expectedTmpfs.map((target) => `${target}=${tmpfs[target] ?? 'missing'}`).join(' '));

    const mounts = Array.isArray(container.Mounts) ? container.Mounts : [];
    const dockerSock = mounts.some((mount) => String(mount.Source ?? '').includes('docker.sock') || String(mount.Destination ?? '') === '/var/run/docker.sock');
    set(`${prefix} no Docker socket mount`, !dockerSock);
    const mediaMount = mounts.find((mount) => mount.Destination === '/data');
    if (service === 'api' || service === 'setup') {
      set(`${prefix} media volume mounted read-write`, mediaMount?.Type === 'volume' && mediaMount?.Name === stand.state.volumes.media && mediaMount?.RW === true);
      const binds = mounts.filter((mount) => mount.Type === 'bind');
      const expectedBinds = service === 'setup' ? 1 : 0;
      set(`${prefix} only expected read-only binds`, binds.length === expectedBinds && binds.every((mount) => mount.RW === false));
    } else if (service === 'mongodb') {
      const databaseMount = mounts.find((mount) => mount.Destination === '/data/db');
      set(`${prefix} database volume mounted read-write`, databaseMount?.Type === 'volume' && databaseMount?.Name === stand.state.volumes.database && databaseMount?.RW === true);
      const binds = mounts.filter((mount) => mount.Type === 'bind');
      set(`${prefix} only expected read-only binds`, binds.length === 3 && binds.every((mount) => mount.RW === false));
    } else {
      set(`${prefix} no shared volumes`, mounts.length === 0, mounts.map((mount) => `${mount.Type}:${mount.Destination}`).join(',') || undefined);
    }

    const bindings = host.PortBindings ?? {};
    const expectedBindings = service === 'api'
      ? { '5000/tcp': String(stand.state.ports.api) }
      : service === 'client'
        ? { '3000/tcp': String(stand.state.ports.web) }
        : {};
    const bindingSummary = Object.entries(bindings).flatMap(([key, values]) =>
      (values ?? []).map((entry) => `${key}=${entry.HostIp}:${entry.HostPort}`));
    const bindingsOk = Object.entries(expectedBindings).every(([key, port]) => {
      const entries = bindings[key];
      return Array.isArray(entries) && entries.length === 1 && entries[0].HostIp === '127.0.0.1' && entries[0].HostPort === port;
    }) && Object.keys(bindings).length === Object.keys(expectedBindings).length;
    set(`${prefix} loopback-only expected ports`, bindingsOk, bindingSummary.join(',') || 'none');
    for (const entries of Object.values(bindings)) {
      for (const entry of entries ?? []) {
        if (!['127.0.0.1', '::1'].includes(entry.HostIp)) add(`${prefix} non-loopback binding`, false, `${entry.HostIp}:${entry.HostPort}`);
      }
    }

    const networks = Object.keys(container.NetworkSettings?.Networks ?? {});
    set(`${prefix} isolated stand network`, networks.length === 1 && networks[0] === stand.state.network, networks.join(','));
  }

  const network = dockerJson(['network', 'inspect', stand.state.network])[0];
  add('network owned by stand', network.Labels?.['gurach.stand.name'] === stand.name &&
    network.Labels?.['gurach.stand.id'] === stand.state.id && network.Labels?.['gurach.stand.managed'] === 'true');
  for (const volumeName of Object.values(stand.state.volumes)) {
    const volume = dockerJson(['volume', 'inspect', volumeName])[0];
    add(`volume ${volumeName} owned by stand`, volume.Labels?.['gurach.stand.name'] === stand.name &&
      volume.Labels?.['gurach.stand.id'] === stand.state.id && volume.Labels?.['gurach.stand.managed'] === 'true');
  }
  for (const [imageName, role] of [[stand.env.GURACH_API_IMAGE, 'api'], [stand.env.GURACH_CLIENT_IMAGE, 'web']]) {
    const image = inspectOptional('image', imageName);
    const labels = image?.Config?.Labels ?? {};
    add(`image ${role} owned by stand`, Boolean(image) && labels[LABEL_NAME] === stand.name &&
      labels[LABEL_ID] === stand.state.id && labels[LABEL_MANAGED] === 'true' && labels[LABEL_ROLE] === role);
  }

  const envMap = (container) => Object.fromEntries((container.Config?.Env ?? []).map((entry) => {
    const index = entry.indexOf('=');
    return index === -1 ? [entry, ''] : [entry.slice(0, index), entry.slice(index + 1)];
  }));
  const apiEnv = envMap(containers.api);
  const clientEnv = envMap(containers.client);
  const mongoEnv = envMap(containers.mongodb);
  const setupEnv = envMap(containers.setup);

  set('api configuration addresses match stand', apiEnv.PUBLIC_URL === stand.env.GURACH_API_PUBLIC_URL &&
    apiEnv.CORS_ORIGINS === stand.env.GURACH_CORS_ORIGINS && apiEnv.MEDIA_STAGING_DIR === '/data/staging' &&
    apiEnv.STATIC_DIR === '/data/static');
  set('web configuration addresses match stand', clientEnv.APP_ORIGIN === stand.env.GURACH_WEB_ORIGIN &&
    clientEnv.API_URL === stand.env.GURACH_API_INTERNAL_URL && clientEnv.EDGE_PROXY_SECRET === stand.env.GURACH_EDGE_PROXY_SECRET);
  const sharedSecretsMatch =
    apiEnv.CACHE_EVENT_SECRET === stand.env.GURACH_CACHE_SECRET &&
    clientEnv.CACHE_EVENT_SECRET === stand.env.GURACH_CACHE_SECRET &&
    apiEnv.BFF_PROXY_SECRET === stand.env.GURACH_BFF_PROXY_SECRET &&
    clientEnv.BFF_PROXY_SECRET === stand.env.GURACH_BFF_PROXY_SECRET &&
    setupEnv.CACHE_EVENT_SECRET === stand.env.GURACH_CACHE_SECRET &&
    setupEnv.BFF_PROXY_SECRET === stand.env.GURACH_BFF_PROXY_SECRET;
  set('shared service secrets agree with stand configuration', sharedSecretsMatch);
  const keyringConfig = apiEnv.FIELD_ENCRYPTION_KEYRING_BASE64 === stand.env.GURACH_FIELD_KEYRING_B64 &&
    setupEnv.FIELD_ENCRYPTION_KEYRING_BASE64 === stand.env.GURACH_FIELD_KEYRING_B64 &&
    !clientEnv.FIELD_ENCRYPTION_KEYRING_BASE64 && !mongoEnv.FIELD_ENCRYPTION_KEYRING_BASE64;
  let keyringValid = false;
  try {
    const ring = parseFieldKeyringBase64(stand.env.GURACH_FIELD_KEYRING_B64);
    keyringValid = Boolean(ring.active && ring.keys[ring.active]);
  } catch { /* config validation already reports syntax */ }
  set('field encryption keyring supplied only to api/setup and valid', keyringConfig && keyringValid);
  set('api secret role matches inventory', apiEnv.CACHE_EVENT_SECRET === stand.env.GURACH_CACHE_SECRET &&
    apiEnv.BFF_PROXY_SECRET === stand.env.GURACH_BFF_PROXY_SECRET && !apiEnv.EDGE_PROXY_SECRET &&
    !apiEnv.RECOVERY_DELIVERY_SECRET && !apiEnv.RECOVERY_DELIVERY_URL);
  set('web secret role matches inventory', clientEnv.CACHE_EVENT_SECRET === stand.env.GURACH_CACHE_SECRET &&
    clientEnv.BFF_PROXY_SECRET === stand.env.GURACH_BFF_PROXY_SECRET &&
    clientEnv.EDGE_PROXY_SECRET === stand.env.GURACH_EDGE_PROXY_SECRET &&
    !clientEnv.RECOVERY_DELIVERY_SECRET && !clientEnv.FIELD_ENCRYPTION_KEYRING_BASE64);
  const previousOnly = [apiEnv, clientEnv, mongoEnv, setupEnv].some((containerEnv) =>
    Object.keys(containerEnv).some((key) => key.endsWith('_PREVIOUS') && !containerEnv[key.slice(0, -'_PREVIOUS'.length)]));
  set('no previous-only secrets in container environment', !previousOnly);
  const appPasswordInUri = apiEnv.MONGODB_URI?.includes(`:${stand.env.GURACH_MONGO_APP_PASSWORD}@`) &&
    apiEnv.MONGODB_URI?.includes('@mongodb:27017/gurach?');
  set('database roles separated', appPasswordInUri && !apiEnv.MONGODB_URI?.includes(stand.env.GURACH_MONGO_ROOT_PASSWORD) &&
    !apiEnv.GURACH_MONGO_KEY && !apiEnv.GURACH_INITIAL_PASSWORD && !apiEnv.MONGO_INITDB_ROOT_PASSWORD);
  set('web has no database or provisioning credentials', !clientEnv.MONGODB_URI && !clientEnv.GURACH_MONGO_KEY &&
    !clientEnv.GURACH_MONGO_ROOT_PASSWORD && !clientEnv.GURACH_MONGO_APP_PASSWORD && !clientEnv.GURACH_INITIAL_PASSWORD &&
    !clientEnv.MONGO_INITDB_ROOT_PASSWORD);
  set('mongodb has only its own credentials', !mongoEnv.CACHE_EVENT_SECRET && !mongoEnv.BFF_PROXY_SECRET &&
    !mongoEnv.EDGE_PROXY_SECRET && !mongoEnv.GURACH_INITIAL_PASSWORD &&
    mongoEnv.GURACH_MONGO_KEY === stand.env.GURACH_MONGO_KEY &&
    mongoEnv.MONGO_INITDB_ROOT_PASSWORD === stand.env.GURACH_MONGO_ROOT_PASSWORD &&
    mongoEnv.MONGO_APP_PASSWORD === stand.env.GURACH_MONGO_APP_PASSWORD);

  const processUser = (service) => {
    const container = containers[service];
    if (service === 'mongodb') {
      const result = docker(['exec', container.Id, 'sh', '-c', "awk '/^Uid:/{print $2}' /proc/1/status"], { allowFailure: true });
      return result.status === 0 ? result.stdout.trim() : '';
    }
    return String(container.Config?.User ?? '');
  };
  for (const service of ['mongodb', 'setup', 'api', 'client']) {
    const user = processUser(service);
    const nonRoot = service === 'mongodb' ? /^\d+$/.test(user) && Number(user) !== 0 : user !== '' && user !== 'root' && user !== '0';
    set(`${service}: main process runs as non-root`, nonRoot, user || 'unknown');
  }

  const apiExec = docker(['exec', containers.api.Id, 'sh', '-c',
    'id -u; stat -c %a /data/staging; test -w /data/static && echo static-writable; test ! -w /app && echo app-readonly; df -Pk /tmp | awk \'NR==2{print $2}\''],
  { allowFailure: true });
  if (apiExec.status !== 0) {
    add('api: writable volumes and read-only root checked', false, apiExec.stderr?.trim() || 'exec failed');
  } else {
    const lines = apiExec.stdout.trim().split(/\s+/);
    add('api: staging mode 0700 and non-root uid', lines[0] !== '0' && lines[1] === '700', `uid=${lines[0]} mode=${lines[1]}`);
    add('api: public static writable, application root read-only', lines.includes('static-writable') && lines.includes('app-readonly'));
    add('api: bounded writable tmpfs', Number(lines.at(-1)) > 0 && Number(lines.at(-1)) <= 70_000, `${lines.at(-1)} KiB`);
  }
  const clientExec = docker(['exec', containers.client.Id, 'sh', '-c',
    'id -u; test ! -w /app && echo app-readonly; test -w /tmp && echo tmp-writable; test -w /app/.next/cache && echo cache-writable; df -Pk /tmp | awk \'NR==2{print $2}\''],
  { allowFailure: true });
  if (clientExec.status !== 0) {
    add('web: writable cache and read-only root checked', false, clientExec.stderr?.trim() || 'exec failed');
  } else {
    const lines = clientExec.stdout.trim().split(/\s+/);
    add('web: non-root uid and read-only application root', lines[0] !== '0' && lines.includes('app-readonly'), `uid=${lines[0]}`);
    add('web: writable tmp and cache, bounded tmpfs', lines.includes('tmp-writable') && lines.includes('cache-writable') &&
      Number(lines.at(-1)) > 0 && Number(lines.at(-1)) <= 70_000, `${lines.at(-1)} KiB`);
  }

  const probes = [
    ['api live', stand.state.urls.apiLive],
    ['api ready', stand.state.urls.apiReady],
    ['web live', stand.state.urls.webLive],
    ['web ready', stand.state.urls.webReady],
  ];
  for (const [label, url] of probes) {
    const response = await httpStatus(url);
    let payloadOk = false;
    try {
      payloadOk = JSON.parse(response.text ?? '{}').status === 'ok';
    } catch { /* handled below */ }
    add(`${label} returns no-store ok JSON`, response.status === 200 && payloadOk &&
      /\bno-store\b/i.test(response.headers?.get?.('cache-control') ?? ''), `status=${response.status}`);
  }
  const apiTracks = await httpStatus(`${stand.state.urls.apiPublic}/tracks`);
  add('api catalogue responds', apiTracks.status === 200, `status=${apiTracks.status}`);
  const webHome = await httpStatus(`${stand.state.urls.webOrigin}/`);
  add('web home responds with HTML', webHome.status === 200 && /<html/i.test(webHome.text ?? ''), `status=${webHome.status}`);

  const migrationProbe = docker(['exec', containers.mongodb.Id, 'mongosh', '--quiet', '--eval', `
    const admin = db.getSiblingDB('admin');
    admin.auth(process.env.MONGO_INITDB_ROOT_USERNAME, process.env.MONGO_INITDB_ROOT_PASSWORD);
    const states = db.getSiblingDB('gurach').getCollection('_gurach_migration_state')
      .find({}, { _id: 1, status: 1, migrationVersion: 1 }).toArray();
    print(JSON.stringify(states));
  `], { allowFailure: true });
  if (migrationProbe.status !== 0) {
    add('migration state readable', false, migrationProbe.stderr?.trim() || 'mongosh failed');
  } else {
    try {
      const states = JSON.parse(migrationProbe.stdout.trim().split(/\r?\n/).at(-1));
      const completed = states.filter((entry) => entry.status === 'completed').length;
      add('all recorded migrations completed', states.length > 0 && completed === states.length, `completed=${completed}/${states.length}`);
    } catch {
      add('migration state readable', false, 'unexpected mongosh output');
    }
  }

  const secretValues = new Set(activeSecrets);
  let developerSecrets = [];
  for (const file of ['.local/mongo/dev.env', '.local/mongo/app.env']) {
    const filePath = path.join(root, file);
    if (!existsSync(filePath)) continue;
    try {
      const parsed = parseEnv(await readFile(filePath, 'utf8'));
      if (parsed.MONGODB_URI) {
        const uri = new URL(parsed.MONGODB_URI);
        if (uri.password) developerSecrets.push(decodeURIComponent(uri.password));
      }
      for (const [key, value] of Object.entries(parsed)) {
        if (SECRET_KEY.test(key) && value) developerSecrets.push(value);
      }
    } catch { /* an unreadable developer file is not a stand input */ }
  }
  add('keys disjoint from developer state', developerSecrets.every((value) => !secretValues.has(value)));

  const otherStates = [];
  try {
    for (const entry of await readdir(standsRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === stand.name) continue;
      try {
        otherStates.push(JSON.parse(await readFile(path.join(standsRoot, entry.name, 'state.json'), 'utf8')));
      } catch { /* incomplete other stand is ignored */ }
    }
  } catch { /* no other stands */ }
  const disjoint = otherStates.every((other) =>
    other.name !== stand.name && other.id !== stand.state.id && other.project !== stand.state.project &&
    other.network !== stand.state.network &&
    other.ports?.api !== stand.state.ports.api && other.ports?.web !== stand.state.ports.web &&
    other.volumes?.database !== stand.state.volumes.database && other.volumes?.media !== stand.state.volumes.media);
  add('ports, names, network, and volumes disjoint from other stands', disjoint);

  return { ok: checks.every((check) => check.ok), checks };
}

function formatVerify(result) {
  const failed = result.checks.filter((check) => !check.ok);
  const lines = [`verification ${result.ok ? 'passed' : 'FAILED'}: ${result.checks.length - failed.length}/${result.checks.length} checks ok`];
  for (const check of failed) lines.push(` - FAIL ${check.name}${check.detail ? ` (${check.detail})` : ''}`);
  return lines.join('\n');
}

async function verifyCommand(stand, options) {
  const result = await verifyStand(stand);
  if (options.json) {
    console.log(JSON.stringify({ name: stand.name, ...result }, null, 2));
  } else {
    console.log(formatVerify(result));
    const failed = result.checks.filter((check) => !check.ok);
    if (!failed.length && result.checks.every((check) => check.ok)) {
      const migrations = result.checks.find((check) => check.name === 'all recorded migrations completed');
      if (migrations?.detail) console.log(`migrations: ${migrations.detail}`);
    }
  }
  if (!result.ok) process.exitCode = 1;
  return result;
}

async function readyCommand(stand) {
  const probes = [
    ['api live', stand.state.urls.apiLive],
    ['api ready', stand.state.urls.apiReady],
    ['web live', stand.state.urls.webLive],
    ['web ready', stand.state.urls.webReady],
  ];
  let ok = true;
  for (const [label, url] of probes) {
    const response = await httpStatus(url);
    if (response.status !== 200) ok = false;
    console.log(`${label}: ${response.status || 'unreachable'} ${url}`);
  }
  if (!ok) process.exitCode = 1;
  return ok;
}

async function stopStand(stand) {
  assertOwnership(stand);
  const containers = containerMap(stand);
  for (const service of ['client', 'api', 'mongodb', 'setup']) {
    const container = containers[service];
    if (!container) continue;
    if (container.State?.Status === 'running') {
      console.log(`[stand] stopping ${service} gracefully`);
      compose(stand, ['stop', '-t', '30', service], { capture: false });
    }
  }
}

async function stopCommand(stand) {
  await stopStand(stand);
  console.log(`[stand] stopped ${stand.name}; volumes and generated keys are preserved`);
}

async function downCommand(stand) {
  await stopStand(stand);
  compose(stand, ['down', '--remove-orphans'], { capture: false });
  console.log(`[stand] removed containers and network for ${stand.name}; volumes and keys are preserved`);
}

async function destroyCommand(stand) {
  // Verify every expected resource and every resource carrying this stand's
  // labels/id before the first destructive command. Foreign resources are never
  // adopted or removed, even if they reuse a stand name or project name.
  assertOwnership(stand);
  for (const volumeName of Object.values(stand.state.volumes)) {
    const volume = inspectOptional('volume', volumeName);
    if (volume) assertStandLabels(volume.Labels, stand.state, 'volume', volume.Name);
  }
  const network = inspectOptional('network', stand.state.network);
  if (network) assertStandLabels(network.Labels, stand.state, 'network', network.Name);
  for (const [imageName, role] of [[stand.env.GURACH_API_IMAGE, 'api'], [stand.env.GURACH_CLIENT_IMAGE, 'web']]) {
    assertOwnedImage(imageName, stand.state, role);
  }
  await stopStand(stand);
  compose(stand, ['down', '--remove-orphans', '--timeout', '30'], { capture: false });
  for (const [volumeName, label] of Object.entries(stand.state.volumes)) {
    const volume = inspectOptional('volume', volumeName);
    if (!volume) continue;
    assertStandLabels(volume.Labels, stand.state, `volume ${label}`, volume.Name);
    docker(['volume', 'rm', volumeName], { capture: false });
  }
  for (const [imageName, role] of [[stand.env.GURACH_API_IMAGE, 'api'], [stand.env.GURACH_CLIENT_IMAGE, 'web']]) {
    const image = assertOwnedImage(imageName, stand.state, role);
    if (!image) continue;
    docker(['image', 'rm', imageName], { capture: false });
  }
  const allowedRoot = path.join(root, '.local', 'stand');
  if (path.dirname(stand.paths.stateDir) !== allowedRoot || path.basename(stand.paths.stateDir) !== stand.name) {
    fail('Refusing to remove a state directory outside .local/stand');
  }
  await rm(stand.paths.stateDir, { recursive: true, force: true });
  console.log(`[stand] destroyed ${stand.name}, its owned volumes, images, and generated keys`);
}

async function logsCommand(stand, options, service) {
  const args = ['logs', '--no-color', '--tail', String(options.tail)];
  if (service) {
    if (!MIGRATION_SERVICES.includes(service)) fail(`Unknown service "${service}"`);
    args.push(service);
  }
  const result = compose(stand, args, { allowFailure: true });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  process.stdout.write(redact(output));
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}

async function statusCommand(stand, options) {
  assertOwnership(stand);
  const containers = containerMap(stand);
  const summary = Object.fromEntries(MIGRATION_SERVICES.map((service) => {
    const container = containers[service];
    return [service, container ? {
      id: container.Id.slice(0, 12),
      status: container.State?.Status ?? 'unknown',
      health: container.State?.Health?.Status ?? null,
      exitCode: container.State?.ExitCode ?? null,
    } : null];
  }));
  if (options.json) {
    console.log(JSON.stringify({ name: stand.name, state: stand.state, containers: summary }, null, 2));
    return;
  }
  console.log(`stand: ${stand.name} (${stand.state.project})`);
  console.log(`web:   ${stand.state.urls.webOrigin}`);
  console.log(`api:   ${stand.state.urls.apiPublic}`);
  console.log(`state: ${path.relative(root, stand.paths.stateFile)}`);
  for (const service of MIGRATION_SERVICES) {
    const info = summary[service];
    console.log(`${service}: ${info ? `${info.status}${info.health ? `/${info.health}` : ''}` : 'missing'}`);
  }
}

function usage() {
  console.log(`Usage: node scripts/stand.mjs <command> [options]

Commands:
  up        Create and start an isolated stand (builds unique local images if needed)
  status    Show stand URLs, state file and container status
  state     Print public stand metadata JSON for other tooling
  ready     Check liveness and readiness endpoints
  verify    Validate config, isolation, resources, permissions, readiness and data/key separation
  stop      Gracefully stop containers, preserving data and generated keys
  down      Stop and remove containers/network, preserving volumes and keys
  destroy   Remove only this stand's containers, network, volumes, images and state
  reset     Destroy the named stand and create a fresh one from versioned configuration
  logs      Show redacted container logs ([service], --tail N)
  config:check  Validate configuration from --name or --env-file

Options:
  --name <id>       Unique stand name (default: generated staging-xxxxxxxx)
  --build           Build stand-unique images before starting
  --rebuild         Remove and rebuild stand-unique images
  --json            JSON output for status/state/verify
  --tail <n>        Log tail length (default 100)
  --env-file <path> Stand env file for config:check
  --help            Show this help
`);
}

function parseCli(argv) {
  const [command, ...rest] = argv;
  const options = { name: undefined, build: false, rebuild: false, json: false, tail: 100, envFile: undefined, positional: [] };
  for (let index = 0; index < rest.length; index += 1) {
    const arg = rest[index];
    if (arg === '--name' || arg === '--env-file' || arg === '--tail') {
      const value = rest[index + 1];
      if (!value) fail(`${arg} requires a value`);
      index += 1;
      if (arg === '--name') options.name = value;
      else if (arg === '--env-file') options.envFile = path.resolve(value);
      else {
        const tail = Number(value);
        if (!Number.isInteger(tail) || tail < 1 || tail > 5000) fail('--tail must be an integer between 1 and 5000');
        options.tail = tail;
      }
    } else if (arg.startsWith('--name=')) options.name = arg.slice('--name='.length);
    else if (arg.startsWith('--env-file=')) options.envFile = path.resolve(arg.slice('--env-file='.length));
    else if (arg.startsWith('--tail=')) {
      const tail = Number(arg.slice('--tail='.length));
      if (!Number.isInteger(tail) || tail < 1 || tail > 5000) fail('--tail must be an integer between 1 and 5000');
      options.tail = tail;
    } else if (arg === '--build') options.build = true;
    else if (arg === '--rebuild') options.rebuild = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg.startsWith('-')) fail(`Unknown option ${arg}`);
    else options.positional.push(arg);
  }
  return { command, options };
}

async function main() {
  const { command, options } = parseCli(process.argv.slice(2));
  if (!command || options.help || command === 'help' || command === '--help' || command === '-h') {
    usage();
    return;
  }
  if (command === 'config:check') {
    let values;
    if (options.envFile) values = parseEnv(await readFile(options.envFile, 'utf8'));
    else if (options.name) values = (await loadStand(options.name)).env;
    else fail('config:check requires --name or --env-file');
    const errors = validateStandEnv(values);
    if (errors.length) {
      for (const error of errors) console.error(`ERROR: ${error}`);
      process.exitCode = 1;
    } else {
      console.log('Stand configuration is valid');
    }
    return;
  }

  if (command === 'up' || command === 'reset') {
    if (command === 'reset') {
      if (!options.name) fail('reset requires --name to avoid deleting another stand');
      if (existsSync(statePaths(options.name).stateDir)) {
        await destroyCommand(await loadStand(options.name));
      }
    }
    let stand;
    if (options.name) {
      stand = existsSync(statePaths(options.name).stateDir)
        ? await loadStand(options.name)
        : await createStand(options.name);
    } else {
      stand = await createStand(newStandName());
    }
    await up(stand, { build: options.build || command === 'reset', rebuild: options.rebuild });
    return;
  }

  if (command === 'state') {
    if (!options.name) fail('state requires --name');
    const stand = await loadStand(options.name);
    console.log(JSON.stringify(stand.state, null, 2));
    return;
  }

  if (!dockerAvailable()) fail('Docker daemon is unavailable');
  const commandNeedsName = ['status', 'ready', 'verify', 'stop', 'down', 'destroy', 'logs'];
  if (!commandNeedsName.includes(command)) fail(`Unknown command "${command}"`);
  if (!options.name) fail(`${command} requires --name`);
  const stand = await loadStand(options.name);

  if (command === 'status') await statusCommand(stand, options);
  else if (command === 'ready') await readyCommand(stand);
  else if (command === 'verify') await verifyCommand(stand, options);
  else if (command === 'stop') await stopCommand(stand);
  else if (command === 'down') await downCommand(stand);
  else if (command === 'destroy') await destroyCommand(stand);
  else if (command === 'logs') await logsCommand(stand, options, options.positional[0]);
}

main().catch((error) => {
  console.error(`stand error: ${redact(error?.message ?? error)}`);
  process.exitCode = 1;
});
