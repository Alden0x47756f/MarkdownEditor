import { contentEnd, normalize } from './model.js';

const ending = /\r\n$|[\r\n]$/;
const closeLine = /^ {0,3}(\x60+|~+)[ \t]*$/;

export function fenceWidth(value, marker = '\x60', width = 3) {
  for (const line of value.split('\n')) {
    const run = closeLine.exec(line)?.[1];
    if (run?.[0] === marker) width = Math.max(width, run.length + 1);
  }
  return width;
}

// A drag can bisect a code block while selecting its opening or closing
// delimiter. Rebuild the surviving rows with their own language, indentation
// and line endings. Never let an unmatched fence swallow the following blocks.
export function joinCodeSelection(left, right, edit, raw) {
  let { first, last, insert, caret } = edit;
  const eol = raw.slice(first, last).match(/\r\n|\n|\r/)?.[0] || '\n';
  if (left.code) {
    const { index, makeFence } = left.code;
    first = left.base;
    if (index) {
      const fence = makeFence();
      const value = fence.value.slice(0, index) + normalize(insert.slice(0, caret - edit.first));
      const tail = insert.slice(caret - edit.first);
      insert = fence.rewrite(value, eol).replace(ending, '');
      caret = first + fence.sourcePosition(value.length) - fence.start;
      if (!right.code && (tail || (last < raw.length && !/[\r\n]/.test(raw[last])))) {
        const from = Math.max(raw.lastIndexOf('\n', last - 1), raw.lastIndexOf('\r', last - 1)) + 1;
        const prefix = raw.slice(from, last).match(/^(?: {0,3}>[ \t]?)*(?:[ \t]*(?:#{1,6}|[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/)[0];
        insert += eol + prefix + tail;
      }
    } else caret = first + caret - edit.first;
  }
  if (right.code) {
    const { index, makeFence } = right.code;
    const fence = makeFence();
    last = contentEnd(raw, right.base, right.base + fence.end - fence.start);
    if (index < fence.value.length) {
      const before = insert.at(-1) || raw[first - 1];
      if (before && !ending.test(before)) insert += fence.indented ? eol + eol : eol;
      insert += fence.rewrite(fence.value.slice(index), eol).replace(ending, '');
    }
  }
  return { first, last, insert, caret };
}

// markdown-it's content has already removed list, quote and fence indentation.
// Retain the physical rows as well as their editable text for lossless saving.
export class CodeFence {
  constructor(text, offsets, token) {
    const [first, last] = token.map;
    this.first = first;
    this.start = offsets[first];
    this.end = offsets[last] ?? text.length;
    const physical = [];
    for (let line = first; line < last; line++) {
      const raw = text.slice(offsets[line], offsets[line + 1] ?? text.length);
      const eol = raw.match(ending)?.[0] ?? '';
      physical.push({ text: raw.slice(0, raw.length - eol.length), eol });
    }
    this.endsWithEol = Boolean(physical.at(-1)?.eol);
    this.indented = token.type === 'code_block';
    this.header = this.indented ? { text: '', eol: '' } : physical.shift();
    this.marker = token.markup[0];
    this.width = token.markup.length;
    this.info = token.info;
    const markStart = this.header.text.length - this.info.length - this.width;
    this.prefix = this.header.text.slice(0, markStart);
    this.continuation = this.prefix.replace(/(?:[-+*]|\d+[.)])(?=[ \t])/g, match => ' '.repeat(match.length));
    const display = token.content ? token.content.replace(/\n$/, '').split('\n') : [];
    this.footer = !this.indented && physical.length > display.length ? physical.pop() : null;
    this.rows = physical.map((row, i) => {
      const code = display[i] ?? '';
      // A tab crossing CommonMark's indent boundary contributes visible
      // spaces to the code even though the file contains a single tab.
      let tail = 0;
      while (tail < row.text.length && tail < code.length && row.text.at(-1 - tail) === code.at(-1 - tail)) tail++;
      const prefix = row.text.slice(0, row.text.length - tail);
      const virtual = code.slice(0, code.length - tail);
      return { ...row, prefix, virtual, code };
    });
    this.value = display.join('\n');
    if (this.indented) this.continuation = this.rows[0]?.prefix || '    ';
  }

  sourcePosition(index) {
    let raw = this.start + this.header.text.length + this.header.eol.length;
    for (const row of this.rows) {
      if (index <= row.code.length) return raw + Math.min(row.text.length, row.prefix.length + Math.max(0, index - row.virtual.length));
      raw += row.text.length + row.eol.length;
      index -= row.code.length + 1;
    }
    return raw;
  }

  viewPosition(offset) {
    let raw = this.start + this.header.text.length + this.header.eol.length;
    let view = 0;
    for (const row of this.rows) {
      if (offset <= raw + row.text.length)
        return view + Math.max(0, Math.min(row.code.length, offset - raw - row.prefix.length + row.virtual.length));
      raw += row.text.length + row.eol.length;
      view += row.code.length + 1;
    }
    return this.value.length;
  }

  rewrite(value, defaultEol) {
    const old = this.rows;
    const lines = value ? value.split('\n') : [];
    let first = 0;
    let prev = old.length;
    let next = lines.length;
    while (first < prev && first < next && old[first].code === lines[first]) first++;
    while (prev > first && next > first && old[prev - 1].code === lines[next - 1]) { prev--; next--; }
    const eol = this.header.eol || old.find(row => row.eol)?.eol || defaultEol;
    const added = lines.slice(first, next).map((code, i) => {
      const original = first + i < prev ? old[first + i] : null;
      const preserve = original && code.startsWith(original.virtual);
      const prefix = preserve ? original.prefix : this.continuation;
      const virtual = preserve ? original.virtual : '';
      return { prefix, code, virtual, text: prefix + code.slice(virtual.length), eol: original?.eol || eol };
    });
    const noFinalEol = !this.footer && !this.endsWithEol;
    this.rows = [...old.slice(0, first), ...added, ...old.slice(prev)];
    if (this.rows.length) {
      if (!this.indented) this.header.eol ||= eol;
      for (const row of this.rows.slice(0, -1)) row.eol ||= eol;
      if (noFinalEol) this.rows.at(-1).eol = '';
    }
    const width = this.indented ? 0 : fenceWidth(value, this.marker, this.width);
    if (width > this.width) {
      this.header.text = this.prefix + this.marker.repeat(width) + this.info;
      if (this.footer) this.footer.text = this.footer.text.replace(/(\x60+|~+)([ \t]*)$/, (_, run, ws) =>
        this.marker.repeat(Math.max(width, run.length)) + ws);
      this.width = width;
    }
    this.value = normalize(value);
    const raw = [this.header, ...this.rows, ...(this.footer ? [this.footer] : [])].map(row => row.text + row.eol).join('');
    this.end = this.start + raw.length;
    return raw;
  }
}
