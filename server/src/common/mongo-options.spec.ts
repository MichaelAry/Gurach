import { describe, expect, it } from 'vitest';
import { createMongoClientOptions, parseWriteConcernMode } from './mongo-options.js';

const tuning = {
  appName: 'gurach-api',
  minPoolSize: 1,
  maxPoolSize: 20,
  serverSelectionTimeoutMS: 10_000,
  connectTimeoutMS: 10_000,
  socketTimeoutMS: 30_000,
  wTimeoutMS: 10_000,
  writeConcernMode: 'majority' as const,
};

describe('MongoDB connection options', () => {
  it('uses majority journaled writes, retries and bounded pools', () => {
    expect(createMongoClientOptions(tuning)).toMatchObject({
      appName: 'gurach-api',
      minPoolSize: 1,
      maxPoolSize: 20,
      serverSelectionTimeoutMS: 10_000,
      connectTimeoutMS: 10_000,
      socketTimeoutMS: 30_000,
      retryWrites: true,
      retryReads: true,
      writeConcern: { w: 'majority', j: true, wtimeoutMS: 10_000 },
    });
  });

  it('rejects impossible pool bounds and weak production write concern', () => {
    expect(() => createMongoClientOptions({ ...tuning, minPoolSize: 21 }))
      .toThrow(/min pool size/);
    expect(parseWriteConcernMode(undefined, true)).toBe('majority');
    expect(parseWriteConcernMode('1', false)).toBe('1');
    expect(() => parseWriteConcernMode('1', true)).toThrow(/Production requires/);
    expect(() => parseWriteConcernMode('2', false)).toThrow(/majority or 1/);
  });
});
