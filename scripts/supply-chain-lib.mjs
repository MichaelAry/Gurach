import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SHA256_RE = /^sha256:[0-9a-f]{64}$/;
export const PINNED_REF_RE = /^[^\s@]+(?::[^\s@]+)?@sha256:[0-9a-f]{64}$/;
export const ACTION_PIN_RE = /^[^@\s]+@[0-9a-f]{40}$/;

const SECRET_PATTERNS = [
  { rule: 'private-key', regex: /-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----/ },
  { rule: 'github-token', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,})\b/ },
  { rule: 'aws-access-key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { rule: 'google-api-key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { rule: 'slack-token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  {
    rule: 'assigned-secret',
    regex: /\b(?:password|passwd|secret|token|api[_-]?key|private[_-]?key)\b\s*[:=]\s*['"]([^'"\s${}]{24,})['"]/i,
    allow: /(process\.env|require\(|import\(|example|dummy|placeholder|fixture|redacted|replace|test|\b[A-Z][A-Z0-9]+(?:_[A-Z0-9]+){2,}\b)/i,
  },
];

const SENSITIVE_PATH_PATTERNS = [
  { rule: 'tracked-env-file', regex: /(^|\/)(?:\.env(?:\..+)?|install\.env|dev\.env|app\.env)$/i, allow: /(^|\/)\.env\.example$/ },
  { rule: 'tracked-key-material', regex: /(^|\/)(?:id_(?:rsa|dsa|ecdsa|ed25519)(?:\.[^.]+)?|[^/]+\.(?:pem|key|p12|pfx|jks|keystore))$/i },
  { rule: 'tracked-local-state', regex: /(^|\/)\.local\// },
  { rule: 'tracked-release-state', regex: /(^|\/)(?:images\.env|install-error\.log)$/ },
];

const IGNORED_DIRS = new Set([
  '.git', 'node_modules', '.next', '.next-e2e', '.next-e2e-https', '.next-e2e-meta',
  '.local', 'dist', '.tools', 'coverage', 'playwright-report', 'test-results',
  'test-results-https', '.vscode', '.idea',
]);

const ALLOWED_PACKAGE_PATHS = [
  /^install\.(?:sh|cmd|ps1)$/,
  /^deploy\/(?:compose\.yml|mongo-ready\.js|setup\.mjs|images\.env|release-manifest\.json|base-images\.env|check-image-refs\.sh)$/,
  /^docker\/mongo\/(?:entrypoint\.sh|01-create-app-user\.js)$/,
  /^sbom\/[A-Za-z0-9._-]+\.cdx\.json$/,
];

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function parseEnv(text, file = '<env>') {
  const values = {};
  const seen = new Set();
  for (const [index, rawLine] of text.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match) throw new Error(`${file}:${index + 1}: invalid env line`);
    const [, key, value] = match;
    if (seen.has(key)) throw new Error(`${file}:${index + 1}: duplicate ${key}`);
    seen.add(key);
    values[key] = value;
  }
  return values;
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function listFiles(root, options = {}) {
  const maxFiles = options.maxFiles ?? 5000;
  if (options.git !== false && fs.existsSync(path.join(root, '.git'))) {
    try {
      const listed = execFileSync('git', ['-C', root, 'ls-files', '-z', '-co', '--exclude-standard'], {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
      });
      const files = [];
      for (const name of listed.split('\0')) {
        if (!name) continue;
        const full = path.join(root, name);
        if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
        files.push(name);
        if (files.length >= maxFiles) throw new Error(`File scan exceeded ${maxFiles} files`);
      }
      return files.sort();
    } catch {
      // Fall back to a bounded directory walk for non-git fixtures.
    }
  }
  const files = [];
  function walk(directory, relative) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (files.length >= maxFiles) throw new Error(`File scan exceeded ${maxFiles} files`);
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        walk(path.join(directory, entry.name), childRelative);
      } else if (entry.isFile()) {
        files.push(childRelative);
      }
    }
  }
  walk(root, '');
  return files.sort();
}

export function scanSecretsText(text, file) {
  const findings = [];
  const lines = text.split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    for (const pattern of SECRET_PATTERNS) {
      const match = pattern.regex.exec(line);
      if (!match) continue;
      if (pattern.allow && pattern.allow.test(match[0])) continue;
      findings.push({ file, line: index + 1, rule: pattern.rule });
    }
  }
  return findings;
}

export function scanSecrets(root) {
  const findings = [];
  for (const file of listFiles(root)) {
    for (const pattern of SENSITIVE_PATH_PATTERNS) {
      if (pattern.regex.test(file) && !(pattern.allow && pattern.allow.test(file))) {
        findings.push({ file, line: 0, rule: pattern.rule });
      }
    }
    const full = path.join(root, file);
    const stat = fs.statSync(full);
    if (stat.size > 2 * 1024 * 1024) continue;
    const buffer = fs.readFileSync(full);
    if (buffer.includes(0)) continue;
    findings.push(...scanSecretsText(buffer.toString('utf8'), file));
  }
  return findings;
}

export function parseWorkflowUses(text) {
  const uses = [];
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const withoutComment = line.replace(/\s+#.*$/, '');
    const match = /^\s*(?:-\s*)?uses:\s*['"]?([^'"\s]+)['"]?\s*$/.exec(withoutComment);
    if (match) uses.push({ ref: match[1], line: index + 1 });
  }
  return uses;
}

export function checkWorkflowPolicy(root) {
  const errors = [];
  const workflowDirectory = path.join(root, '.github', 'workflows');
  if (!fs.existsSync(workflowDirectory)) return ['Missing .github/workflows directory'];
  const files = fs.readdirSync(workflowDirectory).filter(name => /\.ya?ml$/i.test(name)).sort();
  if (!files.length) errors.push('No workflow files found');
  for (const file of files) {
    const full = path.join(workflowDirectory, file);
    const text = fs.readFileSync(full, 'utf8');
    for (const { ref, line } of parseWorkflowUses(text)) {
      if (ref.startsWith('./')) continue;
      if (ref.startsWith('docker://')) {
        if (!/@sha256:[0-9a-f]{64}$/.test(ref)) {
          errors.push(`${file}:${line}: docker action is not pinned by digest: ${ref}`);
        }
        continue;
      }
      if (!ACTION_PIN_RE.test(ref)) {
        errors.push(`${file}:${line}: action is not pinned to a full commit SHA: ${ref}`);
      }
    }
    if (/^\s*permissions:\s*write-all\s*$/m.test(text)) {
      errors.push(`${file}: workflow uses permissions: write-all`);
    }
    if (!/^permissions:/m.test(text)) {
      errors.push(`${file}: workflow must declare top-level permissions`);
    }
    if (/\bsecrets:\s*inherit\b/.test(text)) {
      errors.push(`${file}: workflow must not inherit all secrets`);
    }
    for (const match of text.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)) {
      const allowedProtected = file === 'install-release.yml' && ['RELEASE_APPROVAL_SHA', 'RELEASE_DECISION_JSON'].includes(match[1]);
      if (match[1] !== 'GITHUB_TOKEN' && !allowedProtected) {
        errors.push(`${file}: workflow references persistent secret secrets.${match[1]}`);
      }
    }
    if (/^\s*pull_request_target:/m.test(text)) {
      errors.push(`${file}: pull_request_target is not allowed`);
    }
  }

  const release = path.join(workflowDirectory, 'install-release.yml');
  if (fs.existsSync(release)) {
    const text = fs.readFileSync(release, 'utf8');
    const required = [
      [/^\s*environment:\s*release\s*$/m, 'release workflow must use the protected release environment'],
      [/persist-credentials:\s*false/, 'release checkout must not persist credentials'],
      [/id-token:\s*write/, 'release workflow must allow short-lived OIDC tokens'],
      [/attestations:\s*write/, 'release workflow must allow artifact attestations'],
      [/actions\/attest@[0-9a-f]{40}/, 'release workflow must attest images and SBOMs with pinned actions/attest'],
      [/actions\/attest-build-provenance@[0-9a-f]{40}/, 'release workflow must generate build provenance'],
      [/verify-release/, 'release workflow must verify immutable image references before publishing'],
      [/verify-package/, 'release workflow must verify the release package before publishing'],
      [/--sbom|sbom/, 'release workflow must generate and include SBOMs'],
      [/release-gate:\s*$/m, 'release workflow must define the default-deny release gate job'],
      [/needs:\s*release-gate\s*$/m, 'release job must depend on release-gate approval'],
      [/node scripts\/release-gate\.mjs/, 'release workflow must invoke the release gate script'],
      [/--approval-sha/, 'release workflow must require protected approval for the exact SHA'],
      [/--require-installer/, 'release workflow must require installer evidence'],
    ];
    for (const [regex, message] of required) {
      if (!regex.test(text)) errors.push(`install-release.yml: ${message}`);
    }
    const gateBlock = /# >>> PROD-25 release gate block[\s\S]*?# <<< PROD-25 release gate block/.exec(text)?.[0] ?? '';
    if (!gateBlock) errors.push('install-release.yml: missing PROD-25 release gate block markers');
    if (/--built-images-env/.test(gateBlock)) {
      errors.push('install-release.yml: release gate must not require built image digests before the build step');
    }
  }
  const security = path.join(workflowDirectory, 'security.yml');
  if (!fs.existsSync(security)) {
    errors.push('Missing .github/workflows/security.yml for secret scanning and static analysis');
  }
  return errors;
}

export function checkImagePolicy(root) {
  const errors = [];
  const basePath = path.join(root, 'deploy', 'base-images.env');
  if (!fs.existsSync(basePath)) return ['Missing deploy/base-images.env with pinned base images'];
  let base;
  try {
    base = parseEnv(fs.readFileSync(basePath, 'utf8'), 'deploy/base-images.env');
  } catch (error) {
    return [error.message];
  }
  if (!base.GURACH_NODE_IMAGE || !PINNED_REF_RE.test(base.GURACH_NODE_IMAGE)) {
    errors.push('deploy/base-images.env: GURACH_NODE_IMAGE must be pinned by sha256 digest');
  }
  if (!base.GURACH_MONGO_IMAGE || !PINNED_REF_RE.test(base.GURACH_MONGO_IMAGE)) {
    errors.push('deploy/base-images.env: GURACH_MONGO_IMAGE must be pinned by sha256 digest');
  }
  const nodeRef = base.GURACH_NODE_IMAGE;
  const mongoRef = base.GURACH_MONGO_IMAGE;

  for (const dockerfile of ['deploy/Dockerfile.api', 'deploy/Dockerfile.client']) {
    const file = path.join(root, dockerfile);
    if (!fs.existsSync(file)) {
      errors.push(`Missing ${dockerfile}`);
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    const arg = /^ARG NODE_IMAGE=(\S+)\s*$/m.exec(text);
    if (!arg || arg[1] !== nodeRef) {
      errors.push(`${dockerfile}: ARG NODE_IMAGE default must equal the pinned Node image`);
    }
    for (const match of text.matchAll(/^FROM\s+(\S+)/gm)) {
      const image = match[1];
      if (image !== '${NODE_IMAGE}' && !PINNED_REF_RE.test(image)) {
        errors.push(`${dockerfile}: FROM must use NODE_IMAGE or a digest-pinned image: ${image}`);
      }
    }
    if (!text.includes('USER node')) {
      errors.push(`${dockerfile}: final image must run as the non-root node user`);
    }
  }

  const composeFile = path.join(root, 'deploy', 'compose.yml');
  if (!fs.existsSync(composeFile)) {
    errors.push('Missing deploy/compose.yml');
  } else {
    const text = fs.readFileSync(composeFile, 'utf8');
    if (!text.includes(`\${GURACH_MONGO_IMAGE:-${mongoRef}}`)) {
      errors.push('deploy/compose.yml: MongoDB image default must match deploy/base-images.env');
    }
  }
  const buildCompose = path.join(root, 'deploy', 'compose.build.yml');
  if (!fs.existsSync(buildCompose) || !/NODE_IMAGE:\s*\$\{GURACH_NODE_IMAGE:\?\}/.test(fs.readFileSync(buildCompose, 'utf8'))) {
    errors.push('deploy/compose.build.yml: must pass the pinned GURACH_NODE_IMAGE build arg');
  }
  for (const compose of ['docker-compose.yml', 'docker-compose.dev.yml']) {
    const file = path.join(root, compose);
    if (!fs.existsSync(file)) {
      errors.push(`Missing ${compose}`);
      continue;
    }
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(mongoRef)) {
      errors.push(`${compose}: MongoDB image must match the pinned digest in deploy/base-images.env`);
    }
  }
  for (const composeFile2 of ['deploy/compose.yml', 'docker-compose.yml', 'docker-compose.dev.yml']) {
    const file = path.join(root, composeFile2);
    if (!fs.existsSync(file)) continue;
    for (const [index, line] of fs.readFileSync(file, 'utf8').split(/\r?\n/).entries()) {
      const match = /^\s+image:\s*(.+?)\s*$/.exec(line);
      if (!match) continue;
      const value = match[1];
      const allowed = (
        PINNED_REF_RE.test(value) ||
        /^\$\{GURACH_(?:API|CLIENT|MONGO)_IMAGE(?::[-?][^}]*)?\}$/.test(value) ||
        /^gurach-(?:api|client):local$/.test(value)
      );
      if (!allowed) errors.push(`${composeFile2}:${index + 1}: unpinned image reference: ${value}`);
    }
  }

  const dockerignoreFile = path.join(root, '.dockerignore');
  if (!fs.existsSync(dockerignoreFile)) {
    errors.push('Missing .dockerignore');
  } else {
    const patterns = new Set(fs.readFileSync(dockerignoreFile, 'utf8').split(/\r?\n/).map(line => line.trim()));
    for (const required of [
      '**/node_modules', '**/.env*', '**/.local', '**/.npmrc', '.git', '.github',
      'docs', 'scripts', 'server/test', 'server/static', 'client/tests', 'client/scripts',
    ]) {
      if (!patterns.has(required)) errors.push(`.dockerignore: missing exclusion '${required}'`);
    }
  }

  const installSh = path.join(root, 'install.sh');
  const installPs1 = path.join(root, 'install.ps1');
  if (!fs.existsSync(installSh) || !fs.readFileSync(installSh, 'utf8').includes('check-image-refs.sh')) {
    errors.push('install.sh: must validate release image references before pulling');
  }
  if (!fs.existsSync(installPs1) || !fs.readFileSync(installPs1, 'utf8').includes('Assert-PinnedImageRef')) {
    errors.push('install.ps1: must validate release image references before pulling');
  }
  return errors;
}

export function checkSupplyChain(root, options = {}) {
  const errors = [];
  const checks = [];
  const workflowErrors = checkWorkflowPolicy(root);
  checks.push('workflow-pins');
  errors.push(...workflowErrors);
  const imageErrors = checkImagePolicy(root);
  checks.push('image-pins');
  errors.push(...imageErrors);
  if (!options.skipSecrets) {
    const findings = scanSecrets(root);
    checks.push('secret-scan');
    for (const finding of findings) {
      errors.push(`${finding.file}${finding.line ? `:${finding.line}` : ''}: ${finding.rule}`);
    }
  }
  return { ok: errors.length === 0, checks, errors };
}

function parsePackageName(lockKey) {
  const marker = 'node_modules/';
  const index = lockKey.lastIndexOf(marker);
  if (index < 0) return lockKey;
  return lockKey.slice(index + marker.length);
}

function integrityToHash(integrity) {
  if (!integrity) return null;
  const algorithms = { sha512: 'SHA-512', sha256: 'SHA-256', sha1: 'SHA-1' };
  for (const part of integrity.split(/\s+/)) {
    const match = /^(sha512|sha256|sha1)-([A-Za-z0-9+/=]+)$/.exec(part);
    if (!match) continue;
    return { alg: algorithms[match[1]], content: Buffer.from(match[2], 'base64').toString('hex') };
  }
  return null;
}

export function npmPurl(name, version) {
  if (name.startsWith('@')) {
    const [scope, pkg] = name.slice(1).split('/');
    return `pkg:npm/%40${encodeURIComponent(scope)}/${encodeURIComponent(pkg ?? '')}@${encodeURIComponent(version)}`;
  }
  return `pkg:npm/${encodeURIComponent(name)}@${encodeURIComponent(version)}`;
}

function resolveDependencyPath(packages, fromKey, dependency) {
  let current = fromKey;
  while (true) {
    const candidate = current ? `${current}/node_modules/${dependency}` : `node_modules/${dependency}`;
    if (packages[candidate]) return candidate;
    const index = current.lastIndexOf('/node_modules/');
    if (index < 0) {
      if (current.startsWith('node_modules/')) {
        current = '';
        continue;
      }
      return null;
    }
    current = current.slice(0, index);
  }
}

export function parseDpkgQuery(output) {
  return output.split(/\r?\n/).filter(Boolean).map(line => {
    const [name, version, architecture] = line.split('\t');
    if (!name || !version || !architecture) throw new Error(`Invalid dpkg-query row: ${line}`);
    return { name, version, architecture };
  }).sort((a, b) => `${a.name}@${a.version}`.localeCompare(`${b.name}@${b.version}`));
}

export function buildSbom({ root, component, inspection, dpkg = [], expectedRef, timestamp, revision }) {
  if (!['api', 'client'].includes(component)) throw new Error(`Unknown component: ${component}`);
  const packageDir = component === 'api' ? 'server' : 'client';
  const lockPath = path.join(root, packageDir, 'package-lock.json');
  const packageJson = readJson(path.join(root, packageDir, 'package.json'));
  const lockText = fs.readFileSync(lockPath, 'utf8');
  const lock = JSON.parse(lockText);
  const lockSha256 = sha256Hex(lockText);
  const baseImages = parseEnv(fs.readFileSync(path.join(root, 'deploy', 'base-images.env'), 'utf8'));
  const baseRef = baseImages.GURACH_NODE_IMAGE;
  const baseDigest = baseRef.slice(baseRef.lastIndexOf('@') + 1);
  const nodeVersion = fs.readFileSync(path.join(root, '.node-version'), 'utf8').trim();
  const sourceRevision = revision ?? process.env.GITHUB_SHA ?? safeGit(root, ['rev-parse', 'HEAD']) ?? 'unknown';
  const generatedAt = timestamp
    ? new Date(timestamp).toISOString()
    : process.env.SOURCE_DATE_EPOCH
      ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
      : new Date().toISOString();

  let imageDigest = null;
  if (expectedRef) {
    if (!PINNED_REF_RE.test(expectedRef)) throw new Error(`Expected image reference is not digest-pinned: ${expectedRef}`);
    imageDigest = expectedRef.slice(expectedRef.lastIndexOf('@') + 1);
    if (inspection) {
      const repo = expectedRef.slice(0, expectedRef.lastIndexOf('@'));
      const repoDigests = inspection.RepoDigests ?? [];
      if (!repoDigests.includes(expectedRef) && !repoDigests.includes(`${repo}@${imageDigest}`)) {
        throw new Error(`Image digest mismatch: ${expectedRef} does not match inspected RepoDigests`);
      }
    }
  }
  if (!imageDigest && inspection) {
    const repoDigests = inspection.RepoDigests ?? [];
    if (repoDigests.length) {
      imageDigest = repoDigests[0].slice(repoDigests[0].lastIndexOf('@') + 1);
    } else {
      imageDigest = `sha256:${String(inspection.Id ?? '').replace(/^sha256:/, '')}`;
    }
  }
  if (imageDigest && !SHA256_RE.test(imageDigest)) {
    throw new Error(`Cannot determine a valid image digest for SBOM: ${imageDigest}`);
  }
  const imageDigestHex = imageDigest ? imageDigest.slice('sha256:'.length) : null;

  const included = new Map();
  for (const [lockKey, info] of Object.entries(lock.packages ?? {})) {
    if (!lockKey) continue;
    if (info.dev === true) continue;
    const name = parsePackageName(lockKey);
    if (!name || !info.version) continue;
    const ref = npmPurl(name, info.version);
    if (!included.has(lockKey)) included.set(lockKey, { ref, name, version: info.version, info });
  }
  const componentsByRef = new Map();
  for (const entry of included.values()) {
    if (componentsByRef.has(entry.ref)) continue;
    const componentEntry = {
      type: 'library',
      'bom-ref': entry.ref,
      name: entry.name,
      version: entry.version,
      purl: entry.ref,
    };
    const hash = integrityToHash(entry.info.integrity);
    if (hash) componentEntry.hashes = [hash];
    if (entry.info.license) componentEntry.licenses = [{ license: { name: String(entry.info.license) } }];
    if (entry.info.resolved) componentEntry.externalReferences = [{ type: 'distribution', url: entry.info.resolved }];
    componentsByRef.set(entry.ref, componentEntry);
  }
  const pathToRef = new Map();
  for (const [lockKey, entry] of included) pathToRef.set(lockKey, entry.ref);

  const dependenciesByRef = new Map();
  const rootRef = `gurach:image:${component}`;
  const baseComponentRef = `base:${baseRef}`;
  const directRefs = new Set();
  for (const dependency of Object.keys(packageJson.dependencies ?? {})) {
    const key = resolveDependencyPath(lock.packages ?? {}, '', dependency);
    if (key && pathToRef.has(key)) directRefs.add(pathToRef.get(key));
  }
  for (const [lockKey, entry] of included) {
    const info = lock.packages[lockKey];
    const childRefs = new Set();
    for (const dependency of Object.keys(info.dependencies ?? {})) {
      const childKey = resolveDependencyPath(lock.packages ?? {}, lockKey, dependency);
      if (childKey && pathToRef.has(childKey)) childRefs.add(pathToRef.get(childKey));
    }
    if (!dependenciesByRef.has(entry.ref)) {
      dependenciesByRef.set(entry.ref, new Set());
    }
    for (const child of childRefs) dependenciesByRef.get(entry.ref).add(child);
  }

  const components = [
    {
      type: 'container',
      'bom-ref': baseComponentRef,
      name: 'node',
      version: nodeVersion,
      hashes: [{ alg: 'SHA-256', content: baseDigest.replace(/^sha256:/, '') }],
      properties: [
        { name: 'gurach:base-image:reference', value: baseRef },
        { name: 'gurach:base-image:distribution', value: 'debian-12-bookworm-slim' },
      ],
    },
    ...Array.from(componentsByRef.values()).sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref'])),
  ];
  const osRefs = [];
  for (const pkg of dpkg) {
    const ref = `deb:debian12/${pkg.name}@${pkg.version}/${pkg.architecture}`;
    osRefs.push(ref);
    components.push({
      type: 'library',
      'bom-ref': ref,
      group: 'debian',
      name: pkg.name,
      version: pkg.version,
      purl: `pkg:deb/debian/${encodeURIComponent(pkg.name)}@${encodeURIComponent(pkg.version)}?arch=${encodeURIComponent(pkg.architecture)}&distro=debian-12`,
      properties: [{ name: 'gurach:package-manager', value: 'dpkg' }],
    });
  }
  components.sort((a, b) => a['bom-ref'].localeCompare(b['bom-ref']));

  const dependencyList = [
    {
      ref: rootRef,
      dependsOn: [baseComponentRef, ...Array.from(directRefs).sort(), ...osRefs.sort()],
    },
    { ref: baseComponentRef, dependsOn: [] },
  ];
  for (const ref of Array.from(dependenciesByRef.keys()).sort()) {
    dependencyList.push({ ref, dependsOn: Array.from(dependenciesByRef.get(ref)).sort() });
  }
  for (const osRef of osRefs.sort()) dependencyList.push({ ref: osRef, dependsOn: [] });
  dependencyList.sort((a, b) => a.ref.localeCompare(b.ref));

  const rootComponent = {
    type: 'container',
    'bom-ref': rootRef,
    name: `gurach-${component}`,
    version: sourceRevision,
    ...(imageDigest ? { hashes: [{ alg: 'SHA-256', content: imageDigestHex }] } : {}),
    properties: [
      { name: 'gurach:component', value: component },
      { name: 'gurach:package-version', value: String(packageJson.version) },
      { name: 'gurach:lockfile', value: `${packageDir}/package-lock.json` },
      { name: 'gurach:lockfile:sha256', value: lockSha256 },
      { name: 'gurach:node-version', value: nodeVersion },
      { name: 'gurach:source-revision', value: sourceRevision },
      ...(imageDigest ? [{ name: 'gurach:image:digest', value: imageDigest }] : []),
      ...(expectedRef ? [{ name: 'gurach:image:reference', value: expectedRef }] : []),
      ...(inspection?.Id ? [{ name: 'gurach:image:local-id', value: String(inspection.Id) }] : []),
      ...(inspection?.Architecture ? [{ name: 'gurach:image:architecture', value: String(inspection.Architecture) }] : []),
    ],
  };

  const bom = {
    bomFormat: 'CycloneDX',
    specVersion: '1.6',
    version: 1,
    metadata: {
      timestamp: generatedAt,
      tools: {
        components: [
          {
            type: 'application',
            name: 'gurach-supply-chain',
            version: '1.0.0',
          },
        ],
      },
      component: rootComponent,
      properties: [
        { name: 'gurach:sbom:generator', value: 'scripts/supply-chain.mjs' },
        { name: 'gurach:sbom:component', value: component },
      ],
    },
    components,
    dependencies: dependencyList,
  };
  const serialBasis = JSON.stringify(bom);
  const serialHash = sha256Hex(serialBasis);
  bom.serialNumber = `urn:uuid:${serialHash.slice(0, 8)}-${serialHash.slice(8, 12)}-4${serialHash.slice(13, 16)}-8${serialHash.slice(17, 20)}-${serialHash.slice(20, 32)}`;
  return {
    bom,
    summary: {
      component,
      imageDigest,
      lockSha256,
      npmComponents: componentsByRef.size,
      osComponents: osRefs.length,
      totalComponents: components.length,
      timestamp: generatedAt,
      revision: sourceRevision,
    },
  };
}

function safeGit(root, args) {
  try {
    return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function sbomProperty(sbom, name) {
  return sbom.metadata?.component?.properties?.find(property => property.name === name)?.value;
}

export function verifySbom(sbom, { root, component, expectedDigest }) {
  const errors = [];
  if (sbom?.bomFormat !== 'CycloneDX' || sbom?.specVersion !== '1.6') {
    errors.push('SBOM must be CycloneDX 1.6 JSON');
    return errors;
  }
  if (sbom.metadata?.component?.type !== 'container' || sbom.metadata?.component?.name !== `gurach-${component}`) {
    errors.push(`SBOM root component does not describe gurach-${component}`);
  }
  if (sbomProperty(sbom, 'gurach:component') !== component) errors.push('SBOM component property mismatch');
  const packageDir = component === 'api' ? 'server' : 'client';
  const lockText = fs.readFileSync(path.join(root, packageDir, 'package-lock.json'), 'utf8');
  if (sbomProperty(sbom, 'gurach:lockfile:sha256') !== sha256Hex(lockText)) {
    errors.push('SBOM lockfile hash does not match the current package-lock.json');
  }
  const digestProperty = sbomProperty(sbom, 'gurach:image:digest');
  if (expectedDigest) {
    if (digestProperty !== expectedDigest) {
      errors.push(`SBOM image digest ${digestProperty} does not match expected ${expectedDigest}`);
    }
    const rootHash = sbom.metadata?.component?.hashes?.find(hash => hash.alg === 'SHA-256')?.content;
    if (rootHash !== expectedDigest.replace(/^sha256:/, '')) {
      errors.push('SBOM root content hash does not match the expected image digest');
    }
  }
  const refs = new Set((sbom.components ?? []).map(item => item['bom-ref']));
  if (!refs.has('base:' + parseEnv(fs.readFileSync(path.join(root, 'deploy', 'base-images.env'), 'utf8')).GURACH_NODE_IMAGE)) {
    errors.push('SBOM is missing the pinned Node base image component');
  }
  if (!(sbom.components ?? []).some(item => typeof item.purl === 'string' && item.purl.startsWith('pkg:npm/'))) {
    errors.push('SBOM is missing npm dependencies');
  }
  for (const dependency of sbom.dependencies ?? []) {
    for (const target of dependency.dependsOn ?? []) {
      if (target !== dependency.ref && !refs.has(target) && target !== sbom.metadata?.component?.['bom-ref']) {
        errors.push(`SBOM dependency references unknown component: ${target}`);
      }
    }
  }
  return errors;
}

export function generateImageInventory(imageRef) {
  let inspection;
  try {
    const output = execFileSync('docker', ['image', 'inspect', imageRef], {
      encoding: 'utf8',
      maxBuffer: 8 * 1024 * 1024,
    });
    inspection = JSON.parse(output)[0];
  } catch (error) {
    throw new Error(`Cannot inspect image ${imageRef}: ${error.message}`);
  }
  const dpkgOutput = execFileSync('docker', [
    'run', '--rm', '--network', 'none', '--read-only',
    '--entrypoint', 'dpkg-query', imageRef,
    '-W', '-f=${Package}\t${Version}\t${Architecture}\n',
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  return { inspection, dpkg: parseDpkgQuery(dpkgOutput) };
}

function parseRef(value, label) {
  if (!PINNED_REF_RE.test(value)) throw new Error(`${label} must be pinned as ref@sha256:<64 hex>: ${value}`);
  return { ref: value, digest: value.slice(value.lastIndexOf('@') + 1) };
}

export function readImagesEnv(file) {
  const values = parseEnv(fs.readFileSync(file, 'utf8'), file);
  const images = {};
  for (const [key, service] of [
    ['GURACH_API_IMAGE', 'api'],
    ['GURACH_CLIENT_IMAGE', 'client'],
    ['GURACH_MONGO_IMAGE', 'mongodb'],
  ]) {
    if (!values[key]) throw new Error(`${file}: missing ${key}`);
    images[service] = parseRef(values[key], `${file}:${key}`);
  }
  return { values, images };
}

export function verifyRelease({ root, imagesEnvPath, manifestPath, sbomDir }) {
  const errors = [];
  const { images } = readImagesEnv(imagesEnvPath);
  const baseImages = parseEnv(fs.readFileSync(path.join(root, 'deploy', 'base-images.env'), 'utf8'));
  const composeText = fs.readFileSync(path.join(root, 'deploy', 'compose.yml'), 'utf8');
  if (!composeText.includes(`\${GURACH_MONGO_IMAGE:-${baseImages.GURACH_MONGO_IMAGE}}`)) {
    errors.push('compose default MongoDB digest does not match base-images.env');
  }
  if (!composeText.includes('GURACH_API_IMAGE') || !composeText.includes('GURACH_CLIENT_IMAGE')) {
    errors.push('compose must source API and client images from release images.env');
  }
  let manifest = null;
  if (manifestPath) {
    try {
      manifest = readJson(manifestPath);
    } catch (error) {
      errors.push(`Cannot read release manifest: ${error.message}`);
      return { ok: false, errors, images };
    }
    if (manifest.manifestVersion !== 1) errors.push('Unsupported release manifest version');
    for (const service of ['api', 'client', 'mongodb']) {
      const expected = manifest.images?.[service];
      if (!expected || expected.ref !== images[service].ref || expected.digest !== images[service].digest) {
        errors.push(`Refusing release: ${service} image digest differs from release manifest`);
      }
    }
    for (const component of ['api', 'client']) {
      const sbomEntry = manifest.sboms?.[component];
      if (!sbomEntry || !/^[A-Za-z0-9._-]+\.cdx\.json$/.test(sbomEntry.file ?? '') || !SHA256_RE.test(`sha256:${sbomEntry.sha256 ?? ''}`)) {
        errors.push(`Release manifest is missing a valid SBOM entry for ${component}`);
        continue;
      }
      if (sbomDir) {
        const file = path.join(sbomDir, sbomEntry.file);
        if (!fs.existsSync(file)) {
          errors.push(`Missing SBOM file: ${sbomEntry.file}`);
          continue;
        }
        const content = fs.readFileSync(file);
        if (sha256Hex(content) !== sbomEntry.sha256) {
          errors.push(`SBOM hash mismatch for ${component}`);
          continue;
        }
        let sbom;
        try {
          sbom = JSON.parse(content.toString('utf8'));
        } catch {
          errors.push(`Invalid JSON SBOM for ${component}`);
          continue;
        }
        errors.push(...verifySbom(sbom, {
          root,
          component,
          expectedDigest: images[component].digest,
        }));
      }
    }
  }
  return { ok: errors.length === 0, errors, images, manifest };
}

export function createReleaseManifest({ root, imagesEnvPath, sbomApiPath, sbomClientPath, output, revision }) {
  const { images } = readImagesEnv(imagesEnvPath);
  const sboms = {};
  for (const [component, file] of [['api', sbomApiPath], ['client', sbomClientPath]]) {
    const content = fs.readFileSync(file);
    const sbom = JSON.parse(content.toString('utf8'));
    const errors = verifySbom(sbom, { root, component, expectedDigest: images[component].digest });
    if (errors.length) throw new Error(errors.join('; '));
    sboms[component] = { file: path.basename(file), sha256: sha256Hex(content) };
  }
  const manifest = {
    manifestVersion: 1,
    source: {
      revision: revision ?? process.env.GITHUB_SHA ?? safeGit(root, ['rev-parse', 'HEAD']) ?? 'unknown',
      nodeImage: parseEnv(fs.readFileSync(path.join(root, 'deploy', 'base-images.env'), 'utf8')).GURACH_NODE_IMAGE,
    },
    images: {
      api: images.api,
      client: images.client,
      mongodb: images.mongodb,
    },
    sboms,
  };
  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.writeFileSync(output, `${JSON.stringify(manifest)}\n`);
  return manifest;
}

export function verifyPackage({ root, directory }) {
  const errors = [];
  const files = [];
  function walk(current, relative) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const childRelative = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        errors.push(`${childRelative}: symlinks are not allowed in the release package`);
        continue;
      }
      if (entry.isDirectory()) {
        walk(path.join(current, entry.name), childRelative);
      } else if (entry.isFile()) {
        files.push(childRelative);
      }
    }
  }
  walk(directory, '');
  for (const file of files.sort()) {
    if (!ALLOWED_PACKAGE_PATHS.some(pattern => pattern.test(file))) {
      errors.push(`${file}: unexpected file in release package`);
    }
    const buffer = fs.readFileSync(path.join(directory, file));
    if (buffer.includes(0)) continue;
    for (const finding of scanSecretsText(buffer.toString('utf8'), file)) {
      errors.push(`${file}:${finding.line}: ${finding.rule}`);
    }
    if (file !== 'deploy/images.env') {
      for (const pattern of SENSITIVE_PATH_PATTERNS) {
        if (pattern.regex.test(file) && !(pattern.allow && pattern.allow.test(file))) {
          errors.push(`${file}: ${pattern.rule}`);
        }
      }
    }
  }
  const imagesEnv = path.join(directory, 'deploy', 'images.env');
  if (!files.includes('deploy/images.env')) {
    errors.push('deploy/images.env is missing');
  } else {
    try {
      readImagesEnv(imagesEnv);
    } catch (error) {
      errors.push(error.message);
    }
  }
  const manifestFile = path.join(directory, 'deploy', 'release-manifest.json');
  if (files.includes('deploy/release-manifest.json')) {
    const result = verifyRelease({ root, imagesEnvPath: imagesEnv, manifestPath: manifestFile });
    errors.push(...result.errors);
  } else {
    errors.push('deploy/release-manifest.json is missing');
  }
  return { ok: errors.length === 0, errors, files };
}

export function evaluateImageInspection({ root, component, inspection, toolOutputs, expectedRef }) {
  const errors = [];
  const baseImages = parseEnv(fs.readFileSync(path.join(root, 'deploy', 'base-images.env'), 'utf8'));
  const expectedNodeImage = baseImages.GURACH_NODE_IMAGE;
  const nodeVersion = fs.readFileSync(path.join(root, '.node-version'), 'utf8').trim();
  const packageDir = component === 'api' ? 'server' : 'client';
  const packageJson = readJson(path.join(root, packageDir, 'package.json'));
  const user = String(inspection.Config?.User ?? '').trim();
  if (!user || user === 'root' || user === '0' || /^0(?::|$)/.test(user)) {
    errors.push(`Image must run as a non-root user, got '${user || 'root'}'`);
  } else if (!['node', '1000', '1000:1000'].includes(user)) {
    errors.push(`Image user must be node/1000, got '${user}'`);
  }
  const labels = inspection.Config?.Labels ?? {};
  if (labels['org.gurach.base-image'] !== expectedNodeImage) {
    errors.push('Image base-image label does not match the pinned Node image');
  }
  if (!labels['org.opencontainers.image.revision']) {
    errors.push('Image is missing source revision label');
  }
  if (!labels['org.opencontainers.image.source']) {
    errors.push('Image is missing source repository label');
  }
  for (const entry of inspection.Config?.Env ?? []) {
    const separator = entry.indexOf('=');
    const key = separator < 0 ? entry : entry.slice(0, separator);
    const value = separator < 0 ? '' : entry.slice(separator + 1);
    if (/(?:SECRET|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|API_KEY|CREDENTIAL)/i.test(key) && value) {
      errors.push(`Image environment contains a secret-like variable: ${key}`);
    }
    if (scanSecretsText(value, `image-env:${key}`).length) {
      errors.push(`Image environment contains secret material: ${key}`);
    }
  }
  if (expectedRef) {
    if (!PINNED_REF_RE.test(expectedRef)) errors.push('Expected image reference is not digest-pinned');
    else if (!(inspection.RepoDigests ?? []).includes(expectedRef)) {
      errors.push(`Image digest mismatch: expected ${expectedRef}, got ${(inspection.RepoDigests ?? []).join(', ') || 'none'}`);
    }
  }
  if (String(toolOutputs?.node ?? '').trim() !== `v${nodeVersion}`) {
    errors.push(`Image Node version does not match .node-version (${nodeVersion})`);
  }
  if (component === 'api') {
    for (const tool of ['ffmpeg', 'ffprobe', 'fpcalc', 'prlimit']) {
      if (!String(toolOutputs?.[tool] ?? '').trim()) errors.push(`API image is missing ${tool}`);
    }
    const expectedSharp = String(packageJson.dependencies?.sharp ?? '').replace(/^[~^]/, '');
    if (String(toolOutputs?.sharp ?? '').trim() !== expectedSharp) {
      errors.push(`API image sharp version ${toolOutputs?.sharp ?? ''} does not match package.json ${expectedSharp}`);
    }
    if (String(toolOutputs?.lddMissing ?? '').trim()) {
      errors.push('API image has media binaries with missing shared libraries');
    }
  } else if (component === 'client') {
    const expectedNext = String(packageJson.dependencies?.next ?? '').replace(/^[~^]/, '');
    if (String(toolOutputs?.next ?? '').trim() !== expectedNext) {
      errors.push(`Client image next version ${toolOutputs?.next ?? ''} does not match package.json ${expectedNext}`);
    }
  } else {
    errors.push(`Unknown component: ${component}`);
  }
  if (String(toolOutputs?.envFiles ?? '').trim()) {
    errors.push('Image contains unexpected .env or key files in /app');
  }
  return { ok: errors.length === 0, errors };
}

export function inspectLocalImage({ root, component, imageRef, expectedRef }) {
  const inventory = generateImageInventory(imageRef);
  const inspection = inventory.inspection;
  const user = String(inspection.Config?.User ?? 'node');
  const dockerRun = (args) => execFileSync('docker', [
    'run', '--rm', '--network', 'none', '--read-only', '--user', user === 'node' ? 'node' : user,
    '--entrypoint', 'sh', imageRef, '-c', args,
  ], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const toolOutputs = {};
  toolOutputs.node = dockerRun('node -v').trim();
  toolOutputs.envFiles = dockerRun("find /app -maxdepth 2 \\( -name '.env' -o -name '.env.*' -o -name '*.pem' -o -name '*.key' \\) -print").trim();
  if (component === 'api') {
    toolOutputs.ffmpeg = dockerRun('ffmpeg -version | head -n 1').trim();
    toolOutputs.ffprobe = dockerRun('ffprobe -version | head -n 1').trim();
    toolOutputs.fpcalc = dockerRun('fpcalc -version').trim();
    toolOutputs.prlimit = dockerRun('prlimit --version').trim();
    toolOutputs.lddMissing = dockerRun("for b in ffmpeg ffprobe fpcalc prlimit; do ldd \"$(command -v $b)\" | grep 'not found' || true; done").trim();
    toolOutputs.sharp = dockerRun("node --input-type=module -e \"import sharp from 'sharp'; console.log(sharp.versions.sharp)\"").trim();
  } else {
    toolOutputs.next = dockerRun("node -e \"console.log(require('./node_modules/next/package.json').version)\"").trim();
  }
  const result = evaluateImageInspection({ root, component, inspection, toolOutputs, expectedRef });
  return { ...result, inventory, toolOutputs };
}

export function makeTempDir(prefix = 'gurach-supply-chain-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}
