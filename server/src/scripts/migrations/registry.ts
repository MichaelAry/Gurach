import { controlledRegistrationMigration } from './012-controlled-registration.js';
import { serviceIndexesMigration } from './013-service-indexes.js';
import { authMfaIndexesMigration } from './014-auth-mfa-indexes.js';
import { activityIndexesMigration } from './015-activity-indexes.js';
import { playlistIndexesMigration } from './011-playlist-indexes.js';
import { notificationIndexesMigration } from './010-notification-indexes.js';
import { trackIdentityMigration } from './008-track-identity.js';
import { audioFingerprintIndexesMigration } from './009-audio-fingerprint-indexes.js';
import { socialRelationsMigration } from './007-social-relations.js';
import type { MigrationDefinition } from '../lib/migration-runner.js';
import { trackLifecycleMigration } from './001-track-lifecycle.js';
import { commentParentsMigration } from './002-comment-parents.js';
import { removeTrackCommentArraysMigration } from './003-remove-track-comment-arrays.js';
import { authIndexesMigration } from './004-auth-indexes.js';
import { queueIndexesMigration } from './006-queue-indexes.js';

export const migrationDefinitions: readonly MigrationDefinition[] = [trackLifecycleMigration, commentParentsMigration, removeTrackCommentArraysMigration, authIndexesMigration, queueIndexesMigration, socialRelationsMigration, trackIdentityMigration, audioFingerprintIndexesMigration, notificationIndexesMigration, playlistIndexesMigration, controlledRegistrationMigration, serviceIndexesMigration, authMfaIndexesMigration, activityIndexesMigration];
