/**
 * Changes the type of blocks of a Markdown source: a paragraph becomes a title, a list a quote…
 * The words stay, with their inline markup. Everything outside the block stays byte for byte.
 */

import { BLOCK_TYPES, parseBlocks } from './markdown-blocks.js';

export class BlockConversionError extends Error {
  /** @param {{ block: number }} details  id of the block that cannot be converted */
  constructor(message, { block }) {
    super(message);
    this.name = 'BlockConversionError';
    this.block = block;
  }
}

/**
 * Applies `conversions` in order and returns the new source. A conversion never changes the number
 * of blocks, so every `id` is the one parseBlocks gave on `source`.
 * Throws BlockConversionError when one cannot apply, Error on invalid input.
 *
 * @param {string} source
 * @param {{ id: number, type: string }[]} conversions
 */
export function convertBlocks(source, conversions) {
  validateConversions(conversions);
  return conversions.reduce(convertBlock, source);
}

function validateConversions(conversions) {
  if (!Array.isArray(conversions) || conversions.length === 0) throw new Error('blocks must be a non-empty array');
  conversions.forEach((conversion, index) => {
    if (!Number.isInteger(conversion?.id) || conversion.id < 0) throw new Error(`Block ${index}: id must be an integer from 0`);
    if (!BLOCK_TYPES.includes(conversion.type)) throw new Error(`Block ${index}: type must be one of ${BLOCK_TYPES.join(', ')}`);
  });
}

function convertBlock(source, { id, type }) {
  const blocks = parseBlocks(source);
  const block = blocks[id];
  if (!block) throw new BlockConversionError(`There is no block ${id}`, { block: id });
  if (!BLOCK_TYPES.includes(block.type)) throw new BlockConversionError(`Block ${id} is a ${block.type}: it has no other type`, { block: id });
  if (block.type === type) return source;

  const lineBreak = source.includes('\r\n') ? '\r\n' : '\n';
  const newLine = lineBreak + indentationBefore(source, block.start);
  const textLines = block.lines.filter((line) => type === 'code' || textOf(line));

  // What the result means depends on the blocks around: a paragraph goes on with the text above, a
  // list merges with the list below. The first way to write the block that a new reading confirms wins.
  for (const separators of [['', ''], [newLine, ''], ['', lineBreak], [newLine, lineBreak]]) {
    for (const marker of LIST_MARKERS[type] ?? ['']) {
      const written = writeBlock(type, textLines, { newLine, marker });
      const converted = source.slice(0, block.start) + separators[0] + written + separators[1] + source.slice(block.end);
      if (onlyConverts(source, blocks, converted, id, type)) return converted;
    }
  }
  throw new BlockConversionError(`The text of block ${id} cannot be written as a ${type}: Markdown would read it differently`, { block: id });
}

// What indents a block inside a list item: the lines it gets need it too.
function indentationBefore(source, start) {
  const before = source.slice(Math.max(source.lastIndexOf('\n', start - 1), source.lastIndexOf('\r', start - 1)) + 1, start);
  return before.trim() ? '' : before;
}

function onlyConverts(source, blocks, converted, id, type) {
  const after = parseBlocks(converted);
  return after.length === blocks.length && after.every((block, i) => (i === id
    ? block.type === type && wordsOf(block) === wordsOf(blocks[id])
    : block.type === blocks[i].type && converted.slice(block.start, block.end) === source.slice(blocks[i].start, blocks[i].end)));
}

const textOf = (line) => line.parts.map((part) => part.text.trim()).join(' ').trim();
const wordsOf = (block) => block.lines.map(textOf).join(' ').split(/\s+/).filter(Boolean).join(' ');

// In the order they are tried: two lists with different markers never merge.
const LIST_MARKERS = {
  'bullet-list': ['-', '*', '+'],
  'task-list': ['-', '*', '+'],
  'numbered-list': ['.', ')']
};
const HARD_BREAK = '  ';

function writeBlock(type, textLines, { newLine, marker }) {
  if (type.startsWith('heading-')) return `${'#'.repeat(Number(type.at(-1)))} ${textLines.map(textOf).join(' ')}`;
  if (type === 'code') return writeCode(textLines, newLine);
  if (type === 'quote') return `> ${writeText(textLines, `${newLine}> `)}`;
  if (type === 'paragraph') return writeText(textLines, newLine);
  return writeList(type, textLines, { newLine, marker });
}

// Keeps the lines as the source wraps them, and breaks them where the reader saw a new one.
function writeText(textLines, newLine) {
  return textLines.map((line) => writeParts(line, newLine)).join(HARD_BREAK + newLine);
}

const writeParts = (line, newLine) => line.parts.map((part) => part.text.trim()).join(newLine);

function writeCode(textLines, newLine) {
  const code = textLines.map((line) => line.parts.map((part) => part.text).join(' '));
  const longestFence = code.reduce((longest, text) => Math.max(longest, /^\s*(`*)/.exec(text)[1].length), 0);
  const fence = '`'.repeat(Math.max(3, longestFence + 1));
  return [fence, ...code, fence].join(newLine);
}

function writeList(type, textLines, { newLine, marker }) {
  const open = []; // { indent, count } of each level down to the current item
  let written = '';
  for (const line of textLines) {
    if (line.continues && open.length) {
      const newItemLine = newLine + ' '.repeat(open.at(-1).textIndent);
      written += HARD_BREAK + newItemLine + writeParts(line, newItemLine);
      continue;
    }
    const depth = Math.min(line.depth ?? 0, open.length);
    const indent = depth ? open[depth - 1].textIndent : 0;
    const count = (open[depth]?.count ?? 0) + 1;
    const itemMarker = type === 'numbered-list' ? `${count}${marker}` : marker;
    const textIndent = indent + itemMarker.length + 1;
    open.length = depth;
    open.push({ count, textIndent });
    if (written) written += newLine;
    written += ' '.repeat(indent) + itemMarker + (type === 'task-list' ? ` ${line.checked ? '[x]' : '[ ]'} ` : ' ')
      + writeParts(line, newLine + ' '.repeat(textIndent));
  }
  return written;
}
