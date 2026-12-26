import { ApiProperty } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayUnique, IsArray, IsString, MaxLength, IsMongoId, IsUUID, IsIn, IsBoolean, ValidateIf } from 'class-validator';
import { TrackListItem } from '../contracts/track.contract.js';

export class RecordAccountListenDto {
  @ApiProperty() @IsMongoId() trackId: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') playbackId: string;
}
export class AccountStatistics {
  @ApiProperty() uploadedTracks: number;
  @ApiProperty() totalListens: number;
  @ApiProperty() uniqueTracks: number;
  @ApiProperty() receivedListens: number;
  @ApiProperty() comments: number;
}
export class AccountHistoryItem {
  @ApiProperty() id: string;
  @ApiProperty() trackId: string;
  @ApiProperty({ format: 'date-time' }) listenedAt: string;
  @ApiProperty({ type: TrackListItem, nullable: true }) track: TrackListItem | null;
}
export class AccountHistoryPage {
  @ApiProperty({ type: [AccountHistoryItem], maxItems: 100 }) items: AccountHistoryItem[];
  @ApiProperty({ type: String, nullable: true }) nextCursor: string | null;
}

export class AccountPreferences {
  @ApiProperty({ enum: ['en', 'ru'], nullable: true }) preferredLocale: 'en' | 'ru' | null;
}
export class UpdateAccountPreferences {
  @ApiProperty({ enum: ['en', 'ru'] }) @IsIn(['en', 'ru']) preferredLocale: 'en' | 'ru';
  @ApiProperty({ required: false, default: false }) @ValidateIf((_object, value) => value !== undefined) @IsBoolean() initialize?: boolean;
}


export class ArtworkWear {
  @ApiProperty({ type: 'integer', minimum: 0 }) count: number;
}

export const MUSIC_FINDING_STAMPS = ['rediscovered', 'unknownFeeling', 'safekeeping', 'unexplainedReplay', 'missingSummer', 'handleWithCare'] as const;

export class MusicFinding {
  @ApiProperty({ type: String, maxLength: 600 })
  @IsString() @MaxLength(600)
  note: string;

  @ApiProperty({ enum: MUSIC_FINDING_STAMPS, isArray: true, maxItems: 6, uniqueItems: true })
  @IsArray() @ArrayMaxSize(6) @ArrayUnique() @IsIn(MUSIC_FINDING_STAMPS, { each: true })
  stamps: (typeof MUSIC_FINDING_STAMPS)[number][];
}
