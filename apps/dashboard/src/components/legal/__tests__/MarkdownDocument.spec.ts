/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import React, { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { ThemeProvider } from '@mui/material';
import { getTheme } from '../../../theme/theme.js';
import { MarkdownDocument } from '../MarkdownDocument.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('MarkdownDocument (REV-176)', () => {
  let container: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  const render = (source: string, skipFirstHeading1 = false) =>
    act(() =>
      root.render(
        React.createElement(
          ThemeProvider,
          { theme: getTheme('light') },
          React.createElement(MarkdownDocument, { source, skipFirstHeading1 }),
        ),
      ),
    );

  it('renders each supported element as its own element', () => {
    render(
      [
        '# Title',
        '',
        '## Section',
        '',
        '### Part',
        '',
        'A paragraph with **bold**, `code` and [a link](https://example.test/x).',
        '',
        '* first',
        '* second',
        '',
        '| Purpose | Basis |',
        '|---|---|',
        '| Mail | Consent |',
      ].join('\n'),
    );
    expect(container.querySelector('h1')!.textContent).toBe('Title');
    expect(container.querySelector('h2')!.textContent).toBe('Section');
    expect(container.querySelector('h3')!.textContent).toBe('Part');
    expect(container.querySelector('p strong')!.textContent).toBe('bold');
    expect(container.querySelector('p code')!.textContent).toBe('code');
    expect([...container.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'first',
      'second',
    ]);
    expect([...container.querySelectorAll('th')].map((th) => th.textContent)).toEqual([
      'Purpose',
      'Basis',
    ]);
    expect([...container.querySelectorAll('td')].map((td) => td.textContent)).toEqual([
      'Mail',
      'Consent',
    ]);
  });

  it('skips the first level-1 heading when asked, and only that one', () => {
    render('# Title\n\n# Second', true);
    expect([...container.querySelectorAll('h1')].map((h) => h.textContent)).toEqual(['Second']);
  });

  it('an http link opens in a new tab with noopener noreferrer; a mailto link has no target', () => {
    render('[site](https://example.test/p) and [mail](mailto:someone@example.test)');
    const [site, mail] = [...container.querySelectorAll('a')];
    expect(site!.getAttribute('href')).toBe('https://example.test/p');
    expect(site!.getAttribute('target')).toBe('_blank');
    expect(site!.getAttribute('rel')).toBe('noopener noreferrer');
    expect(mail!.getAttribute('href')).toBe('mailto:someone@example.test');
    expect(mail!.getAttribute('target')).toBeNull();
  });

  it('never makes a link of a javascript:, data: or relative target', () => {
    render('[a](javascript:alert(1)) [b](data:text/html,x) [c](dpa.md) [d](#top)');
    expect(container.querySelectorAll('a')).toHaveLength(0);
    expect(container.textContent).toBe('a b c d');
    expect(container.innerHTML).not.toContain('javascript:');
  });

  it('shows HTML in the source as text and creates no element from it', () => {
    render(
      [
        '<script>window.__pwned = 1</script>',
        '',
        '<img src=x onerror="window.__pwned = 2">',
        '',
        '* <b>not bold</b>',
        '',
        '| <i>h</i> |',
        '|---|',
        '| <u>c</u> |',
      ].join('\n'),
    );
    expect(container.querySelector('script, img, b, i, u')).toBeNull();
    expect(container.textContent).toContain('<script>window.__pwned = 1</script>');
    expect(container.textContent).toContain('<img src=x onerror="window.__pwned = 2">');
    expect(container.textContent).toContain('<b>not bold</b>');
    expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it('keeps unsupported syntax as plain text', () => {
    render('> quote\n\n1. one\n\n---\n\n#### four');
    expect(container.querySelector('blockquote, ol, hr')).toBeNull();
    expect(container.textContent).toContain('> quote');
    expect(container.textContent).toContain('1. one');
    expect(container.textContent).toContain('---');
    expect(container.textContent).toContain('#### four');
  });
});
