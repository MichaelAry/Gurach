#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSbom,
  checkSupplyChain,
  createReleaseManifest,
  generateImageInventory,
  inspectLocalImage,
  scanSecrets,
  verifyPackage,
  verifyRelease,
} from './supply-chain-lib.mjs';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function parseArgs(argv) {
  const positional = [];
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (!value.startsWith('--')) {
      positional.push(value);
      continue;
    }
    const key = value.slice(2);
    if (['skip-secrets', 'skip-image', 'help'].includes(key)) {
      options[key] = true;
      continue;
    }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) throw new Error(`Option --${key} requires a value`);
    options[key] = next;
    index += 1;
  }
  return { positional, options };
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
}

function requireOption(options, name) {
  if (!options[name]) throw new Error(`Missing required option --${name}`);
  return options[name];
}

function run(argv) {
  const { positional, options } = parseArgs(argv);
  const command = positional[0];
  if (!command || command === 'help' || options.help) {
    process.stdout.write(`Usage:
  supply-chain.mjs check [--root DIR] [--skip-secrets]
  supply-chain.mjs secrets [--root DIR]
  supply-chain.mjs sbom --component api|client --output FILE [--root DIR] [--image REF] [--expected-ref REF@sha256:...] [--timestamp ISO]
  supply-chain.mjs manifest --images-env FILE --sbom-api FILE --sbom-client FILE --output FILE [--root DIR] [--revision SHA]
  supply-chain.mjs verify-release --images-env FILE [--manifest FILE] [--sbom-dir DIR] [--root DIR]
  supply-chain.mjs verify-image --component api|client --image REF [--expected-ref REF@sha256:...] [--root DIR]
  supply-chain.mjs verify-package --dir DIR --root DIR
`);
    return;
  }
  const root = path.resolve(options.root ?? defaultRoot);
  if (command === 'check') {
    const result = checkSupplyChain(root, { skipSecrets: options['skip-secrets'] });
    for (const check of result.checks) process.stdout.write(`checked: ${check}\n`);
    if (!result.ok) {
      for (const error of result.errors) process.stderr.write(`ERROR: ${error}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write('Supply-chain policy checks passed.\n');
    return;
  }
  if (command === 'secrets') {
    const findings = scanSecrets(root);
    if (findings.length) {
      for (const finding of findings) {
        process.stderr.write(`${finding.file}${finding.line ? `:${finding.line}` : ''}: ${finding.rule}\n`);
      }
      process.exitCode = 1;
      return;
    }
    process.stdout.write('Secret scan found no high-confidence secret material.\n');
    return;
  }
  if (command === 'sbom') {
    const component = requireOption(options, 'component');
    const output = path.resolve(requireOption(options, 'output'));
    let inventory = null;
    if (options.image) {
      inventory = generateImageInventory(options.image);
    }
    if (inventory && options['skip-image']) throw new Error('--skip-image conflicts with --image');
    let dpkg = [];
    if (inventory) dpkg = inventory.dpkg;
    const { bom, summary } = buildSbom({
      root,
      component,
      inspection: inventory?.inspection,
      dpkg,
      expectedRef: options['expected-ref'],
      timestamp: options.timestamp,
      revision: options.revision,
    });
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, `${JSON.stringify(bom, null, 2)}\n`);
    process.stdout.write(`Wrote ${path.relative(root, output) || output}: ${JSON.stringify(summary)}\n`);
    return;
  }
  if (command === 'manifest') {
    const output = path.resolve(requireOption(options, 'output'));
    const manifest = createReleaseManifest({
      root,
      imagesEnvPath: path.resolve(requireOption(options, 'images-env')),
      sbomApiPath: path.resolve(requireOption(options, 'sbom-api')),
      sbomClientPath: path.resolve(requireOption(options, 'sbom-client')),
      output,
      revision: options.revision,
    });
    process.stdout.write(`Release manifest written: ${JSON.stringify(manifest.images)}\n`);
    return;
  }
  if (command === 'verify-release') {
    const result = verifyRelease({
      root,
      imagesEnvPath: path.resolve(requireOption(options, 'images-env')),
      manifestPath: options.manifest ? path.resolve(options.manifest) : undefined,
      sbomDir: options['sbom-dir'] ? path.resolve(options['sbom-dir']) : options.manifest ? path.dirname(path.resolve(options.manifest)) : undefined,
    });
    if (!result.ok) {
      for (const error of result.errors) process.stderr.write(`ERROR: ${error}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`Release image digests verified: ${Object.entries(result.images).map(([key, value]) => `${key}=${value.digest}`).join(' ')}\n`);
    return;
  }
  if (command === 'verify-image') {
    const component = requireOption(options, 'component');
    const imageRef = requireOption(options, 'image');
    const result = inspectLocalImage({
      root,
      component,
      imageRef,
      expectedRef: options['expected-ref'],
    });
    if (!result.ok) {
      for (const error of result.errors) process.stderr.write(`ERROR: ${error}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`${JSON.stringify({
      component,
      image: imageRef,
      user: result.inventory.inspection.Config?.User ?? '',
      labels: result.inventory.inspection.Config?.Labels ?? {},
      tools: result.toolOutputs,
      dpkgPackages: result.inventory.dpkg.length,
    })}\n`);
    return;
  }
  if (command === 'verify-package') {
    const directory = path.resolve(requireOption(options, 'dir'));
    const result = verifyPackage({ root, directory });
    if (!result.ok) {
      for (const error of result.errors) process.stderr.write(`ERROR: ${error}\n`);
      process.exitCode = 1;
      return;
    }
    process.stdout.write(`Release package contains ${result.files.length} expected files and no secret material.\n`);
    return;
  }
  fail(`Unknown command: ${command}`);
}

try {
  run(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
