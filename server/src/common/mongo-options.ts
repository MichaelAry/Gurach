import type { MongoClientOptions } from 'mongodb';

export interface MongoClientTuning {
  appName: string;
  minPoolSize: number;
  maxPoolSize: number;
  serverSelectionTimeoutMS: number;
  connectTimeoutMS: number;
  socketTimeoutMS: number;
  wTimeoutMS: number;
  writeConcernMode: 'majority' | '1';
}

/**
 * Shared Mongo driver settings for the API, installer bootstrap and
 * maintenance scripts. They keep majority writes, bounded pools and bounded
 * failover waits so a primary election recovers without a process restart.
 */
export function createMongoClientOptions(tuning: MongoClientTuning): MongoClientOptions {
  if (tuning.minPoolSize > tuning.maxPoolSize) {
    throw new Error('MongoDB min pool size cannot exceed max pool size');
  }
  return {
    appName: tuning.appName,
    minPoolSize: tuning.minPoolSize,
    maxPoolSize: tuning.maxPoolSize,
    serverSelectionTimeoutMS: tuning.serverSelectionTimeoutMS,
    connectTimeoutMS: tuning.connectTimeoutMS,
    socketTimeoutMS: tuning.socketTimeoutMS,
    retryWrites: true,
    retryReads: true,
    writeConcern: {
      w: tuning.writeConcernMode === 'majority' ? 'majority' : 1,
      j: true,
      wtimeoutMS: tuning.wTimeoutMS,
    },
  };
}

export function parseWriteConcernMode(
  raw: string | undefined,
  isProduction: boolean,
): 'majority' | '1' {
  if (raw === undefined) return 'majority';
  if (raw !== 'majority' && raw !== '1') {
    throw new Error('MONGODB_WRITE_CONCERN must be majority or 1');
  }
  if (isProduction && raw !== 'majority') {
    throw new Error('Production requires MONGODB_WRITE_CONCERN=majority');
  }
  return raw;
}
