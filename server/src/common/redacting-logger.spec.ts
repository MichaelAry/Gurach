import { afterEach, describe, expect, it, vi } from 'vitest';
import { RedactingLogger } from './redacting-logger.js';

afterEach(() => vi.restoreAllMocks());

describe('RedactingLogger', () => {
  it('redacts credentials and tokens from framework and application log parameters', () => {
    const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    const logger = new RedactingLogger();
    const secret = 's'.repeat(40);
    logger.log('request Authorization: Bearer abcdefghijklmnop token=recovery-secret user@example.test');
    logger.error('callback failed', { headers: { cookie: `gurach_session=${secret}`, 'x-gurach-cache-secret': secret } });
    logger.warn(`shared https://app.example/playlists/shared/${secret}`);
    const output = [...stdout.mock.calls, ...stderr.mock.calls].flat().map(String).join('\n');
    expect(output).not.toContain(secret);
    expect(output).not.toContain('recovery-secret');
    expect(output).not.toContain('abcdefghijklmnop');
    expect(output).not.toContain('user@example.test');
    expect(output).toContain('[REDACTED]');
  });
});
