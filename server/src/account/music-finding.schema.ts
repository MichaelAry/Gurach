import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import type { MusicFinding } from './account.contract.js';

@Schema({ versionKey: false })
export class MusicFindingEntry {
  @Prop({ type: String, required: true }) _id: string;
  @Prop({ type: String }) note: string;
  @Prop({ type: [String] }) stamps: MusicFinding['stamps'];
}

export const MusicFindingEntrySchema = SchemaFactory.createForClass(MusicFindingEntry);
