import { ApiError } from '../api/client.js';
import { logClientError } from './logger.js';

const messageOf = (reason: unknown): string => {
  if (reason instanceof Error) return reason.message;
  if (typeof reason === 'string') return reason;
  return 'Unhandled promise rejection';
};

/**
 * Logs errors that no React boundary sees (REV-212): `error` (uncaught exceptions in handlers and timers) and
 * `unhandledrejection`. A rejected 4xx `ApiError` is an expected answer a component did not await, so it is not
 * logged, as `loggedFetch` does not log 4xx. Returns a function that removes both listeners.
 */
export function installGlobalErrorLogging(target: Window = window): () => void {
  const onError = (event: ErrorEvent) => {
    logClientError(
      'uncaught',
      event.message,
      { source: event.filename, line: event.lineno },
      event.error,
    );
  };
  const onRejection = (event: PromiseRejectionEvent) => {
    const reason: unknown = event.reason;
    if (reason instanceof ApiError && reason.status < 500) return;
    logClientError('unhandled-rejection', messageOf(reason), {}, reason);
  };
  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  return () => {
    target.removeEventListener('error', onError);
    target.removeEventListener('unhandledrejection', onRejection);
  };
}
