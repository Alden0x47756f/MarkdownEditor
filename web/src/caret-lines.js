// Textareas don't expose the screen position of their caret. Measure their text
// with the same font and wrapping rules, alongside the surrounding inline runs.
function mirrorField(field) {
  const box = field.getBoundingClientRect(), css = getComputedStyle(field);
  const mirror = document.createElement('div');
  Object.assign(mirror.style, {
    position: 'fixed', visibility: 'hidden', pointerEvents: 'none', boxSizing: 'border-box',
    left: box.left + field.clientLeft - field.scrollLeft + 'px',
    top: box.top + field.clientTop - field.scrollTop + 'px',
    width: box.width - parseFloat(css.borderLeftWidth) - parseFloat(css.borderRightWidth) + 'px',
    whiteSpace: field.wrap === 'off' ? 'pre' : 'pre-wrap', overflowWrap: 'break-word',
    font: css.font, lineHeight: css.lineHeight, letterSpacing: css.letterSpacing,
    tabSize: css.tabSize, padding: css.padding, textAlign: css.textAlign, direction: css.direction,
  });
  mirror.textContent = field.value + (!field.value || field.value.endsWith('\n') ? '\u200b' : '');
  document.body.append(mirror);
  return mirror;
}

const center = rect => rect.top + rect.height / 2;
const distance = (x, box) => Math.max(0, box.left - x, x - box.right);
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

export class CaretLines {
  constructor(host, input) {
    this.host = host;
    this.rows = [];
    this.range = new Range();
    if (input && host.contains(input)) {
      this.field = input;
      this.mirror = mirrorField(input);
    }
    const walk = node => {
      if (node === this.field) {
        this.add(this.mirror.firstChild, node);
      } else if (node.nodeType === Node.TEXT_NODE) {
        if (node.length && !(node.data === '\n' && node.parentElement.matches('section,blockquote,ul,ol,li,pre,.code-body')))
          this.add(node, node);
      } else if (node.nodeType === Node.ELEMENT_NODE &&
                 !node.matches('[hidden],[aria-hidden="true"],input,button,.code-language,.check,.katex,.table-tools,.graphic-preview')) {
        for (const child of node.childNodes) walk(child);
      }
    };
    walk(host);
  }

  dispose() { this.mirror?.remove(); }

  add(text, node) {
    this.range.selectNodeContents(text);
    for (const box of this.range.getClientRects()) {
      if (!box.height) continue;
      let row = this.rows.at(-1);
      const y = center(box);
      if (!row || y >= row.bottom || y < row.top) {
        row = { top: box.top, bottom: box.bottom, parts: [] };
        this.rows.push(row);
      }
      row.parts.push({ node, text, box });
    }
  }

  caret(node, offset) {
    if (node === this.field) node = this.mirror.firstChild;
    this.range.setStart(node, offset);
    this.range.collapse(true);
    const boxes = this.range.getClientRects();
    const box = boxes.length ? boxes[boxes.length - 1] : this.host.getBoundingClientRect();
    const y = center(box);
    const row = this.rows.findIndex(line => line.top <= y && line.bottom > y);
    return { x: box.left, row: Math.max(0, row) };
  }

  point(rowIndex, x) {
    const row = this.rows[rowIndex];
    if (!row) return { node: this.host, offset: 0 };
    const part = row.parts.reduce((near, next) => distance(x, next.box) < distance(x, near.box) ? next : near);
    const { box, text, node } = part;
    // Ask the browser for a grapheme boundary when the target is on screen.
    // The binary search also works for a field mirror or an offscreen neighbor.
    const y = center(box);
    const px = Math.min(Math.max(x, box.left + .1), box.right - .1);
    const hit = document.caretRangeFromPoint(px, y);
    if (hit?.startContainer === text) return { node, offset: hit.startOffset };
    let low = 0, high = text.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      this.range.setStart(text, mid); this.range.setEnd(text, mid + 1);
      const glyph = this.range.getBoundingClientRect();
      if (glyph.bottom <= y || (glyph.top < y && x >= glyph.left + glyph.width / 2)) low = mid + 1;
      else high = mid;
    }
    const length = node === this.field ? node.value.length : node.length;
    let offset = Math.min(low, length);
    if (offset > 0 && offset < length && /[^\x00-\x7f]/.test(text.data.slice(offset - 1, offset + 1))) {
      const cluster = graphemes.segment(text.data).containing(offset);
      if (cluster.index < offset) {
        const end = cluster.index + cluster.segment.length;
        this.range.setStart(text, cluster.index); this.range.setEnd(text, end);
        const rect = this.range.getBoundingClientRect();
        const left = x < rect.left + rect.width / 2;
        offset = left === (getComputedStyle(text.parentElement).direction !== 'rtl') ? cluster.index : end;
      }
    }
    return { node, offset };
  }

  edge(last) {
    const part = last ? this.rows.at(-1)?.parts.at(-1) : this.rows[0]?.parts[0];
    return { node: part?.node ?? this.host, offset: last && part ? (part.node.value ?? part.text.data).length : 0 };
  }
}
