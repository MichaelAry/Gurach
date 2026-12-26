import { describe, expect, it } from 'vitest';
import type { Connection } from 'mongoose';
import { HealthController } from './health.controller.js';
import { ShutdownState } from './shutdown-state.service.js';

function controllerFor(connection: Connection, shutdownState = new ShutdownState()): HealthController {
  return new HealthController(connection, shutdownState);
}

describe('HealthController', () => {
  it('returns liveness without reading the MongoDB connection', () => {
    const connection = {
      get db(): never {
        throw new Error('liveness must not touch MongoDB');
      },
    } as unknown as Connection;

    expect(controllerFor(connection).live()).toEqual({ status: 'ok' });
  });

  it('returns 503 readiness when the MongoDB command fails', async () => {
    const connection = {
      db: {
        admin: () => ({
          command: async () => {
            throw new Error('MongoDB unavailable');
          },
        }),
      },
    } as unknown as Connection;

    await expect(controllerFor(connection).ready()).rejects.toMatchObject({ status: 503 });
  });

  it('returns 503 readiness while draining without querying MongoDB', async () => {
    const shutdownState = new ShutdownState();
    shutdownState.beginDrain();
    const connection = {
      get db(): never {
        throw new Error('draining readiness must not query MongoDB');
      },
    } as unknown as Connection;

    await expect(controllerFor(connection, shutdownState).ready()).rejects.toMatchObject({ status: 503 });
  });
});
