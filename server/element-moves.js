/**
 * Moves of one element of an HTML page before or after another one: the source of the element
 * changes place, with the blank space that separates it from its neighbour, and every other
 * character stays as written.
 *
 * Elements are named by ids computed from the source, never saved: withElementIds writes them in
 * the copy of the page given to a front end, and they hold for that version only (an edit of the
 * text keeps them, a move does not).
 */

import { parseElementTree, UncertainMarkupError } from './element-tree.js';

const ID_ATTRIBUTE = 'data-artifact-element';

export class ElementMoveError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ElementMoveError';
  }
}

// Not shown on the page, or meaningless away from the element they belong to.
const NOT_MOVABLE = new Set(['area', 'base', 'br', 'caption', 'col', 'colgroup', 'legend', 'link', 'meta', 'noscript', 'option',
  'param', 'script', 'source', 'style', 'summary', 'td', 'template', 'th', 'title', 'track', 'wbr']);

// The places a browser accepts but that make no sense. The parser refuses the ones it would correct.
const LISTS = ['ul', 'ol', 'menu'];
const PARENTS_OF = { li: LISTS, dt: ['dl', 'div'], dd: ['dl', 'div'] };
const CHILDREN_OF = { ul: ['li'], ol: ['li'], menu: ['li'], dl: ['dt', 'dd', 'div'] };

/** The elements that can be moved, in document order: the id of each one is its rank, from 1. */
function movableElements({ elements }) {
  return elements.filter((node) => !NOT_MOVABLE.has(node.name) && node.parent.name !== 'picture');
}

/**
 * The page with its id on each element that can be moved. Elements the page's scripts create have
 * none. A page whose source does not tell what the browser shows comes back as it is.
 */
export function withElementIds(markup) {
  let tree;
  try {
    tree = parseElementTree(markup);
  } catch (err) {
    if (err instanceof UncertainMarkupError) return markup;
    throw err;
  }
  let annotated = '';
  let copied = 0;
  movableElements(tree).forEach((node, index) => {
    // First in the tag: the browser keeps the first of two attributes with the same name.
    const nameEnd = node.start + 1 + node.name.length;
    annotated += `${markup.slice(copied, nameEnd)} ${ID_ATTRIBUTE}="${index + 1}"`;
    copied = nameEnd;
  });
  return annotated + markup.slice(copied);
}

/**
 * The markup with `element` moved before or after another one, all given by id.
 * Throws ElementMoveError when the move makes no sense or could break the page, Error on invalid input.
 *
 * @param {string} markup
 * @param {{ element: number, before?: number, after?: number }} move
 */
export function moveElement(markup, move) {
  validateMove(move);
  const side = move.before === undefined ? 'after' : 'before';
  const tree = parseOrRefuse(markup, 'This page’s HTML is not regular enough to move its elements safely');
  const movable = movableElements(tree);
  const element = movable[move.element - 1];
  const target = movable[move[side] - 1];
  if (!element || !target) throw new ElementMoveError('This element is not in the page’s source');
  for (let node = target; node; node = node.parent) {
    if (node === element) throw new ElementMoveError(`<${element.name}> cannot go inside or next to itself`);
  }
  checkPlace(element, target.parent);

  const moved = moveSource(markup, element, target, side);
  const before = outline(markup, tree.root);
  moveNode(element, target, side);
  const expected = outline(markup, tree.root);
  if (expected === before) throw new ElementMoveError(`<${element.name}> is already there`);

  // The proof that nothing else changed: the browser reads the new source as the old page with
  // this one element elsewhere.
  const misplaced = `The browser would not keep <${element.name}> there, in <${target.parent.name}>`;
  if (outline(moved, parseOrRefuse(moved, misplaced).root) !== expected) throw new ElementMoveError(misplaced);
  return moved;
}

function validateMove(move) {
  if (!Number.isInteger(move?.element)) throw new Error('move.element must be the id of an element');
  if ((move.before === undefined) === (move.after === undefined)) throw new Error('move needs either before or after');
  if (!Number.isInteger(move.before ?? move.after)) throw new Error('move.before or move.after must be the id of an element');
}

function parseOrRefuse(markup, refusal) {
  try {
    return parseElementTree(markup);
  } catch (err) {
    if (err instanceof UncertainMarkupError) throw new ElementMoveError(`${refusal}: ${err.message}`);
    throw err;
  }
}

function checkPlace(element, parent) {
  if (parent === element.parent) return;
  const parents = PARENTS_OF[element.name];
  if (parents && !parents.includes(parent.name)) throw new ElementMoveError(`<${element.name}> cannot go in <${parent.name}>`);
  const children = CHILDREN_OF[parent.name];
  if (children && !children.includes(element.name)) {
    throw new ElementMoveError(`<${parent.name}> only takes ${children.map((name) => `<${name}>`).join(', ')}, not <${element.name}>`);
  }
}

// The space goes with the element: left behind, it would pile up as blank lines, and inline
// elements would touch each other at their new place.
function moveSource(markup, element, target, side) {
  const leading = /[\t\n\f\r ]*$/.exec(lastCharacters(markup, element.start))[0];
  const trailing = leading ? '' : /^[\t\n\f\r ]*/.exec(markup.slice(element.end))[0];
  const space = leading || trailing;
  const cutStart = element.start - leading.length;
  const cutEnd = element.end + trailing.length;
  const source = markup.slice(element.start, element.end);

  const asked = side === 'before' ? target.start : target.end;
  const at = asked > cutStart && asked < cutEnd ? cutStart : asked;
  const inserted = side === 'before' ? source + space : space + source;
  return at <= cutStart
    ? markup.slice(0, at) + inserted + markup.slice(at, cutStart) + markup.slice(cutEnd)
    : markup.slice(0, cutStart) + markup.slice(cutEnd, at) + inserted + markup.slice(at);
}

// Bounded: a regular expression anchored at the end is slow on a long text.
function lastCharacters(markup, end) {
  return markup.slice(Math.max(0, end - 1000), end);
}

function moveNode(element, target, side) {
  element.parent.children.splice(element.parent.children.indexOf(element), 1);
  // The browser adds no <tbody> around nothing.
  for (let node = element.parent; node.implied && node.name !== 'body' && node.children.length === 0; node = node.parent) {
    node.parent.children.splice(node.parent.children.indexOf(node), 1);
  }
  const siblings = target.parent.children;
  siblings.splice(siblings.indexOf(target) + (side === 'after' ? 1 : 0), 0, element);
  element.parent = target.parent;
}

/** The tree as text, blank space left out: two pages with the same one show the same structure. */
function outline(markup, root) {
  const lines = [];
  const visit = (node) => {
    if (node.text !== undefined) {
      const text = node.text.replace(/[\t\n\f\r ]+/g, '');
      if (lines.at(-1)?.startsWith('"')) lines.push(lines.pop() + text);
      else lines.push(`"${text}`);
      return;
    }
    lines.push(node.implied ? `+${node.name}` : markup.slice(node.start, node.tagEnd));
    node.children.forEach(visit);
    lines.push('/');
  };
  visit(root);
  return lines.join('\0');
}
