#!/usr/bin/env node
// Reproducible static and local-synthetic checks for PROD-26.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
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
const decisionScript = path.join(root, 'scripts', 'release-decision.mjs');
const drillsScript = path.join(root, 'scripts', 'operations-drills.mjs');
const docs = {
  incident: readFileSync(path.join(root, 'docs/operations/incident-response.md'), 'utf8'),
  recovery: readFileSync(path.join(root, 'docs/operations/recovery-assessment.md'), 'utf8'),
  decision: readFileSync(path.join(root, 'docs/operations/release-decision.md'), 'utf8'),
  schema: JSON.parse(readFileSync(path.join(root, 'docs/operations/alert-envelope.schema.json'), 'utf8')),
};
const NOW = '2026-12-26T12:00:00.000Z';
const SHA = 'a'.repeat(40);
const SCENARIOS = [
  'mongo-unavailable', 'disk-full', 'stuck-processing', 'secret-leak',
  'mass-login-failures', 'moderation-error', 'provider-outage',
];
const results = [];
const tempRoot = mkdtempSync(path.join(os.tmpdir(), 'gurach-ops-verify-'));
chmodSync(tempRoot, 0o700);

function check(name, fn) {
  try {
    const detail = fn();
    results.push({ name, status: 'pass', detail: detail ?? '' });
  } catch (error) {
    results.push({ name, status: 'fail', detail: error.message });
  }
}

function validDecision() {
  return {
    schemaVersion: 1,
    release: { version: 'v1.2.3', sha: SHA, target: 'staging' },
    artifacts: { web: true, installer: true },
    checks: {
      ci: 'passed',
      integrationAcceptance: 'passed',
      releaseGate: 'passed',
      installer: 'passed',
    },
    conditions: [
      { id: 'recovery', state: 'closed', ownerRole: 'role-reservation', evidence: 'synthetic restore fixture' },
      { id: 'data-isolation', state: 'closed', ownerRole: 'role-data', evidence: 'synthetic isolation fixture' },
      { id: 'main-user-paths', state: 'closed', ownerRole: 'role-service', evidence: 'synthetic stand fixture' },
      { id: 'critical-warnings', state: 'closed', ownerRole: 'role-infrastructure', evidence: 'synthetic review fixture' },
      { id: 'owners-and-oncall', state: 'closed', ownerRole: 'role-service', evidence: 'synthetic rota fixture' },
      { id: 'installer-verification', state: 'closed', ownerRole: 'role-infrastructure', evidence: 'synthetic installer fixture' },
    ],
    exceptions: [
      { ownerRole: 'role-media', description: 'synthetic residual risk fixture', expiresAt: '2026-12-31T00:00:00.000Z' },
    ],
    validUntil: '2026-12-27T12:00:00.000Z',
    ownerSignature: {
      signedBy: 'fixture-release-owner',
      role: 'role-service',
      signedAt: '2026-12-26T11:00:00.000Z',
      sha: SHA,
      evidence: 'offline synthetic test fixture signature',
    },
  };
}

let decisionCounter = 0;
function runDecision(decision, extraArgs = []) {
  decisionCounter += 1;
  const file = path.join(tempRoot, `decision-${decisionCounter}.json`);
  writeFileSync(file, `${JSON.stringify(decision, null, 2)}\n`, { mode: 0o600 });
  const result = spawnSync(process.execPath, [decisionScript, '--decision', file, '--now', NOW, '--json', ...extraArgs], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
  });
  let parsed = null;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    // Malformed output is asserted by caller.
  }
  return { ...result, parsed };
}

function expectRefusal(name, mutate, expected, extraArgs = []) {
  check(name, () => {
    const decision = validDecision();
    if (mutate) mutate(decision);
    const result = runDecision(decision, extraArgs);
    assert.notEqual(result.status, 0, 'decision unexpectedly returned GO');
    assert.equal(result.parsed?.status, 'REFUSE');
    assert.ok(result.parsed.blockers.some((item) => item.includes(expected)), `missing blocker "${expected}": ${JSON.stringify(result.parsed.blockers)}`);
  });
}

function expectGo(name, mutate = null, extraArgs = []) {
  check(name, () => {
    const decision = validDecision();
    if (mutate) mutate(decision);
    const result = runDecision(decision, extraArgs);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.equal(result.parsed?.status, 'GO');
  });
}

try {
  check('docs-and-alert-schema-contract', () => {
    assert.ok(docs.incident.includes('service-baseline.md'), 'incident doc must link to service-baseline.md');
    assert.ok(!docs.incident.includes('bc1310dd'), 'incident doc must not reference a local Git object SHA');
    assert.ok(!docs.recovery.includes('bc1310dd'), 'recovery doc must not reference a local Git object SHA');
    for (const anchor of SCENARIOS) assert.ok(docs.incident.includes(`<a id="${anchor}"></a>`), `missing runbook anchor ${anchor}`);
    for (const field of ['impact', 'ownerRole', 'communicationRole', 'runbook', 'closingCondition', 'labels', 'annotations']) {
      assert.ok(docs.schema.required.includes(field), `schema missing required field ${field}`);
    }
    const labelKeys = Object.keys(docs.schema.properties.labels.properties);
    assert.ok(labelKeys.includes('routePattern'));
    for (const forbidden of ['userId', 'trackId', 'query', 'token', 'email', 'session', 'cookie']) {
      assert.ok(!labelKeys.includes(forbidden), `alert schema allows forbidden label ${forbidden}`);
    }
    assert.ok(docs.incident.includes('ownerRole'));
    assert.ok(docs.incident.includes('communicationRole'));
    assert.ok(docs.incident.includes('closingCondition'));
    assert.ok(docs.incident.includes('не назначен'));
    assert.ok(docs.incident.includes('DEC-02'));
    assert.ok(docs.incident.includes('DEC-12'));
    assert.ok(docs.incident.includes('DEC-13'));
    assert.ok(docs.recovery.includes('не измерены') || docs.recovery.includes('не подтверждено'));
    assert.ok(docs.recovery.includes('dev-db.mjs'));
    assert.ok(docs.recovery.includes('RPO_actual') && docs.recovery.includes('RTO_actual'));
    assert.ok(docs.recovery.includes('localSynthetic'));
    assert.ok(docs.decision.includes('ownerSignature'));
    assert.ok(docs.decision.includes('role-service'));
    assert.ok(docs.decision.includes('REFUSE'));
    assert.ok(docs.decision.includes('отказ') || docs.decision.includes('запрещён'));
    const docFiles = {
      'incident-response.md': docs.incident,
      'recovery-assessment.md': docs.recovery,
      'release-decision.md': docs.decision,
    };
    for (const [name, text] of Object.entries(docFiles)) {
      assert.ok(!/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text), `${name} contains an email-like string`);
      for (const match of text.matchAll(/\[[^\]]*\]\(([^)]+)\)/g)) {
        const target = match[1].trim();
        if (/^(https?:|#|mailto:)/.test(target)) continue;
        const filePart = target.split('#')[0];
        if (!filePart) continue;
        const resolved = path.resolve(root, 'docs/operations', filePart);
        assert.ok(existsSync(resolved), `${name} has broken local link ${target}`);
      }
    }
    return '7 runbook anchors, alert envelope fields/label restrictions, role placeholders, local links and default refusal documented';
  });

  check('baseline-service-baseline-cross-check', () => {
    const baseline = readFileSync(path.join(root, 'docs/operations/service-baseline.md'), 'utf8');
    for (const marker of ['170 МиБ', '1024 МиБ', '30 с', '10 с', 'RPO ≤15 мин', 'RTO ≤2 ч', 'DEC-02', 'DEC-12', 'DEC-13', 'не назначен']) {
      assert.ok(baseline.includes(marker), `service baseline does not state expected marker ${marker}`);
    }
    return 'current docs/operations/service-baseline.md assumptions match the new runbook/recovery/decision docs';
  });

  check('source-constants-match-operations-docs', () => {
    const policy = readFileSync(path.join(root, 'server/src/file/file-policy.ts'), 'utf8');
    const env = readFileSync(path.join(root, 'server/src/common/env.ts'), 'utf8');
    const session = readFileSync(path.join(root, 'server/src/auth/session.service.ts'), 'utf8');
    const maintenance = readFileSync(path.join(root, 'server/src/maintenance/maintenance.service.ts'), 'utf8');
    const health = readFileSync(path.join(root, 'server/src/health/health.controller.ts'), 'utf8');
    const devDb = readFileSync(path.join(root, 'scripts/dev-db.mjs'), 'utf8');
    const registry = readFileSync(path.join(root, 'server/src/scripts/migrations/registry.ts'), 'utf8');
    const operationConstants = readFileSync(path.join(root, 'server/src/maintenance/media-operation-constants.ts'), 'utf8');
    const number = (source, regex, label) => {
      const match = regex.exec(source);
      assert.ok(match, `cannot read ${label}`);
      return Number(match[1].replaceAll('_', ''));
    };
    const audioMiB = number(policy, /maxAudioBytes:\s*(\d+)\s*\*\s*1024\s*\*\s*1024/, 'maxAudioBytes');
    const coverMiB = number(policy, /maxCoverBytes:\s*(\d+)\s*\*\s*1024\s*\*\s*1024/, 'maxCoverBytes');
    const quotaMiB = number(env, /ACCOUNT_QUOTA_MB',\s*(\d+)/, 'ACCOUNT_QUOTA_MB');
    const quotaTracks = number(env, /ACCOUNT_QUOTA_TRACKS',\s*(\d+)/, 'ACCOUNT_QUOTA_TRACKS');
    const uploadMiB = number(env, /UPLOAD_MAX_MB',\s*(\d+)/, 'UPLOAD_MAX_MB');
    assert.equal(audioMiB, 50);
    assert.equal(coverMiB, 10);
    assert.equal(uploadMiB, audioMiB);
    assert.equal(quotaMiB, 1024);
    assert.equal(quotaTracks, 1000);
    const reserveMiB = 3 * audioMiB + 2 * coverMiB;
    assert.equal(reserveMiB, 170);
    assert.match(env, /PUBLIC_REGISTRATION_ENABLED',\s*'false'/);
    assert.match(env, /ttlMs:\s*15 \* 60_000/);
    assert.match(session, /7 \* 24 \* 60 \* 60 \* 1000/);
    assert.match(maintenance, /LEASE_DURATION_MS = 30_000/);
    assert.match(maintenance, /LEASE_HEARTBEAT_MS = 10_000/);
    assert.match(maintenance, /MAX_RETRY_DELAY_MS = 5 \* 60_000/);
    const maxUploadAttempts = number(operationConstants, /MAX_UPLOAD_ATTEMPTS = (\d+)/, 'MAX_UPLOAD_ATTEMPTS');
    assert.equal(maxUploadAttempts, 3);
    const stuckAfterMinutes = number(operationConstants, /OPERATION_STUCK_AFTER_MS = (\d+) \* 60_000/, 'OPERATION_STUCK_AFTER_MS');
    assert.equal(stuckAfterMinutes, 5);
    assert.match(maintenance, /MAX_UPLOAD_ATTEMPTS/);
    assert.match(health, /isWritablePrimary/);
    assert.match(health, /Critical index unavailable/);
    assert.match(health, /Schema migration incomplete/);
    assert.match(devDb, /mongodump/);
    assert.ok(!devDb.includes('STATIC_DIR') && !devDb.includes('MEDIA_STAGING_DIR'), 'dev-db backup must not claim full media coverage');
    assert.equal((registry.match(/from '\.\/0\d\d-/g) ?? []).length, 11);
    assert.ok(docs.incident.includes(`${reserveMiB} МиБ`));
    assert.ok(docs.incident.includes(`${quotaMiB} МиБ`));
    assert.ok(docs.incident.includes(String(quotaTracks)));
    assert.ok(docs.incident.includes('7 суток'));
    assert.ok(docs.incident.includes('15 мин'));
    assert.ok(docs.incident.includes('30 с'));
    assert.ok(docs.incident.includes('10 с'));
    assert.ok(docs.incident.includes('до 3 попыток'));
    assert.ok(docs.incident.includes('11 миграций'));
    assert.ok(docs.recovery.includes('16 МиБ'));
    return 'code constants (reserve 170 MiB, quota 1024 MiB/1000, 30s/10s/3 attempts, TTLs) match operations docs';
  });

  expectGo('decision-go-only-when-closed-and-signed');
  expectRefusal('decision-refuses-no-signature', (d) => { d.ownerSignature = null; }, 'owner signature missing');
  expectRefusal('decision-refuses-placeholder-signature', (d) => { d.ownerSignature.signedBy = 'не назначен'; }, 'placeholder');
  expectRefusal('decision-refuses-wrong-signer-role', (d) => { d.ownerSignature.role = 'role-infrastructure'; }, 'role-service');
  expectRefusal('decision-refuses-wrong-signature-sha', (d) => { d.ownerSignature.sha = 'b'.repeat(40); }, 'does not match release.sha');
  expectRefusal('decision-refuses-future-signature', (d) => { d.ownerSignature.signedAt = '2026-12-26T13:00:00.000Z'; }, 'signedAt is in the future');
  expectRefusal('decision-refuses-missing-signature-evidence', (d) => { d.ownerSignature.evidence = ''; }, 'evidence is missing');
  expectRefusal('decision-refuses-open-condition', (d) => {
    d.conditions.find((item) => item.id === 'recovery').state = 'open';
  }, 'condition recovery is open');
  expectRefusal('decision-refuses-missing-condition', (d) => {
    d.conditions = d.conditions.filter((item) => item.id !== 'main-user-paths');
  }, 'required condition main-user-paths is missing');
  expectRefusal('decision-refuses-not-applicable-main-path', (d) => {
    d.conditions.find((item) => item.id === 'main-user-paths').state = 'not-applicable';
  }, 'cannot be not-applicable');
  expectRefusal('decision-refuses-condition-without-evidence', (d) => {
    d.conditions.find((item) => item.id === 'data-isolation').evidence = '';
  }, 'has no evidence');
  expectRefusal('decision-refuses-expired-decision', null, 'validUntil has expired', ['--now', '2027-01-01T00:00:00.000Z']);
  // The --now in extraArgs overrides the earlier value because the CLI accepts the last occurrence.
  expectRefusal('decision-refuses-expired-exception', (d) => {
    d.exceptions[0].expiresAt = '2026-12-26T11:59:00.000Z';
  }, 'has expired');
  expectRefusal('decision-refuses-failed-check', (d) => { d.checks.ci = 'failed'; }, 'check ci is not passed');
  expectRefusal('decision-refuses-installer-without-verification', (d) => {
    d.conditions.find((item) => item.id === 'installer-verification').state = 'not-applicable';
  }, 'cannot be not-applicable');
  expectRefusal('decision-refuses-installer-check-failed', (d) => { d.checks.installer = 'failed'; }, 'installer check is required');
  expectGo('decision-allows-web-only-without-installer', (d) => {
    d.artifacts = { web: true, installer: false };
    d.checks.installer = 'not-applicable';
    d.conditions.find((item) => item.id === 'installer-verification').state = 'not-applicable';
  });

  check('local-synthetic-operations-drills', () => {
    const reportFile = path.join(tempRoot, 'operations-report.json');
    const result = spawnSync(process.execPath, [drillsScript, '--json', '--report', reportFile], {
      cwd: root,
      encoding: 'utf8',
      timeout: 30_000,
    });
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    const report = JSON.parse(result.stdout);
    assert.equal(report.status, 'pass');
    assert.equal(report.localSynthetic, true);
    assert.equal(report.realStand, false);
    assert.equal(report.humanResponseTimingMeasured, false);
    assert.equal(report.rpoRtoMeasured, false);
    assert.ok(report.note.includes('local synthetic'));
    assert.deepEqual(report.drills.map((item) => item.name).sort(), [...SCENARIOS].sort());
    for (const drill of report.drills) {
      assert.equal(drill.status, 'pass');
      assert.ok(typeof drill.durationMs === 'number' && drill.durationMs >= 0);
      assert.ok(drill.checks.length >= 2);
    }
    assert.equal(report.alerts.length, 7);
    for (const alert of report.alerts) {
      assert.equal(alert.environment, 'local-synthetic');
      assert.equal(alert.schemaVersion, 1);
      assert.ok(alert.impact && alert.ownerRole && alert.communicationRole && alert.runbook && alert.closingCondition);
      assert.ok(alert.runbook.startsWith('docs/operations/incident-response.md#'));
    }
    assert.ok(!JSON.stringify(report).includes('SYNTHETIC_SECRET_SENTINEL'));
    assert.equal(JSON.parse(readFileSync(reportFile, 'utf8')).status, 'pass');
    assert.equal(statSync(reportFile).mode & 0o777, 0o600);
    return `7/7 local synthetic drills (${report.drills.map((item) => `${item.name}:${item.durationMs}ms`).join(', ')}); not a real stand and no RPO/RTO/human timing measured`;
  });
} finally {
  rmSync(tempRoot, { recursive: true, force: true });
}

const failed = results.filter((item) => item.status === 'fail');
for (const item of results) {
  console.log(`${item.status.toUpperCase().padEnd(4)} ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
}
console.log(`\n${failed.length ? 'FAIL' : 'PASS'}: ${results.length - failed.length} passed, ${failed.length} failed (${results.length} checks)`);
if (failed.length) process.exitCode = 1;
