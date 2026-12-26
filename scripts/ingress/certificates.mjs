// TLS certificate validation, expiry reporting and hot reload without restarting listeners.
import { createHash, createPrivateKey, createPublicKey, timingSafeEqual, X509Certificate } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { createSecureContext } from 'node:tls';

const MAX_CERT_BYTES = 64 * 1024;
const MAX_KEY_BYTES = 32 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

export class CertificateError extends Error {
  constructor(code, host) {
    super(host ? `Certificate validation failed (${code}) for ${host}` : `Certificate validation failed (${code})`);
    this.name = 'CertificateError';
    this.code = code;
    this.host = host;
  }
}

function readBoundedFile(filePath, maxBytes, label, host) {
  let stats;
  try {
    stats = lstatSync(filePath);
  } catch {
    throw new CertificateError(`${label}_FILE_UNAVAILABLE`, host);
  }
  if (!stats.isFile() || stats.isSymbolicLink()) throw new CertificateError(`${label}_NOT_REGULAR_FILE`, host);
  if (stats.size === 0 || stats.size > maxBytes) throw new CertificateError(`${label}_INVALID_SIZE`, host);
  try {
    return readFileSync(filePath, 'utf8');
  } catch {
    throw new CertificateError(`${label}_UNREADABLE`, host);
  }
}

function validateMaterial(entry, certPem, keyPem, now) {
  let certificate;
  try {
    certificate = new X509Certificate(certPem);
  } catch {
    throw new CertificateError('CERTIFICATE_PARSE_FAILED', entry.host);
  }
  if (!certificate.checkHost(entry.host)) throw new CertificateError('CERTIFICATE_HOST_MISMATCH', entry.host);
  const validFrom = new Date(certificate.validFrom).getTime();
  const validTo = new Date(certificate.validTo).getTime();
  if (!Number.isFinite(validFrom) || !Number.isFinite(validTo) || validTo <= validFrom) {
    throw new CertificateError('CERTIFICATE_DATES_INVALID', entry.host);
  }
  const nowMs = now.getTime();
  if (nowMs < validFrom) throw new CertificateError('CERTIFICATE_NOT_YET_VALID', entry.host);
  if (nowMs >= validTo) throw new CertificateError('CERTIFICATE_EXPIRED', entry.host);

  let publicKey;
  let privateKey;
  let keyPublic;
  try {
    publicKey = certificate.publicKey;
    privateKey = createPrivateKey(keyPem);
    keyPublic = createPublicKey(privateKey);
  } catch {
    throw new CertificateError('PRIVATE_KEY_INVALID', entry.host);
  }
  const certDer = publicKey.export({ type: 'spki', format: 'der' });
  const keyDer = keyPublic.export({ type: 'spki', format: 'der' });
  if (certDer.length !== keyDer.length || !timingSafeEqual(certDer, keyDer)) {
    throw new CertificateError('PRIVATE_KEY_MISMATCH', entry.host);
  }
  let context;
  try {
    context = createSecureContext({ cert: certPem, key: keyPem });
  } catch {
    throw new CertificateError('SECURE_CONTEXT_FAILED', entry.host);
  }
  return {
    host: entry.host,
    certFile: entry.certFile,
    keyFile: entry.keyFile,
    renewBeforeDays: entry.renewBeforeDays,
    context,
    certPem,
    serialNumber: certificate.serialNumber,
    fingerprint256: certificate.fingerprint256,
    subject: certificate.subject,
    issuer: certificate.issuer,
    validFrom: certificate.validFrom,
    validTo: certificate.validTo,
    validFromMs: validFrom,
    validToMs: validTo,
  };
}

export class CertificateManager {
  constructor({ certificates, renewalCheckIntervalMs = 0, now = () => new Date(), logger = null }) {
    if (!Array.isArray(certificates) || certificates.length === 0) throw new Error('CertificateManager requires certificates');
    this.entries = certificates.map((entry) => ({ ...entry }));
    this.renewalCheckIntervalMs = renewalCheckIntervalMs;
    this.now = now;
    this.logger = logger;
    this.current = null;
    this.loadedAt = null;
    this.lastReloadError = null;
    this.lastAttemptSignature = null;
    this.timer = null;
    const initial = this.reload({ initial: true });
    if (!initial.ok) throw new CertificateError('INITIAL_LOAD_FAILED');
  }

  fileSignature() {
    const hash = createHash('sha256');
    for (const entry of this.entries) {
      hash.update(entry.host);
      for (const filePath of [entry.certFile, entry.keyFile]) {
        try {
          const stats = lstatSync(filePath);
          hash.update(`${stats.size}:${stats.mtimeMs}:`);
          hash.update(readFileSync(filePath));
        } catch {
          hash.update('missing');
        }
      }
    }
    return hash.digest('hex');
  }

  readAll(now) {
    const next = new Map();
    for (const entry of this.entries) {
      const certPem = readBoundedFile(entry.certFile, MAX_CERT_BYTES, 'CERTIFICATE', entry.host);
      const keyPem = readBoundedFile(entry.keyFile, MAX_KEY_BYTES, 'PRIVATE_KEY', entry.host);
      if ((lstatSync(entry.keyFile).mode & 0o077) !== 0) {
        throw new CertificateError('PRIVATE_KEY_PERMISSIONS', entry.host);
      }
      const material = validateMaterial(entry, certPem, keyPem, now);
      next.set(entry.host, material);
    }
    return next;
  }

  reload({ initial = false } = {}) {
    const now = this.now();
    let next;
    try {
      next = this.readAll(now);
    } catch (error) {
      const code = error instanceof CertificateError ? error.code : 'CERTIFICATE_RELOAD_FAILED';
      const host = error instanceof CertificateError ? error.host ?? null : null;
      if (initial || !this.current) throw error instanceof CertificateError ? error : new CertificateError(code, host);
      this.lastReloadError = { code, host, at: now.toISOString() };
      this.lastAttemptSignature = this.fileSignature();
      this.logger?.warn?.('ingress.certificates.reload_failed', { code, host });
      return { ok: false, changed: false, error: this.lastReloadError };
    }
    const previous = this.current;
    const changed = !previous || [...next.entries()].some(([host, item]) =>
      previous.get(host)?.fingerprint256 !== item.fingerprint256 || previous.get(host)?.serialNumber !== item.serialNumber);
    this.current = next;
    this.loadedAt = now.toISOString();
    this.lastReloadError = null;
    this.lastAttemptSignature = this.fileSignature();
    if (!initial && changed) this.logger?.info?.('ingress.certificates.reloaded', { hosts: [...next.keys()] });
    return { ok: true, changed, hosts: [...next.keys()] };
  }

  startWatching() {
    if (!this.renewalCheckIntervalMs || this.timer) return;
    this.timer = setInterval(() => {
      if (this.fileSignature() !== this.lastAttemptSignature) this.reload();
    }, this.renewalCheckIntervalMs);
    this.timer.unref?.();
  }

  stopWatching() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getContext(servername) {
    if (typeof servername !== 'string') return null;
    return this.current?.get(servername.toLowerCase())?.context ?? null;
  }

  status(now = this.now()) {
    const nowMs = now.getTime();
    const certificates = [...(this.current?.values() ?? [])].map((item) => this.describe(item, nowMs));
    const alerts = certificates.flatMap((item) => item.alerts.map((code) => ({ host: item.host, code })));
    return {
      active: Boolean(this.current),
      loadedAt: this.loadedAt,
      lastReloadError: this.lastReloadError,
      certificates,
      alerts,
    };
  }

  describe(item, nowMs) {
    const msRemaining = item.validToMs - nowMs;
    const alerts = [];
    if (nowMs < item.validFromMs) alerts.push('certificate_not_yet_valid');
    if (msRemaining <= 0) alerts.push('certificate_expired');
    else if (msRemaining <= item.renewBeforeDays * DAY_MS) alerts.push('certificate_renewal_due');
    return {
      host: item.host,
      serialNumber: item.serialNumber,
      fingerprint256: item.fingerprint256,
      subject: item.subject,
      issuer: item.issuer,
      validFrom: item.validFrom,
      validTo: item.validTo,
      daysRemaining: Math.floor((msRemaining / DAY_MS) * 100) / 100,
      renewBeforeDays: item.renewBeforeDays,
      alerts,
    };
  }
}
