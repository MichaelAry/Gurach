export type ServiceRole = 'api' | 'web';

export interface SecretInventoryEntry {
  env: string;
  purpose: string;
  owner: string;
  readers: readonly ServiceRole[];
  rotation: string;
  emergency: string;
}

/**
 * Application-level inventory for shared secrets. Real deployments must also
 * record the managed-secret path, access audit and key custody outside Git;
 * this manifest only lets the local services enforce who may load a value.
 */
export const SECRET_INVENTORY: readonly SecretInventoryEntry[] = [
  {
    env: 'CACHE_EVENT_SECRET',
    purpose: 'Authenticates Nest cache-invalidation callbacks accepted by Next',
    owner: 'platform-on-call',
    readers: ['api', 'web'],
    rotation: 'Set the new current secret in Next with the old value as _PREVIOUS, deploy, then update Nest current, then retire _PREVIOUS.',
    emergency: 'Generate a new current secret on both services without _PREVIOUS and restart; old signatures are rejected immediately.',
  },
  {
    env: 'RECOVERY_DELIVERY_SECRET',
    purpose: 'Bearer token between Nest and the trusted recovery-delivery adapter',
    owner: 'platform-on-call',
    readers: ['api'],
    rotation: 'Rotate at the delivery adapter first retaining the old value for the overlap window, then update Nest current and remove the previous value.',
    emergency: 'Issue a new Nest secret and revoke the old value at the adapter; interrupted deliveries fail closed and tokens are invalidated.',
  },
  {
    env: 'BFF_PROXY_SECRET',
    purpose: 'Signs verified client IP boundary proofs from Next to Nest',
    owner: 'platform-on-call',
    readers: ['api', 'web'],
    rotation: 'Set Next current to the new value, put the old value in Nest _PREVIOUS, roll out, then update Next and retire _PREVIOUS after 30-second proofs expire.',
    emergency: 'Replace current on both services with no _PREVIOUS and restart; all old boundary proofs are rejected within 30 seconds.',
  },
  {
    env: 'EDGE_PROXY_SECRET',
    purpose: 'Authenticates ingress-supplied client IP headers at Next',
    owner: 'edge-on-call',
    readers: ['web'],
    rotation: 'Configure ingress with the new secret while Next retains the old value as _PREVIOUS, then remove _PREVIOUS after ingress rollout and clock skew.',
    emergency: 'Replace the secret at ingress and Next without _PREVIOUS and restart Next; unauthenticated forwarded addresses fall back to peer limits.',
  },
];

export function secretInventoryEntry(envName: string): SecretInventoryEntry {
  const base = envName.endsWith('_PREVIOUS') ? envName.slice(0, -'_PREVIOUS'.length) : envName;
  const entry = SECRET_INVENTORY.find((candidate) => candidate.env === base);
  if (!entry) throw new Error(`Secret ${base} is not registered in the secret inventory`);
  return entry;
}
