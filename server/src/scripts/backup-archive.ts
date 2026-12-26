import path from 'node:path';
import { redactSecrets } from '../common/env-validation.js';
import { sealBackup, unsealBackup } from './lib/backup-archive.js';

type ArchiveCommand = 'seal' | 'unseal';

const VALUE_OPTIONS: Record<ArchiveCommand, readonly string[]> = {
  seal: ['--backup', '--recipient-key', '--output', '--seal-manifest'],
  unseal: ['--archive', '--secret-key', '--output-dir', '--seal-manifest'],
};

interface ParsedArguments {
  command: ArchiveCommand;
  values: Map<string, string[]>;
}

function parseArguments(argv: string[]): ParsedArguments {
  const command = argv[0] as ArchiveCommand | undefined;
  if (!command || !Object.hasOwn(VALUE_OPTIONS, command)) {
    throw new Error('Usage: backup-archive.js seal|unseal [options]');
  }
  const values = new Map<string, string[]>();
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (!argument.startsWith('--')) throw new Error('Unexpected positional argument');
    const separator = argument.indexOf('=');
    const name = separator < 0 ? argument : argument.slice(0, separator);
    if (!VALUE_OPTIONS[command].includes(name)) throw new Error(`Unknown option: ${name}`);
    const value = separator >= 0 ? argument.slice(separator + 1) : argv[++index];
    if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`);
    if (name !== '--recipient-key' && values.has(name)) throw new Error(`Option supplied more than once: ${name}`);
    const current = values.get(name) ?? [];
    current.push(value);
    values.set(name, current);
  }
  return { command, values };
}

function single(args: ParsedArguments, name: string): string {
  const values = args.values.get(name);
  if (!values || values.length !== 1) throw new Error(`${name} is required once`);
  return values[0];
}

function optional(args: ParsedArguments, name: string): string | undefined {
  const values = args.values.get(name);
  if (!values) return undefined;
  if (values.length !== 1) throw new Error(`${name} can be supplied only once`);
  return values[0];
}

async function main(): Promise<void> {
  const args = parseArguments(process.argv.slice(2));
  if (args.command === 'seal') {
    const backup = single(args, '--backup');
    const output = single(args, '--output');
    const recipients = args.values.get('--recipient-key');
    if (!recipients || recipients.length === 0) throw new Error('--recipient-key is required at least once');
    const result = await sealBackup({
      backupDir: path.resolve(backup),
      recipientKeyFiles: recipients.map((value) => path.resolve(value)),
      outputFile: path.resolve(output),
      ...(optional(args, '--seal-manifest') ? { sealManifestFile: path.resolve(optional(args, '--seal-manifest')!) } : {}),
    });
    process.stdout.write(`${JSON.stringify({ command: 'backup:seal', ...result }, null, 2)}\n`);
  } else {
    const archive = single(args, '--archive');
    const secretKey = single(args, '--secret-key');
    const outputDir = single(args, '--output-dir');
    const result = await unsealBackup({
      archiveFile: path.resolve(archive),
      secretKeyFile: path.resolve(secretKey),
      outputDir: path.resolve(outputDir),
      ...(optional(args, '--seal-manifest') ? { sealManifestFile: path.resolve(optional(args, '--seal-manifest')!) } : {}),
    });
    process.stdout.write(`${JSON.stringify({ command: 'backup:unseal', ...result }, null, 2)}\n`);
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Backup archive command failed';
  process.stderr.write(`${redactSecrets(message)}\n`);
  process.exitCode = 1;
});
