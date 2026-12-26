#!/usr/bin/env node
// Default-deny release gate for PROD-25.
// Checks the exact SHA, successful required CI jobs for that SHA, protected
// confirmation, pinned image digests, migrations/config/backup/on-call/adjacent
// compatibility, rollback plan, installer evidence and decision freshness.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REQUIRED_JOBS = [
  'Install, static checks, tests and builds',
  'Authenticated Mongo replica-set integration',
  'Playwright browser smoke',
  'Playwright production HTTPS session smoke',
];
const REQUIRED_WORKFLOW = '.github/workflows/ci.yml';
const ALLOWED_EVENTS = new Set(['push', 'workflow_dispatch']);
const ALLOWED_TARGETS = new Set(['staging', 'production']);
const DECISION_SCHEMA = 1;

class GateError extends Error {}

function refuse(message) {
  throw new GateError(message);
}

function parseArgs(argv) {
  const options = {
    scope: 'workflow',
    verifyGitRef: false,
    requireInstaller: false,
    maxBackupAgeHours: 720,
    branch: 'main',
    environment: undefined,
    approvalSha: process.env.RELEASE_APPROVAL_SHA,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) refuse(`${arg} requires a value`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--scope': options.scope = next(); break;
      case '--sha': options.sha = next(); break;
      case '--ref': options.ref = next(); break;
      case '--verify-git-ref': options.verifyGitRef = true; break;
      case '--require-installer': options.requireInstaller = true; break;
      case '--decision-file': options.decisionFile = next(); break;
      case '--approval-sha': options.approvalSha = next(); break;
      case '--environment': options.environment = next(); break;
      case '--ci-fixture': options.ciFixture = next(); break;
      case '--ci-repo': options.ciRepo = next(); break;
      case '--ci-token': options.ciToken = next(); break;
      case '--github-api': options.githubApi = next(); break;
      case '--branch': options.branch = next(); break;
      case '--now': options.now = next(); break;
      case '--max-backup-age-hours': options.maxBackupAgeHours = Number(next()); break;
      case '--built-images-env': options.builtImagesEnv = next(); break;
      case '--json': options.json = true; break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      default:
        refuse(`unknown option: ${arg}`);
    }
  }
  return options;
}

function usage() {
  return `Usage: node scripts/release-gate.mjs --sha <40hex> --decision-file <file> \\
  [--scope workflow|local] [--ref refs/tags/v...] [--verify-git-ref] \\
  --environment <protected-env> --approval-sha <sha> \\
  (--ci-fixture <file> | --ci-repo owner/repo --ci-token <token> [--github-api url]) \\
  [--branch main] [--require-installer] [--built-images-env file] [--now ISO]`;
}

function expectObject(value, label) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) refuse(`${label} must be an object`);
  return value;
}

function expectString(object, key, label) {
  const value = object?.[key];
  if (typeof value !== 'string' || !value.trim()) refuse(`${label}.${key} must be a non-empty string`);
  return value.trim();
}

function expectBoolean(object, key, label) {
  const value = object?.[key];
  if (typeof value !== 'boolean') refuse(`${label}.${key} must be a boolean`);
  return value;
}

function expectTrue(object, key, label) {
  if (expectBoolean(object, key, label) !== true) refuse(`${label}.${key} must be confirmed as true`);
}

function expectHex40(value, label) {
  if (typeof value !== 'string' || !/^[0-9a-f]{40}$/.test(value)) refuse(`${label} must be a lowercase 40-character Git SHA`);
  return value;
}

function expectDigestRef(value, label) {
  if (typeof value !== 'string' || !/^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$/.test(value)) {
    refuse(`${label} must be an immutable lowercase @sha256 digest reference`);
  }
  return value;
}

function expectDate(value, label) {
  if (typeof value !== 'string' || !value.trim()) refuse(`${label} must be an ISO timestamp`);
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) refuse(`${label} must be a valid ISO timestamp`);
  return date;
}

function expectArray(value, label) {
  if (!Array.isArray(value)) refuse(`${label} must be an array`);
  return value;
}

function readJson(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    refuse(`cannot read ${label} (${error.code ?? 'unknown error'})`);
  }
  try {
    return JSON.parse(text);
  } catch {
    refuse(`${label} is not valid JSON`);
  }
}

function readDotEnv(file, label) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    refuse(`cannot read ${label} (${error.code ?? 'unknown error'})`);
  }
  const values = {};
  for (const line of text.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue;
    const index = line.indexOf('=');
    if (index <= 0) continue;
    values[line.slice(0, index)] = line.slice(index + 1);
  }
  return values;
}

function validateDecision({ options, now, expectedSha }) {
  if (!options.decisionFile) refuse('--decision-file is required for the release decision record');
  if (!options.environment || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(options.environment)) {
    refuse('--environment must name the protected GitHub environment');
  }
  if (!options.approvalSha || typeof options.approvalSha !== 'string') {
    refuse('protected confirmation is missing (RELEASE_APPROVAL_SHA/--approval-sha)');
  }
  if (options.approvalSha.trim() !== expectedSha) {
    refuse('protected confirmation does not match the target SHA');
  }
  if (!Number.isFinite(options.maxBackupAgeHours) || options.maxBackupAgeHours <= 0) {
    refuse('--max-backup-age-hours must be positive');
  }

  const decisionPath = path.resolve(options.decisionFile);
  const root = expectObject(readJson(decisionPath, 'release decision record'), 'decision');
  if (root.schemaVersion !== DECISION_SCHEMA) refuse(`decision.schemaVersion must be ${DECISION_SCHEMA}`);

  const release = expectObject(root.release, 'decision.release');
  const version = expectString(release, 'version', 'decision.release');
  if (!/^v[0-9][0-9A-Za-z._+-]*$/.test(version)) refuse('decision.release.version must be a v-prefixed release version');
  const sha = expectHex40(release.sha, 'decision.release.sha');
  if (sha !== expectedSha) refuse('decision.release.sha does not match the requested release SHA');
  const previousSha = expectHex40(release.previousSha, 'decision.release.previousSha');
  if (previousSha === sha) refuse('decision.release.previousSha must differ from the target SHA');
  const target = expectString(release, 'target', 'decision.release');
  if (!ALLOWED_TARGETS.has(target)) refuse('decision.release.target must be staging or production');
  const createdAt = expectDate(release.createdAt, 'decision.release.createdAt');
  const expiresAt = expectDate(release.expiresAt, 'decision.release.expiresAt');
  if (createdAt.getTime() > now.getTime()) refuse('decision.release.createdAt is in the future');
  if (expiresAt.getTime() <= createdAt.getTime()) refuse('decision.release.expiresAt must be after createdAt');
  if (expiresAt.getTime() <= now.getTime()) refuse('release decision has expired');

  if (options.scope !== 'workflow' && options.scope !== 'local') refuse('--scope must be workflow or local');
  if (options.scope === 'workflow') {
    if (!options.ref || !/^refs\/tags\/v[0-9][0-9A-Za-z._+-]*$/.test(options.ref)) {
      refuse('workflow release requires an exact v* tag ref');
    }
    if (options.ref !== `refs/tags/${version}`) refuse('tag ref does not match decision.release.version');
    if (!options.verifyGitRef) refuse('workflow release requires --verify-git-ref');
  } else if (options.ref && options.ref !== `refs/tags/${version}`) {
    refuse('tag ref does not match decision.release.version');
  }
  if (options.verifyGitRef) {
    if (!options.ref) refuse('--verify-git-ref requires --ref');
    const result = spawnSync('git', ['rev-parse', `${options.ref}^{commit}`], { encoding: 'utf8' });
    if (result.status !== 0) refuse(`cannot resolve release ref ${options.ref}`);
    if (result.stdout.trim() !== expectedSha) refuse('release ref does not resolve to the target SHA');
  }

  const ci = expectObject(root.ci, 'decision.ci');
  if (expectString(ci, 'workflow', 'decision.ci') !== REQUIRED_WORKFLOW) refuse(`decision.ci.workflow must be ${REQUIRED_WORKFLOW}`);
  if (expectHex40(ci.headSha, 'decision.ci.headSha') !== expectedSha) refuse('decision.ci.headSha does not match the target SHA');
  if (expectString(ci, 'conclusion', 'decision.ci') !== 'success') refuse('decision.ci.conclusion must be success');
  if (!Number.isInteger(ci.runId) || ci.runId <= 0) refuse('decision.ci.runId must be a positive integer');

  const integration = expectObject(root.integrationAcceptance, 'decision.integrationAcceptance');
  if (expectHex40(integration.sha, 'decision.integrationAcceptance.sha') !== expectedSha) {
    refuse('decision.integrationAcceptance.sha does not match the target SHA');
  }
  expectTrue(integration, 'passed', 'decision.integrationAcceptance');
  expectString(integration, 'evidence', 'decision.integrationAcceptance');

  const images = expectObject(root.images, 'decision.images');
  const apiImage = expectDigestRef(images.api, 'decision.images.api');
  const clientImage = expectDigestRef(images.client, 'decision.images.client');
  expectTrue(images, 'digestsVerified', 'decision.images');
  expectString(images, 'evidence', 'decision.images');
  if (options.builtImagesEnv) {
    const built = readDotEnv(path.resolve(options.builtImagesEnv), 'built images.env');
    if (built.GURACH_API_IMAGE !== apiImage) refuse('built API image digest does not match the release decision');
    if (built.GURACH_CLIENT_IMAGE !== clientImage) refuse('built client image digest does not match the release decision');
  }

  const migrations = expectObject(root.migrations, 'decision.migrations');
  expectTrue(migrations, 'checked', 'decision.migrations');
  expectTrue(migrations, 'compatible', 'decision.migrations');
  const fromVersion = expectString(migrations, 'fromVersion', 'decision.migrations');
  const toVersion = expectString(migrations, 'toVersion', 'decision.migrations');
  expectString(migrations, 'evidence', 'decision.migrations');
  const requiresWritersStopped = expectBoolean(migrations, 'requiresWritersStopped', 'decision.migrations');
  const requiresWorkersStopped = expectBoolean(migrations, 'requiresWorkersStopped', 'decision.migrations');
  void fromVersion;
  void toVersion;

  const config = expectObject(root.config, 'decision.config');
  expectTrue(config, 'checked', 'decision.config');
  expectString(config, 'evidence', 'decision.config');

  const backup = expectObject(root.backup, 'decision.backup');
  expectTrue(backup, 'verified', 'decision.backup');
  expectTrue(backup, 'isolationVerified', 'decision.backup');
  const lastRestoreAt = expectDate(backup.lastRestoreAt, 'decision.backup.lastRestoreAt');
  if (lastRestoreAt.getTime() > now.getTime()) refuse('decision.backup.lastRestoreAt is in the future');
  if (now.getTime() - lastRestoreAt.getTime() > options.maxBackupAgeHours * 3600 * 1000) {
    refuse('latest successful restore is older than the allowed backup/recovery age');
  }
  expectString(backup, 'evidence', 'decision.backup');

  const onCall = expectObject(root.onCall, 'decision.onCall');
  expectTrue(onCall, 'confirmed', 'decision.onCall');
  expectString(onCall, 'owner', 'decision.onCall');
  expectString(onCall, 'schedule', 'decision.onCall');

  const compatibility = expectObject(root.compatibility, 'decision.compatibility');
  expectTrue(compatibility, 'checked', 'decision.compatibility');
  if (expectHex40(compatibility.previousSha, 'decision.compatibility.previousSha') !== previousSha) {
    refuse('decision.compatibility.previousSha must match decision.release.previousSha');
  }
  expectTrue(compatibility, 'liveSessions', 'decision.compatibility');
  expectTrue(compatibility, 'oldClient', 'decision.compatibility');
  expectTrue(compatibility, 'audioInFlight', 'decision.compatibility');
  expectString(compatibility, 'evidence', 'decision.compatibility');

  const rollback = expectObject(root.rollback, 'decision.rollback');
  if (expectHex40(rollback.previousSha, 'decision.rollback.previousSha') !== previousSha) {
    refuse('decision.rollback.previousSha does not match decision.release.previousSha');
  }
  const previousRollbackImages = expectObject(rollback.previousImages, 'decision.rollback.previousImages');
  expectDigestRef(previousRollbackImages.api, 'decision.rollback.previousImages.api');
  expectDigestRef(previousRollbackImages.client, 'decision.rollback.previousImages.client');
  expectString(rollback, 'plan', 'decision.rollback');
  expectTrue(rollback, 'dataCompatible', 'decision.rollback');
  const stopBeforeRestore = expectBoolean(rollback, 'stopWritersAndWorkers', 'decision.rollback');
  if ((requiresWritersStopped || requiresWorkersStopped) && !stopBeforeRestore) {
    refuse('rollback must stop writers and workers before restoring incompatible schema/data');
  }

  const installer = expectObject(root.installer, 'decision.installer');
  const installerIncluded = expectBoolean(installer, 'included', 'decision.installer');
  if (options.requireInstaller && !installerIncluded) refuse('this release supplies installers and requires installer verification');
  if (installerIncluded) {
    if (expectHex40(installer.sha, 'decision.installer.sha') !== expectedSha) {
      refuse('decision.installer.sha must match the target SHA');
    }
    expectTrue(installer, 'verified', 'decision.installer');
    expectString(installer, 'evidence', 'decision.installer');
  }

  const loadProfile = expectObject(root.loadProfile, 'decision.loadProfile');
  expectTrue(loadProfile, 'verified', 'decision.loadProfile');
  if (typeof loadProfile.p95Ms !== 'number' || !Number.isFinite(loadProfile.p95Ms) || loadProfile.p95Ms < 0) {
    refuse('decision.loadProfile.p95Ms must be a non-negative number');
  }
  if (typeof loadProfile.errorRate !== 'number' || !Number.isFinite(loadProfile.errorRate) || loadProfile.errorRate < 0 || loadProfile.errorRate > 1) {
    refuse('decision.loadProfile.errorRate must be between 0 and 1');
  }
  const loadMeasuredAt = expectDate(loadProfile.measuredAt, 'decision.loadProfile.measuredAt');
  if (loadMeasuredAt.getTime() > now.getTime()) refuse('decision.loadProfile.measuredAt is in the future');
  expectString(loadProfile, 'evidence', 'decision.loadProfile');

  const unresolvedCritical = expectArray(root.unresolvedCritical, 'decision.unresolvedCritical');
  if (unresolvedCritical.length > 0) refuse('critical findings remain unresolved');
  const exceptions = expectArray(root.exceptions, 'decision.exceptions');
  for (const [index, exception] of exceptions.entries()) {
    const label = `decision.exceptions[${index}]`;
    const item = expectObject(exception, label);
    expectString(item, 'owner', label);
    expectString(item, 'description', label);
    const expiry = expectDate(item.expiresAt, `${label}.expiresAt`);
    if (expiry.getTime() <= now.getTime()) refuse(`${label} has expired`);
  }

  const approval = expectObject(root.approval, 'decision.approval');
  if (expectHex40(approval.sha, 'decision.approval.sha') !== expectedSha) {
    refuse('decision.approval.sha does not match the target SHA');
  }
  expectString(approval, 'confirmedBy', 'decision.approval');
  if (expectString(approval, 'environment', 'decision.approval') !== options.environment) {
    refuse('decision.approval.environment does not match the protected environment');
  }
  const confirmedAt = expectDate(approval.confirmedAt, 'decision.approval.confirmedAt');
  if (confirmedAt.getTime() > now.getTime()) refuse('decision.approval.confirmedAt is in the future');

  return {
    version,
    sha,
    previousSha,
    target,
    runId: ci.runId,
    apiImage,
    clientImage,
    installerIncluded,
    environment: options.environment,
  };
}

function normalizeRunsPayload(data, label) {
  const runs = Array.isArray(data) ? data : data?.workflow_runs;
  if (!Array.isArray(runs)) refuse(`${label} must contain workflow_runs`);
  return runs;
}

async function githubGet(apiBase, pathname, token) {
  const url = new URL(pathname, apiBase.endsWith('/') ? apiBase : `${apiBase}/`);
  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'gurach-release-gate',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
  } catch (error) {
    refuse(`GitHub API request failed: ${error.message}`);
  }
  if (!response.ok) refuse(`GitHub API returned HTTP ${response.status} for ${url.pathname}`);
  try {
    return await response.json();
  } catch {
    refuse('GitHub API returned invalid JSON');
  }
}

async function loadCiRuns(options, expectedSha) {
  if (options.ciFixture && (options.ciRepo || options.ciToken)) {
    refuse('choose either --ci-fixture or live --ci-repo/--ci-token, not both');
  }
  if (options.ciFixture) {
    const payload = readJson(path.resolve(options.ciFixture), 'CI fixture');
    return normalizeRunsPayload(payload, 'CI fixture');
  }
  if (!options.ciRepo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(options.ciRepo)) {
    refuse('--ci-repo owner/repo is required for live CI verification');
  }
  if (!options.ciToken) refuse('--ci-token is required for live CI verification');
  const apiBase = options.githubApi || 'https://api.github.com';
  const [owner, repo] = options.ciRepo.split('/');
  const workflowPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent('ci.yml')}/runs?head_sha=${expectedSha}&per_page=100`;
  const payload = await githubGet(apiBase, workflowPath, options.ciToken);
  const runs = normalizeRunsPayload(payload, 'GitHub CI runs');
  for (const run of runs) {
    if (!Array.isArray(run.jobs) && run && Number.isInteger(run.id)) {
      const jobsPayload = await githubGet(
        apiBase,
        `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/runs/${run.id}/jobs?per_page=100`,
        options.ciToken,
      );
      run.jobs = Array.isArray(jobsPayload.jobs) ? jobsPayload.jobs : [];
    }
  }
  return runs;
}

async function verifyCi(options, expectedSha, decisionRunId) {
  const runs = await loadCiRuns(options, expectedSha);
  const matchingRun = runs.find((run) => run && run.id === decisionRunId);
  if (!matchingRun) refuse('decision.ci.runId was not found for the target SHA');
  if (matchingRun.head_sha !== expectedSha) refuse('CI run head_sha does not match the target SHA');
  if (matchingRun.path !== REQUIRED_WORKFLOW) refuse(`CI run workflow path is not ${REQUIRED_WORKFLOW}`);
  if (matchingRun.status !== 'completed') refuse('CI run is not completed');
  if (matchingRun.conclusion !== 'success') refuse('CI run conclusion is not success');
  if (!ALLOWED_EVENTS.has(matchingRun.event)) refuse('CI run event is not push/workflow_dispatch');
  if (matchingRun.head_branch !== options.branch) refuse(`CI run head_branch is not ${options.branch}`);
  if (!Array.isArray(matchingRun.jobs)) refuse('CI run jobs are unavailable');
  for (const jobName of REQUIRED_JOBS) {
    const matchingJobs = matchingRun.jobs.filter((job) => job?.name === jobName);
    if (matchingJobs.length === 0) refuse(`required CI job missing: ${jobName}`);
    const job = matchingJobs.find((candidate) => candidate.status === 'completed' && candidate.conclusion === 'success');
    if (!job) refuse(`required CI job did not succeed: ${jobName}`);
    if (job.head_sha && job.head_sha !== expectedSha) refuse(`CI job head_sha mismatch: ${jobName}`);
  }
  return {
    runId: matchingRun.id,
    runUrl: matchingRun.html_url ?? null,
    jobs: REQUIRED_JOBS.length,
  };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  const expectedSha = expectHex40(options.sha, '--sha');
  const now = options.now ? expectDate(options.now, '--now') : new Date();
  const decision = validateDecision({ options, now, expectedSha });
  const ci = await verifyCi(options, expectedSha, decision.runId);
  const summary = {
    status: 'pass',
    scope: options.scope,
    version: decision.version,
    sha: decision.sha,
    previousSha: decision.previousSha,
    target: decision.target,
    environment: decision.environment,
    ciRunId: ci.runId,
    ciRunUrl: ci.runUrl,
    ciJobs: ci.jobs,
    apiImage: decision.apiImage,
    clientImage: decision.clientImage,
    installerIncluded: decision.installerIncluded,
  };
  if (options.json) console.log(JSON.stringify(summary, null, 2));
  else console.log(`release-gate: PASS ${decision.version} ${decision.sha} CI run ${ci.runId} (${ci.jobs} jobs), environment ${decision.environment}`);
}

main().catch((error) => {
  const message = error instanceof GateError ? error.message : `unexpected failure: ${error.message}`;
  console.error(`release-gate: REFUSED ${message}`);
  process.exitCode = 1;
});
