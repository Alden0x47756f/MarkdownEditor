import { graphemes, inlineAt, inlineHit, inlineSpan, resetInlineMap } from './inline-hit.js';
import { eraseEmphasisContent, expandEmptyMarks, joinInlineEdit, markRanges } from './inline-edit.js';
import { encodeCellText } from './table.js';
import { normalize, rawIndex } from './model.js';
import { joinCodeSelection } from './code-fence.js';

// Preserve the original delimiters on surviving text even when the selection
// joins runs from different list items, table cells or paragraphs.
export function joinedSelection(left, right, text, raw) {
  let first = left.position, last = right.position, closing = '', opening = '';
  let shared;
  for (let node = left.node?.parentElement; node && node !== left.root; node = node.parentElement) {
    if (node.contains(right.node)) { shared = node; break; }
    const span = inlineSpan(left.root, left.raw, node);
    if (!span || span.inner === span.first) continue;
    if (first < left.base + span.inner || last < left.base + span.last) continue;
    if (first === left.base + span.inner) first = left.base + span.first;
    else closing += left.raw.slice(span.insideEnd, span.last);
  }
  for (let node = right.node?.parentElement; node && node !== right.root && !node.contains(left.node); node = node.parentElement) {
    const span = inlineSpan(right.root, right.raw, node);
    if (!span || last > right.base + span.insideEnd || first > right.base + span.first || span.inner === span.first) continue;
    if (last === right.base + span.insideEnd) last = right.base + span.last;
    else opening = right.raw.slice(span.first, span.inner) + opening;
  }
  // Only after both endpoints include their own markers can we tell if a
  // common wrapper has become empty, e.g. the link in [a**b**](file.md).
  for (let node = shared; !text && node && node !== left.root; node = node.parentElement) {
    const span = inlineSpan(left.root, left.raw, node);
    if (!span || span.inner === span.first) continue;
    if (first === left.base + span.inner && last === left.base + span.insideEnd) {
      first = left.base + span.first;
      last = left.base + span.last;
    }
  }
  // Close the surviving left run on its own line. Placing its delimiters
  // after a paragraph break exposes the markup instead.
  const lineBreak = text.search(/[\r\n]/);
  if (closing && lineBreak >= 0) {
    text = text.slice(0, lineBreak) + closing + text.slice(lineBreak);
    closing = '';
  }
  if (!text && !left.code && !right.code) {
    const merged = joinInlineEdit(raw ?? left.raw, first, last, closing, opening);
    if (merged) return merged;
  }
  const edit = { first, last, insert: text + closing + opening, caret: first + text.length };
  if (left.root !== right.root && (left.code || right.code))
    return joinCodeSelection(left, right, edit, raw);
  return edit;
}

// Markdown offsets are authoritative. A DOM range has no place for some offsets
// (for example, the middle of an empty pair of emphasis delimiters). Remember
// that exact caret until the user moves the browser selection.
export class RenderedEdit {
  constructor(root, raw, onEdit, wholeDocument = false) {
    this.root = root;
    this.raw = raw;
    this.onEdit = onEdit;
    // Detached command buffer: paragraph/format shortcuts share the same
    // normalized selection and setRangeText semantics as the source editor.
    // Typing, selection and IME all take place in the rendered document.
    this.field = document.createElement('textarea');
    this.field.value = raw;
    this.label = root.getAttribute('aria-label');
    root.contentEditable = 'true';
    root.spellcheck = false;
    root.setAttribute('role', 'textbox');
    root.setAttribute('aria-multiline', 'true');
    if (!wholeDocument) {
      root.setAttribute('aria-label', '编辑当前段落');
      for (const node of root.querySelectorAll('eq,eqn,img,.toc,.code-frame,.table-shell,.metadata,hr')) node.contentEditable = 'false';
    }
    if (!root.firstChild) root.append(document.createElement('p'));
    this.events = new AbortController();
    const options = { signal: this.events.signal };
    root.addEventListener('beforeinput', event => this.beforeInput(event), options);
    root.addEventListener('compositionstart', () => {
      this.capture();
      this.composition = { start: this.field.selectionStart, end: this.field.selectionEnd, text: '' };
      // Chromium mutates the editable DOM while choosing an IME candidate.
      // A small text paragraph can be restored locally, then committed by
      // exactly the same path as ordinary typing, without reloading the page.
      if (!wholeDocument && !this.mark && this.raw.length <= 16384 &&
          root.matches('section.block:not(.blank-lines)') &&
          !root.querySelector('img,eq,eqn,pre,table,li,details,textarea,[contenteditable="false"]')) {
        this.composition.original = root.cloneNode(true);
      }
    }, options);
    root.addEventListener('compositionupdate', e => { if (this.composition) this.composition.text = e.data; }, options);
    root.addEventListener('compositionend', e => {
      const pending = this.composition;
      this.composition = null;
      if (!pending) return;
      const text = e.data ?? pending.text;
      if (pending.original) {
        root.replaceChildren(...pending.original.childNodes);
        resetInlineMap(root);
        if (!text || text === this.field.value.slice(pending.start, pending.end)) {
          this.positions(rawIndex(this.raw, text ? pending.end : pending.start), rawIndex(this.raw, pending.end));
          return;
        }
      }
      onEdit(pending.start, pending.end, text || null, !pending.original);
    }, options);
  }

  dispose() {
    this.events.abort();
    this.root.removeAttribute('contenteditable');
    this.root.removeAttribute('role');
    if (this.label) this.root.setAttribute('aria-label', this.label);
    else this.root.removeAttribute('aria-label');
    this.root.removeAttribute('aria-multiline');
  }

  point(offset) {
    if (this.root.classList.contains('blank-lines')) {
      const host = this.root.firstElementChild;
      const text = host.firstChild;
      return text.nodeType === Node.TEXT_NODE ? [text, normalize(this.raw.slice(0, offset)).length] : [host, 0];
    }
    if (this.mark) {
      const start = Number(this.mark.dataset.sourceStart);
      const text = this.mark.firstChild;
      const position = normalize(this.raw.slice(start, offset)).length;
      if (offset >= start && text && position <= text.length) return [text, position];
    }
    const hit = inlineAt(this.root, this.raw, offset);
    if (hit) {
      const index = hit.boundaries.findIndex(value => value >= offset);
      return [hit.node, index < 0 ? hit.node.length : index];
    }
    const empty = this.root.querySelector('h1,h2,h3,h4,h5,h6,p,blockquote') || this.root;
    return [empty, offset <= 0 ? 0 : empty.childNodes.length];
  }

  offset(node, index, last = false) {
    if (!node || !this.root.contains(node)) return null;
    if (this.root.classList.contains('blank-lines'))
      return node.nodeType === Node.TEXT_NODE ? rawIndex(this.raw, index) : index ? this.raw.length : 0;
    const hit = inlineHit(this.root, this.raw, node, index);
    if (hit) return hit.position;
    // Browsers can anchor a caret on an element, especially next to an image
    // or after Select All. Resolve its nearest rendered text on the same side.
    if (node.nodeType === Node.ELEMENT_NODE) {
      const after = !node.childNodes[index] || (last && index > 0);
      let child = after ? node.childNodes[index - 1] : node.childNodes[index];
      const span = child && inlineSpan(this.root, this.raw, child);
      if (span?.atom) return after ? span.last : span.first;
      while (child?.nodeType === Node.ELEMENT_NODE && child.childNodes.length)
        child = after ? child.lastChild : child.firstChild;
      const near = child && inlineHit(this.root, this.raw, child, after ? child.length : 0);
      if (near) return near.position;
      if (child?.nodeName === 'IMG' || node.closest('[contenteditable="false"]')) return after ? this.raw.length : 0;
    }
    return this.raw.length;
  }

  remember(range) {
    this.caret = [range.startContainer, range.startOffset, range.endContainer, range.endOffset];
  }

  edge(forward) {
    const hit = inlineAt(this.root, this.raw, forward ? this.raw.length : 0);
    return hit ? (forward ? hit.end : hit.start) : forward ? this.raw.length : 0;
  }

  // Joining two visible text runs can cut through paired Markdown delimiters.
  // Keep the formatting of the surviving parts, using the actual spelling
  // (including link destinations and HTML tags) from the original document.
  replacement(first, last, text) {
    if (this.root.matches('td,th')) {
      // In a revealed inline mark the escape itself is visible. Never
      // split it off from its pipe and turn that pipe into a cell boundary.
      const between = i => this.raw[i] === '|' && this.raw[i - 1] === '\\';
      if (first === last && between(first)) { first--; last--; }
      else {
        if (between(first)) first--;
        if (between(last)) last++;
      }
      const literal = text.includes('\\') && markRanges(this.raw).some(
        s => s.tag === 'CODE' && s.inner <= first && last <= s.insideEnd);
      text = encodeCellText(text, literal);
    }
    if (this.drag && first === this.drag.left.position && last === this.drag.right.position)
      return joinedSelection(this.drag.left, this.drag.right, text, this.raw);
    const emptied = !text && eraseEmphasisContent(this.raw, first, last);
    if (emptied) return emptied;
    if (!text && first < last && this.mark) {
      const origin = Number(this.mark.dataset.sourceStart);
      const raw = this.raw.slice(origin);
      const size = rawIndex(raw, this.mark.textContent.length);
      if (first >= origin && last <= origin + size) {
        const inside = expandEmptyMarks(raw.slice(0, size), first - origin, last - origin);
        first = origin + inside.first;
        last = origin + inside.last;
      }
    }
    if (first === last || (first === 0 && last === this.raw.length))
      return { first, last, insert: text, caret: first + text.length };
    const edge = position => ({ root: this.root, raw: this.raw, base: 0, position,
      node: inlineAt(this.root, this.raw, position)?.node });
    return joinedSelection(edge(first), edge(last), text);
  }

  positions(start, end = start) {
    const selection = window.getSelection();
    this.root.focus({ preventScroll: true });
    if (start === 0 && end === this.raw.length && end !== start) {
      // The first/last Markdown constructs can have no editable glyph (an
      // image, a horizontal rule, or even an invisible reference definition).
      selection.setBaseAndExtent(this.root, 0, this.root, this.root.childNodes.length);
    } else selection.setBaseAndExtent(...this.point(start), ...this.point(end));
    this.remember(selection.getRangeAt(0));
    this.field.setSelectionRange(normalize(this.raw.slice(0, start)).length, normalize(this.raw.slice(0, end)).length);
  }

  capture() {
    const selection = window.getSelection();
    if (this.composition || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const [a, i, b, j] = this.caret ?? [];
    if (a === range.startContainer && i === range.startOffset && b === range.endContainer && j === range.endOffset) return;
    const start = this.offset(range.startContainer, range.startOffset);
    const end = this.offset(range.endContainer, range.endOffset, true);
    if (start == null || end == null) return;
    this.field.setSelectionRange(normalize(this.raw.slice(0, start)).length, normalize(this.raw.slice(0, end)).length);
    this.remember(range);
  }

  beforeInput(event) {
    if (event.isComposing || this.composition) return;
    event.preventDefault();
    this.capture();
    let { selectionStart: start, selectionEnd: end } = this.field;
    let text = event.data ?? event.dataTransfer?.getData('text/plain') ?? '';
    if (event.inputType.startsWith('delete')) {
      if (start === end) {
        // Blink supplies grapheme/word boundaries, including complex emoji.
        const range = event.getTargetRanges()[0];
        if (range && !range.collapsed) {
          const a = this.offset(range.startContainer, range.startOffset);
          const b = this.offset(range.endContainer, range.endOffset, true);
          if (a != null && b != null) {
            start = normalize(this.raw.slice(0, a)).length;
            end = normalize(this.raw.slice(0, b)).length;
          }
        }
        if (start === end) {
          const backwards = event.inputType.endsWith('Backward');
            const glyph = graphemes.segment(this.field.value).containing(backwards ? start - 1 : end);
            if (!glyph) return;
            start = glyph.index;
            end = start + glyph.segment.length;
        }
      }
      text = '';
    } else if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') text = '\n';
    else if (!text || !['insertText', 'insertReplacementText', 'insertFromPaste', 'insertFromDrop'].includes(event.inputType)) return;
    this.onEdit(start, end, text, false);
  }

  // Normal typing changes a single visible text run. Keep the layout and the
  // selection of unrelated blocks intact. Structural edits re-enter the parser.
  patchText(start, end, insert, next) {
    if (this.mark) {
      const origin = Number(this.mark.dataset.sourceStart);
      const a = normalize(this.raw.slice(origin, start)).length, b = normalize(this.raw.slice(origin, end)).length;
      if (start >= origin && b <= this.mark.textContent.length && !/[\r\n]/.test(insert)) {
        const value = this.mark.textContent.slice(0, a) + insert + this.mark.textContent.slice(b);
        if (!value) return false;
        this.mark.textContent = value;
        this.raw = next;
        this.field.value = next;
        return true;
      }
      return false;
    }
    if (!this.raw || /[^\p{L}\p{N}\p{M} ，。！？；：、…（）“”‘’《》【】]/u.test(insert + this.raw.slice(start, end))) return false;
    const hit = inlineAt(this.root, this.raw, start);
    if (!hit || hit.start > start || hit.end < end || hit.node.parentElement.closest('a,code')) return false;
    const a = hit.boundaries.indexOf(start), b = hit.boundaries.indexOf(end);
    if (a < 0 || b < 0 || !insert && b - a === hit.node.length) return false;
    // Changing whitespace or word boundaries next to a delimiter can change
    // whether Markdown recognizes emphasis or a new list/heading.
    const surrounding = this.raw.slice(Math.max(0, start - 2), start) + this.raw.slice(end, end + 2);
    if (/[\p{P}\p{S}]/u.test(surrounding.replace(/[，。！？；：、…（）“”‘’《》【】]/g, '')) ||
        /https?:|www\./i.test(hit.node.data)) return false;
    hit.node.replaceData(a, b - a, insert);
    this.raw = next;
    this.field.value = next;
    return true;
  }

  snapshot(draft = this.composition?.text) {
    if (!this.composition) return this.raw;
    const { start, end } = this.composition;
    const edit = this.replacement(rawIndex(this.raw, start), rawIndex(this.raw, end), draft);
    return this.raw.slice(0, edit.first) + edit.insert + this.raw.slice(edit.last);
  }
}
