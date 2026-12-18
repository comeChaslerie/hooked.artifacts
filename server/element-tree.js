/**
 * The tree of elements a browser builds from an HTML page, each with its exact span of source.
 *
 * It follows the HTML standard's tree construction where the source and the page still line up:
 * optional end tags, the <tbody> the browser adds, stray end tags. Where the browser rearranges the
 * page (misnested formatting, content directly in a table, …) or the rules get rare, it throws
 * UncertainMarkupError rather than guess.
 */

export class UncertainMarkupError extends Error {
  constructor(reason, offset) {
    super(`${reason} (character ${offset})`);
    this.name = 'UncertainMarkupError';
  }
}

const names = (list) => new Set(list.split(' '));

const VOID = names('area base basefont bgsound br col embed hr img input keygen link meta param source track wbr');
// <noscript> holds text, not elements, in a browser that runs scripts.
const RAW_TEXT = names('script style title textarea xmp iframe noembed noframes noscript');
const HEAD_CONTENT = names('base basefont bgsound link meta noframes script style template title');
// Left open, they spread to the elements that follow.
const FORMATTING = names('a b big code em font i nobr s small strike strong tt u');
const IMPLIED_END = names('dd dt li optgroup option p rb rp rt rtc');
const HEADINGS = names('h1 h2 h3 h4 h5 h6');
const CLOSES_P = names('address article aside blockquote center dd details dialog dir div dl dt fieldset figcaption figure '
  + 'footer form h1 h2 h3 h4 h5 h6 header hgroup hr li listing main menu nav ol p pre search section summary table ul xmp');
const SPECIAL = names('address applet area article aside base basefont bgsound blockquote body br button caption center col '
  + 'colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head '
  + 'header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object '
  + 'ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th '
  + 'thead title tr track ul wbr xmp');
// End tags looked up in scope; any other one stops at the first SPECIAL element.
const SCOPED_END = names('address applet article aside blockquote button center dd details dialog dir div dl dt fieldset figcaption '
  + 'figure footer header hgroup li listing main marquee menu nav object ol p pre search section summary ul');
const SCOPE_LIMITS = names('applet caption html marquee object table td th');
// Formatting left open in one of these stays there, unless the element itself is never closed.
const HOLDS_FORMATTING = names('applet caption marquee object td th');
const TABLE_PARTS = names('caption col colgroup tbody td tfoot th thead tr');
const TABLE_SECTIONS = names('tbody tfoot thead');
const CELLS = names('td th');
const UNSUPPORTED = names('body frame frameset head html image optgroup plaintext');
// A start tag of these ends the <svg> or <math> it is written in.
const BREAKS_OUT_OF_FOREIGN = names('b big blockquote body br center code dd div dl dt em embed font h1 h2 h3 h4 h5 h6 head hr i '
  + 'img li listing menu meta nobr ol p pre ruby s small span strike strong sub sup table tt u ul var');
const HTML_IN_FOREIGN = names('annotation-xml desc foreignobject mi mn mo ms mtext title');

// Browsers flatten pages nested deeper than 512.
const MAX_DEPTH = 500;

/**
 * @typedef {object} ElementNode
 * @property {string} name  lowercased
 * @property {boolean} implied  added by the browser, not written in the source
 * @property {number} start
 * @property {number} tagEnd  where the start tag ends; `end` for an element kept whole (script, svg, …)
 * @property {number} end  after the end tag, or where the element stops without one
 * @property {ElementNode | null} parent
 * @property {(ElementNode | { text: string })[]} children  elements, and the texts that are not blank
 */

/**
 * @param {string} markup
 * @returns {{ root: ElementNode, elements: ElementNode[] }}  `elements`: the ones written in the
 *   body, in document order
 */
export function parseElementTree(markup) {
  return new TreeBuilder(markup).build();
}

class TreeBuilder {
  constructor(markup) {
    this.markup = markup;
    this.at = 0;
    this.elements = [];
    this.root = this.createNode('html', 0, { implied: true });
    this.head = null;
    this.headEnded = false;
    this.body = null;
    this.stack = [this.root];
    this.standardsMode = false;
    this.leftOpenAtBodyEnd = false;
    this.unfinishedForm = false; // until </form>, even once the form itself is closed: the browser ignores the next one
  }

  build() {
    while (this.at < this.markup.length) this.readNext();
    if (this.insideTable()) this.doubt('A table is never closed');
    while (this.stack.length > 0) this.pop(this.at);
    return { root: this.root, elements: this.elements };
  }

  doubt(reason) {
    throw new UncertainMarkupError(reason, this.at);
  }

  get current() { return this.stack.at(-1); }

  // Reading the source

  readNext() {
    const { markup, at } = this;
    if (markup[at] === '<') {
      const next = markup[at + 1] ?? '';
      if (/[a-zA-Z]/.test(next)) return this.handleStartTag(this.readTag(at));
      if (next === '/' && /[a-zA-Z]/.test(markup[at + 2] ?? '')) return this.handleEndTag(this.readTag(at));
      if (next === '!' || next === '?' || next === '/') return this.skipDeclaration();
    }
    const nextTag = markup.indexOf('<', at + 1);
    const end = nextTag === -1 ? markup.length : nextTag;
    this.handleText(markup.slice(at, end));
    this.at = end;
  }

  skipDeclaration() {
    if (this.markup.startsWith('<!--', this.at)) {
      this.at = this.endOfComment(this.at);
      return;
    }
    const end = this.markup.indexOf('>', this.at);
    if (end === -1) this.doubt('A declaration is never closed');
    const isFirst = !this.head && !this.body && this.root.implied;
    if (isFirst && /^<!doctype[\t\n\f\r ]+html[\t\n\f\r ]*$/i.test(this.markup.slice(this.at, end))) this.standardsMode = true;
    this.at = end + 1;
  }

  endOfComment(start) {
    const opening = /<!---?>/y;
    opening.lastIndex = start;
    if (opening.test(this.markup)) return opening.lastIndex;
    const closing = /--!?>/g;
    closing.lastIndex = start + 4;
    if (!closing.test(this.markup)) this.doubt('A comment is never closed');
    return closing.lastIndex;
  }

  readTag(start) {
    const { markup } = this;
    const opening = /<\/?([^\t\n\f\r />]+)/y;
    opening.lastIndex = start;
    const name = opening.exec(markup)[1].toLowerCase();
    let at = opening.lastIndex;
    for (;;) {
      while (/[\t\n\f\r /]/.test(markup[at] ?? '')) at++;
      if (at >= markup.length) this.doubt('A tag is never closed');
      if (markup[at] === '>') return { name, start, end: at + 1, selfClosing: markup[at - 1] === '/' };
      at = this.endOfAttribute(at);
    }
  }

  endOfAttribute(start) {
    const { markup } = this;
    const nameAndEquals = /[^\t\n\f\r />][^\t\n\f\r />=]*(?:[\t\n\f\r ]*(=)[\t\n\f\r ]*)?/y;
    nameAndEquals.lastIndex = start;
    const hasValue = nameAndEquals.exec(markup)[1] !== undefined;
    const at = nameAndEquals.lastIndex;
    if (!hasValue) return at;
    if (markup[at] === '"' || markup[at] === "'") {
      const close = markup.indexOf(markup[at], at + 1);
      if (close === -1) this.doubt('An attribute is never closed');
      return close + 1;
    }
    const unquoted = /[^\t\n\f\r >]*/y;
    unquoted.lastIndex = at;
    unquoted.test(markup);
    return unquoted.lastIndex;
  }

  // Where each kind of element kept whole ends, its start tag given.

  endOfRawText({ name, end }) {
    const endTag = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
    endTag.lastIndex = end;
    const found = endTag.exec(this.markup);
    if (!found) this.doubt(`<${name}> is never closed`);
    // There, the first end tag may not be the one that counts.
    if (name === 'script' && /<!--[^]*<script/i.test(this.markup.slice(end, found.index))) this.doubt('A script holds another one in a comment');
    return this.readTag(found.index).end;
  }

  * tagsFrom(start) {
    let at = start;
    while ((at = this.markup.indexOf('<', at)) !== -1) {
      if (this.markup.startsWith('<!--', at)) {
        at = this.endOfComment(at);
      } else if (/^<\/?[a-zA-Z]/.test(this.markup.slice(at, at + 3))) {
        const tag = { ...this.readTag(at), closing: this.markup[at + 1] === '/' };
        yield tag;
        at = tag.end;
      } else {
        at++;
      }
    }
  }

  endOfTemplate({ end }) {
    let depth = 1;
    let skippedTo = 0;
    const open = [];
    for (const tag of this.tagsFrom(end)) {
      if (tag.start < skippedTo) continue;
      if (!tag.closing && RAW_TEXT.has(tag.name)) skippedTo = this.endOfRawText(tag);
      if (!tag.closing && (tag.name === 'svg' || tag.name === 'math')) skippedTo = this.endOfForeign(tag);
      if (tag.name === 'template') depth += tag.closing ? -1 : 1;
      if (HOLDS_FORMATTING.has(tag.name)) {
        if (!tag.closing) open.push(tag.name);
        else if (open.pop() !== tag.name) this.doubt(`</${tag.name}> closes nothing in <template>`);
      }
      if (depth === 0) {
        if (open.length > 0) this.doubt('<template> holds an element that is never closed');
        return tag.end;
      }
    }
    return this.doubt('<template> is never closed');
  }

  endOfSelect({ end }) {
    for (const tag of this.tagsFrom(end)) {
      if (tag.name === 'select' && tag.closing) return tag.end;
      if (tag.name !== 'option' && tag.name !== 'optgroup') this.doubt(`<select> holds <${tag.name}>`);
    }
    return this.doubt('<select> is never closed');
  }

  endOfForeign({ name, end, selfClosing }) {
    if (selfClosing) return end;
    const open = [name];
    for (const tag of this.tagsFrom(end)) {
      const inHtml = open.some((n) => HTML_IN_FOREIGN.has(n));
      if (tag.closing) {
        if (open.pop() !== tag.name) this.doubt(`</${tag.name}> closes nothing in <${name}>`);
        if (open.length === 0) return tag.end;
      } else if (tag.name === 'script' || (inHtml ? tag.name === 'svg' || tag.name === 'math' : BREAKS_OUT_OF_FOREIGN.has(tag.name))) {
        this.doubt(`<${name}> holds <${tag.name}>`);
      } else if (inHtml ? !VOID.has(tag.name) : !tag.selfClosing) {
        open.push(tag.name);
      }
    }
    return this.doubt(`<${name}> is never closed`);
  }

  // Building the tree

  createNode(name, start, { tagEnd = start, implied = false } = {}) {
    return { name, implied, start, tagEnd, end: tagEnd, parent: null, children: [] };
  }

  append(node) {
    node.parent = this.current;
    this.current.children.push(node);
    if (!node.implied && this.body && node !== this.body) this.elements.push(node);
  }

  push(node) {
    this.append(node);
    this.stack.push(node);
    if (this.stack.length > MAX_DEPTH) this.doubt('The page is nested too deep');
  }

  pushTag({ name, start, end }) { this.push(this.createNode(name, start, { tagEnd: end })); }

  pushImplied(name) { this.push(this.createNode(name, this.at, { implied: true })); }

  appendWhole({ name, start }, end) {
    this.append(this.createNode(name, start, { tagEnd: end }));
    this.at = end;
  }

  pop(end) {
    const node = this.stack.pop();
    node.end = Math.max(end, node.tagEnd);
    return node;
  }

  /** Closes the open elements down to `target`, itself included. `end`: where it ends. */
  closeTo(target, end, { formattingStops = false } = {}) {
    while (this.current !== target) {
      if (!formattingStops && FORMATTING.has(this.current.name)) this.doubt(`<${this.current.name}> is not closed where it was opened`);
      this.pop(this.at);
    }
    this.pop(end);
  }

  closeImplied(except) {
    while (IMPLIED_END.has(this.current.name) && this.current.name !== except) this.pop(this.at);
  }

  /** The innermost open element that `matches`, unless one of `limits` is met first. */
  findOpen(matches, limits = SCOPE_LIMITS, extraLimits = []) {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const node = this.stack[i];
      if (matches(node.name)) return node;
      if (limits.has(node.name) || extraLimits.includes(node.name)) return null;
    }
    return null;
  }

  isOpen(name) { return this.stack.some((node) => node.name === name); }

  /** The cell, caption or table the parser is in: which of the table's rules apply. */
  tableContext() {
    return this.findOpen((name) => CELLS.has(name) || name === 'caption' || name === 'table', new Set());
  }

  insideTable() { return this.tableContext() !== null; }

  handleText(text) {
    if (/^[\t\n\f\r ]*$/.test(text)) return;
    this.ensureBody();
    if (this.tableContext()?.name === 'table') this.doubt('A table holds text outside its cells');
    this.current.children.push({ text });
  }

  ensureBody() {
    if (this.leftOpenAtBodyEnd) this.doubt('The page goes on after </body>');
    if (this.body) return;
    const body = this.createNode('body', this.at, { implied: true });
    this.push(body);
    this.body = body;
  }

  handleStartTag(tag) {
    const { name } = tag;
    if (!this.body) {
      if (this.handleBeforeBody(tag)) return;
    }
    this.ensureBody();
    if (UNSUPPORTED.has(name)) this.doubt(`<${name}> is out of place`);
    if (this.insideTable() && this.handleTableStartTag(tag)) return;
    if (TABLE_PARTS.has(name)) this.doubt(`<${name}> is outside a table`);
    this.handleBodyStartTag(tag);
  }

  /** @returns {boolean} false when the tag starts the body */
  handleBeforeBody(tag) {
    const { name, start, end } = tag;
    if (name === 'html') {
      if (!this.root.implied || this.head) this.doubt('<html> is out of place');
      Object.assign(this.root, { implied: false, start, tagEnd: end });
    } else if (name === 'head') {
      if (this.head) this.doubt('<head> is out of place');
      this.head = this.createNode('head', start, { tagEnd: end });
      this.append(this.head);
    } else if (name === 'body') {
      const body = this.createNode('body', start, { tagEnd: end });
      this.push(body);
      this.body = body;
    } else if (HEAD_CONTENT.has(name) || (name === 'noscript' && !this.headEnded)) {
      if (!this.head) {
        this.head = this.createNode('head', start, { implied: true });
        this.append(this.head);
      }
      this.stack.push(this.head);
      this.appendWhole(tag, this.endOfWhole(tag) ?? end);
      this.stack.pop();
      return true;
    } else {
      return false;
    }
    this.at = end;
    return true;
  }

  /** The end of an element whose content is not read, or undefined for the other elements. */
  endOfWhole(tag) {
    if (tag.name === 'template') return this.endOfTemplate(tag);
    if (tag.name === 'select') return this.endOfSelect(tag);
    if (tag.name === 'svg' || tag.name === 'math') return this.endOfForeign(tag);
    return RAW_TEXT.has(tag.name) ? this.endOfRawText(tag) : undefined;
  }

  /** @returns {boolean} false when the rules of the body apply: in a cell or a caption */
  handleTableStartTag(tag) {
    const { name, end } = tag;
    const context = this.tableContext();
    if (context.name !== 'table') {
      if (!TABLE_PARTS.has(name)) return false;
      this.closeTo(context, this.at, { formattingStops: true });
    }
    if (name === 'script' || name === 'style' || name === 'template') {
      if (this.current.name === 'colgroup' && name !== 'template') this.pop(this.at);
      this.appendWhole(tag, this.endOfWhole(tag));
      return true;
    }
    if (!TABLE_PARTS.has(name)) this.doubt(`A table holds <${name}> outside its cells`);
    if (name === 'col') {
      if (this.current.name !== 'colgroup') {
        this.closeTableParts(names('table'));
        this.pushImplied('colgroup');
      }
      this.appendWhole(tag, end);
      return true;
    }
    if (CELLS.has(name)) {
      if (this.current.name !== 'tr') this.openSection();
      if (this.current.name !== 'tr') this.pushImplied('tr');
    } else if (name === 'tr') {
      this.openSection();
    } else {
      this.closeTableParts(names('table'));
    }
    this.pushTag(tag);
    this.at = end;
    return true;
  }

  closeTableParts(until) {
    while (!until.has(this.current.name)) this.pop(this.at);
  }

  openSection() {
    this.closeTableParts(names('table tbody tfoot thead'));
    if (this.current.name === 'colgroup') this.pop(this.at);
    if (this.current.name === 'table') this.pushImplied('tbody');
  }

  handleBodyStartTag(tag) {
    const { name, end } = tag;
    if (HEADINGS.has(name)) {
      this.closeParagraph();
      if (HEADINGS.has(this.current.name)) this.pop(this.at);
    } else if (name === 'li') {
      this.closeItem(names('li'));
    } else if (name === 'dd' || name === 'dt') {
      this.closeItem(names('dd dt'));
    } else if (name === 'option' && this.current.name === 'option') {
      this.pop(this.at);
    } else if ((name === 'a' || name === 'button' || name === 'nobr') && this.isOpen(name)) {
      this.doubt(`<${name}> is inside another one`);
    } else if (name === 'form') {
      if (this.unfinishedForm) this.doubt('<form> comes before the end of another one');
      this.unfinishedForm = true;
    } else if (/^(rb|rp|rt|rtc)$/.test(name) && IMPLIED_END.has(this.current.name)) {
      this.doubt(`<${name}> follows an element left open`);
    }
    if (name === 'table' && !this.standardsMode && this.openParagraph()) this.doubt('A table is inside a paragraph, without <!DOCTYPE html>');
    if (CLOSES_P.has(name)) this.closeParagraph();

    const wholeEnd = VOID.has(name) ? end : this.endOfWhole(tag);
    if (wholeEnd !== undefined) return this.appendWhole(tag, wholeEnd);
    this.pushTag(tag);
    this.at = end;
  }

  openParagraph() { return this.findOpen((name) => name === 'p', SCOPE_LIMITS, ['button']); }

  closeParagraph() {
    const paragraph = this.openParagraph();
    if (paragraph) this.closeTo(paragraph, this.at);
  }

  closeItem(kinds) {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const node = this.stack[i];
      if (kinds.has(node.name)) return this.closeTo(node, this.at);
      if (SPECIAL.has(node.name) && node.name !== 'address' && node.name !== 'div' && node.name !== 'p') return;
    }
  }

  handleEndTag({ name, end }) {
    if (!this.body) {
      if (name === 'body' || name === 'html' || name === 'br' || name === 'p') this.doubt(`</${name}> comes before the body`);
      if (name === 'head') this.headEnded = true;
    } else if (name === 'body' || name === 'html') {
      this.endBody();
    } else if (!this.insideTable() || !this.handleTableEndTag(name, end)) {
      this.handleBodyEndTag(name, end);
    }
    this.at = end;
  }

  // The browser keeps filling the elements still open there if the page goes on.
  endBody() {
    if (this.insideTable()) this.doubt('A table is never closed');
    if (this.current === this.body) return;
    while (this.current !== this.body) {
      if (FORMATTING.has(this.current.name)) this.doubt(`<${this.current.name}> is never closed`);
      this.pop(this.at);
    }
    this.leftOpenAtBodyEnd = true;
  }

  /** @returns {boolean} false when the rules of the body apply */
  handleTableEndTag(name, end) {
    if (this.current.name === 'colgroup' && name !== 'colgroup' && name !== 'col' && name !== 'template') this.pop(this.at);
    if (name !== 'table' && !TABLE_PARTS.has(name)) return false;
    const open = this.findOpen((n) => n === name, names('table'));
    if (!open) return true;
    const context = this.tableContext();
    if (context.name === 'caption' && name !== 'caption' && name !== 'table') return true;
    if (context !== open && context.name !== 'table') this.closeTo(context, this.at, { formattingStops: true });
    this.closeTo(open, end, { formattingStops: true });
    return true;
  }

  handleBodyEndTag(name, end) {
    if (name === 'br') this.doubt('</br> adds a line break');
    if (FORMATTING.has(name)) {
      if (this.current.name === name) this.pop(end);
      else if (this.isOpen(name)) this.doubt(`</${name}> closes other elements too`);
      return;
    }
    if (name === 'form') {
      this.closeForm(end);
      return;
    }
    const open = this.openElementClosedBy(name);
    if (!open) {
      if (name === 'p') this.doubt('</p> closes no paragraph');
      return;
    }
    this.closeImplied(name);
    this.closeTo(open, end);
  }

  closeForm(end) {
    this.unfinishedForm = false;
    if (!this.isOpen('form')) return;
    if (this.findOpen((n) => n === 'form')) this.closeImplied();
    if (this.current.name !== 'form') this.doubt('</form> closes other elements too');
    this.pop(end);
  }

  openElementClosedBy(name) {
    if (HEADINGS.has(name)) return this.findOpen((n) => HEADINGS.has(n));
    if (name === 'p') return this.openParagraph();
    if (name === 'li') return this.findOpen((n) => n === name, SCOPE_LIMITS, ['ol', 'ul']);
    if (SCOPED_END.has(name)) return this.findOpen((n) => n === name);
    return this.findOpen((n) => n === name, SPECIAL);
  }
}
