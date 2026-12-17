/**
 * The blocks of a Markdown source
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { parseBlocks } from '../server/markdown-blocks.js';

const textOf = (line) => line.parts.map((part) => part.text).join(' ');
// [type, ...lines as the reader sees them]
const read = (source) => parseBlocks(source).map((block) => [block.type, ...block.lines.map(textOf)]);

describe('Markdown blocks', () => {
  for (const [label, source, expected] of [
    ['nothing in an empty document', '\n  \n', []],
    ['paragraphs, their wrapped lines joined', 'One\ntwo\n\nThree', [['paragraph', 'One two'], ['paragraph', 'Three']]],
    ['a line break after two spaces or a backslash', 'One  \ntwo\\\nthree', [['paragraph', 'One', 'two', 'three']]],
    ['headings, with their closing hashes left out', '# One\n### Three ###\n#hash\n####### seven',
      [['heading-1', 'One'], ['heading-3', 'Three'], ['paragraph', '#hash ####### seven']]],
    ['underlined headings', 'One\n===\nTwo\n---', [['heading-1', 'One'], ['heading-2', 'Two']]],
    ['dividers', 'a\n\n---\n* * *', [['paragraph', 'a'], ['divider'], ['divider']]],
    ['a quote as one block, its unmarked last lines included', '> One\n> two\n>\n> three\nfour\n\nAfter',
      [['quote', 'One two', 'three four'], ['paragraph', 'After']]],
    ['a code block, blank lines and indentation kept', '```js\nif (a)\n\n  b()\n```\nAfter',
      [['code', 'if (a)', '', '  b()'], ['paragraph', 'After']]],
    ['a fence only closed by one as long', '````\n```\n````\n~~~\n```\n~~~', [['code', '```'], ['code', '```']]],
    ['an unclosed code block up to the end', '```\na\n# b', [['code', 'a', '# b']]],
    ['indented code', 'a\n\n    b\n      c\n\nd', [['paragraph', 'a'], ['code', 'b', '  c'], ['paragraph', 'd']]],
    ['lists, blank lines between items included', '- a\n\n- b\n1. c\n2) d',
      [['bullet-list', 'a', 'b'], ['numbered-list', 'c'], ['numbered-list', 'd']]],
    ['the wrapped text of an item', '- a\n  b\nc\n- d', [['bullet-list', 'a b c', 'd']]],
    ['task lists', '- [ ] a\n- [x] b', [['task-list', 'a', 'b']]],
    ['a number that goes on with a sentence', 'It was in\n2024. What a year', [['paragraph', 'It was in 2024. What a year']]],
    ['a code block and a paragraph inside an item apart', '1. a\n\n   ```\n   x\n   ```\n\n   more\n2. b',
      [['numbered-list', 'a'], ['code', 'x'], ['paragraph', 'more'], ['numbered-list', 'b']]],
    ['a code block on the line of its item', '- ```sh\n  ls\n  ```\n\nAfter', [['bullet-list', ''], ['code', 'ls'], ['paragraph', 'After']]],
    ['tables and HTML, which have no other type', 'a | b\n--|--\n1 | 2\n\n<div>\nx\n</div>\n\n<!-- a\n\nb -->\nText',
      [['table', 'a | b --|-- 1 | 2'], ['html', '<div> x </div>'], ['html', '<!-- a b -->'], ['paragraph', 'Text']]],
    ['Windows line endings', '# A\r\n\r\nb\r\nc\r\n', [['heading-1', 'A'], ['paragraph', 'b c']]]
  ]) {
    it(`reads ${label}`, () => {
      const blocks = read(source).map((block) => (block[0] === 'bullet-list' && block.length === 1 ? [...block, ''] : block));
      assert.deepStrictEqual(blocks, expected);
    });
  }

  it('gives the level, the numbering and the checkbox of list items', () => {
    const [block] = parseBlocks('- [x] a\n  1. b  \n     c\n- [ ] d');
    assert.deepStrictEqual(block.lines.map(({ depth, ordered, checked, continues }) => ({ depth, ordered, checked, continues })), [
      { depth: 0, ordered: false, checked: true, continues: undefined },
      { depth: 1, ordered: true, checked: undefined, continues: undefined },
      { depth: 1, ordered: undefined, checked: undefined, continues: true },
      { depth: 0, ordered: false, checked: false, continues: undefined }
    ]);
  });

  it('says where each block and each text is in the source', () => {
    const source = 'Intro\n\n  - [ ] one\n    two\n\n> three\\\n> four\n\n\tcode\n\n## Five ##\r\n```\n\tx\n```';
    for (const block of parseBlocks(source)) {
      for (const { text, start } of block.lines.flatMap((line) => line.parts)) {
        assert.strictEqual(source.slice(start, start + text.length), text);
        assert.ok(start >= block.start && start + text.length <= block.end);
      }
    }
    assert.deepStrictEqual(parseBlocks(source).map(({ id, start, end }) => [id, source.slice(start, end)]), [
      [0, 'Intro'], [1, '- [ ] one\n    two'], [2, '> three\\\n> four'], [3, '\tcode'], [4, '## Five ##'], [5, '```\n\tx\n```']
    ]);
  });
});
