import { NotificationsModule } from '../notifications/notifications.module.js';
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { Comment, CommentSchema } from './schemas/comment.schema.js';
import { CommentService } from './comment.service.js';
import { AuthModule } from '../auth/auth.module.js';
import { TrackModule } from '../track/track.module.js';
import { COMMENT_API_CONTROLLERS } from '../contracts/api-controller.registry.js';

@Module({
  imports: [NotificationsModule,TrackModule,AuthModule, MongooseModule.forFeature([{ name: Comment.name, schema: CommentSchema }])],
  controllers: [...COMMENT_API_CONTROLLERS],
  providers: [CommentService],
})
export class CommentModule {}
