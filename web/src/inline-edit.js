import { inlineMarkup, textLineRanges } from './markdown.js';
import { logicalLine } from './editor-preferences.js';
import { inlineSpan } from './inline-hit.js';

export const editableMarks = 'strong,b,em,i,u,s,del,mark,sub,sup,code';
export const inlineDelimiters = {
  bold: ['**', '**'], italic: ['*', '*'], underline: ['<u>', '</u>'], strike: ['~~', '~~'],
  inlineCode: ['\x60', '\x60'], mathInline: ['$', '$'], link: ['[', ']()']
};
const tags = { bold: ['STRONG', 'B'], italic: ['EM', 'I'], underline: ['U'], strike: ['S', 'DEL'], inlineCode: ['CODE'] };

// Collect pairs from the same parser as the preview. For example, a closing
// link includes its destination, and the two sides of <u> have different widths.
export function markRanges(raw, base = 0) {
  if (!/[*_~\x60<\[=^]/.test(raw)) return [];
  const template = document.createElement('template');
  const root = template.content.appendChild(document.createElement('div'));
  root.innerHTML = inlineMarkup(raw);
  const spans = [];
  for (const node of root.querySelectorAll(editableMarks + ',a')) {
    const span = inlineSpan(root, raw, node);
    if (!span || span.first >= span.inner || span.insideEnd >= span.last) continue;
    spans.push({ tag: node.tagName, first: base + span.first, inner: base + span.inner,
      insideEnd: base + span.insideEnd, last: base + span.last });
  }
  return spans.reverse();
}

export function splitMarks(text, start, end, spans) {
  let closing = '', opening = '';
  for (const span of spans) {
    // The selection may start in one style and end in another. At either
    // visible edge, keep the complete run on the nonempty side.
    if (start === span.inner) start = span.first;
    else if (start === span.insideEnd) start = span.last;
    else if (start > span.inner && start < span.insideEnd) closing += text.slice(span.insideEnd, span.last);
    if (end === span.inner) end = span.first;
    else if (end === span.insideEnd) end = span.last;
    else if (end > span.inner && end < span.insideEnd) opening = text.slice(span.first, span.inner) + opening;
  }
  return { start, end, closing, opening };
}

export function splitForBlock(text, first, last) {
  const [left, after] = logicalLine(text, first);
  const spans = markRanges(text.slice(left, after), left);
  if (last >= after && last > first) {
    const [right, end] = logicalLine(text, last);
    spans.push(...markRanges(text.slice(right, end), right));
  }
  const split = splitMarks(text, first, last, spans);
  // Keep complete source constructs in a code selection. A delimiter whose
  // partner survives outside the selection is handled by splitMarks instead.
  const omit = [];
  for (const span of spans) {
    if (first >= span.inner && first <= span.insideEnd && last >= span.last)
      omit.push([span.insideEnd, span.last]);
    if (last >= span.inner && last <= span.insideEnd && first <= span.first)
      omit.push([span.first, span.inner]);
  }
  let body = '', cursor = first;
  for (const [a, b] of omit.sort((x, y) => x[0] - y[0])) {
    body += text.slice(cursor, a);
    cursor = b;
  }
  return { ...split, body: body + text.slice(cursor, last) };
}

export function expandEmptyMarks(raw, first, last) {
  for (const span of markRanges(raw)) {
    if (first === span.inner && last === span.insideEnd) {
      first = span.first;
      last = span.last;
    }
  }
  return { first, last };
}

// Removing a paragraph break between **one** and **two** would expose
// four stars. Remove only matching pairs confirmed by the inline parser.
export function joinInlineRuns(left, right) {
  if (!/[*_~^=\x60]$/.test(left) || left.at(-1) !== right[0]) return { left, right };
  const ends = new Map(markRanges(left).map(mark => [mark.last, mark]));
  const starts = new Map(markRanges(right).map(mark => [mark.first, mark]));
  let a = left.length, b = 0;
  while (ends.has(a) && starts.has(b)) {
    const x = ends.get(a), y = starts.get(b);
    if (x.tag !== y.tag || x.tag === 'A' ||
        left.slice(x.first, x.inner) !== right.slice(y.first, y.inner) ||
        left.slice(x.insideEnd, x.last) !== right.slice(y.insideEnd, y.last)) break;
    a = x.insideEnd;
    b = y.inner;
  }
  return { left: left.slice(0, a), right: right.slice(b) };
}

// A partial selection can leave generated markers on either side. Coalesce
// those first and include any remaining source markers in the same undo step.
export function joinInlineEdit(raw, first, last, closing = '', opening = '') {
  if (!/[*_~^=\x60]/.test(closing.at(-1) || raw[first - 1] || '') ||
      (closing.at(-1) || raw[first - 1]) !== (opening[0] || raw[last])) return null;
  const [start] = logicalLine(raw, first);
  const [, end] = logicalLine(raw, last);
  const left = raw.slice(start, first) + closing;
  const right = opening + raw.slice(last, end);
  const merged = joinInlineRuns(left, right);
  if (merged.left.length === left.length) return null;
  const a = left.length - merged.left.length, b = right.length - merged.right.length;
  first -= Math.max(0, a - closing.length);
  last += Math.max(0, b - opening.length);
  const insert = closing.slice(0, -a) + opening.slice(b);
  return { first, last, insert, caret: first + Math.max(0, closing.length - a) };
}

function formatRun(raw, first, last, id) {
  let text = raw.slice(first, last);
  if (text.trim() && id !== 'link') {
    first += text.length - text.trimStart().length;
    last -= text.length - text.trimEnd().length;
    text = text.trim();
  }
  let [open, close] = inlineDelimiters[id];
  if (text && tags[id]) {
    const [from] = logicalLine(raw, first);
    const [, to] = logicalLine(raw, last);
    const spans = markRanges(raw.slice(from, to), from);
    for (const span of spans) {
      if (!tags[id].includes(span.tag)) {
        // Inside a code span other Markdown characters are literal. Style
        // the whole span when the whole visible code string was selected.
        if (span.tag === 'CODE' && first === span.inner && last === span.insideEnd) {
          first = span.first;
          last = span.last;
          text = raw.slice(first, last);
        }
        continue;
      }
      // On a drag across blocks either outer delimiter can be included in
      // the source range even though the user only sees the styled text.
      if ((first === span.first || first === span.inner) && (last === span.last || last === span.insideEnd)) {
        first = span.inner;
        last = span.insideEnd;
        text = raw.slice(first, last);
      }
      if (span.inner > first || span.insideEnd < last) continue;
      // Nested pairs may share all their visible text. Removing just the
      // requested style leaves inner pairs and the visible selection intact.
      let nested = span;
      while (nested.inner < first && nested.insideEnd > last) {
        const child = spans.find(s => s.first === nested.inner && s.last === nested.insideEnd);
        if (!child) break;
        nested = child;
      }
      if (first >= nested.inner && last <= nested.insideEnd &&
          !raw.slice(nested.inner, first).trim() && !raw.slice(last, nested.insideEnd).trim()) {
        const a = span.inner, b = span.insideEnd;
        return { first: span.first, last: span.last, insert: raw.slice(a, b),
          left: Math.max(0, first - a), right: Math.max(0, b - last) };
      }
      // Remove a full pair, or close and reopen a style around a partial selection.
      open = first === span.inner ? '' : raw.slice(span.insideEnd, span.last);
      close = last === span.insideEnd ? '' : raw.slice(span.first, span.inner);
      if (!open) first = span.first;
      if (!close) last = span.last;
      return { first, last, insert: open + text + close, left: open.length, right: close.length };
    }
    // Mixed selections should become a single run, e.g. "bold / plain /
    // bold". Enclosing already styled edges in another pair leaves four stars.
    const covered = spans.filter(span => tags[id].includes(span.tag) &&
      first <= span.inner && last >= span.insideEnd);
    if (covered.length) {
      const pairs = covered.flatMap(s => [[s.first, s.inner], [s.insideEnd, s.last]]).sort((a, b) => a[0] - b[0]);
      first = Math.min(first, pairs[0][0]);
      last = Math.max(last, pairs.at(-1)[1]);
      let cursor = first;
      text = '';
      for (const [a, b] of pairs) {
        text += raw.slice(cursor, a);
        cursor = b;
      }
      text += raw.slice(cursor, last);
    }
  }
  if (!text && raw.slice(0, first).endsWith(open) && raw.startsWith(close, last)) {
    return { first: first - open.length, last: last + close.length, insert: '', left: 0, right: 0 };
  }
  if (id === 'inlineCode') {
    let width = 1;
    for (const run of text.matchAll(/\x60+/g)) width = Math.max(width, run[0].length + 1);
    const delimiter = '\x60'.repeat(width);
    const pad = /^\x60|\x60$/.test(text) ? ' ' : '';
    open = delimiter + pad;
    close = pad + delimiter;
  } else if (id === 'link') {
    text = text.replace(/[\\[\]]/g, '\\$&');
  } else if (id === 'mathInline' && text && raw[first - 1] === '$' && raw[last] === '$' &&
             raw[first - 2] !== '$' && raw[last + 1] !== '$') {
    return { first: first - 1, last: last + 1, insert: text, left: 0, right: 0 };
  }
  const insert = open + text + close;
  const left = open.length + (id === 'link' && text ? text.length + 2 : 0);
  return { first, last, insert, left, right: id === 'link' ? insert.length - left : close.length };
}

export function formatSelection(raw, first, last, id) {
  if (!/[\r\n]/.test(raw.slice(first, last))) return formatRun(raw, first, last, id);
  const edits = textLineRanges(raw, first, last).map(([a, b]) => formatRun(raw, a, b, id));
  if (!edits.length) return null;
  const output = [];
  let end = edits[0].first;
  for (const edit of edits) {
    output.push(raw.slice(end, edit.first), edit.insert);
    end = edit.last;
  }
  return { first: edits[0].first, last: end, insert: output.join(''), left: edits[0].left, right: edits.at(-1).right };
}
