import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Types, type Model } from 'mongoose';
import { open, rm } from 'node:fs/promises';
import path from 'node:path';
import { PermissionService } from '../auth/permission.service.js';
import type { Actor } from '../auth/session.service.js';
import { UploadJobStatus } from '../contracts/track.contract.js';
import { FileService, FileType } from '../file/file.service.js';
import type { StagingService } from '../file/staging.service.js';
import { MediaOperation, type MediaOperationDocument } from '../maintenance/schemas/media-operation.schema.js';
import type { CreateTrackDto } from './dto/create-track.dto.js';
import { TrackPublicationService } from './track-publication.service.js';
import { currentRequestId } from '../observability/correlation.js';
import { emitLog } from '../observability/logging.js';

@Injectable()
export class TrackUploadJobsService {
  constructor(
    @InjectModel(MediaOperation.name) private readonly operationModel: Model<MediaOperationDocument>,
    private readonly fileService: FileService,
    private readonly publication: TrackPublicationService,
  ) {}

  async enqueue(dto: CreateTrackDto, picture: Express.Multer.File, audio: Express.Multer.File,
    operationId: string, actor: Actor): Promise<UploadJobStatus> {
    new PermissionService().requireActor(actor);
    if (!audio || !picture) throw new BadRequestException('picture and audio are required');
    // Persist file contents before acknowledging the durable database intent.
    for (const file of [audio, picture]) {
      const handle = await open(file.path, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    }
    const directory = await open(path.dirname(audio.path), 'r');
    try { await directory.sync(); } finally { await directory.close(); }
    const requestId = currentRequestId();
    const operation = await this.operationModel.create({
      operationId, kind: 'upload', trackId: new Types.ObjectId(), ownerId: new Types.ObjectId(actor.id),
      stageDirectory: operationId, state: 'queued', attempts: 0, nextAttemptAt: new Date(),
      ...(requestId ? { requestId } : {}),
      audioKey: this.fileService.allocateFile(FileType.AUDIO, 'compatible.mp3').name,
      pictureKey: this.fileService.allocateFile(FileType.PICTURE, picture.originalname).name,
      upload: { catalogMetadata: dto.catalogMetadata, name: dto.name, artist: dto.artist, text: dto.text, audioName: audio.originalname,
        pictureName: picture.originalname, audioSize: audio.size, pictureSize: picture.size },
    });
    emitLog('info', 'background.job.enqueued', {
      ...(requestId ? { requestId } : {}),
      operationId,
      kind: 'upload',
    });
    return Object.assign(new UploadJobStatus(), { operationId, trackId: String(operation.trackId), status: 'queued' });
  }

  async uploadStatus(operationId: string, actor: Actor): Promise<UploadJobStatus> {
    const operation = await this.operationModel.findOne({ operationId, kind: 'upload', ownerId: new Types.ObjectId(actor.id),
      upload: { $exists: true } }).lean().exec();
    if (!operation) throw new NotFoundException('Upload job not found');
    return Object.assign(new UploadJobStatus(), { operationId, trackId: String(operation.trackId),
      status: operation.result === 'published' ? 'published' : operation.result === 'failed' ? 'failed'
        : operation.state === 'queued' ? 'queued' : 'processing',
      ...(operation.lastErrorCode ? { errorCode: operation.lastErrorCode } : {}),
      ...(operation.existingTrackId ? { existingTrackId: operation.existingTrackId } : {}),
      ...(operation.duplicateReason ? { duplicateReason: operation.duplicateReason } : {}),
    });
  }

  async processUpload(operation: MediaOperation, staging: StagingService): Promise<void> {
    if (!operation.upload || !operation.ownerId || !operation.leaseToken) throw new Error('Invalid durable upload');
    await staging.removeDerivedFiles(operation.operationId);
    const upload = operation.upload;
    const directory = staging.resolveOperationPath(operation.operationId);
    const output = path.join(directory, `${operation.leaseToken}.mp3`);
    const audio = { path: path.join(directory, 'audio.upload'), originalname: upload.audioName, size: upload.audioSize } as Express.Multer.File;
    const picture = { path: path.join(directory, 'picture.upload'), originalname: upload.pictureName, size: upload.pictureSize } as Express.Multer.File;
    try {
      await this.publication.create({ name: upload.name, artist: upload.artist, text: upload.text, catalogMetadata: upload.catalogMetadata },
        picture, audio, operation.operationId,
        { id: String(operation.ownerId), role: 'user', username: '', displayName: '' }, { operation, output });
    } finally { await rm(output, { force: true }); }
  }
}
