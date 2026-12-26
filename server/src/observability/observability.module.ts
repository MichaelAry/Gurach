import { Module } from '@nestjs/common';
import { MetricsController } from './observability.controller.js';
import { ObservabilityService } from './observability.service.js';

@Module({
  controllers: [MetricsController],
  providers: [ObservabilityService],
})
export class ObservabilityModule {}
