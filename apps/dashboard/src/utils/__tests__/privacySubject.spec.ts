/**
 * @vitest-environment happy-dom
 */
import { describe, expect, it, vi } from 'vitest';
import { downloadJson, privacySubjectBody, privacySubjectText } from '../privacySubject.js';

describe('privacySubjectBody (REV-295)', () => {
  it('reads text with an @ as an email address, normalised', () => {
    expect(privacySubjectBody('  Jane.Doe@Example.COM ')).toEqual({
      email: 'jane.doe@example.com',
    });
  });

  it('reads anything else as a domain, without scheme, www or path', () => {
    for (const typed of ['smile.example', 'WWW.Smile.example', 'https://www.smile.example/a?b=1'])
      expect(privacySubjectBody(typed)).toEqual({ domain: 'smile.example' });
  });

  it.each(['', '   ', 'localhost', 'two words', 'a@b', 'jane@@example.com'])(
    'refuses %j',
    (typed) => {
      expect(privacySubjectBody(typed)).toBeNull();
    },
  );

  it('shows the value of either kind', () => {
    expect(privacySubjectText({ email: 'a@b.example' })).toBe('a@b.example');
    expect(privacySubjectText({ domain: 'b.example' })).toBe('b.example');
  });
});

describe('downloadJson', () => {
  it('saves pretty JSON through a link and releases the object URL', async () => {
    const blobs: Blob[] = [];
    const revoke = vi.fn();
    vi.stubGlobal('URL', {
      createObjectURL: (b: Blob) => (blobs.push(b), 'blob:x'),
      revokeObjectURL: revoke,
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      expect(this.download).toBe('data.json');
      expect(this.href).toContain('blob:x');
    });
    downloadJson('data.json', { a: 1 });
    expect(click).toHaveBeenCalledTimes(1);
    expect(await blobs[0]!.text()).toBe('{\n  "a": 1\n}');
    expect(revoke).toHaveBeenCalledWith('blob:x');
    expect(document.querySelector('a[download]')).toBeNull();
    click.mockRestore();
    vi.unstubAllGlobals();
  });
});
