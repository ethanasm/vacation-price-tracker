/**
 * The Markdown the assistant writes (the system prompt asks for it), parsed
 * into blocks the chat bubble draws: headings, lists, tables, code and
 * paragraphs, with bold, italic, code and links inside them. Web uses
 * react-markdown; this covers the same replies without a native dependency.
 * Anything it doesn't know stays as the text it was, and half-streamed markup
 * shows as typed until its end arrives.
 */

export interface MarkdownSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  /** Always http(s). */
  href?: string;
}

export type ColumnAlign = 'left' | 'center' | 'right';

export type MarkdownBlock =
  | { type: 'paragraph'; spans: MarkdownSpan[] }
  | { type: 'heading'; spans: MarkdownSpan[] }
  | { type: 'item'; marker: string; depth: number; spans: MarkdownSpan[] }
  | { type: 'table'; align: ColumnAlign[]; header: MarkdownSpan[][]; rows: MarkdownSpan[][][] }
  | { type: 'code'; text: string };

const HEADING = /^#{1,6}\s+(.+)$/;
const ITEM = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.+)$/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const FENCE = /^\s*```/;
const TABLE_DIVIDER_CELL = /^:?-+:?$/;

// In order: an escaped character, code, a link (with an optional title), a bare
// web address, bold, italic. `_` only counts
// at word edges, so tool_names and snake_case stay whole.
const INLINE = new RegExp(
  [
    String.raw`\\([\\\x60*_{}[\]()#+\-.!|~$])`,
    String.raw`\x60([^\x60]+)\x60`,
    String.raw`\[([^\]]+)\]\((https?:\/\/(?:[^\s()]|\([^\s()]*\))+)(?:\s+"[^"\n]*")?\)`,
    String.raw`\b(https?:\/\/[^\s<>|*\x60]*[^\s<>|*\x60.,;:!?'")\]])`,
    String.raw`\*\*(?=\S)([^]+?)\*\*(?!\*)`,
    String.raw`\b__(?=\S)([^\n]+?)__\b`,
    String.raw`\*(?=[^\s*])((?:\*\*[^*\n]+\*\*|[^*\n])+)(?<!\s)\*(?!\*)`,
    String.raw`\b_(?=[^\s_])([^_\n]+)_\b`,
  ].join('|'),
);

/** Splits one run of text into styled spans. */
export function parseInline(source: string, style: Omit<MarkdownSpan, 'text'> = {}): MarkdownSpan[] {
  const spans: MarkdownSpan[] = [];
  const add = (span: MarkdownSpan): void => {
    const last = spans[spans.length - 1];
    if (last && last.bold === span.bold && last.italic === span.italic && last.code === span.code && last.href === span.href) {
      last.text += span.text;
    } else {
      spans.push(span);
    }
  };
  let rest = source;
  for (;;) {
    const match = INLINE.exec(rest);
    if (!match) break;
    if (match.index > 0) add({ ...style, text: rest.slice(0, match.index) });
    const [whole, escaped, code, label, href, address, strong, strongAlt, em, emAlt] = match;
    const bold = strong ?? strongAlt;
    const italic = em ?? emAlt;
    if (escaped) add({ ...style, text: escaped });
    else if (code) add({ ...style, text: code, code: true });
    else if (label) parseInline(label, { ...style, href }).forEach(add);
    else if (address) add({ ...style, text: address, href: address });
    else if (bold) parseInline(bold, { ...style, bold: true }).forEach(add);
    else parseInline(italic, { ...style, italic: true }).forEach(add);
    rest = rest.slice(match.index + whole.length);
  }
  if (rest) add({ ...style, text: rest });
  return spans;
}

/** The cells of a `| a | b |` line; an escaped `\|` stays in its cell. */
function cells(line: string): string[] {
  const inner = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return inner.split(/(?<!\\)\|/).map((cell) => cell.trim());
}

function isTableStart(line: string, next: string | undefined): boolean {
  if (next === undefined || !line.includes('|') || !next.includes('-')) return false;
  const divider = cells(next);
  return divider.length === cells(line).length && divider.every((cell) => TABLE_DIVIDER_CELL.test(cell));
}

function columnAlign(divider: string): ColumnAlign {
  if (!divider.endsWith(':')) return 'left';
  return divider.startsWith(':') ? 'center' : 'right';
}

export function parseMarkdown(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let paragraph: string[] = [];
  const endParagraph = (): void => {
    if (paragraph.length > 0) blocks.push({ type: 'paragraph', spans: parseInline(paragraph.join('\n')) });
    paragraph = [];
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (FENCE.test(line)) {
      endParagraph();
      const code: string[] = [];
      for (i += 1; i < lines.length && !FENCE.test(lines[i]); i += 1) code.push(lines[i]);
      blocks.push({ type: 'code', text: code.join('\n') });
      continue;
    }
    if (isTableStart(line, lines[i + 1])) {
      endParagraph();
      const align = cells(lines[i + 1]).map(columnAlign);
      const header = cells(line).map((cell) => parseInline(cell));
      const rows: MarkdownSpan[][][] = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i += 1) {
        const row = cells(lines[i]);
        // Short rows are filled and long ones cut, as in GitHub's tables.
        rows.push(header.map((_, column) => parseInline(row[column] ?? '')));
      }
      i -= 1;
      blocks.push({ type: 'table', align, header, rows });
      continue;
    }
    if (!line.trim() || RULE.test(line)) {
      endParagraph();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      endParagraph();
      blocks.push({ type: 'heading', spans: parseInline(heading[1]) });
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      endParagraph();
      const [, indent, marker, text] = item;
      blocks.push({
        type: 'item',
        marker: /\d/.test(marker) ? marker : '•',
        depth: Math.min(3, Math.floor(indent.length / 2)),
        spans: parseInline(text),
      });
      continue;
    }
    paragraph.push(line.trim());
  }
  endParagraph();
  return blocks;
}
