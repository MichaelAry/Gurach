#!/usr/bin/env node
// Generates or checks the PROD-05 ingress configuration for a PROD-04 stand
// using only public `state --json` output and the private stand.env file.
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  checkStandCompatibility,
  describeStandCompatibility,
  prepareStandIngressConfig,
  publicOriginFor,
  readStandEnvFile,
  readStandStateFile,
  readStandStateFromCli,
  StandCompatibilityError,
} from './stand-adapter.mjs';
import { createLocalCa, issueCertificate } from './stand-pki.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function parseArgs(argv) {
  const options = {
    name: null,
    stateFile: null,
    ingressDir: null,
    publicHost: null,
    httpsPort: 18443,
    httpPort: 18080,
    mode: 'stand-network',
    generateLocalPki: false,
    certFile: null,
    keyFile: null,
    check: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') { options.check = true; continue; }
    if (arg === '--generate-local-pki') { options.generateLocalPki = true; continue; }
    if (!['--name', '--state-file', '--ingress-dir', '--public-host', '--https-port', '--http-port', '--mode', '--cert-file', '--key-file'].includes(arg)) {
      throw new Error(`Unknown option ${arg}`);
    }
    const value = argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`${arg} requires a value`);
    if (arg === '--name') options.name = value;
    else if (arg === '--state-file') options.stateFile = path.resolve(value);
    else if (arg === '--ingress-dir') options.ingressDir = path.resolve(value);
    else if (arg === '--public-host') options.publicHost = value.toLowerCase();
    else if (arg === '--https-port') options.httpsPort = Number(value);
    else if (arg === '--http-port') options.httpPort = Number(value);
    else if (arg === '--mode') options.mode = value;
    else if (arg === '--cert-file') options.certFile = path.resolve(value);
    else if (arg === '--key-file') options.keyFile = path.resolve(value);
  }
  if (options.mode !== 'stand-network' && options.mode !== 'loopback') throw new Error('--mode must be stand-network or loopback');
  if (!options.stateFile && !options.name) throw new Error('Provide --name <stand> (uses scripts/stand.mjs state) or --state-file <path>');
  if (options.stateFile && options.name) throw new Error('Use either --name or --state-file');
  if (Boolean(options.certFile) !== Boolean(options.keyFile)) throw new Error('--cert-file and --key-file must be provided together');
  if (options.certFile && options.generateLocalPki) throw new Error('Use either --generate-local-pki or explicit --cert-file/--key-file');
  if (!Number.isInteger(options.httpsPort) || options.httpsPort < 1 || options.httpsPort > 65535) throw new Error('--https-port is invalid');
  if (!Number.isInteger(options.httpPort) || options.httpPort < 1 || options.httpPort > 65535 || options.httpPort === options.httpsPort) throw new Error('--http-port is invalid');
  return options;
}

function ensureLocalCertificate(directory, host) {
  const pkiDir = path.join(directory, 'pki');
  mkdirSync(pkiDir, { recursive: true, mode: 0o700 });
  const certFile = path.join(pkiDir, 'leaf.crt');
  const keyFile = path.join(pkiDir, 'leaf.key');
  if (existsSync(certFile) && existsSync(keyFile)) return { certFile, keyFile };
  const ca = createLocalCa(path.join(pkiDir, 'ca'), 'Gurach Local Stand Ingress CA');
  issueCertificate(ca, { host, outputDirectory: pkiDir });
  return { certFile, keyFile };
}

function emit(value, exitCode = 0) {
  process.stdout.write(`${JSON.stringify(value, null, 2)}\n`);
  process.exitCode = exitCode;
}

try {
  const options = parseArgs(process.argv.slice(2));
  const state = options.stateFile ? readStandStateFile(options.stateFile) : readStandStateFromCli(options.name, { root });
  const env = readStandEnvFile(state.envFile);
  const publicHost = options.publicHost ?? `app.${state.name}.gurach.test`;
  const publicOrigin = publicOriginFor(publicHost, options.httpsPort);
  if (options.check) {
    const compatibility = describeStandCompatibility({ state, env, publicOrigin });
    emit(compatibility, compatibility.compatible ? 0 : 1);
  } else {
    const compatibility = checkStandCompatibility({ state, env, publicOrigin });
    if (!compatibility.compatible) {
      emit({ generated: false, ...describeStandCompatibility({ state, env, publicOrigin }) }, 1);
      process.exit();
    }
    const ingressDir = options.ingressDir ?? path.join(root, '.local', 'ingress', state.name);
    let certificate;
    if (options.generateLocalPki) certificate = ensureLocalCertificate(ingressDir, publicHost);
    else certificate = { certFile: options.certFile, keyFile: options.keyFile };
    if (!certificate.certFile || !certificate.keyFile) {
      throw new StandCompatibilityError('Provide --generate-local-pki or --cert-file/--key-file');
    }
    const prepared = prepareStandIngressConfig({
      state,
      env,
      publicHost,
      publicOrigin,
      httpsPort: options.httpsPort,
      httpPort: options.httpPort,
      mode: options.mode,
      ingressDir,
      certificates: [{ host: publicHost, certFile: certificate.certFile, keyFile: certificate.keyFile }],
      configPathPrefix: options.mode === 'stand-network' ? '/run/ingress' : null,
    });
    emit({ generated: true, ...prepared.summary });
  }
} catch (error) {
  const details = error instanceof StandCompatibilityError ? error.details : null;
  process.stderr.write(`${JSON.stringify({
    event: 'ingress.stand_config.failed',
    error: error?.name === 'StandCompatibilityError' ? error.message : 'stand ingress configuration failed',
    ...(details ? { compatibility: details } : {}),
  })}\n`);
  process.exitCode = 1;
}
