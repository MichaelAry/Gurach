import { createHash } from 'node:crypto';

export function createTargetFingerprint(databaseName: string, hello: Record<string, unknown>): string {
  const serviceId = hello.serviceId;
  const serviceIdHex = typeof serviceId === 'object' && serviceId !== null && 'toHexString' in serviceId &&
    typeof serviceId.toHexString === 'function'
    ? serviceId.toHexString()
    : null;
  const stableIdentity = {
    databaseName,
    setName: hello.setName ?? null,
    serviceId: serviceIdHex,
    hosts: Array.isArray(hello.hosts) ? [...hello.hosts].map(String).sort() : [],
    standaloneHost: !hello.setName && !serviceIdHex
      ? (typeof hello.me === 'string' ? hello.me : typeof hello.primary === 'string' ? hello.primary : null)
      : null,
  };
  return createHash('sha256').update(JSON.stringify(stableIdentity)).digest('hex');
}
