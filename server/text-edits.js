/**
 * Edits of the visible text of HTML or SVG markup: what a reader sees, never a tag, an attribute,
 * a comment, a script or a style. A front end can let people change the words of a page without
 * showing them its source, and an edit cannot break the markup or add any: its new text is escaped.
 *
 * The text is matched as the browser exposes it in DOM text nodes: entities decoded, CRLF read as
 * LF, whitespace kept. Everything outside the replaced span stays byte for byte as written.
 */

export class TextEditError extends Error {
  /** @param {{ edit: number, matches: number }} details  index of the failed edit, matches found */
  constructor(message, { edit, matches }) {
    super(message);
    this.name = 'TextEditError';
    this.edit = edit;
    this.matches = matches;
  }
}

// Elements whose content is code, not text. Their content is skipped up to their end tag.
const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);

// Agents mostly write UTF-8 directly: the entities they still use, not the whole HTML5 table.
// A named entity missing here stays as written, so text spanning it cannot be matched.
const NAMED_ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', trade: '™', hellip: '…', mdash: '—', ndash: '–', bull: '•', middot: '·',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»',
  times: '×', divide: '÷', minus: '−', plusmn: '±', deg: '°', euro: '€', pound: '£', yen: '¥',
  larr: '←', rarr: '→', uarr: '↑', darr: '↓', harr: '↔', check: '✓', hearts: '♥', star: '☆'
};

const WHITESPACE = /\s/;

/**
 * Applies `edits` in order, each on the result of the previous one, and returns the new markup.
 * An edit replaces `oldText` with `newText`; `oldText` must match exactly once in one run of
 * visible text, unless `occurrence` (1 for the first match, in document order) picks one.
 * Throws TextEditError when an edit matches nothing or too much, Error on invalid input.
 *
 * @param {string} markup
 * @param {{ oldText: string, newText: string, occurrence?: number }[]} edits
 */
export function applyTextEdits(markup, edits) {
  validateEdits(edits);
  return edits.reduce((current, edit, index) => applyTextEdit(current, edit, index), markup);
}

function validateEdits(edits) {
  if (!Array.isArray(edits) || edits.length === 0) throw new Error('edits must be a non-empty array');
  edits.forEach((edit, index) => {
    if (typeof edit?.oldText !== 'string' || edit.oldText === '') throw new Error(`Edit ${index}: oldText must be a non-empty string`);
    if (typeof edit.newText !== 'string') throw new Error(`Edit ${index}: newText must be a string`);
    if (edit.occurrence !== undefined && !(Number.isInteger(edit.occurrence) && edit.occurrence >= 1)) {
      throw new Error(`Edit ${index}: occurrence must be an integer from 1`);
    }
  });
}

function applyTextEdit(markup, { oldText, newText, occurrence }, index) {
  const matches = findMatches(markup, oldText);
  if (matches.length === 0) {
    throw new TextEditError(`Edit ${index}: oldText is not in the visible text`, { edit: index, matches: 0 });
  }
  if (occurrence === undefined && matches.length > 1) {
    throw new TextEditError(`Edit ${index}: oldText appears ${matches.length} times in the visible text, pass occurrence to pick one`,
      { edit: index, matches: matches.length });
  }
  if (occurrence > matches.length) {
    throw new TextEditError(`Edit ${index}: occurrence ${occurrence} asked, oldText appears ${matches.length} times`,
      { edit: index, matches: matches.length });
  }
  const { start, end } = matches[(occurrence ?? 1) - 1];
  return markup.slice(0, start) + escapeText(newText) + markup.slice(end);
}

// Matches never span two runs: a tag always sits between them.
function findMatches(markup, oldText) {
  const matches = [];
  for (const run of visibleTextRuns(markup)) {
    for (let at = run.text.indexOf(oldText); at !== -1; at = run.text.indexOf(oldText, at + oldText.length)) {
      matches.push({ start: run.offsets[at], end: run.offsets[at + oldText.length] });
    }
  }
  return matches;
}

function escapeText(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * The runs of visible text between two pieces of markup. `offsets[i]` is where the i-th character
 * of `text` starts in the markup, and `offsets[text.length]` where the run ends, so that a match in
 * the decoded text maps back to the exact span of markup it was read from.
 */
export function visibleTextRuns(markup) {
  const runs = [];
  let run = null;
  const append = (text, offset) => {
    run ??= { text: '', offsets: [] };
    run.text += text;
    for (let i = 0; i < text.length; i++) run.offsets.push(offset);
  };
  const endRun = (offset) => {
    if (!run) return;
    run.offsets.push(offset);
    runs.push(run);
    run = null;
  };

  let i = 0;
  while (i < markup.length) {
    const markupEnd = markup[i] === '<' ? skipMarkup(markup, i) : -1;
    if (markupEnd !== -1) {
      endRun(i);
      i = markupEnd;
      continue;
    }
    const entity = markup[i] === '&' ? decodeEntity(markup, i) : null;
    if (entity) {
      append(entity.text, i);
      i = entity.end;
    } else if (markup[i] === '\r') {
      append('\n', i);
      i += markup[i + 1] === '\n' ? 2 : 1;
    } else {
      append(markup[i], i);
      i++;
    }
  }
  endRun(markup.length);
  return runs;
}

/** Where the markup starting at `start` (a "<") ends, or -1 when this "<" is plain text. */
function skipMarkup(markup, start) {
  const skipTo = (terminator, from) => {
    const at = markup.indexOf(terminator, from);
    return at === -1 ? markup.length : at + terminator.length;
  };
  if (markup.startsWith('<!--', start)) return skipTo('-->', start + 4);
  if (markup.startsWith('<![CDATA[', start)) return skipTo(']]>', start + 9);
  if (markup[start + 1] === '!' || markup[start + 1] === '?') return skipTo('>', start + 2);
  if (markup[start + 1] === '/' && /[a-zA-Z]/.test(markup[start + 2] ?? '')) return skipTo('>', start + 2);

  const name = /^[a-zA-Z][^\s/>]*/.exec(markup.slice(start + 1, start + 64))?.[0].toLowerCase();
  if (!name) return -1;
  const tagEnd = findTagEnd(markup, start + 1);
  const selfClosing = markup[tagEnd - 2] === '/';
  if (!RAW_TEXT_ELEMENTS.has(name) || selfClosing) return tagEnd;

  const endTag = new RegExp(`</${name}[\\s/>]`, 'gi');
  endTag.lastIndex = tagEnd;
  const found = endTag.exec(markup);
  return found ? skipTo('>', found.index) : markup.length;
}

// A quote only opens an attribute value right after "=": a lone apostrophe elsewhere does not.
function findTagEnd(markup, from) {
  let quote = null;
  let previous = '';
  for (let i = from; i < markup.length; i++) {
    const c = markup[i];
    if (quote) {
      if (c === quote) { quote = null; previous = c; }
      continue;
    }
    if (c === '>') return i + 1;
    if ((c === '"' || c === "'") && previous === '=') quote = c;
    else if (!WHITESPACE.test(c)) previous = c;
  }
  return markup.length;
}

function decodeEntity(markup, start) {
  const match = /^&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/.exec(markup.slice(start, start + 40));
  if (!match) return null;
  const [entity, decimal, hex, name] = match;
  let text;
  if (name) {
    text = NAMED_ENTITIES[name];
  } else {
    const codePoint = decimal ? Number(decimal) : parseInt(hex, 16);
    text = codePoint > 0 && codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : undefined;
  }
  return text === undefined ? null : { text, end: start + entity.length };
}
