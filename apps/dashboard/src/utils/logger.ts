/**
 * The dashboard's one logger (REV-212): the only place that calls `console.error` (ESLint `no-console` enforces it
 * everywhere else in `apps/dashboard/src`). It writes to the browser console only; a remote sink for client errors
 * can be added here later without touching the callers.
 *
 * The context takes primitives only (method, path, status, code, route), so a token, a request body or a response
 * body cannot be passed by accident. Never put a query string in a path.
 */
export type ClientErrorKind = 'render' | 'request' | 'network' | 'uncaught' | 'unhandled-rejection';

export interface ClientErrorContext {
  [key: string]: string | number | boolean | undefined;
}

export function logClientError(
  kind: ClientErrorKind,
  message: string,
  context?: ClientErrorContext,
  error?: unknown,
): void {
  if (error === undefined) console.error('[revamp]', kind, message, context ?? {});
  else console.error('[revamp]', kind, message, context ?? {}, error);
}
