import vm from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { getTrackerScript } from '../tracker-script.js';

/**
 * REV-314: a published page carries no token of its own. The click redirect puts it into the address, and the tracker
 * reads it from there.
 */

const run = (search: string) => {
  const sendBeacon = vi.fn<(url: string, body: Blob) => boolean>(() => true);
  const fetch = vi.fn();
  const addEventListener = () => {};
  const attributes: Record<string, string> = {
    'data-token': '',
    'data-api': 'http://localhost:4000',
  };
  vm.runInNewContext(getTrackerScript(), {
    window: { location: { search }, addEventListener },
    document: {
      currentScript: { getAttribute: (name: string) => attributes[name] ?? null },
      visibilityState: 'visible',
      addEventListener,
    },
    navigator: { sendBeacon },
    setInterval: () => 0,
    fetch,
    URLSearchParams,
    Blob,
  });
  return { sendBeacon, fetch };
};

describe('revamp-tracker.js token (REV-314)', () => {
  it('takes the token from the address when data-token is empty', async () => {
    const { sendBeacon } = run('?token=tok-1');

    expect(sendBeacon).toHaveBeenCalledTimes(1);
    const [url, body] = sendBeacon.mock.calls[0]!;
    expect(url).toBe('http://localhost:4000/api/v1/track/mvp-event');
    expect(JSON.parse(await body.text())).toMatchObject({ token: 'tok-1', eventType: 'pageview' });
  });

  it('sends nothing without a token, so the operator previews are not counted', () => {
    const { sendBeacon, fetch } = run('');

    expect(sendBeacon).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
