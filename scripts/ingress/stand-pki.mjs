// Synthetic local PKI for the isolated ingress stand. Uses only OpenSSL CLI and
// private temporary directories; never touches the system trust store or DNS.
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';

function openssl(args, cwd) {
  const result = spawnSync('openssl', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.error) throw new Error(`OpenSSL is required for the local stand: ${result.error.code ?? 'unavailable'}`);
  if (result.status !== 0) throw new Error('OpenSSL synthetic certificate command failed');
  return result.stdout;
}

function writePrivate(filePath, mode = 0o600) {
  chmodSync(filePath, mode);
}

export function createLocalCa(directory, commonName) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  const keyFile = path.join(directory, 'ca.key');
  const certFile = path.join(directory, 'ca.crt');
  openssl(['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', keyFile], directory);
  writePrivate(keyFile);
  openssl([
    'req', '-x509', '-new', '-key', path.basename(keyFile), '-out', path.basename(certFile),
    '-days', '3650', '-subj', `/CN=${commonName}`,
    '-addext', 'basicConstraints=critical,CA:TRUE',
    '-addext', 'keyUsage=critical,keyCertSign,cRLSign',
  ], directory);
  writePrivate(certFile, 0o644);
  return { keyFile, certFile };
}

function extensionText(host, kind) {
  const usage = kind === 'client' ? 'clientAuth' : 'serverAuth';
  const keyUsage = kind === 'client' ? 'digitalSignature' : 'digitalSignature,keyEncipherment';
  return [
    'basicConstraints=critical,CA:FALSE',
    `keyUsage=critical,${keyUsage}`,
    `extendedKeyUsage=${usage}`,
    `subjectAltName=DNS:${host}`,
    '',
  ].join('\n');
}

export function issueCertificate(ca, { host, outputDirectory, kind = 'server', days = 30, expired = false }) {
  mkdirSync(outputDirectory, { recursive: true, mode: 0o700 });
  chmodSync(outputDirectory, 0o700);
  const keyFile = path.join(outputDirectory, 'leaf.key');
  const csrFile = path.join(outputDirectory, 'leaf.csr');
  const certFile = path.join(outputDirectory, 'leaf.crt');
  const extFile = path.join(outputDirectory, 'leaf.ext');
  openssl(['genpkey', '-algorithm', 'RSA', '-pkeyopt', 'rsa_keygen_bits:2048', '-out', keyFile], outputDirectory);
  writePrivate(keyFile);
  openssl(['req', '-new', '-key', keyFile, '-out', csrFile, '-subj', `/CN=${host}`], outputDirectory);
  writeFileSync(extFile, extensionText(host, kind), { mode: 0o600 });

  if (!expired) {
    const serialFile = path.join(ca.certFile, '..', 'ca.srl');
    openssl([
      'x509', '-req', '-in', csrFile, '-CA', ca.certFile, '-CAkey', ca.keyFile, '-CAcreateserial',
      '-out', certFile, '-days', String(days), '-sha256', '-extfile', extFile,
    ], outputDirectory);
    if (serialFile) writePrivate(serialFile);
  } else {
    const work = path.join(outputDirectory, 'ca-work');
    mkdirSync(path.join(work, 'newcerts'), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(work, 'index.txt'), '', { mode: 0o600 });
    writeFileSync(path.join(work, 'serial'), '1000\n', { mode: 0o600 });
    const config = path.join(work, 'ca.cnf');
    writeFileSync(config, [
      '[ ca ]',
      'default_ca = CA_default',
      '[ CA_default ]',
      `dir = ${work}`,
      `database = ${path.join(work, 'index.txt')}`,
      `new_certs_dir = ${path.join(work, 'newcerts')}`,
      `certificate = ${ca.certFile}`,
      `private_key = ${ca.keyFile}`,
      `serial = ${path.join(work, 'serial')}`,
      'default_md = sha256',
      'policy = policy_any',
      'x509_extensions = leaf_ext',
      '[ policy_any ]',
      'commonName = supplied',
      '[ leaf_ext ]',
      extensionText(host, kind),
    ].join('\n') + '\n', { mode: 0o600 });
    openssl([
      'ca', '-batch', '-config', config,
      '-startdate', '20200101000000Z', '-enddate', '20200102000000Z',
      '-in', csrFile, '-out', certFile,
    ], outputDirectory);
    rmSync(work, { recursive: true, force: true });
  }
  writePrivate(certFile, 0o644);
  rmSync(csrFile, { force: true });
  rmSync(extFile, { force: true });
  return { certFile, keyFile };
}

export function generateStandPki(rootDirectory, { publicHost = 'app.gurach.test', upstreamHost = 'next.internal.test' } = {}) {
  mkdirSync(rootDirectory, { recursive: true, mode: 0o700 });
  chmodSync(rootDirectory, 0o700);
  const publicCa = createLocalCa(path.join(rootDirectory, 'public-ca'), 'Gurach Local Stand Public CA');
  const upstreamCa = createLocalCa(path.join(rootDirectory, 'upstream-ca'), 'Gurach Local Stand Upstream CA');
  const app = issueCertificate(publicCa, {
    host: publicHost,
    outputDirectory: path.join(rootDirectory, 'public-app'),
  });
  const renewed = issueCertificate(publicCa, {
    host: publicHost,
    outputDirectory: path.join(rootDirectory, 'public-app-renewed'),
  });
  const expired = issueCertificate(publicCa, {
    host: publicHost,
    outputDirectory: path.join(rootDirectory, 'public-app-expired'),
    expired: true,
  });
  const upstreamServer = issueCertificate(upstreamCa, {
    host: upstreamHost,
    outputDirectory: path.join(rootDirectory, 'upstream-server'),
    kind: 'server',
  });
  const upstreamClient = issueCertificate(upstreamCa, {
    host: 'ingress.internal.test',
    outputDirectory: path.join(rootDirectory, 'upstream-client'),
    kind: 'client',
  });
  return {
    publicCa,
    upstreamCa,
    app,
    renewed,
    expired,
    upstreamServer,
    upstreamClient,
  };
}
