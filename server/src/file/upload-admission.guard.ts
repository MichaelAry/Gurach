import { BadRequestException, CanActivate, ExecutionContext, HttpException, HttpStatus, Injectable, PayloadTooLargeException } from '@nestjs/common';
import type { ActorRequest } from '../auth/session.guard.js';
import { StagingService } from './staging.service.js';
import { UPLOAD_RESERVATION, type UploadRequestContext } from './upload-reservation.js';
import { UploadAdmissionService } from './upload-admission.service.js';
import { FILE_POLICY } from './file-policy.js';

@Injectable()
export class UploadAdmissionGuard implements CanActivate {
  constructor(
    private readonly admission: UploadAdmissionService,
    private readonly staging: StagingService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<ActorRequest & UploadRequestContext>();
    const reservation = await this.admission.reserveForAccount(request.actor.id);
    if (!reservation) throw new HttpException('Upload capacity is currently full', HttpStatus.TOO_MANY_REQUESTS);
    try {
      const contentLength = request.headers['content-length'];
      if (contentLength !== undefined) {
        const declared = Array.isArray(contentLength) ? contentLength[0] : contentLength;
        if (typeof declared !== 'string' || !/^\d+$/.test(declared)) {
          throw new BadRequestException('Invalid content length');
        }
        if (Number(declared) > FILE_POLICY.maxUploadBodyBytes) {
          throw new PayloadTooLargeException('Upload exceeds the request size limit');
        }
      }
      await this.staging.createOperation(reservation.operationId);
      request[UPLOAD_RESERVATION] = reservation;
      return true;
    } catch (error) {
      try { await reservation.releaseQuota?.(); } finally {
        reservation.release();
        await reservation.releaseShared?.();
      }
      throw error;
    }
  }
}
