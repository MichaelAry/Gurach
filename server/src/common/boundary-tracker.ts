import { isIP } from 'node:net';
import { normalizeIp } from '@nestjs/throttler';
import { verifyHmac } from './secrets.js';

const BOUNDARY_CLOCK_SKEW_MS = 30_000;

export interface BoundaryRequestLike {
  headers: Record<string, unknown>;
  socket?: { remoteAddress?: string };
}

/** Validated, short-lived BFF boundary proof; never trusts raw forwarding headers. */
export function signedBoundaryTracker(
  request: BoundaryRequestLike,
  proxySecrets: readonly string[],
  ipv6SubnetPrefix = 64,
): string | undefined {
  const signed = request.headers['x-gurach-boundary'];
  if (!proxySecrets.length || typeof signed !== 'string') return undefined;
  const [timestamp, ip, signature] = signed.split('|');
  if (!/^\d{13}$/.test(timestamp) || Math.abs(Date.now() - Number(timestamp)) >= BOUNDARY_CLOCK_SKEW_MS
    || !isIP(ip) || !/^[a-f0-9]{64}$/.test(signature ?? '')) return undefined;
  if (!verifyHmac(proxySecrets, `${timestamp}|${ip}`, signature ?? '')) return undefined;
  return `ip:${normalizeIp(ip, ipv6SubnetPrefix)}`;
}

/** Express trust proxy remains disabled; physical peer is the fallback. */
export function peerBoundaryTracker(request: BoundaryRequestLike, ipv6SubnetPrefix = 64): string {
  const peer = typeof request.socket?.remoteAddress === 'string' ? request.socket.remoteAddress : 'unknown';
  return `peer:${normalizeIp(peer, ipv6SubnetPrefix)}`;
}
