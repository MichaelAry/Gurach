import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument, Types } from 'mongoose';

export const CACHE_EVENT_TYPES = ['track.activated', 'track.deleted', 'track.updated'] as const;
export type CacheEventType = (typeof CACHE_EVENT_TYPES)[number];

export const CACHE_EVENT_STATES = ['pending', 'delivered'] as const;
export type CacheEventState = (typeof CACHE_EVENT_STATES)[number];

export const CACHE_EVENT_DELIVERY_STATES = ['pending', 'delivered'] as const;
export type CacheEventDeliveryStatus = (typeof CACHE_EVENT_DELIVERY_STATES)[number];

@Schema({ _id: false, versionKey: false })
export class CacheEventDelivery {
  @Prop({ type: String, required: true, maxlength: 1024 })
  url: string;

  @Prop({ type: String, enum: CACHE_EVENT_DELIVERY_STATES, required: true, default: 'pending' })
  state: CacheEventDeliveryStatus;

  @Prop({ type: Number, min: 0, required: true, default: 0 })
  attempts: number;

  @Prop({ type: Date, required: true, default: Date.now })
  nextAttemptAt: Date;

  @Prop({ type: Date })
  deliveredAt?: Date;

  @Prop({ type: String, maxlength: 64 })
  lastErrorCode?: string;
}

const CacheEventDeliverySchema = SchemaFactory.createForClass(CacheEventDelivery);

@Schema({ collection: 'cacheevents', timestamps: true, versionKey: false })
export class CacheEvent {
  @Prop({ type: String, required: true, immutable: true, maxlength: 128 })
  eventId: string;

  @Prop({ type: String, enum: CACHE_EVENT_TYPES, required: true, immutable: true })
  type: CacheEventType;

  @Prop({ type: Types.ObjectId, required: true, immutable: true })
  trackId: Types.ObjectId;

  @Prop({ type: String, enum: CACHE_EVENT_STATES, required: true, default: 'pending' })
  state: CacheEventState;

  @Prop({ type: Number, min: 0, required: true, default: 0 })
  attempts: number;

  @Prop({ type: Date, required: true, default: Date.now })
  nextAttemptAt: Date;

  @Prop({ type: Date })
  deliveredAt?: Date;

  @Prop({ type: String, maxlength: 128 })
  leaseOwner?: string;

  @Prop({ type: String, maxlength: 64 })
  leaseToken?: string;

  @Prop({ type: Date })
  leaseUntil?: Date;

  @Prop({ type: String, maxlength: 64 })
  lastErrorCode?: string;

  /** Originating HTTP request ID for end-to-end trace correlation; never exposed by the API. */
  @Prop({ type: String, maxlength: 128 })
  requestId?: string;

  /** Per-Next-replica acknowledgements; legacy pending rows initialize on first claim. */
  @Prop({ type: [CacheEventDeliverySchema], default: undefined })
  deliveries?: CacheEventDelivery[];
}

export type CacheEventDocument = HydratedDocument<CacheEvent>;
export const CacheEventSchema = SchemaFactory.createForClass(CacheEvent);
CacheEventSchema.index({ eventId: 1 }, { name: 'cache_event_id_unique', unique: true });
CacheEventSchema.index(
  { state: 1, nextAttemptAt: 1, leaseUntil: 1, createdAt: 1 },
  { name: 'cache_event_claim' },
);
CacheEventSchema.index({ trackId: 1, createdAt: 1 }, { name: 'cache_event_track_created' });
