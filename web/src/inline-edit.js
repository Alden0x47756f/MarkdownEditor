import { inlineMarkup, textLineRanges } from './markdown.js';
import { logicalLine } from './editor-preferences.js';
import { inlineRuns, inlineSpan } from './inline-hit.js';

export const editableMarks = 'strong,b,em,i,u,s,del,mark,sub,sup,code';
export const inlineDelimiters = {
  bold: ['**', '**'], italic: ['*', '*'], underline: ['<u>', '</u>'], strike: ['~~', '~~'],
  inlineCode: ['\x60', '\x60'], mathInline: ['$', '$'], link: ['[', ']()']
};
const tags = { bold: ['STRONG', 'B'], italic: ['EM', 'I'], underline: ['U'], strike: ['S', 'DEL'], inlineCode: ['CODE'] };

function inlineRoot(raw) {
  const template = document.createElement('template');
  const root = template.content.appendChild(document.createElement('div'));
  root.innerHTML = inlineMarkup(raw);
  return root;
}

// Collect pairs from the same parser as the preview. For example, a closing
// link includes its destination, and the two sides of <u> have different widths.
export function markRanges(raw, base = 0, root) {
  if (!/[*_~\x60<\[=^]/.test(raw)) return [];
  root ??= inlineRoot(raw);
  const spans = [];
  for (const node of root.querySelectorAll(editableMarks + ',a')) {
    const span = inlineSpan(root, raw, node);
    if (!span || span.first >= span.inner || span.insideEnd >= span.last) continue;
    spans.push({ tag: node.tagName, first: base + span.first, inner: base + span.inner,
      insideEnd: base + span.insideEnd, last: base + span.last });
  }
  return spans.reverse();
}

// At a visible boundary, two source positions share the same screen point.
// Toggle the caret across the delimiter rather than inserting another pair.
export function caretFormatEdge(raw, offset, id, bounds) {
  if (!tags[id]) return;
  const [from, to] = bounds ?? logicalLine(raw, offset);
  const spans = markRanges(raw.slice(from, to), from);
  if (id === 'bold' || id === 'italic') {
    // A triple delimiter represents two independent toggles. Within its
    // closing stars the number still to the right encodes the active styles.
    const width = id === 'bold' ? 2 : 1;
    for (const span of spans) {
      if (span.tag !== 'EM' || offset < span.last - 3 || offset > span.last ||
          raw.slice(span.last - 3, span.last) !== '***') continue;
      if (spans.some(s => s.tag === 'STRONG' && s.last === span.insideEnd))
        return span.last - ((span.last - offset) ^ width);
    }
  }
  for (const span of spans) {
    if (!tags[id].includes(span.tag) || span.inner === span.insideEnd) continue;
    if (offset === span.insideEnd) return span.last;
    if (offset === span.last) return span.insideEnd;
    if (offset === span.inner) return span.first;
    if (offset === span.first) return span.inner;
  }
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

// Removing the last non-space glyph can turn a bold run into a horizontal
// rule. Keep the exact padding and caret, removing only confirmed delimiters.
export function eraseEmphasisContent(raw, first, last) {
  if (first >= last) return;
  let a = first, b = last;
  while (a && /[ \t\u3000]/.test(raw[a - 1])) a--;
  while (b < raw.length && /[ \t\u3000]/.test(raw[b])) b++;
  if (!/[*_]/.test(raw[a - 1]) || !/[*_]/.test(raw[b])) return;
  const [from, end] = logicalLine(raw, first);
  if (last >= end) return;
  let before = '', after = '', start = first, stop = last;
  for (const span of markRanges(raw.slice(from, end), from)) {
    if (span.tag !== 'STRONG' && span.tag !== 'EM') continue;
    if (span.inner > start || span.insideEnd < stop) continue;
    const left = raw.slice(span.inner, start), right = raw.slice(stop, span.insideEnd);
    if (/[^ \t\u3000]/.test(left + right)) continue;
    before = left + before;
    after += right;
    start = span.first;
    stop = span.last;
  }
  if (start < first) return { first: start, last: stop, insert: before + after, caret: start + before.length };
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

// Check both text and style coverage. Consecutive delimiters sometimes parse
// without visible stars but silently put the wrong letters in bold/italics.
function emphasisMap(root, line, id, first = 0, last = 0, enable = false) {
  const selector = tags[id].join(',');
  const other = [...root.querySelectorAll(editableMarks + ',a')].filter(el => !el.matches(selector))
    .map(el => [el.tagName, el.textContent, el.getAttribute('href')]);
  let styled = '';
  for (const { node, boundaries } of inlineRuns(root, line)) {
    const on = !!node.parentElement.closest(selector);
    for (let i = 0; i < node.length; i++) {
      if (/\s/.test(node.data[i])) continue;
      const selected = boundaries[i] >= first && boundaries[i + 1] <= last;
      styled += (selected ? enable : on) ? '1' : '0';
    }
  }
  return JSON.stringify([root.textContent, other, styled]);
}

// Split at visible selection edges. Flatten only the requested style and
// keep other wrappers intact, including link destinations.
function emphasisParts(raw, id, first, last, spans) {
  const selected = [];
  let start = first, end = last;
  for (const s of spans) {
    start = Math.min(start, s.first);
    end = Math.max(end, s.last);
  }
  function collect(a, b, styled) {
    const parts = [];
    function literal(left, right, pick) {
      if (left >= right) return;
      if (!pick && styled) {
        // Do not reopen a style before a line break or leave an empty
        // styled run when removing the text of a padded pair.
        const body = raw.slice(left, right);
        const begin = right - body.trimStart().length;
        const end = Math.max(begin, left + body.trimEnd().length);
        if (begin > left) parts.push({ left, right: begin, styled: false });
        if (begin < end) parts.push({ left: begin, right: end, styled });
        if (end < right) parts.push({ left: end, right, styled: false });
        return;
      }
      const part = { left, right, styled };
      if (pick) {
        part.pick = { first: pick.inner ?? left, last: pick.insideEnd ?? right };
        selected.push(part);
      }
      parts.push(part);
    }
    function gap(left, right) {
      literal(left, Math.min(right, first));
      literal(Math.max(left, first), Math.min(right, last), true);
      literal(Math.max(left, last), right);
    }
    // markRanges returns children before parents in reverse source order.
    while (spans.length && spans.at(-1).first < b) {
      const mark = spans.pop();
      gap(a, mark.first);
      if (mark.tag === 'CODE' || (mark.tag === 'A' && raw[mark.insideEnd] === '>')) {
        // A delimiter inserted inside literal code or a URL is just text.
        literal(mark.first, mark.last, first <= mark.inner && last >= mark.insideEnd && mark);
      } else {
        const own = tags[id].includes(mark.tag);
        const children = collect(mark.inner, mark.insideEnd, styled || own);
        if (own) parts.push(...children);
        else parts.push({ mark, children });
      }
      a = mark.last;
    }
    gap(a, b);
    return parts;
  }
  return { start, end, parts: collect(start, end, false), selected };
}

// Lift a style over a whole wrapper when every child has that style. This
// also lets adjacent runs share one pair of delimiters.
function setEmphasis(parts, enable) {
  for (const p of parts) {
    if (p.children) p.styled = setEmphasis(p.children, enable);
    else if (p.pick) p.styled = enable;
  }
  return parts.length > 0 && parts.every(p => p.styled);
}

function renderEmphasis(raw, parts, [open, close], html = false, literalUnderscores = false) {
  let insert = '', left, after;
  function write(items, covered) {
    let active = false;
    for (const p of items) {
      if (!covered && active !== p.styled) {
        insert += p.styled ? open : close;
        active = p.styled;
      }
      if (p.mark) {
        const m = p.mark;
        const tag = html && ['STRONG', 'EM', 'S'].includes(m.tag) && raw[m.first] !== '<' && m.tag.toLowerCase();
        insert += tag ? '<' + tag + '>' : raw.slice(m.first, m.inner);
        write(p.children, covered || active);
        insert += tag ? '</' + tag + '>' : raw.slice(m.insideEnd, m.last);
      } else {
        let text = raw.slice(p.left, p.right);
        if (p.pick) {
          left ??= insert.length + p.pick.first - p.left;
          // A filename can contain literal underscores which would become
          // emphasis after wrapping. Do not touch code or link destinations.
          if (literalUnderscores && p.pick.first === p.left && p.pick.last === p.right)
            text = text.replace(/\\.|_/gu, token => token === '_' ? '\\_' : token);
          after = insert.length + text.length - (p.right - p.pick.last);
        }
        insert += text;
      }
    }
    if (active) insert += close;
  }
  write(parts, false);
  return { insert, left, right: insert.length - after };
}

function emphasisLine(raw, id, first, last, begin, endOfGroup) {
  const text = raw.slice(first, last);
  if (!text.trim()) return null;
  first += text.length - text.trimStart().length;
  last -= text.length - text.trimEnd().length;
  const [from, to] = begin == null ? logicalLine(raw, first) : [begin, endOfGroup];
  const line = raw.slice(from, to);
  if (!/[*_~\x60<\[=^\\$]/.test(line) && !/[\p{P}\p{S}]/u.test(raw[first] + raw[last - 1]))
    return { full: false, edit: () => formatRun(raw, first, last, id) };
  const root = inlineRoot(line);
  const marks = markRanges(line, from, root);
  let a = first, b = last;
  for (const mark of marks) if (mark.first <= last && mark.last >= first) {
    a = Math.min(a, mark.first);
    b = Math.max(b, mark.last);
  }
  // Removing delimiters can put a neighboring _em_ inside a word.
  const spans = marks.filter(s => s.first <= b && s.last >= a);
  const { start, end, parts, selected } = emphasisParts(raw, id, first, last, spans);
  if (!selected.length) return null;
  const full = selected.every(p => p.styled || !raw.slice(p.left, p.right).trim());
  function edit(enable) {
    if (enable && full) return { first, last, insert: raw.slice(first, last), left: 0, right: 0 };
    setEmphasis(parts, enable);
    // CommonMark can read adjacent stars or punctuation inside a word as
    // literal text. Never expose those delimiters in the rendered document.
    const expected = emphasisMap(root, line, id, first - from, last - from, enable);
    const tag = id === 'bold' ? 'strong' : 'em';
    const underscore = id === 'bold' ? '__' : '_';
    const html = ['<' + tag + '>', '</' + tag + '>'];
    const variants = [[inlineDelimiters[id]], [[underscore, underscore]], [html], [html, true]];
    if (text.includes('_')) variants.push([inlineDelimiters[id], false, true], [html, true, true]);
    for (const [pair, nested, literal] of variants) {
      const result = renderEmphasis(raw, parts, pair, nested, literal);
      const candidate = raw.slice(from, start) + result.insert + raw.slice(end, to);
      if (emphasisMap(inlineRoot(candidate), candidate, id) === expected)
        return { first: start, last: end, ...result };
    }
    return null;
  }
  return { full, edit };
}

function formatRun(raw, first, last, id, bounds) {
  let text = raw.slice(first, last);
  if (text.trim() && id !== 'link') {
    first += text.length - text.trimStart().length;
    last -= text.length - text.trimEnd().length;
    text = text.trim();
  }
  let [open, close] = inlineDelimiters[id];
  if (text && tags[id]) {
    const [from] = bounds ?? logicalLine(raw, first);
    const [, to] = bounds ?? logicalLine(raw, last);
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

function emphasisRanges(raw, first, last, multi) {
  // Select All includes invisible Markdown prefixes even in a document
  // consisting of just one heading, quote or list item.
  if (multi || (first === 0 && last === raw.length)) return textLineRanges(raw, first, last, true);
  // A single-line selection can be inside a mark opened on a previous
  // line. Do not parse an entire list/table for one row or cell.
  const [start, end] = logicalLine(raw, first);
  const marker = /(?:[ \t]*>)*[ \t]*(?:\||(?:#{1,6}|[-+*]|\d{1,9}[.)])[ \t])/y;
  const blockStart = at => {
    marker.lastIndex = at;
    return marker.test(raw);
  };
  let from = start, to = end;
  while (from > 0 && !blockStart(from)) {
    const before = from - (raw[from - 1] === '\n' && raw[from - 2] === '\r' ? 2 : 1);
    if (!before || /[\r\n]/.test(raw[before - 1])) break;
    from = logicalLine(raw, before)[0];
  }
  while (to < raw.length && !/[\r\n]/.test(raw[to]) && !blockStart(to)) to = logicalLine(raw, to)[1];
  if (from < start || to > end) {
    const block = raw.slice(from, to);
    if (/[*_]/.test(block)) {
      const [range] = textLineRanges(block, first - from, last - from, true);
      if (range?.length === 4) return [range.map(pos => pos + from)];
    }
  }
  return [[first, last]];
}

export function formatSelection(raw, first, last, id, bounds) {
  const multi = /[\r\n]/.test(raw.slice(first, last));
  let edits;
  if (first < last && (id === 'bold' || id === 'italic')) {
    const ranges = bounds ? [[first, last, ...bounds]] : emphasisRanges(raw, first, last, multi);
    const lines = ranges.map(range => emphasisLine(raw, id, ...range)).filter(Boolean);
    const enable = lines.some(line => !line.full);
    edits = lines.map(line => line.edit(enable)).filter(Boolean);
  } else {
    if (!multi) return formatRun(raw, first, last, id, bounds);
    edits = textLineRanges(raw, first, last).map(([a, b]) => formatRun(raw, a, b, id));
  }
  if (!edits.length) return null;
  const output = [];
  let end = edits[0].first;
  for (const edit of edits) {
    output.push(raw.slice(end, edit.first), edit.insert);
    end = edit.last;
  }
  return { first: edits[0].first, last: end, insert: output.join(''), left: edits[0].left, right: edits.at(-1).right };
}
