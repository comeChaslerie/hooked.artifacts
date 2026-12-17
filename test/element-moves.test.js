/**
 * Moves of an element in an HTML page: the source changes place, never content
 */

import { describe, it } from 'node:test';
import assert from 'node:assert';
import { moveElement, withElementIds, ElementMoveError } from '../server/element-moves.js';

// The id withElementIds gives to the element whose start tag contains `mark`.
const idOf = (markup, mark) => {
  const tag = withElementIds(markup).match(/<[a-z][^>]*>/gi).find((t) => t.includes(mark) && t.includes('data-artifact-element'));
  assert.ok(tag, `no id on ${mark}`);
  return Number(tag.match(/data-artifact-element="(\d+)"/)[1]);
};
const move = (markup, mark, side, targetMark) =>
  moveElement(markup, { element: idOf(markup, mark), [side]: idOf(markup, targetMark) });
const refuses = (markup, mark, side, targetMark, message = /./) =>
  assert.throws(() => move(markup, mark, side, targetMark), (err) => err instanceof ElementMoveError && message.test(err.message));

const page = (body) => `<!DOCTYPE html>\n<html>\n<head><title>T</title></head>\n<body>\n${body}\n</body>\n</html>\n`;

describe('Element moves', () => {
  it('moves an element before or after another one, its source and the rest kept as written', () => {
    const [a, b, c] = ['<p  id=a>1 &amp; 2</p>', "<DIV id='b'>\n    <b>x</b>\n  </DIV>", '<p id=c>3</p>'];
    const markup = page(`  ${a}\n  ${b}\n  ${c}`);
    assert.strictEqual(move(markup, 'id=c', 'before', 'id=a'), page(`  ${c}\n  ${a}\n  ${b}`));
    assert.strictEqual(move(markup, 'id=a', 'after', 'id=c'), page(`  ${b}\n  ${c}\n  ${a}`));
    assert.strictEqual(move(markup, 'id=a', 'after', "id='b'"), page(`  ${b}\n  ${a}\n  ${c}`));
  });

  it('moves an element into another container', () => {
    const markup = '<div id=g1>\n  <i id=x>X</i>\n  <i id=y>Y</i>\n</div>\n<div id=g2>\n  <i id=z>Z</i>\n</div>';
    assert.strictEqual(move(markup, 'id=x', 'after', 'id=z'),
      '<div id=g1>\n  <i id=y>Y</i>\n</div>\n<div id=g2>\n  <i id=z>Z</i>\n  <i id=x>X</i>\n</div>');
  });

  it('keeps the space between inline elements, which shows on the page', () => {
    assert.strictEqual(move('<div><a id=a>A</a> <a id=b>B</a></div>', 'id=a', 'after', 'id=b'), '<div><a id=b>B</a> <a id=a>A</a></div>');
  });

  it('moves items and rows written without their end tags', () => {
    assert.strictEqual(move('<ul><li id=a>A<li id=b>B<li id=c>C</ul>', 'id=c', 'before', 'id=a'), '<ul><li id=c>C<li id=a>A<li id=b>B</ul>');
    assert.strictEqual(move('<body><p id=a>A<p id=b>B</body>', 'id=a', 'after', 'id=b'), '<body><p id=b>B<p id=a>A</body>');
    assert.strictEqual(
      move('<table><tr id=a><td>A<tr id=b><td>B</table>', 'id=b', 'before', 'id=a'), '<table><tr id=b><td>B<tr id=a><td>A</table>');
  });

  it('moves a row from a <tbody> the browser adds to one the source has', () => {
    assert.strictEqual(
      move('<table id=t><tr id=a><td>A</td></tr></table><table><tbody><tr id=b><td>B</td></tr></tbody></table>', 'id=a', 'after', 'id=b'),
      '<table id=t></table><table><tbody><tr id=b><td>B</td></tr><tr id=a><td>A</td></tr></tbody></table>');
  });

  it('does not take markup in scripts, comments, attributes or text fields for elements', () => {
    const noise = '<!-- <p id=no> --><script>"<p id=no></div>"</script><textarea><p id=no></textarea>';
    const markup = `<div id=a title="<p id=no>">A</div>${noise}<p id=b>B</p>`;
    assert.doesNotMatch(withElementIds(markup), /id=no data|<p data-artifact-element="\d+" id=no/);
    assert.strictEqual(move(markup, 'id=b', 'before', 'id=a'), `<p id=b>B</p><div id=a title="<p id=no>">A</div>${noise}`);
  });

  it('moves an inline SVG whole, and gives no id inside it', () => {
    const svg = '<svg id=s><g><path d="M0 0"/></g></svg>';
    const markup = `<p id=a>A</p>${svg}`;
    assert.match(withElementIds(markup), /<g><path d="M0 0"\/><\/g>/);
    assert.strictEqual(move(markup, 'id=s', 'before', 'id=a'), `${svg}<p id=a>A</p>`);
  });

  describe('refuses', () => {
    for (const [label, ...args] of [
      ['an element next to itself', '<p id=a>A</p>', 'id=a', 'after', 'id=a'],
      ['an element inside itself', '<div id=a><p id=b>B</p></div>', 'id=a', 'before', 'id=b'],
      ['a place the element already has', '<p id=a>A</p>\n<p id=b>B</p>', 'id=a', 'before', 'id=b', /already/],
      ['a row outside a table', '<table><tr id=a><td>A</td></tr></table><p id=b>B</p>', 'id=a', 'after', 'id=b'],
      ['a block between rows', '<table><tr id=a><td>A</td></tr></table><p id=b>B</p>', 'id=b', 'after', 'id=a'],
      ['a list item outside a list', '<ul><li id=a>A</ul><p id=b>B</p>', 'id=a', 'after', 'id=b', /<li>/],
      ['a block between list items', '<ul><li id=a>A</ul><p id=b>B</p>', 'id=b', 'after', 'id=a', /<li>/],
      ['a block inside a paragraph', '<p>x <span id=a>A</span></p><div id=b>B</div>', 'id=b', 'after', 'id=a'],
      ['a link inside a link', '<a><span id=a>A</span></a><a id=b>B</a>', 'id=b', 'after', 'id=a'],
      ['an element without end tag that would swallow what follows', '<div><p id=a>A</div><div><span id=b>B</span> text</div>', 'id=a', 'before', 'id=b']
    ]) {
      it(label, () => refuses(...args));
    }

    it('an id the page does not have', () => {
      assert.throws(() => moveElement('<p>A</p>', { element: 1, after: 9 }), ElementMoveError);
    });
  });

  // In these the browser rearranges the page: where an element is in the source does not say where it shows.
  for (const [label, markup] of [
    ['formatting closed in the wrong order', '<p>A</p><b><i>x</b></i>'],
    ['formatting left open', '<p><b>A</p><p>B</p>'],
    ['content directly in a table', '<p>A</p><table><div>x</div><tr><td>1</table>'],
    ['a </p> that closes nothing', '<p>A<div>x</div></p>'],
    ['a form left open', '<div><form>x</div><form>y</form>'],
    ['a comment left open', '<p>A</p><!-- <p>B</p>'],
    ['an SVG left open', '<p>A</p><svg><g></svg>']
  ]) {
    it(`gives no id, and moves nothing, in a page with ${label}`, () => {
      assert.strictEqual(withElementIds(markup), markup);
      assert.throws(() => moveElement(markup, { element: 1, after: 2 }), ElementMoveError);
    });
  }

  it('tolerates an end tag that closes nothing, as the browser does', () => {
    assert.strictEqual(move('<p id=a>A</p></div><p id=b>B</p>', 'id=b', 'before', 'id=a'), '<p id=b>B</p><p id=a>A</p></div>');
  });

  it('gives no id to the page itself, nor to what cannot be moved alone', () => {
    const markup = page('<table><tr><td>1</td></tr></table><details><summary>S</summary></details><script>1</script>');
    assert.deepStrictEqual(withElementIds(markup).match(/<\w+ data-artifact-element/g),
      ['<table data-artifact-element', '<tr data-artifact-element', '<details data-artifact-element']);
  });

  it('handles very deep or broken markup without crashing', () => {
    assert.strictEqual(withElementIds('<div>'.repeat(20000)), '<div>'.repeat(20000));
    assert.strictEqual(withElementIds('<p a="'), '<p a="');
  });

  for (const [label, input] of [
    ['no move', undefined],
    ['no element', { before: 1 }],
    ['an id that is not a number', { element: '1', before: 2 }],
    ['no destination', { element: 1 }],
    ['two destinations', { element: 1, before: 2, after: 3 }]
  ]) {
    it(`rejects ${label} as invalid input, not as an impossible move`, () => {
      assert.throws(() => moveElement('<p>A</p>', input), (err) => !(err instanceof ElementMoveError));
    });
  }
});
