/**
 * Changing the type of blocks of a Markdown source
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { convertBlocks, BlockConversionError } from '../server/block-conversions.js';
import { BLOCK_TYPES, parseBlocks } from '../server/markdown-blocks.js';

const convert = (source, id, type) => convertBlocks(source, [{ id, type }]);

describe('Block conversions', () => {
  for (const [label, source, type, expected] of [
    ['a paragraph to a title, on one line', 'The **plan**\nfor Q3', 'heading-2', '## The **plan** for Q3'],
    ['a title to another level', '# Plan #', 'heading-3', '### Plan'],
    ['an underlined title to a paragraph', 'Plan\n====', 'paragraph', 'Plan'],
    ['a paragraph to a quote, wrapped as it was', 'One\ntwo', 'quote', '> One\n> two'],
    ['a paragraph to a list, one item per line seen', 'One\ntwo  \nthree', 'bullet-list', '- One\n  two\n- three'],
    ['a list to a paragraph, one line per item', '- One\n- two', 'paragraph', 'One  \ntwo'],
    ['a list to another, levels kept', '- a\n  - b\n  - c\n- d', 'numbered-list', '1. a\n   1. b\n   2. c\n2. d'],
    ['a list to tasks', '1. a\n2. b', 'task-list', '- [ ] a\n- [ ] b'],
    ['tasks to a list', '- [ ] a\n- [x] b', 'bullet-list', '- a\n- b'],
    ['a list to code', '- a\n- b', 'code', '```\na\nb\n```'],
    ['code to a list, without its blank lines', '```sh\na\n\n  b\n```', 'bullet-list', '- a\n- b'],
    ['text with a fence to code, in a longer fence', '> ```\n> a\n> ```', 'code', '````\n```\na\n```\n````'],
    ['a block to its own type, as written', '*  a\n*  b', 'bullet-list', '*  a\n*  b']
  ]) {
    it(`converts ${label}`, () => assert.strictEqual(convert(source, 0, type), expected));
  }

  it('keeps what surrounds the block byte for byte', () => {
    assert.strictEqual(convert('# T  \r\n\r\n\r\nOne\r\ntwo\r\n\r\n*  x\r\n', 1, 'quote'), '# T  \r\n\r\n\r\n> One\r\n> two\r\n\r\n*  x\r\n');
  });

  it('adds a blank line only where the block would merge with its neighbour', () => {
    assert.strictEqual(convert('# Title\nText', 0, 'paragraph'), 'Title\n\nText');
    assert.strictEqual(convert('Text\n# Title\n- a', 1, 'paragraph'), 'Text\n\nTitle\n- a');
    assert.strictEqual(convert('# Title\n---', 0, 'paragraph'), 'Title\n\n---');
  });

  it('picks another marker when the list would merge with its neighbour', () => {
    assert.strictEqual(convert('- a\n\nText\n\n* b', 1, 'bullet-list'), '- a\n\n+ Text\n\n* b');
    assert.strictEqual(convert('1. a\n\nText', 1, 'numbered-list'), '1. a\n\n1) Text');
  });

  it('converts a block inside a list item in place', () => {
    assert.strictEqual(convert('1. a\n\n   b\n   c\n2. d', 1, 'code'), '1. a\n\n   ```\n   b c\n   ```\n2. d');
  });

  it('applies several conversions, whose ids all name the blocks of the source given', () => {
    assert.strictEqual(convertBlocks('a\n\nb\n\nc', [{ id: 2, type: 'quote' }, { id: 0, type: 'heading-1' }]), '# a\n\nb\n\n> c');
  });

  for (const [label, source, id, type] of [
    ['a block that does not exist', 'a', 1, 'quote'],
    ['a table', 'a | b\n--|--', 0, 'quote'],
    ['a text Markdown would read as something else', '```\n# install\nnpm i\n```', 0, 'paragraph'],
    ['a paragraph of a list item to a list, which would join the one it is in', '- a\n\n  b', 1, 'bullet-list'],
    ['an empty block', '```\n```', 0, 'paragraph']
  ]) {
    it(`refuses ${label}`, () => {
      assert.throws(() => convert(source, id, type), (err) => err instanceof BlockConversionError && err.block === id);
    });
  }

  for (const [label, conversions] of [
    ['no conversion', []], ['no array', { id: 0, type: 'quote' }], ['an unknown type', [{ id: 0, type: 'table' }]], ['a text id', [{ id: '0', type: 'quote' }]]
  ]) {
    it(`rejects ${label} as invalid input`, () => {
      assert.throws(() => convertBlocks('a', conversions), (err) => !(err instanceof BlockConversionError));
    });
  }

  it('from any type to any other, changes that block only and keeps its words', () => {
    const source = ['Intro\nwrapped', '# One', 'Two\n---', '> q1\n> q2\n>\n> q3', '- a\n  - b\n\n- c', '1. d\n   e\n2. f', '- [ ] g\n- [x] h',
      '```js\ni\n\n  j\n```', '***', '    k', 'x | y\n--|--\n1 | 2'].join('\n\n');
    const blocks = parseBlocks(source);
    const words = ({ lines }) => lines.flatMap((line) => line.parts).map((part) => part.text.trim()).join(' ').split(/\s+/).join(' ');
    let conversions = 0;
    for (const block of blocks.filter((b) => BLOCK_TYPES.includes(b.type))) {
      for (const type of BLOCK_TYPES) {
        const converted = convert(source, block.id, type);
        assert.ok(converted.startsWith(source.slice(0, block.start)) && converted.endsWith(source.slice(block.end)));
        const after = parseBlocks(converted);
        assert.deepStrictEqual(after.map((b) => b.type), blocks.map((b) => (b.id === block.id ? type : b.type)));
        assert.deepStrictEqual(after.map(words), blocks.map(words));
        conversions++;
      }
    }
    assert.strictEqual(conversions, 9 * BLOCK_TYPES.length);
  });
});
