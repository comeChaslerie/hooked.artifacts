/**
 * The blocks of a Markdown source: where each starts and ends, its type, and the text a reader sees
 * in it. A front end that renders these blocks, instead of splitting the source itself, always
 * agrees with the server on what a block is.
 *
 * Follows CommonMark, with GFM's tables and task lists, but flat: what interrupts a list item (a
 * code block, a second paragraph) is a block of its own, and a quote is one block whatever it holds.
 */

/**
 * @typedef {object} TextPart  a run of visible text, on one line of the source
 * @property {string} text   as written in the source, inline markup included
 * @property {number} start  its index in the source
 *
 * @typedef {object} TextLine  a line as the reader sees it, or a list item
 * @property {TextPart[]} parts  several when the source wraps the line: shown joined by a space
 * @property {number} [depth]       list item: 0 for the outermost level
 * @property {boolean} [ordered]    list item: numbered or not
 * @property {boolean} [checked]    list item with a checkbox
 * @property {boolean} [continues]  list: goes on with the item above, after a line break
 *
 * @typedef {object} Block
 * @property {number} id     its position in the document, from 0
 * @property {string} type   one of BLOCK_TYPES, or 'table', 'html' or 'divider'
 * @property {number} start  its first character in the source
 * @property {number} end    the index after its last one
 * @property {TextLine[]} lines
 */

/** The types a block can be converted to, and from. */
export const BLOCK_TYPES = [
  'paragraph', 'heading-1', 'heading-2', 'heading-3', 'heading-4', 'heading-5', 'heading-6',
  'quote', 'bullet-list', 'numbered-list', 'task-list', 'code'
];

const TAB_WIDTH = 4;
// Text indented this much is code, not the start of another block.
const CODE_INDENT = 4;

const DIVIDER = /^([-_*])(?:[ \t]*\1){2,}$/;
const HEADING = /^(#{1,6})(?=[ \t]|$)/;
const CLOSING_HASHES = /(?:^|[ \t])#+$/;
const SETEXT_UNDERLINE = /^(?:=+|-+)$/;
const FENCE = /^(?:(`{3,})[^`]*|(~{3,}).*)$/;
const LIST_MARKER = /^(?:([-*+])|(\d{1,9})([.)]))(?=[ \t]|$)/;
const CHECKBOX = /^\[([ xX])\](?=[ \t]+\S)/;
const TABLE_DELIMITER = /^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$/;
const HTML_COMMENT = /^<!--/;
const HTML_CODE = /^<(script|style|pre|textarea)(?=[\s>]|$)/i;
const HTML_BLOCK = new RegExp('^</?(?:address|article|aside|blockquote|body|center|dd|details|dialog|div|dl|dt|fieldset|'
  + 'figcaption|figure|footer|form|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|nav|ol|p|section|summary|'
  + 'table|tbody|td|tfoot|th|thead|title|tr|ul)(?=[\\s/>]|$)', 'i');

/**
 * @param {string} source
 * @returns {Block[]}
 */
export function parseBlocks(source) {
  const lines = readLines(source);
  const blocks = [];
  // The columns where the text of the list items still open starts: a line indented that far
  // belongs to the item, so its own indentation counts from there.
  let openItems = [];
  let i = 0;
  while (i < lines.length) {
    if (!lines[i].text) { i++; continue; }
    openItems = openItems.filter((column) => column <= lines[i].indent);
    const base = openItems.at(-1) ?? 0;
    const read = readBlock(source, lines, i, base);
    if (read.openItems) openItems.push(...read.openItems);
    blocks.push({ id: blocks.length, ...read.block });
    i = read.next;
  }
  return blocks;
}

function readLines(source) {
  const lines = [];
  let start = 0;
  for (const { 0: lineBreak, index } of source.matchAll(/\r\n|\n|\r/g)) {
    lines.push(readLine(source, start, index));
    start = index + lineBreak.length;
  }
  lines.push(readLine(source, start, source.length));
  return lines;
}

/** `column` is where `start` sits on the line, when what comes before it was already read. */
function readLine(source, start, end, column = 0) {
  let textStart = start;
  let indent = column;
  for (; textStart < end && (source[textStart] === ' ' || source[textStart] === '\t'); textStart++) {
    indent += source[textStart] === '\t' ? TAB_WIDTH - indent % TAB_WIDTH : 1;
  }
  const text = source.slice(textStart, end).trimEnd();
  return { start, end, column, indent, textStart, textEnd: textStart + text.length, text };
}

function readBlock(source, lines, i, base) {
  const line = lines[i];
  if (line.indent - base >= CODE_INDENT) return readIndentedCode(source, lines, i, base);
  if (FENCE.test(line.text)) return readFencedCode(source, lines, i, base);
  if (HEADING.test(line.text)) return readHeading(source, lines, i);
  if (DIVIDER.test(line.text)) return blockOf('divider', lines, i, i, []);
  if (line.text.startsWith('>')) return readQuote(source, lines, i, base);
  if (LIST_MARKER.test(line.text)) return readList(source, lines, i, base);
  if (startsHtml(line)) return readHtml(source, lines, i);
  if (startsTable(lines, i)) return readTable(source, lines, i, base);
  return readParagraph(source, lines, i, base);
}

// From the first character of lines[first] to the last one of lines[last].
function blockOf(type, lines, first, last, textLines) {
  return { block: { type, start: lines[first].textStart, end: lines[last].textEnd, lines: textLines }, next: last + 1 };
}

/** Whether lines[i], right under a paragraph's line, starts a block instead of going on with it. */
function interruptsParagraph(lines, i, base) {
  const { indent, text } = lines[i];
  if (!text) return true;
  if (indent - base >= CODE_INDENT) return false;
  if (FENCE.test(text) || HEADING.test(text) || DIVIDER.test(text) || text.startsWith('>')) return true;
  if (startsHtml(lines[i]) || startsTable(lines, i)) return true;
  const marker = LIST_MARKER.exec(text);
  if (!marker) return false;
  // The next item of the list this paragraph is in.
  if (indent < base) return true;
  // "2024. What a year" goes on with a sentence; so does a marker with nothing after it.
  return marker[0] !== text && (marker[2] === undefined || Number(marker[2]) === 1);
}

function startsHtml({ text }) {
  return HTML_COMMENT.test(text) || HTML_CODE.test(text) || HTML_BLOCK.test(text);
}

function startsTable(lines, i) {
  const delimiter = lines[i + 1]?.text ?? '';
  return lines[i].text.includes('|') && delimiter.includes('|') && TABLE_DELIMITER.test(delimiter);
}

const partOf = ({ text, textStart }) => ({ text, start: textStart });

// Two spaces or a backslash at the end of a line break it for the reader too.
function splitAtHardBreaks(source, lines) {
  const textLines = [{ parts: [] }];
  lines.forEach((line, i) => {
    const part = partOf(line);
    textLines.at(-1).parts.push(part);
    if (i === lines.length - 1) return;
    const backslash = part.text.endsWith('\\');
    if (backslash) part.text = part.text.slice(0, -1);
    if (backslash || source.slice(line.textEnd, line.end).startsWith('  ')) textLines.push({ parts: [] });
  });
  return textLines;
}

function readParagraph(source, lines, first, base) {
  let last = first;
  while (last + 1 < lines.length) {
    const next = lines[last + 1];
    if (SETEXT_UNDERLINE.test(next.text) && next.indent >= base && next.indent - base < CODE_INDENT) {
      const parts = lines.slice(first, last + 1).map(partOf);
      return blockOf(next.text[0] === '=' ? 'heading-1' : 'heading-2', lines, first, last + 1, [{ parts }]);
    }
    if (interruptsParagraph(lines, last + 1, base)) break;
    last++;
  }
  return blockOf('paragraph', lines, first, last, splitAtHardBreaks(source, lines.slice(first, last + 1)));
}

function readHeading(source, lines, i) {
  const line = lines[i];
  const level = HEADING.exec(line.text)[1].length;
  const end = line.textEnd - (CLOSING_HASHES.exec(line.text.slice(level))?.[0].length ?? 0);
  const title = readLine(source, line.textStart + level, end);
  return blockOf(`heading-${level}`, lines, i, i, title.text ? [{ parts: [partOf(title)] }] : []);
}

function readFencedCode(source, lines, first, base) {
  const fence = lines[first].text.match(/^(`+|~+)/)[0];
  const code = [];
  let last = first;
  let closed = false;
  for (let i = first + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.text && line.indent < base) break;
    last = i;
    closed = line.text.length >= fence.length && line.text === fence[0].repeat(line.text.length)
      && line.indent - base < CODE_INDENT;
    if (closed) break;
    code.push(codeLine(source, line, lines[first].indent));
  }
  const { block, next } = blockOf('code', lines, first, last, code);
  return { block: { ...block, end: closed ? block.end : lines[last].end }, next };
}

function readIndentedCode(source, lines, first, base) {
  let last = first;
  for (let i = first + 1; i < lines.length; i++) {
    if (!lines[i].text) continue;
    if (lines[i].indent - base < CODE_INDENT) break;
    last = i;
  }
  const code = lines.slice(first, last + 1).map((line) => codeLine(source, line, base + CODE_INDENT));
  const { block, next } = blockOf('code', lines, first, last, code);
  // The indentation is what makes it code: it belongs to the block.
  return { block: { ...block, start: skipColumns(source, lines[first], base), end: lines[last].end }, next };
}

// The spaces of the code itself are kept: only `indent` columns go, those that set the block.
function codeLine(source, line, indent) {
  const start = skipColumns(source, line, indent);
  return { parts: [{ text: source.slice(start, line.end), start }] };
}

function skipColumns(source, line, columns) {
  let at = line.start;
  for (let column = line.column; at < line.textStart && column < columns; at++) {
    column += source[at] === '\t' ? TAB_WIDTH - column % TAB_WIDTH : 1;
  }
  return at;
}

function readQuote(source, lines, first, base) {
  const quoted = [];
  let last = first;
  for (; last < lines.length; last++) {
    const line = lines[last];
    if (line.text.startsWith('>') && line.indent >= base && line.indent - base < CODE_INDENT) {
      const afterMarker = line.textStart + 1;
      quoted.push(readLine(source, source[afterMarker] === ' ' ? afterMarker + 1 : afterMarker, line.end));
    } else if (quoted.at(-1).text && !interruptsParagraph(lines, last, base)) {
      quoted.push(line);
    } else break;
  }
  return blockOf('quote', lines, first, last - 1, quoteTextLines(source, quoted));
}

// Blocks inside a quote are not told apart, only kept on lines of their own, marker included.
function quoteTextLines(source, quoted) {
  const groups = [[]];
  let inCode = false;
  quoted.forEach((line, i) => {
    const isFence = FENCE.test(line.text);
    if (!line.text) groups.push([]);
    else if (inCode || isFence || interruptsParagraph(quoted, i, 0)) groups.push([line]);
    else groups.at(-1).push(line);
    if (isFence) inCode = !inCode;
  });
  return groups.filter((group) => group.length).flatMap((group) => splitAtHardBreaks(source, group));
}

function readList(source, lines, first, base) {
  const kind = markerKind(lines[first]);
  const start = lines[first].textStart;
  const items = [];
  const columns = []; // where the text of each item still open starts, outermost first
  let last = first;
  let next = first;
  let afterBlank = false;
  for (; next < lines.length; next++) {
    const line = lines[next];
    if (!line.text) { afterBlank = true; continue; }
    if (line.indent < base) break;
    const depth = columns.filter((column) => column <= line.indent).length;
    const parent = columns[depth - 1] ?? base;
    // Right under an item's text and as indented, a line is read as under a paragraph.
    const goesOnWithText = !afterBlank && next > first && depth === columns.length
      && !interruptsParagraph(lines, next, parent);
    const isItem = !goesOnWithText && LIST_MARKER.test(line.text) && !DIVIDER.test(line.text) && line.indent - parent < CODE_INDENT;
    if (isItem) {
      if (depth === 0 && markerKind(line) !== kind) break;
      const content = readItemContent(source, line);
      columns.length = depth;
      columns.push(content.column);
      items.push({ depth, ordered: content.ordered, checked: content.checked, lines: content.line.text ? [content.line] : [] });
      last = next;
      if (content.checked === undefined && FENCE.test(content.line.text)) {
        // A code block that starts on the item's own line: read next, as if on a line of its own.
        items.at(-1).lines = [];
        lines[next] = content.line;
        const block = { type: listType(items), start, end: content.markerEnd, lines: itemTextLines(source, items) };
        return { block, next, openItems: columns };
      }
    } else if (!afterBlank && !interruptsParagraph(lines, next, parent)) {
      items.at(-1).lines.push(line);
      last = next;
    } else break;
    afterBlank = false;
  }
  return { ...blockOf(listType(items), lines, first, last, itemTextLines(source, items)), next, openItems: columns };
}

const markerKind = ({ text }) => {
  const [, bullet, , delimiter] = LIST_MARKER.exec(text);
  return bullet ?? delimiter;
};

function readItemContent(source, line) {
  const [marker, bullet] = LIST_MARKER.exec(line.text);
  const markerEnd = line.textStart + marker.length;
  const markerColumn = line.indent + marker.length;
  let content = readLine(source, markerEnd, line.end, markerColumn);
  const spaces = content.indent - markerColumn;
  const column = content.text && spaces <= CODE_INDENT ? content.indent : markerColumn + 1;
  const checkbox = CHECKBOX.exec(content.text);
  if (checkbox) content = readLine(source, content.textStart + checkbox[0].length, line.end, content.indent + checkbox[0].length);
  return { line: content, markerEnd, column, ordered: bullet === undefined, checked: checkbox ? checkbox[1] !== ' ' : undefined };
}

function listType(items) {
  const outermost = items.filter((item) => item.depth === 0);
  if (outermost.every((item) => item.checked !== undefined)) return 'task-list';
  return outermost[0].ordered ? 'numbered-list' : 'bullet-list';
}

function itemTextLines(source, items) {
  return items.flatMap(({ depth, ordered, checked, lines }) => splitAtHardBreaks(source, lines)
    .map(({ parts }, i) => (i === 0 ? { parts, depth, ordered, checked } : { parts, depth, continues: true })));
}

function readTable(source, lines, first, base) {
  let last = first + 1;
  while (last + 1 < lines.length && !interruptsParagraph(lines, last + 1, base)) last++;
  return blockOf('table', lines, first, last, [{ parts: lines.slice(first, last + 1).map(partOf) }]);
}

function readHtml(source, lines, first) {
  const code = HTML_CODE.exec(lines[first].text);
  const terminator = HTML_COMMENT.test(lines[first].text) ? '-->' : code && `</${code[1].toLowerCase()}>`;
  let last = first;
  if (terminator) {
    while (last + 1 < lines.length && !lines[last].text.toLowerCase().includes(terminator)) last++;
  } else {
    while (lines[last + 1]?.text) last++;
  }
  return blockOf('html', lines, first, last, [{ parts: lines.slice(first, last + 1).filter((line) => line.text).map(partOf) }]);
}
