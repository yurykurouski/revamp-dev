import { AppError } from '../middlewares/errorHandler.js';

/** The 503 of a request that needs the queue (Redis) while it is down or does not answer (REV-317) */
export function queueUnavailable(message: string, details?: Record<string, unknown>): AppError {
  return new AppError(503, 'QUEUE_UNAVAILABLE', message, details);
}
