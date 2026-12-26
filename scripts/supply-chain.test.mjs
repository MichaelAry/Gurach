import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  buildSbom,
  checkImagePolicy,
  checkSupplyChain,
  checkWorkflowPolicy,
  createReleaseManifest,
  evaluateImageInspection,
  npmPurl,
  parseDpkgQuery,
  parseEnv,
  scanSecrets,
  verifyPackage,
  verifyRelease,
  verifySbom,
} from './supply-chain-lib.mjs';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nodeImage = parseEnv(fs.readFileSync(path.join(projectRoot, 'deploy', 'base-images.env'), 'utf8')).GURACH_NODE_IMAGE;
const nodeVersion = fs.readFileSync(path.join(projectRoot, '.node-version'), 'utf8').trim();

function tempDir(t, prefix = 'gurach-supply-chain-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function digest(char, length = 64) {
  return `sha256:${char.repeat(length)}`;
}

test('repository passes the complete supply-chain policy and secret scan', () => {
  const result = checkSupplyChain(projectRoot);
  assert.deepEqual(result.errors, []);
  assert.equal(result.ok, true);
  assert.deepEqual(result.checks, ['workflow-pins', 'image-pins', 'secret-scan']);
});

test('workflow policy pins actions, avoids persistent secrets and requires security workflow', (t) => {
  const root = tempDir(t);
  fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
  fs.writeFileSync(path.join(root, '.github', 'workflows', 'bad.yml'), [
    'name: bad',
    'on: push',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  test:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@v7.0.1',
    '      - run: echo "${{ secrets.DEPLOY_KEY }}"',
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(root, '.github', 'workflows', 'security.yml'), [
    'name: security',
    'on: push',
    'permissions:',
    '  contents: read',
    'jobs:',
    '  scan:',
    '    runs-on: ubuntu-latest',
    '    steps:',
    '      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1',
    '',
  ].join('\n'));
  const errors = checkWorkflowPolicy(root);
  assert.ok(errors.some(error => error.includes('not pinned to a full commit SHA')));
  assert.ok(errors.some(error => error.includes('persistent secret secrets.DEPLOY_KEY')));
});

test('combined release workflow blocks publication behind approval and rejects digest cycles', (t) => {
  const workflow = fs.readFileSync(path.join(projectRoot, '.github', 'workflows', 'install-release.yml'), 'utf8');
  const gateBlock = /# >>> PROD-25 release gate block[\s\S]*?# <<< PROD-25 release gate block/.exec(workflow)?.[0] ?? '';
  assert.match(gateBlock, /environment:\s*release/);
  assert.match(gateBlock, /--approval-sha/);
  assert.match(gateBlock, /--require-installer/);
  assert.match(gateBlock, /node scripts\/release-gate\.mjs/);
  assert.doesNotMatch(gateBlock, /--built-images-env/);
  assert.match(workflow, /release:\s*\n\s+needs:\s*release-gate/);
  assert.match(workflow, /node scripts\/supply-chain\.mjs verify-release/);
  assert.match(workflow, /node scripts\/supply-chain\.mjs verify-package/);
  assert.match(workflow, /gh attestation verify/);
  const releaseJob = workflow.slice(workflow.indexOf('  release:\n'));
  assert.match(releaseJob, /persist-credentials:\s*false/);
  assert.ok(releaseJob.indexOf('node scripts/supply-chain.mjs check') < releaseJob.indexOf('docker push'));
  assert.ok(releaseJob.indexOf('Verify image attestations before packaging') < releaseJob.indexOf('Publish GitHub release'));

  const root = tempDir(t);
  fs.mkdirSync(path.join(root, '.github', 'workflows'), { recursive: true });
  fs.copyFileSync(
    path.join(projectRoot, '.github', 'workflows', 'security.yml'),
    path.join(root, '.github', 'workflows', 'security.yml'),
  );
  fs.writeFileSync(
    path.join(root, '.github', 'workflows', 'install-release.yml'),
    workflow.replace('--require-installer', '--require-installer --built-images-env package/deploy/images.env'),
  );
  const errors = checkWorkflowPolicy(root);
  assert.ok(errors.some(error => error.includes('must not require built image digests before the build step')));
});

test('secret scan rejects token, key, assignment and tracked env files while allowing examples', (t) => {
  const root = tempDir(t);
  const token = `ghp_${'A'.repeat(36)}`;
  const keyHeader = `-----BEGIN ${'PRIVATE KEY-----'}`;
  fs.writeFileSync(path.join(root, 'leak.txt'), [
    token,
    keyHeader,
    `password = "${'Z'.repeat(32)}"`,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(root, '.env'), 'SAFE=placeholder\n');
  fs.writeFileSync(path.join(root, '.env.example'), '# intentionally empty template\n');
  const findings = scanSecrets(root);
  assert.ok(findings.some(finding => finding.file === 'leak.txt' && finding.rule === 'github-token'));
  assert.ok(findings.some(finding => finding.file === 'leak.txt' && finding.rule === 'private-key'));
  assert.ok(findings.some(finding => finding.file === 'leak.txt' && finding.rule === 'assigned-secret'));
  assert.ok(findings.some(finding => finding.file === '.env' && finding.rule === 'tracked-env-file'));
  assert.ok(!findings.some(finding => finding.file === '.env.example'));
});

test('base image policy requires digest pins and locked contexts', (t) => {
  const root = tempDir(t);
  for (const item of ['deploy', '.dockerignore', 'docker-compose.yml', 'docker-compose.dev.yml', 'install.sh', 'install.ps1']) {
    fs.cpSync(path.join(projectRoot, item), path.join(root, item), { recursive: true });
  }
  assert.deepEqual(checkImagePolicy(root), []);
  const clientDockerfile = path.join(root, 'deploy', 'Dockerfile.client');
  fs.writeFileSync(clientDockerfile, fs.readFileSync(clientDockerfile, 'utf8')
    .replace(nodeImage, 'node:24-bookworm-slim')
    .replace('FROM ${NODE_IMAGE} AS build', 'FROM node:24-bookworm-slim AS build'));
  const dockerignore = path.join(root, '.dockerignore');
  fs.writeFileSync(dockerignore, fs.readFileSync(dockerignore, 'utf8').replace('**/.npmrc\n', ''));
  const errors = checkImagePolicy(root);
  assert.ok(errors.some(error => error.includes('ARG NODE_IMAGE default')));
  assert.ok(errors.some(error => error.includes('FROM must use NODE_IMAGE')));
  assert.ok(errors.some(error => error.includes(".dockerignore: missing exclusion '**/.npmrc'")));
});

test('SBOM is deterministic, runtime-only and verifies expected digest and packages', (t) => {
  const apiRef = `ghcr.io/example/gurach-api@${digest('1')}`;
  const repoDigests = [apiRef];
  const inspection = { Id: `sha256:${'2'.repeat(64)}`, RepoDigests: repoDigests, Architecture: 'amd64' };
  const dpkg = parseDpkgQuery('bash\t5.2-2\tamd64\nffmpeg\t7:5.1.9\tamd64\n');
  const first = buildSbom({
    root: projectRoot,
    component: 'api',
    inspection,
    dpkg,
    expectedRef: apiRef,
    timestamp: '2026-12-26T00:00:00Z',
    revision: 'a'.repeat(40),
  });
  const second = buildSbom({
    root: projectRoot,
    component: 'api',
    inspection,
    dpkg,
    expectedRef: apiRef,
    timestamp: '2026-12-26T00:00:00Z',
    revision: 'a'.repeat(40),
  });
  assert.deepEqual(first.bom, second.bom);
  assert.equal(first.bom.bomFormat, 'CycloneDX');
  assert.equal(first.bom.specVersion, '1.6');
  assert.match(first.bom.serialNumber, /^urn:uuid:[0-9a-f-]{36}$/);
  assert.equal(first.summary.imageDigest, digest('1'));
  assert.equal(first.summary.osComponents, 2);
  const lock = JSON.parse(fs.readFileSync(path.join(projectRoot, 'server', 'package-lock.json'), 'utf8'));
  const expectedMongo = lock.packages['node_modules/mongodb'].version;
  const npmNames = first.bom.components.filter(component => component.purl?.startsWith('pkg:npm/'));
  assert.ok(npmNames.some(component => component.name === 'mongodb' && component.version === expectedMongo));
  assert.ok(!npmNames.some(component => component.name === 'vite'));
  assert.ok(first.bom.components.some(component => component['bom-ref'] === `base:${nodeImage}`));
  assert.ok(first.bom.components.some(component => component.name === 'ffmpeg'));
  assert.deepEqual(verifySbom(first.bom, { root: projectRoot, component: 'api', expectedDigest: digest('1') }), []);
  const mismatches = verifySbom(first.bom, { root: projectRoot, component: 'api', expectedDigest: digest('f') });
  assert.ok(mismatches.some(error => error.includes('does not match expected')));
  assert.throws(() => buildSbom({
    root: projectRoot,
    component: 'api',
    inspection: { ...inspection, RepoDigests: [`ghcr.io/example/gurach-api@${digest('e')}`] },
    expectedRef: apiRef,
    timestamp: '2026-12-26T00:00:00Z',
  }), /Image digest mismatch/);
  assert.equal(npmPurl('@scope/pkg', '1.2.3'), 'pkg:npm/%40scope/pkg@1.2.3');
});

test('release manifest accepts matching image digests and rejects any mismatch', (t) => {
  const root = tempDir(t);
  const apiRef = `ghcr.io/example/gurach-api@${digest('a')}`;
  const clientRef = `ghcr.io/example/gurach-client@${digest('b')}`;
  const mongoRef = `mongo@${digest('c')}`;
  const imagesEnv = path.join(root, 'images.env');
  fs.writeFileSync(imagesEnv, [
    `GURACH_API_IMAGE=${apiRef}`,
    `GURACH_CLIENT_IMAGE=${clientRef}`,
    `GURACH_MONGO_IMAGE=${mongoRef}`,
    '',
  ].join('\n'));
  const sbomApiPath = path.join(root, 'Gurach-sbom-api.cdx.json');
  const sbomClientPath = path.join(root, 'Gurach-sbom-client.cdx.json');
  for (const [component, output, ref, char] of [
    ['api', sbomApiPath, apiRef, 'a'],
    ['client', sbomClientPath, clientRef, 'b'],
  ]) {
    const { bom } = buildSbom({
      root: projectRoot,
      component,
      inspection: { Id: `sha256:${char.repeat(64)}`, RepoDigests: [ref], Architecture: 'amd64' },
      expectedRef: ref,
      timestamp: '2026-12-26T00:00:00Z',
      revision: 'a'.repeat(40),
    });
    fs.writeFileSync(output, JSON.stringify(bom));
  }
  const manifestPath = path.join(root, 'release-manifest.json');
  const manifest = createReleaseManifest({
    root: projectRoot,
    imagesEnvPath: imagesEnv,
    sbomApiPath,
    sbomClientPath,
    output: manifestPath,
    revision: 'a'.repeat(40),
  });
  assert.equal(manifest.images.api.ref, apiRef);
  const valid = verifyRelease({ root: projectRoot, imagesEnvPath: imagesEnv, manifestPath, sbomDir: root });
  assert.deepEqual(valid.errors, []);
  assert.equal(valid.ok, true);

  const otherDigest = digest('d');
  const mutatedEnv = path.join(root, 'mutated.env');
  fs.writeFileSync(mutatedEnv, fs.readFileSync(imagesEnv, 'utf8').replace(apiRef, `ghcr.io/example/gurach-api@${otherDigest}`));
  const refused = verifyRelease({ root: projectRoot, imagesEnvPath: mutatedEnv, manifestPath, sbomDir: root });
  assert.equal(refused.ok, false);
  assert.ok(refused.errors.some(error => error.includes('Refusing release: api image digest differs')));

  const tagEnv = path.join(root, 'tag.env');
  fs.writeFileSync(tagEnv, fs.readFileSync(imagesEnv, 'utf8').replace(apiRef, 'ghcr.io/example/gurach-api:v1.0.0'));
  assert.throws(
    () => verifyRelease({ root: projectRoot, imagesEnvPath: tagEnv, manifestPath }),
    /must be pinned as ref@sha256/,
  );

  const helper = path.join(projectRoot, 'deploy', 'check-image-refs.sh');
  const compose = path.join(projectRoot, 'deploy', 'compose.yml');
  const helperOk = spawnSync('sh', [helper, imagesEnv, compose, manifestPath], { encoding: 'utf8' });
  assert.equal(helperOk.status, 0, helperOk.stderr);
  const helperMismatch = spawnSync('sh', [helper, mutatedEnv, compose, manifestPath], { encoding: 'utf8' });
  assert.notEqual(helperMismatch.status, 0);
  assert.match(helperMismatch.stderr, /does not match release manifest/);
  const helperTag = spawnSync('sh', [helper, tagEnv, compose, manifestPath], { encoding: 'utf8' });
  assert.notEqual(helperTag.status, 0);
  assert.match(helperTag.stderr, /Refusing unpinned image/);
});

test('package verification accepts only expected files and rejects secrets', (t) => {
  const root = tempDir(t);
  const packageDir = path.join(root, 'package');
  fs.mkdirSync(path.join(packageDir, 'deploy'), { recursive: true });
  const apiRef = `ghcr.io/example/gurach-api@${digest('1')}`;
  const clientRef = `ghcr.io/example/gurach-client@${digest('2')}`;
  const mongoRef = `mongo@${digest('3')}`;
  const imagesEnv = path.join(packageDir, 'deploy', 'images.env');
  fs.writeFileSync(imagesEnv, [
    `GURACH_API_IMAGE=${apiRef}`,
    `GURACH_CLIENT_IMAGE=${clientRef}`,
    `GURACH_MONGO_IMAGE=${mongoRef}`,
    '',
  ].join('\n'));
  fs.writeFileSync(path.join(packageDir, 'deploy', 'release-manifest.json'), JSON.stringify({
    manifestVersion: 1,
    images: {
      api: { ref: apiRef, digest: digest('1') },
      client: { ref: clientRef, digest: digest('2') },
      mongodb: { ref: mongoRef, digest: digest('3') },
    },
    sboms: {
      api: { file: 'Gurach-sbom-api.cdx.json', sha256: 'a'.repeat(64) },
      client: { file: 'Gurach-sbom-client.cdx.json', sha256: 'b'.repeat(64) },
    },
  }));
  fs.writeFileSync(path.join(packageDir, 'install.sh'), '#!/bin/sh\nexit 0\n');
  assert.deepEqual(verifyPackage({ root: projectRoot, directory: packageDir }).errors, []);
  fs.writeFileSync(path.join(packageDir, 'deploy', 'unexpected.txt'), 'unexpected file\n');
  fs.writeFileSync(path.join(packageDir, 'install.sh'), `# ${'xoxb-'}${'1'.repeat(12)}\n`);
  const errors = verifyPackage({ root: projectRoot, directory: packageDir }).errors;
  assert.ok(errors.some(error => error.includes('unexpected file in release package')));
  assert.ok(errors.some(error => error.includes('slack-token')));
});

test('image inspection policy enforces non-root, pinned base, tool versions and no secrets', () => {
  const labels = {
    'org.gurach.base-image': nodeImage,
    'org.opencontainers.image.source': 'https://github.com/MichaelAry/Gurach',
    'org.opencontainers.image.revision': 'a'.repeat(40),
  };
  const expectedRef = `ghcr.io/example/gurach-api@${digest('4')}`;
  const goodInspection = {
    Id: `sha256:${'5'.repeat(64)}`,
    RepoDigests: [expectedRef],
    Config: {
      User: 'node',
      Labels: labels,
      Env: ['NODE_ENV=production', 'NODE_VERSION=24.21.0'],
    },
  };
  const goodTools = {
    node: `v${nodeVersion}`,
    ffmpeg: 'ffmpeg version 5.1.9',
    ffprobe: 'ffprobe version 5.1.9',
    fpcalc: 'fpcalc version 1.5.1',
    prlimit: 'prlimit from util-linux 2.38.1',
    lddMissing: '',
    sharp: '0.35.6',
    envFiles: '',
  };
  assert.deepEqual(evaluateImageInspection({
    root: projectRoot,
    component: 'api',
    inspection: goodInspection,
    toolOutputs: goodTools,
    expectedRef,
  }).errors, []);

  const bad = evaluateImageInspection({
    root: projectRoot,
    component: 'api',
    inspection: {
      Id: `sha256:${'6'.repeat(64)}`,
      RepoDigests: [`ghcr.io/example/gurach-api@${digest('f')}`],
      Config: {
        User: 'root',
        Labels: { 'org.gurach.base-image': 'node:24-bookworm-slim' },
        Env: ['CACHE_EVENT_SECRET=abc123', 'NODE_ENV=production'],
      },
    },
    toolOutputs: {
      node: 'v22.0.0',
      ffmpeg: '',
      ffprobe: '',
      fpcalc: '',
      prlimit: '',
      lddMissing: 'libmissing.so => not found',
      sharp: '0.34.0',
      envFiles: '/app/.env',
    },
    expectedRef,
  });
  assert.equal(bad.ok, false);
  for (const needle of [
    'non-root user', 'base-image label', 'secret-like variable', 'source revision label',
    'digest mismatch', 'Node version', 'missing ffmpeg', 'sharp version',
    'missing shared libraries', '.env or key files',
  ]) {
    assert.ok(bad.errors.some(error => error.includes(needle)), `missing error: ${needle}`);
  }
});
