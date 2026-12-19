import { describe, it, expect } from 'vitest';
import { parseInline, parseMarkdown, safeHref } from '../markdown.js';

describe('safeHref (REV-176)', () => {
  it('allows http, https and mailto only', () => {
    expect(safeHref('https://example.test/a?b=1')).toBe('https://example.test/a?b=1');
    expect(safeHref('http://example.test')).toBe('http://example.test');
    expect(safeHref('mailto:someone@example.test')).toBe('mailto:someone@example.test');
    expect(safeHref('mailto:a@b.test')).toBe('mailto:a@b.test');
  });

  it.each([
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    ' javascript:alert(1)',
    'data:text/html,<script>1</script>',
    'vbscript:x',
    'ftp://example.test',
    '/relative/path',
    '#anchor',
    'dpa.md',
    '//example.test',
    '',
  ])('refuses %j', (target) => {
    expect(safeHref(target)).toBeNull();
  });
});

describe('parseInline (REV-176)', () => {
  it('reads bold, code, links and plain text', () => {
    expect(parseInline('a **b** `c` [d](https://e.test) f')).toEqual([
      { type: 'text', text: 'a ' },
      { type: 'bold', children: [{ type: 'text', text: 'b' }] },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'c' },
      { type: 'text', text: ' ' },
      { type: 'link', text: 'd', href: 'https://e.test' },
      { type: 'text', text: ' f' },
    ]);
  });

  it('shows only the text of a link that may not be one, never its target', () => {
    expect(parseInline('[click](javascript:alert(1))')).toEqual([{ type: 'text', text: 'click' }]);
    expect(parseInline('[doc](dpa.md)')).toEqual([{ type: 'text', text: 'doc' }]);
  });

  it('keeps unsupported syntax as text', () => {
    expect(parseInline('*em* _u_ ~~s~~ ![img](https://e.test/x.png)')).toEqual([
      { type: 'text', text: '*em* _u_ ~~s~~ !' },
      { type: 'link', text: 'img', href: 'https://e.test/x.png' },
    ]);
  });

  it('does not nest bold inside bold', () => {
    const [node] = parseInline('**a `b` c**');
    expect(node).toMatchObject({ type: 'bold' });
  });
});

describe('parseMarkdown (REV-176)', () => {
  it('reads headings 1 to 3, with their plain text', () => {
    const blocks = parseMarkdown('# One\n\n## Two **b**\n\n### Three\n\n#### Four');
    expect(blocks.map((b) => b.type)).toEqual(['heading', 'heading', 'heading', 'paragraph']);
    expect(blocks[1]).toMatchObject({ level: 2, text: 'Two **b**' });
    // Level 4 is not supported: it stays a paragraph with its marks
    expect(blocks[3]).toEqual({
      type: 'paragraph',
      children: [{ type: 'text', text: '#### Four' }],
    });
  });

  it('joins the lines of a paragraph and splits paragraphs at a blank line', () => {
    const blocks = parseMarkdown('one\ntwo\n\nthree');
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toEqual({ type: 'paragraph', children: [{ type: 'text', text: 'one two' }] });
  });

  it('reads bullet lists with * and -, and a continuation line', () => {
    const blocks = parseMarkdown('* a\n* b\n  more\n- c');
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ type: 'list' });
    const list = blocks[0] as Extract<(typeof blocks)[number], { type: 'list' }>;
    expect(list.items).toHaveLength(3);
    expect(list.items[1]).toEqual([{ type: 'text', text: 'b more' }]);
  });

  it('reads a table with its header and rows', () => {
    const blocks = parseMarkdown('| A | B |\n|---|---|\n| 1 | **2** |\n| 3 | 4 |\n\nafter');
    expect(blocks.map((b) => b.type)).toEqual(['table', 'paragraph']);
    const table = blocks[0] as Extract<(typeof blocks)[number], { type: 'table' }>;
    expect(table.header).toHaveLength(2);
    expect(table.rows).toHaveLength(2);
    expect(table.rows[0]![1]).toEqual([{ type: 'bold', children: [{ type: 'text', text: '2' }] }]);
  });

  it('a pipe line without a separator row is a paragraph', () => {
    expect(parseMarkdown('| A | B |')[0]!.type).toBe('paragraph');
  });

  it('handles Windows line endings and an empty source', () => {
    expect(parseMarkdown('# T\r\n\r\ntext\r\n')).toHaveLength(2);
    expect(parseMarkdown('')).toEqual([]);
  });
});
