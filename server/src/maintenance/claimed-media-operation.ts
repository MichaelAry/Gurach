import type { TrackDocument } from '../track/schemas/track.schema.js';
import type { MediaOperation } from './schemas/media-operation.schema.js';

export interface ClaimedOperation {
  state?: string;
  upload?: MediaOperation['upload'];
  ownerId?: MediaOperation['ownerId'];
  stageDirectory?: string;
  operationId: string;
  kind: 'upload' | 'delete';
  trackId: TrackDocument['_id'];
  audioKey?: string;
  pictureKey?: string;
  leaseToken: string;
  attempts: number;
  requestId?: string;
}

export class LostMaintenanceLeaseError extends Error {
  constructor() {
    super('Maintenance lease was lost');
    this.name = 'LostMaintenanceLeaseError';
  }
}
