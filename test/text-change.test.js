/**
 * What changed in the words of an artifact between two versions
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { describeTextChange } from '../server/text-change.js';

describe('Text change', () => {
  it('gives the words replaced, not the sentence or the markup around them', () => {
    assert.deepStrictEqual(
      describeTextChange('html', '<p class="a">The cat sleeps here.</p>', '<p class="a">The old dog sleeps here.</p>'),
      { before: 'cat', after: 'old dog' }
    );
  });

  it('leaves one side empty when words were only added or removed', () => {
    assert.deepStrictEqual(describeTextChange('markdown', 'one two', 'one two three'), { before: '', after: 'three' });
    assert.deepStrictEqual(describeTextChange('markdown', 'one two three', 'one three'), { before: 'two', after: '' });
  });

  it('does not count a repeated word twice', () => {
    assert.deepStrictEqual(describeTextChange('markdown', 'so so', 'so so so'), { before: '', after: 'so' });
  });

  it('spans from the first to the last change when there are several', () => {
    assert.deepStrictEqual(describeTextChange('markdown', 'a b c d e', 'a B c D e'), { before: 'b c d', after: 'B c D' });
  });

  it('leaves both sides empty when only the markup, a style or a script changed', () => {
    assert.deepStrictEqual(
      describeTextChange('html', '<style>p{}</style><p>Same</p>', '<style>b{}</style><p><b>Same</b></p>'),
      { before: '', after: '' }
    );
  });

  it('reads the entities of a page as text, and the source of a Markdown document as it is', () => {
    assert.deepStrictEqual(describeTextChange('svg', '<text>A &amp; B</text>', '<text>A or B</text>'), { before: '&', after: 'or' });
    assert.deepStrictEqual(describeTextChange('markdown', '# Title', '## Title'), { before: '#', after: '##' });
  });

  it('shortens a long change', () => {
    const { before, after } = describeTextChange('markdown', 'short', 'word '.repeat(500));
    assert.strictEqual(before, 'short');
    assert.ok(after.length <= 201, `${after.length} characters`);
    assert.ok(after.endsWith('…'));
  });

  it('has nothing to say about an image', () => {
    assert.strictEqual(describeTextChange('image', 'a', 'b'), null);
  });
});
