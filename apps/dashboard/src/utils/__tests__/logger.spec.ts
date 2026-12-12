import { afterEach, describe, expect, it, vi } from 'vitest';
import { logClientError } from '../logger.js';

describe('logClientError', () => {
  afterEach(() => vi.restoreAllMocks());

  it('writes one console.error line with the kind, message and context', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logClientError('request', 'GET failed', { method: 'GET', status: 500 });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith('[revamp]', 'request', 'GET failed', {
      method: 'GET',
      status: 500,
    });
  });

  it('uses an empty context when none is given', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logClientError('network', 'offline');
    expect(spy).toHaveBeenCalledWith('[revamp]', 'network', 'offline', {});
  });

  it('passes the error only when given, so DevTools shows its stack', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const err = new Error('boom');
    logClientError('render', 'boom', {}, err);
    expect(spy).toHaveBeenCalledWith('[revamp]', 'render', 'boom', {}, err);
  });
});
