import { ConsoleLogger, type LoggerService } from '@nestjs/common';
import { redactSecrets } from './env-validation.js';

function safeValue(value: unknown): unknown {
  if (typeof value === 'string') return redactSecrets(value);
  if (value instanceof Error) return redactSecrets(value.stack ?? `${value.name}: ${value.message}`);
  if (value && typeof value === 'object') {
    try {
      return redactSecrets(JSON.stringify(value));
    } catch {
      return '[UNSERIALIZABLE]';
    }
  }
  return value;
}

/** Applies the same redaction to every framework and application log record. */
export class RedactingLogger extends ConsoleLogger implements LoggerService {
  override log(message: unknown, ...optionalParams: unknown[]): void {
    super.log(safeValue(message), ...optionalParams.map(safeValue));
  }

  override error(message: unknown, ...optionalParams: unknown[]): void {
    super.error(safeValue(message), ...optionalParams.map(safeValue));
  }

  override warn(message: unknown, ...optionalParams: unknown[]): void {
    super.warn(safeValue(message), ...optionalParams.map(safeValue));
  }

  override debug(message: unknown, ...optionalParams: unknown[]): void {
    super.debug(safeValue(message), ...optionalParams.map(safeValue));
  }

  override verbose(message: unknown, ...optionalParams: unknown[]): void {
    super.verbose(safeValue(message), ...optionalParams.map(safeValue));
  }

  override fatal(message: unknown, ...optionalParams: unknown[]): void {
    super.fatal(safeValue(message), ...optionalParams.map(safeValue));
  }
}
