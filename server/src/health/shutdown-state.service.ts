import { Injectable } from '@nestjs/common';

/**
 * Shares live readiness state and the number of active HTTP requests so a
 * process can leave the load balancer before closing sockets and workers.
 */
@Injectable()
export class ShutdownState {
  private draining = false;
  private active = 0;
  private readonly waiters = new Set<() => void>();

  get isDraining(): boolean {
    return this.draining;
  }

  get activeRequests(): number {
    return this.active;
  }

  beginDrain(): void {
    this.draining = true;
  }

  beginRequest(): void {
    this.active += 1;
  }

  endRequest(): void {
    if (this.active > 0) this.active -= 1;
    if (this.active === 0) {
      const waiters = [...this.waiters];
      this.waiters.clear();
      for (const resolve of waiters) resolve();
    }
  }

  async waitForIdle(timeoutMs: number): Promise<boolean> {
    if (this.active === 0) return true;
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (idle: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.delete(onIdle);
        resolve(idle);
      };
      const onIdle = () => finish(true);
      const timer = setTimeout(() => finish(this.active === 0), Math.max(0, timeoutMs));
      timer.unref?.();
      this.waiters.add(onIdle);
    });
  }
}
