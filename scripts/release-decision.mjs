#!/usr/bin/env node
// Default-deny owner decision check for PROD-26.
// Refuses launch when any required condition is open/unproven or the release
// owner signature is missing, forged, expired or tied to another SHA.
import { readFileSync } from 'node:fs';
import path from 'node:path';

const REQUIRED_CONDITIONS = ['recovery', 'data-isolation', 'main-user-paths', 'critical-warnings', 'owners-and-oncall'];
const INSTALLER_CONDITION = 'installer-verification';
const ALL_CONDITIONS = new Set([...REQUIRED_CONDITIONS, INSTALLER_CONDITION]);
const ROLE_KEYS = new Set([
  'role-service', 'role-access', 'role-data', 'role-media', 'role-infrastructure',
  'role-reservation', 'role-finance', 'role-legal', 'role-support',
]);
const PLACEHOLDER = /^(?:не\s+назначен|unassigned|tbd|todo|placeholder|replace(?:[_-]?me)?|<[^>]+>|\.\.\.|—|-)$/i;

function parseArgs(argv) {
  const options = { json: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new Error(`${arg} requires a value`);
      index += 1;
      return value;
    };
    if (arg === '--decision') options.decision = next();
    else if (arg === '--now') options.now = next();
    else if (arg === '--json') options.json = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else throw new Error(`unknown option: ${arg}`);
  }
  return options;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0 && !PLACEHOLDER.test(value.trim());
}

function parseDate(value, label, blockers) {
  if (typeof value !== 'string' || !value.trim()) {
    blockers.push(`${label} missing`);
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    blockers.push(`${label} is not a valid timestamp`);
    return null;
  }
  return date;
}

function evaluateDecision(raw, now) {
  const blockers = [];
  if (!isObject(raw)) return { blockers: ['decision must be a JSON object'] };
  if (raw.schemaVersion !== 1) blockers.push('decision.schemaVersion must be 1');

  const release = isObject(raw.release) ? raw.release : {};
  if (typeof release.version !== 'string' || !/^v[0-9][0-9A-Za-z._+-]*$/.test(release.version)) {
    blockers.push('release.version must be a v-prefixed version');
  }
  if (typeof release.sha !== 'string' || !/^[0-9a-f]{40}$/.test(release.sha)) {
    blockers.push('release.sha must be a lowercase 40-character Git SHA');
  }
  if (!['staging', 'production'].includes(release.target)) {
    blockers.push('release.target must be staging or production');
  }

  const artifacts = isObject(raw.artifacts) ? raw.artifacts : {};
  if (typeof artifacts.web !== 'boolean' || typeof artifacts.installer !== 'boolean') {
    blockers.push('artifacts.web and artifacts.installer must be booleans');
  } else if (!artifacts.web && !artifacts.installer) {
    blockers.push('at least one of artifacts.web or artifacts.installer must be true');
  }
  const installerIncluded = artifacts.installer === true;

  const checks = isObject(raw.checks) ? raw.checks : {};
  for (const key of ['ci', 'integrationAcceptance', 'releaseGate']) {
    if (checks[key] !== 'passed') blockers.push(`check ${key} is not passed`);
  }
  if (installerIncluded) {
    if (checks.installer !== 'passed') blockers.push('installer check is required and must be passed');
  } else if (checks.installer !== undefined && !['passed', 'not-applicable'].includes(checks.installer)) {
    blockers.push('check installer has an invalid status');
  }

  if (!Array.isArray(raw.conditions)) {
    blockers.push('conditions must be an array');
  } else {
    const seen = new Map();
    for (const [index, condition] of raw.conditions.entries()) {
      if (!isObject(condition)) {
        blockers.push(`conditions[${index}] must be an object`);
        continue;
      }
      const id = condition.id;
      if (typeof id !== 'string' || !ALL_CONDITIONS.has(id)) {
        blockers.push(`conditions[${index}].id is not a known condition`);
        continue;
      }
      if (seen.has(id)) {
        blockers.push(`condition ${id} is listed more than once`);
        continue;
      }
      seen.set(id, condition);
      if (!ROLE_KEYS.has(condition.ownerRole)) blockers.push(`condition ${id} ownerRole is missing or unknown`);
      if (!nonEmptyString(condition.evidence)) blockers.push(`condition ${id} has no evidence`);
      if (condition.state === 'open' || condition.state === 'in_progress') {
        blockers.push(`condition ${id} is open`);
      } else if (condition.state === 'closed') {
        // Valid only with owner role and evidence checked above.
      } else if (condition.state === 'not-applicable') {
        if (!(id === INSTALLER_CONDITION && !installerIncluded)) {
          blockers.push(`condition ${id} cannot be not-applicable`);
        }
      } else {
        blockers.push(`condition ${id} has invalid state`);
      }
    }
    const required = installerIncluded ? [...REQUIRED_CONDITIONS, INSTALLER_CONDITION] : REQUIRED_CONDITIONS;
    for (const id of required) {
      if (!seen.has(id)) blockers.push(`required condition ${id} is missing`);
    }
    if (!installerIncluded && seen.has(INSTALLER_CONDITION) && seen.get(INSTALLER_CONDITION).state !== 'not-applicable') {
      blockers.push('installer-verification must be not-applicable when no installer is shipped');
    }
  }

  if (!Array.isArray(raw.exceptions)) {
    blockers.push('exceptions must be an array');
  } else {
    for (const [index, exception] of raw.exceptions.entries()) {
      const label = `exceptions[${index}]`;
      if (!isObject(exception)) {
        blockers.push(`${label} must be an object`);
        continue;
      }
      if (!ROLE_KEYS.has(exception.ownerRole)) blockers.push(`${label} ownerRole is missing or unknown`);
      if (!nonEmptyString(exception.description)) blockers.push(`${label} description is missing`);
      const expiry = parseDate(exception.expiresAt, `${label}.expiresAt`, blockers);
      if (expiry && expiry.getTime() <= now.getTime()) blockers.push(`${label} has expired`);
    }
  }

  const validUntil = parseDate(raw.validUntil, 'validUntil', blockers);
  if (validUntil && validUntil.getTime() <= now.getTime()) blockers.push('decision validUntil has expired');

  const signature = raw.ownerSignature;
  if (!isObject(signature)) {
    blockers.push('owner signature missing');
  } else {
    if (!nonEmptyString(signature.signedBy)) blockers.push('ownerSignature.signedBy is missing or a placeholder');
    if (signature.role !== 'role-service') blockers.push('ownerSignature.role must be role-service');
    if (typeof signature.sha !== 'string' || signature.sha !== release.sha) blockers.push('ownerSignature.sha does not match release.sha');
    const signedAt = parseDate(signature.signedAt, 'ownerSignature.signedAt', blockers);
    if (signedAt && signedAt.getTime() > now.getTime()) blockers.push('ownerSignature.signedAt is in the future');
    if (!nonEmptyString(signature.evidence)) blockers.push('ownerSignature.evidence is missing');
  }

  return { blockers };
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node scripts/release-decision.mjs --decision <file> [--now ISO] [--json]');
    return;
  }
  if (!options.decision) throw new Error('--decision is required');
  const now = options.now ? new Date(options.now) : new Date();
  if (Number.isNaN(now.getTime())) throw new Error('--now is not a valid timestamp');
  const file = path.resolve(options.decision);
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error(`cannot read decision file (${error.code ?? 'unknown error'})`);
  }
  let raw;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('decision file is not valid JSON');
  }
  const { blockers } = evaluateDecision(raw, now);
  const unique = [...new Set(blockers)];
  const result = {
    status: unique.length ? 'REFUSE' : 'GO',
    release: isObject(raw?.release) ? { version: raw.release.version ?? null, sha: raw.release.sha ?? null, target: raw.release.target ?? null } : null,
    artifacts: isObject(raw?.artifacts) ? raw.artifacts : null,
    blockers: unique,
  };
  if (options.json) console.log(JSON.stringify(result, null, 2));
  else if (unique.length) {
    console.log(`release-decision: REFUSE ${result.release?.version ?? ''} ${result.release?.sha ?? ''}`);
    for (const blocker of unique) console.log(`- ${blocker}`);
  } else {
    console.log(`release-decision: GO ${result.release.version} ${result.release.sha} (${result.release.target})`);
  }
  if (unique.length) process.exitCode = 1;
}

try {
  main();
} catch (error) {
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify({ status: 'REFUSE', blocker: error.message }, null, 2));
  } else {
    console.error(`release-decision: REFUSE ${error.message}`);
  }
  process.exitCode = 1;
}
