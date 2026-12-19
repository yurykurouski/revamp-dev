/**
 * REV-176: a small, safe Markdown parser for the public privacy notice (`docs/legal/privacy-notice.md`). It knows only
 * what the notice uses: headings 1 to 3, paragraphs, bullet lists, tables, links, bold and inline code. Anything else is
 * kept as plain text, and nothing here ever produces HTML: the renderer builds React elements from these blocks.
 */

export type InlineNode =
  | { type: 'text'; text: string }
  | { type: 'bold'; children: InlineNode[] }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; href: string };

export type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; children: InlineNode[]; text: string }
  | { type: 'paragraph'; children: InlineNode[] }
  | { type: 'list'; items: InlineNode[][] }
  | { type: 'table'; header: InlineNode[][]; rows: InlineNode[][][] };

/** Only these schemes make a link; `javascript:`, `data:`, relative and anchor links stay plain text */
const SAFE_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

/** The href of a link target, or null when it may not be a link */
export function safeHref(target: string): string | null {
  const value = target.trim();
  if (!/^(https?:\/\/|mailto:)/i.test(value)) return null;
  try {
    const url = new URL(value);
    return SAFE_PROTOCOLS.has(url.protocol) ? value : null;
  } catch {
    return null;
  }
}

// A link target has no spaces and may hold one level of parentheses: [x](javascript:alert(1)) is one link
const TARGET = /\((?:[^()\s]|\([^()\s]*\))+\)/.source;
const INLINE = new RegExp(`(\\*\\*[^*]+\\*\\*|${/`[^`]+`/.source}|\\[[^\\]]+\\]${TARGET})`);
const LINK = /^\[([^\]]+)\]\((.+)\)$/;

export function parseInline(source: string, insideBold = false): InlineNode[] {
  const nodes: InlineNode[] = [];
  for (const part of source.split(INLINE)) {
    if (!part) continue;
    if (!insideBold && part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      nodes.push({ type: 'bold', children: parseInline(part.slice(2, -2), true) });
    } else if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      nodes.push({ type: 'code', text: part.slice(1, -1) });
    } else {
      const link = LINK.exec(part);
      if (link) {
        const href = safeHref(link[2]!);
        // A link that may not be one shows its text only, never the target
        nodes.push(
          href ? { type: 'link', text: link[1]!, href } : { type: 'text', text: link[1]! },
        );
      } else {
        nodes.push({ type: 'text', text: part });
      }
    }
  }
  return nodes;
}

const isTableRow = (line: string): boolean => /^\s*\|.*\|\s*$/.test(line);
const isTableSeparator = (line: string): boolean => /^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(line);
const cellsOf = (line: string): string[] =>
  line
    .trim()
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
const HEADING = /^(#{1,3})\s+(.+?)\s*#*\s*$/;
const BULLET = /^\s*[*-]\s+(.*)$/;

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length === 0) return;
    blocks.push({ type: 'paragraph', children: parseInline(paragraph.join(' ')) });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (!line.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      const text = heading[2]!;
      blocks.push({
        type: 'heading',
        level: heading[1]!.length as 1 | 2 | 3,
        children: parseInline(text),
        text,
      });
      continue;
    }
    if (isTableRow(line) && i + 1 < lines.length && isTableSeparator(lines[i + 1]!)) {
      flush();
      const header = cellsOf(line).map((cell) => parseInline(cell));
      const rows: InlineNode[][][] = [];
      i += 2;
      while (i < lines.length && isTableRow(lines[i]!)) {
        rows.push(cellsOf(lines[i]!).map((cell) => parseInline(cell)));
        i += 1;
      }
      i -= 1;
      blocks.push({ type: 'table', header, rows });
      continue;
    }
    if (BULLET.test(line)) {
      flush();
      const items: InlineNode[][] = [];
      while (i < lines.length && BULLET.test(lines[i]!)) {
        let item = BULLET.exec(lines[i]!)![1]!;
        i += 1;
        // An indented line that follows continues the item
        while (i < lines.length && /^\s{2,}\S/.test(lines[i]!) && !BULLET.test(lines[i]!)) {
          item += ` ${lines[i]!.trim()}`;
          i += 1;
        }
        items.push(parseInline(item));
      }
      i -= 1;
      blocks.push({ type: 'list', items });
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return blocks;
}
