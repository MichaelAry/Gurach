import { describe, expect, it } from 'vitest';
import { ShutdownState } from './shutdown-state.service.js';

describe('ShutdownState', () => {
  it('starts ready and switches to draining before closing', () => {
    const state = new ShutdownState();
    expect(state.isDraining).toBe(false);
    expect(state.activeRequests).toBe(0);
    state.beginDrain();
    expect(state.isDraining).toBe(true);
  });

  it('tracks active requests and resolves waiters only when idle', async () => {
    const state = new ShutdownState();
    state.beginRequest();
    state.beginRequest();
    expect(state.activeRequests).toBe(2);
    const idle = state.waitForIdle(500);
    state.endRequest();
    expect(state.activeRequests).toBe(1);
    state.endRequest();
    state.endRequest();
    expect(state.activeRequests).toBe(0);
    await expect(idle).resolves.toBe(true);
  });

  it('returns false when active requests outlive the drain timeout', async () => {
    const state = new ShutdownState();
    state.beginRequest();
    await expect(state.waitForIdle(5)).resolves.toBe(false);
    state.endRequest();
    expect(state.activeRequests).toBe(0);
  });
});
