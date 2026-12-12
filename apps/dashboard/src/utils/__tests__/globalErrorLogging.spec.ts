/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ApiError } from '../../api/client.js';
import { installGlobalErrorLogging } from '../globalErrorLogging.js';

const rejection = (reason: unknown) => {
  const event = new Event('unhandledrejection');
  Object.defineProperty(event, 'reason', { value: reason });
  return event;
};

describe('installGlobalErrorLogging (REV-212)', () => {
  let errorSpy: ReturnType<typeof vi.spyOn>;
  let cleanup: () => void;
  const logs = () => errorSpy.mock.calls.filter((c: unknown[]) => c[0] === '[revamp]');

  beforeEach(() => {
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    cleanup = installGlobalErrorLogging(window);
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('logs an uncaught error with its source and line', () => {
    const error = new Error('boom');
    window.dispatchEvent(
      new ErrorEvent('error', { message: 'boom', error, filename: 'app.js', lineno: 7 }),
    );
    expect(logs()).toHaveLength(1);
    expect(logs()[0].slice(1)).toEqual(['uncaught', 'boom', { source: 'app.js', line: 7 }, error]);
  });

  it('logs an unhandled rejection', () => {
    const reason = new Error('nope');
    window.dispatchEvent(rejection(reason));
    expect(logs()).toHaveLength(1);
    expect(logs()[0].slice(1)).toEqual(['unhandled-rejection', 'nope', {}, reason]);
  });

  it('describes a non-Error rejection', () => {
    window.dispatchEvent(rejection('plain text'));
    expect(logs()[0][2]).toBe('plain text');
  });

  it('does not log a rejected 4xx ApiError, an expected answer', () => {
    window.dispatchEvent(rejection(new ApiError('Not found', 404, 'NOT_FOUND')));
    expect(logs()).toHaveLength(0);
  });

  it('logs a rejected 5xx ApiError', () => {
    window.dispatchEvent(rejection(new ApiError('down', 503)));
    expect(logs()).toHaveLength(1);
  });

  it('the cleanup removes both listeners', () => {
    cleanup();
    window.dispatchEvent(new ErrorEvent('error', { message: 'x', error: new Error('x') }));
    window.dispatchEvent(rejection(new Error('y')));
    expect(logs()).toHaveLength(0);
  });
});
