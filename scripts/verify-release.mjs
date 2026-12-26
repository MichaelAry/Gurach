#!/usr/bin/env node
// Reproducible local checks for PROD-25 release gate and safe switch/rollback stand.
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const gate = path.join(root, 'scripts', 'release-gate.mjs');
const stand = path.join(root, 'scripts', 'release-stand.mjs');
const NOW = '2026-12-26T12:00:00.000Z';
const SHA = 'a'.repeat(40);
const PREVIOUS = 'b'.repeat(40);
const VERSION = 'v1.2.3';
const REQUIRED_JOBS = [
  'Install, static checks, tests and builds',
  'Authenticated Mongo replica-set integration',
  'Playwright browser smoke',
  'Playwright production HTTPS session smoke',
];
const API_IMAGE = `ghcr.io/example/gurach-api@sha256:${'1'.repeat(64)}`;
const CLIENT_IMAGE = `ghcr.io/example/gurach-client@sha256:${'2'.repeat(64)}`;
const PREVIOUS_API_IMAGE = `ghcr.io/example/gurach-api@sha256:${'3'.repeat(64)}`;
const PREVIOUS_CLIENT_IMAGE = `ghcr.io/example/gurach-client@sha256:${'4'.repeat(64)}`;

const results = [];
let tempRoot;

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, status: 'pass', detail: detail ?? '' });
  } catch (error) {
    results.push({ name, status: 'fail', detail: error.message });
  }
}

async function checkAsync(name, fn) {
  try {
    const detail = await fn();
    results.push({ name, status: 'pass', detail: detail ?? '' });
  } catch (error) {
    results.push({ name, status: 'fail', detail: error.message });
  }
}

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('RELEASE_') || key.startsWith('GURACH_')) delete env[key];
  }
  return { ...env, ...extra };
}

function validDecision(sha = SHA) {
  return {
    schemaVersion: 1,
    release: {
      version: VERSION,
      sha,
      previousSha: PREVIOUS,
      target: 'staging',
      createdAt: '2026-12-26T10:00:00.000Z',
      expiresAt: '2026-12-27T10:00:00.000Z',
    },
    ci: {
      workflow: '.github/workflows/ci.yml',
      runId: 4242,
      headSha: sha,
      conclusion: 'success',
    },
    integrationAcceptance: {
      sha,
      passed: true,
      evidence: 'docs/execution/installer-verification.md#stand',
    },
    images: {
      api: API_IMAGE,
      client: CLIENT_IMAGE,
      digestsVerified: true,
      evidence: 'local fixture digest verification',
    },
    migrations: {
      checked: true,
      compatible: true,
      fromVersion: '011-playlist-indexes',
      toVersion: '012-controlled-registration',
      evidence: 'copy rehearsal fixture',
      requiresWritersStopped: true,
      requiresWorkersStopped: true,
    },
    config: { checked: true, evidence: 'compose config fixture' },
    backup: {
      verified: true,
      isolationVerified: true,
      lastRestoreAt: '2026-12-26T08:00:00.000Z',
      evidence: 'restore fixture',
    },
    onCall: { confirmed: true, owner: 'release-owner', schedule: 'primary-on-call' },
    compatibility: {
      checked: true,
      previousSha: PREVIOUS,
      liveSessions: true,
      oldClient: true,
      audioInFlight: true,
      evidence: 'stand scenarios',
    },
    rollback: {
      previousSha: PREVIOUS,
      previousImages: { api: PREVIOUS_API_IMAGE, client: PREVIOUS_CLIENT_IMAGE },
      plan: 'stop writers and workers, restore snapshot, start previous images',
      dataCompatible: true,
      stopWritersAndWorkers: true,
    },
    installer: {
      included: true,
      sha,
      verified: true,
      evidence: 'PROD-24 local sandbox checks; clean-host evidence pending',
    },
    loadProfile: {
      verified: true,
      p95Ms: 120,
      errorRate: 0.001,
      measuredAt: '2026-12-25T12:00:00.000Z',
      evidence: 'local synthetic profile',
    },
    unresolvedCritical: [],
    exceptions: [
      { owner: 'release-owner', description: 'Windows clean-host evidence pending', expiresAt: '2026-12-31T00:00:00.000Z' },
    ],
    approval: {
      sha,
      confirmedBy: 'release-reviewer',
      environment: 'release',
      confirmedAt: '2026-12-26T11:00:00.000Z',
    },
  };
}

function validCiRun(sha = SHA) {
  return {
    id: 4242,
    head_sha: sha,
    head_branch: 'main',
    event: 'push',
    status: 'completed',
    conclusion: 'success',
    path: '.github/workflows/ci.yml',
    html_url: 'https://github.com/example/gurach/actions/runs/4242',
    jobs: REQUIRED_JOBS.map((name) => ({
      name,
      status: 'completed',
      conclusion: 'success',
      head_sha: sha,
    })),
  };
}

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function runGate(args, { env = {}, cwd = root } = {}) {
  return spawnSync(process.execPath, [gate, ...args], {
    cwd,
    env: cleanEnv(env),
    encoding: 'utf8',
  });
}

function runGateAsync(args, { env = {}, cwd = root } = {}) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [gate, ...args], { cwd, env: cleanEnv(env) });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}

function baseGateArgs(files, overrides = {}) {
  return [
    '--scope', overrides.scope ?? 'local',
    '--sha', overrides.sha ?? SHA,
    ...(overrides.ref ? ['--ref', overrides.ref] : []),
    ...(overrides.verifyGitRef ? ['--verify-git-ref'] : []),
    '--decision-file', overrides.decisionFile ?? files.decision,
    '--approval-sha', overrides.approvalSha ?? SHA,
    '--environment', overrides.environment ?? 'release',
    '--ci-fixture', overrides.ciFixture ?? files.ci,
    ...(overrides.requireInstaller === false ? [] : ['--require-installer']),
    '--built-images-env', overrides.builtImagesEnv ?? files.built,
    '--now', overrides.now ?? NOW,
  ];
}

assert.ok(statSync(gate).isFile());
assert.ok(statSync(stand).isFile());
tempRoot = mkdtempSync(path.join(os.tmpdir(), 'gurach-release-verify-'));
chmodSync(tempRoot, 0o700);
const files = {
  decision: path.join(tempRoot, 'decision.json'),
  ci: path.join(tempRoot, 'ci.json'),
  built: path.join(tempRoot, 'images.env'),
};
writeJson(files.decision, validDecision());
writeJson(files.ci, { workflow_runs: [validCiRun()] });
writeFileSync(files.built, `GURACH_API_IMAGE=${API_IMAGE}\nGURACH_CLIENT_IMAGE=${CLIENT_IMAGE}\n`, { mode: 0o600 });

function resetValid() {
  writeJson(files.decision, validDecision());
  writeJson(files.ci, { workflow_runs: [validCiRun()] });
  writeFileSync(files.built, `GURACH_API_IMAGE=${API_IMAGE}\nGURACH_CLIENT_IMAGE=${CLIENT_IMAGE}\n`, { mode: 0o600 });
}

function expectRefusal(name, mutate, expected, extra = {}) {
  check(name, () => {
    resetValid();
    if (mutate) mutate();
    const result = runGate(baseGateArgs(files, extra), { env: extra.env ?? {} });
    assert.notEqual(result.status, 0, 'gate unexpectedly passed');
    assert.match(`${result.stdout}\n${result.stderr}`, /release-gate: REFUSED/);
    assert.ok(`${result.stdout}\n${result.stderr}`.includes(expected), `missing reason "${expected}": ${result.stderr}`);
    return expected;
  });
}

check('valid-local-fixture-passes', () => {
  resetValid();
  const result = runGate(baseGateArgs(files));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /release-gate: PASS v1\.2\.3 a{40}/);
  assert.ok(!result.stdout.includes('RELEASE_APPROVAL_SHA'));
});

await checkAsync('valid-workflow-tag-and-git-ref-passes', async () => {
  const repo = path.join(tempRoot, 'git-ref-repo');
  mkdirSync(repo, { mode: 0o700 });
  const git = (args) => spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
  assert.equal(git(['init', '-q']).status, 0);
  assert.equal(git(['config', 'user.email', 'verify@example.invalid']).status, 0);
  assert.equal(git(['config', 'user.name', 'Verify']).status, 0);
  writeFileSync(path.join(repo, 'file.txt'), 'fixture\n');
  assert.equal(git(['add', 'file.txt']).status, 0);
  assert.equal(git(['commit', '-q', '-m', 'fixture']).status, 0);
  assert.equal(git(['tag', VERSION]).status, 0);
  const actualSha = git(['rev-parse', 'HEAD']).stdout.trim();
  assert.match(actualSha, /^[0-9a-f]{40}$/);
  const decision = validDecision(actualSha);
  const decisionFile = path.join(tempRoot, 'workflow-decision.json');
  const ciFile = path.join(tempRoot, 'workflow-ci.json');
  writeJson(decisionFile, decision);
  writeJson(ciFile, { workflow_runs: [validCiRun(actualSha)] });
  const result = runGate([
    '--scope', 'workflow',
    '--sha', actualSha,
    '--ref', `refs/tags/${VERSION}`,
    '--verify-git-ref',
    '--decision-file', decisionFile,
    '--approval-sha', actualSha,
    '--environment', 'release',
    '--ci-fixture', ciFile,
    '--built-images-env', files.built,
    '--require-installer',
    '--now', NOW,
  ], { cwd: repo });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
});

check('default-deny-no-arguments', () => {
  const result = runGate([]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /release-gate: REFUSED/);
});

expectRefusal('wrong-target-sha', () => writeJson(files.decision, validDecision('c'.repeat(40))), 'does not match the requested release SHA');
expectRefusal('previous-sha-equals-target', () => {
  const decision = validDecision();
  decision.release.previousSha = SHA;
  writeJson(files.decision, decision);
}, 'previousSha must differ');
expectRefusal('invalid-version', () => {
  const decision = validDecision();
  decision.release.version = '1.2.3';
  writeJson(files.decision, decision);
}, 'v-prefixed release version');
expectRefusal('expired-decision', () => {}, 'release decision has expired', { now: '2026-12-28T00:00:00.000Z' });
expectRefusal('future-decision', () => {
  const decision = validDecision();
  decision.release.createdAt = '2026-12-26T13:00:00.000Z';
  writeJson(files.decision, decision);
}, 'createdAt is in the future');
expectRefusal('ci-run-id-not-found', () => {
  const decision = validDecision();
  decision.ci.runId = 9999;
  writeJson(files.decision, decision);
}, 'was not found for the target SHA');
expectRefusal('ci-run-wrong-sha', () => {
  const run = validCiRun();
  run.head_sha = 'c'.repeat(40);
  writeJson(files.ci, { workflow_runs: [run] });
}, 'CI run head_sha does not match');
expectRefusal('ci-run-failed', () => {
  const run = validCiRun();
  run.conclusion = 'failure';
  writeJson(files.ci, { workflow_runs: [run] });
}, 'conclusion is not success');
expectRefusal('ci-run-not-completed', () => {
  const run = validCiRun();
  run.status = 'in_progress';
  writeJson(files.ci, { workflow_runs: [run] });
}, 'not completed');
expectRefusal('ci-run-wrong-path', () => {
  const run = validCiRun();
  run.path = '.github/workflows/other.yml';
  writeJson(files.ci, { workflow_runs: [run] });
}, 'workflow path');
expectRefusal('ci-run-wrong-branch', () => {
  const run = validCiRun();
  run.head_branch = 'feature/test';
  writeJson(files.ci, { workflow_runs: [run] });
}, 'head_branch is not main');
expectRefusal('ci-run-wrong-event', () => {
  const run = validCiRun();
  run.event = 'pull_request';
  writeJson(files.ci, { workflow_runs: [run] });
}, 'event is not push/workflow_dispatch');
expectRefusal('ci-job-failed', () => {
  const run = validCiRun();
  run.jobs.find((job) => job.name === REQUIRED_JOBS[2]).conclusion = 'failure';
  writeJson(files.ci, { workflow_runs: [run] });
}, 'required CI job did not succeed');
expectRefusal('ci-required-job-missing', () => {
  const run = validCiRun();
  run.jobs = run.jobs.filter((job) => job.name !== REQUIRED_JOBS[3]);
  writeJson(files.ci, { workflow_runs: [run] });
}, 'required CI job missing');
expectRefusal('ci-job-wrong-sha', () => {
  const run = validCiRun();
  run.jobs[0].head_sha = 'c'.repeat(40);
  writeJson(files.ci, { workflow_runs: [run] });
}, 'CI job head_sha mismatch');
expectRefusal('approval-missing', () => {}, 'protected confirmation is missing', { approvalSha: '' });
expectRefusal('approval-wrong-sha', () => {}, 'protected confirmation does not match', { approvalSha: 'c'.repeat(40) });
expectRefusal('approval-environment-mismatch', () => {}, 'protected environment', { environment: 'staging' });
expectRefusal('approval-future-timestamp', () => {
  const decision = validDecision();
  decision.approval.confirmedAt = '2026-12-26T13:00:00.000Z';
  writeJson(files.decision, decision);
}, 'confirmedAt is in the future');
expectRefusal('unpinned-image-digest', () => {
  const decision = validDecision();
  decision.images.api = 'ghcr.io/example/gurach-api:latest';
  writeJson(files.decision, decision);
}, 'immutable lowercase @sha256');
expectRefusal('unverified-image-digests', () => {
  const decision = validDecision();
  decision.images.digestsVerified = false;
  writeJson(files.decision, decision);
}, 'digestsVerified must be confirmed');
expectRefusal('built-images-env-mismatch', () => {
  writeFileSync(files.built, `GURACH_API_IMAGE=ghcr.io/example/gurach-api@sha256:${'9'.repeat(64)}\nGURACH_CLIENT_IMAGE=${CLIENT_IMAGE}\n`, { mode: 0o600 });
}, 'built API image digest does not match');
expectRefusal('migrations-not-checked', () => {
  const decision = validDecision();
  decision.migrations.checked = false;
  writeJson(files.decision, decision);
}, 'migrations.checked must be confirmed');
expectRefusal('migrations-incompatible', () => {
  const decision = validDecision();
  decision.migrations.compatible = false;
  writeJson(files.decision, decision);
}, 'migrations.compatible must be confirmed');
expectRefusal('rollback-without-stopping-writers-workers', () => {
  const decision = validDecision();
  decision.rollback.stopWritersAndWorkers = false;
  writeJson(files.decision, decision);
}, 'rollback must stop writers and workers');
expectRefusal('config-not-checked', () => {
  const decision = validDecision();
  decision.config.checked = false;
  writeJson(files.decision, decision);
}, 'config.checked must be confirmed');
expectRefusal('backup-unverified', () => {
  const decision = validDecision();
  decision.backup.verified = false;
  writeJson(files.decision, decision);
}, 'backup.verified must be confirmed');
expectRefusal('backup-isolation-unverified', () => {
  const decision = validDecision();
  decision.backup.isolationVerified = false;
  writeJson(files.decision, decision);
}, 'backup.isolationVerified must be confirmed');
expectRefusal('backup-restore-too-old', () => {
  const decision = validDecision();
  decision.backup.lastRestoreAt = '2026-11-01T00:00:00.000Z';
  writeJson(files.decision, decision);
}, 'older than the allowed backup/recovery age');
expectRefusal('on-call-not-confirmed', () => {
  const decision = validDecision();
  decision.onCall.confirmed = false;
  writeJson(files.decision, decision);
}, 'onCall.confirmed must be confirmed');
expectRefusal('compatibility-old-client-unchecked', () => {
  const decision = validDecision();
  decision.compatibility.oldClient = false;
  writeJson(files.decision, decision);
}, 'compatibility.oldClient must be confirmed');
expectRefusal('compatibility-previous-sha-mismatch', () => {
  const decision = validDecision();
  decision.compatibility.previousSha = 'c'.repeat(40);
  writeJson(files.decision, decision);
}, 'compatibility.previousSha must match');
expectRefusal('rollback-previous-sha-mismatch', () => {
  const decision = validDecision();
  decision.rollback.previousSha = 'c'.repeat(40);
  writeJson(files.decision, decision);
}, 'rollback.previousSha does not match');
expectRefusal('rollback-image-unpinned', () => {
  const decision = validDecision();
  decision.rollback.previousImages.api = 'ghcr.io/example/gurach-api:old';
  writeJson(files.decision, decision);
}, 'previousImages.api must be an immutable');
expectRefusal('rollback-plan-empty', () => {
  const decision = validDecision();
  decision.rollback.plan = '';
  writeJson(files.decision, decision);
}, 'rollback.plan must be a non-empty string');
expectRefusal('installer-evidence-missing', () => {
  const decision = validDecision();
  decision.installer.verified = false;
  writeJson(files.decision, decision);
}, 'installer.verified must be confirmed');
expectRefusal('installer-required-but-excluded', () => {
  const decision = validDecision();
  decision.installer.included = false;
  writeJson(files.decision, decision);
}, 'requires installer verification');
expectRefusal('installer-sha-mismatch', () => {
  const decision = validDecision();
  decision.installer.sha = 'c'.repeat(40);
  writeJson(files.decision, decision);
}, 'installer.sha must match');
expectRefusal('load-profile-unverified', () => {
  const decision = validDecision();
  decision.loadProfile.verified = false;
  writeJson(files.decision, decision);
}, 'loadProfile.verified must be confirmed');
expectRefusal('load-profile-error-rate-invalid', () => {
  const decision = validDecision();
  decision.loadProfile.errorRate = 2;
  writeJson(files.decision, decision);
}, 'errorRate must be between 0 and 1');
expectRefusal('critical-finding-unresolved', () => {
  const decision = validDecision();
  decision.unresolvedCritical = ['critical warning'];
  writeJson(files.decision, decision);
}, 'critical findings remain unresolved');
expectRefusal('exception-expired', () => {
  const decision = validDecision();
  decision.exceptions[0].expiresAt = '2026-12-26T11:59:00.000Z';
  writeJson(files.decision, decision);
}, 'has expired');
expectRefusal('exception-owner-missing', () => {
  const decision = validDecision();
  decision.exceptions[0].owner = '';
  writeJson(files.decision, decision);
}, 'owner must be a non-empty string');
expectRefusal('malformed-decision-json', () => writeFileSync(files.decision, '{not json', { mode: 0o600 }), 'not valid JSON');
expectRefusal('workflow-scope-requires-tag-ref', () => {}, 'exact v* tag ref', { scope: 'workflow' });
expectRefusal('workflow-scope-requires-git-ref-check', () => {}, 'requires --verify-git-ref', { scope: 'workflow', ref: `refs/tags/${VERSION}` });

await checkAsync('live-github-api-path-and-exact-sha-query', async () => {
  resetValid();
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push({ url: req.url, auth: req.headers.authorization });
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.endsWith('/runs')) {
      const { jobs, ...run } = validCiRun();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ workflow_runs: [run] }));
      return;
    }
    if (url.pathname.endsWith('/jobs')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jobs: validCiRun().jobs }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const args = [
      '--scope', 'local', '--sha', SHA,
      '--decision-file', files.decision,
      '--approval-sha', SHA,
      '--environment', 'release',
      '--ci-repo', 'example/gurach',
      '--ci-token', 'fixture-token',
      '--github-api', `http://127.0.0.1:${port}`,
      '--built-images-env', files.built,
      '--require-installer',
      '--now', NOW,
    ];
    const result = await runGateAsync(args);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.ok(seen.length >= 2, 'gate did not fetch runs and jobs');
    assert.ok(seen.some((item) => item.url.includes('/actions/workflows/ci.yml/runs?head_sha=' + SHA)));
    assert.ok(seen.every((item) => item.auth === 'Bearer fixture-token'));
    assert.ok(result.stdout.includes(SHA));
    assert.ok(!result.stdout.includes('fixture-token'));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

await checkAsync('live-github-api-error-refuses', async () => {
  resetValid();
  const server = http.createServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'unavailable' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  try {
    const args = [
      '--scope', 'local', '--sha', SHA,
      '--decision-file', files.decision,
      '--approval-sha', SHA,
      '--environment', 'release',
      '--ci-repo', 'example/gurach',
      '--ci-token', 'fixture-token',
      '--github-api', `http://127.0.0.1:${port}`,
      '--require-installer',
      '--now', NOW,
    ];
    const result = await runGateAsync(args);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /GitHub API returned HTTP 503/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

check('workflow-gate-block-and-protected-environment-present', () => {
  const workflow = readFileSync(path.join(root, '.github/workflows/install-release.yml'), 'utf8');
  const ci = readFileSync(path.join(root, '.github/workflows/ci.yml'), 'utf8');
  assert.ok(workflow.includes('# >>> PROD-25 release gate block'));
  assert.ok(workflow.includes('# <<< PROD-25 release gate block'));
  assert.ok(workflow.includes('release-gate:'));
  assert.ok(workflow.includes('environment: release'));
  assert.ok(workflow.includes('needs: release-gate'));
  assert.ok(workflow.includes('--verify-git-ref'));
  assert.ok(workflow.includes('--approval-sha'));
  assert.ok(workflow.includes('--require-installer'));
  assert.ok(workflow.includes('actions: read'));
  for (const jobName of REQUIRED_JOBS) assert.ok(ci.includes(jobName), `ci.yml missing job name ${jobName}`);
});

check('safe-local-stand-switch-stop-rollback', () => {
  const reportFile = path.join(tempRoot, 'stand-report.json');
  const result = spawnSync(process.execPath, [stand, '--json', '--report', reportFile], {
    cwd: root,
    env: cleanEnv(),
    encoding: 'utf8',
    timeout: 30_000,
  });
  assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'pass');
  assert.equal(report.safeLocalOnly, true);
  assert.equal(report.hostChanges, false);
  assert.equal(report.realDataUsed, false);
  assert.equal(report.scenarios.length, 3);
  assert.ok(report.checks.length >= 24);
  assert.ok(report.checks.every((item) => item.status === 'pass'));
  assert.equal(JSON.parse(readFileSync(reportFile, 'utf8')).status, 'pass');
  assert.equal(statSync(reportFile).mode & 0o777, 0o600);
  const scenarios = report.scenarios.map((item) => item.name);
  assert.deepEqual(scenarios, ['compatible-canary', 'bad-canary', 'incompatible-schema-rollback']);
});

try {
  const failed = results.filter((item) => item.status === 'fail');
  for (const item of results) {
    console.log(`${item.status.toUpperCase().padEnd(4)} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
  }
  console.log(`\n${failed.length ? 'FAIL' : 'PASS'}: ${results.filter((item) => item.status === 'pass').length} passed, ${failed.length} failed (${results.length} checks)`);
  if (failed.length) process.exitCode = 1;
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}
