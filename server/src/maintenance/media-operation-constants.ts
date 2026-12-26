/** Maximum upload processing claims before the operation is failed and cleaned up. */
export const MAX_UPLOAD_ATTEMPTS = 3;

/** A due operation without an active lease is reported as stuck after this delay. */
export const OPERATION_STUCK_AFTER_MS = 5 * 60_000;
