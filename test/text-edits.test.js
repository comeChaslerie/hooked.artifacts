/**
 * Edits of the visible text of HTML and SVG markup
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { applyTextEdits, TextEditError } from '../server/text-edits.js';

const edit = (markup, oldText, newText, occurrence) => applyTextEdits(markup, [{ oldText, newText, occurrence }]);

describe('Text edits', () => {
  it('replaces visible text and leaves the rest of the markup byte for byte', () => {
    const markup = '<h1 class="title">Q3 plan</h1>\n<p   data-x=\'1\'>Keep</p>';
    assert.strictEqual(edit(markup, 'Q3', 'Q4'), '<h1 class="title">Q4 plan</h1>\n<p   data-x=\'1\'>Keep</p>');
  });

  it('never matches inside tags, attributes, comments, scripts or styles', () => {
    const markup = '<div title="Draft"><!-- Draft --><style>.Draft{}</style>'
      + '<SCRIPT>var s = "<p>Draft</p>";</SCRIPT><p>Draft</p></div>';
    assert.strictEqual(
      edit(markup, 'Draft', 'Final'),
      '<div title="Draft"><!-- Draft --><style>.Draft{}</style><SCRIPT>var s = "<p>Draft</p>";</SCRIPT><p>Final</p></div>'
    );
  });

  it('does not end a tag on a ">" inside a quoted attribute', () => {
    assert.strictEqual(edit('<p data-op="a > b">b</p>', 'b', 'c'), '<p data-op="a > b">c</p>');
  });

  it('does not read an apostrophe in an unquoted attribute value as an opening quote', () => {
    assert.strictEqual(edit("<p data-note=it's>One</p>", 'One', 'Two'), "<p data-note=it's>Two</p>");
  });

  it('matches the text entities decode to, and keeps the other entities as written', () => {
    assert.strictEqual(
      edit('<p>Tom &amp; Jerry &mdash; caf&#233; cr&#xE8;me</p>', 'Tom & Jerry — café', 'Tom & Huck — bar'),
      '<p>Tom &amp; Huck — bar cr&#xE8;me</p>'
    );
    assert.strictEqual(edit('<p>A&nbsp;B &mdash; C</p>', 'B', 'X'), '<p>A&nbsp;X &mdash; C</p>');
  });

  it('escapes the new text, so an edit cannot add markup', () => {
    assert.strictEqual(
      edit('<p>Hello</p>', 'Hello', '<script>alert(1)</script> & co'),
      '<p>&lt;script&gt;alert(1)&lt;/script&gt; &amp; co</p>'
    );
  });

  it('treats a "<" that starts no tag as text', () => {
    assert.strictEqual(edit('<p>a < b</p>', 'a < b', 'a ≤ b'), '<p>a ≤ b</p>');
  });

  it('matches text written with CRLF line endings as the browser reads it, with LF', () => {
    assert.strictEqual(edit('<p>one\r\ntwo</p>', 'one\ntwo', 'three'), '<p>three</p>');
  });

  it('edits the visible text of SVG, never the content of CDATA sections', () => {
    const svg = '<svg><style><![CDATA[.Label{}]]></style><text x="0">Label</text></svg>';
    assert.strictEqual(edit(svg, 'Label', 'Name'), '<svg><style><![CDATA[.Label{}]]></style><text x="0">Name</text></svg>');
  });

  it('does not match text split across elements', () => {
    assert.throws(() => edit('<p>Hello <b>world</b></p>', 'Hello world', 'Hi'),
      (err) => err instanceof TextEditError && err.matches === 0 && err.edit === 0);
  });

  it('refuses an ambiguous edit without occurrence, and picks the given occurrence', () => {
    const markup = '<td>TBD</td><td>TBD</td><td>TBD</td>';
    assert.throws(() => edit(markup, 'TBD', 'Done'), (err) => err instanceof TextEditError && err.matches === 3);
    assert.strictEqual(edit(markup, 'TBD', 'Done', 2), '<td>TBD</td><td>Done</td><td>TBD</td>');
    assert.throws(() => edit(markup, 'TBD', 'Done', 4), (err) => err instanceof TextEditError && err.matches === 3);
  });

  it('applies edits in order, each on the result of the previous one', () => {
    assert.strictEqual(
      applyTextEdits('<p>a</p>', [{ oldText: 'a', newText: 'b' }, { oldText: 'b', newText: 'c' }]),
      '<p>c</p>'
    );
  });

  it('reports which edit failed', () => {
    assert.throws(
      () => applyTextEdits('<p>a</p>', [{ oldText: 'a', newText: 'b' }, { oldText: 'a', newText: 'c' }]),
      (err) => err instanceof TextEditError && err.edit === 1 && err.matches === 0
    );
  });

  for (const [label, edits] of [
    ['no edit', []],
    ['a missing edit list', undefined],
    ['an empty oldText', [{ oldText: '', newText: 'x' }]],
    ['a newText that is not a string', [{ oldText: 'a', newText: 1 }]],
    ['an occurrence of 0', [{ oldText: 'a', newText: 'b', occurrence: 0 }]]
  ]) {
    it(`rejects ${label} as invalid input, not as a mismatch`, () => {
      assert.throws(() => applyTextEdits('<p>a</p>', edits), (err) => !(err instanceof TextEditError));
    });
  }
});
