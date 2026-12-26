import { Module } from '@nestjs/common';
import { HEALTH_API_CONTROLLERS } from '../contracts/api-controller.registry.js';
import { ShutdownState } from './shutdown-state.service.js';

@Module({
  controllers: [...HEALTH_API_CONTROLLERS],
  providers: [ShutdownState],
  exports: [ShutdownState],
})
export class HealthModule {}
