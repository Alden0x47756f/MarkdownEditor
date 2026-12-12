import { inlineAt, inlineHit, inlineRuns } from './inline-hit.js';
import { replacement } from './model.js';
import { parseTableRow } from './table-grid.js';

export function tableMarkdown(columns, rows) {
  const line = text => '| ' + Array(columns).fill(text).join(' | ') + ' |';
  return [line(''), line('---'), ...Array(rows - 1).fill(line(''))].join('\n');
}

// markdown-it exposes physical row numbers. Locate individual fields without
// rewriting the row, including its quote/list prefix, alignment or whitespace.
function fields(model, row) {
  const n = Number(row.dataset.tableLine);
  const base = model.offsets[n];
  const line = model.text.slice(base, model.offsets[n + 1] ?? model.text.length).replace(/[\r\n]+$/, '');
  const parsed = parseTableRow(line);
  let start = parsed.prefix.length + Number(parsed.leading);
  const bounds = [];
  for (const value of parsed.cells) {
    const inset = value.trim() ? value.length - value.trimStart().length : Math.min(1, value.length);
    const text = value.trim();
    bounds.push({ start: base + start + inset, raw: text, prefix: '', suffix: '' });
    start += value.length + 1;
  }
  const count = bounds.length;
  // Short GFM body rows are padded by the renderer. Materialize their missing
  // separators only when a user actually writes in that cell.
  for (let i = count; i < row.cells.length; i++) {
    bounds.push({ start: base + parsed.end, raw: '', prefix: (parsed.trailing ? ' ' : ' | ') + ' | '.repeat(i - count), suffix: ' |' });
  }
  return bounds;
}

export function hitTable(model, cell, node, offset) {
  const part = fields(model, cell.parentElement)[cell.cellIndex];
  if (!part) return null;
  const hit = node && cell.contains(node) ? inlineHit(cell, part.raw, node, offset) : null;
  return part.start + (hit?.position ?? part.raw.length);
}

export function cellSource(model, cell) {
  return fields(model, cell.parentElement)[cell.cellIndex];
}

// A DOM selection has no glyph for the pipes or the alignment row. Only a
// selection reaching the outside edge of the first/last cell includes them.
function selectionEdge(node, offset, end) {
  const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  let holder = el.closest('table,.table-shell');
  if (!holder && node === el) {
    let child = node.childNodes[offset - Number(end)];
    while (child?.nodeType === Node.ELEMENT_NODE) {
      if (child.matches('table,.table-shell')) { holder = child; break; }
      child = end ? child.lastChild : child.firstChild;
    }
  }
  const table = holder?.matches('table') ? holder : holder?.querySelector(':scope > .table-scroll > table');
  if (!table) return null;
  const cell = el.closest('th,td');
  const row = table.rows[end ? table.rows.length - 1 : 0];
  const edge = row?.cells[end ? row.cells.length - 1 : 0];
  if (!edge) return { table, cell, complete: false };
  if (cell && cell !== edge) return { table, cell, complete: false };
  const gap = document.createRange();
  let complete;
  if (edge.contains(node)) {
    gap.selectNodeContents(edge);
    if (end) gap.setStart(node, offset); else gap.setEnd(node, offset);
    complete = gap.collapsed || (!gap.toString() &&
      !gap.cloneContents().querySelector('img,br,input,textarea,svg,math,eq,eqn'));
  } else {
    gap.setStart(node, offset);
    gap.collapse(true);
    const side = gap.comparePoint(edge, end ? edge.childNodes.length : 0);
    complete = end ? side <= 0 : side >= 0;
  }
  return { table, cell, complete };
}

// Clipboard selections may start or end partway through a cell. Keep real
// pipes in the text and separate visible columns/rows for spreadsheet paste.
export function tableCopyEdges(range) {
  return [selectionEdge(range.startContainer, range.startOffset, false),
    selectionEdge(range.endContainer, range.endOffset, true)];
}

export function selectedCellText(table, range) {
  const rows = [];
  for (const row of table.rows) {
    if (!range.intersectsNode(row)) continue;
    const cells = [];
    for (const cell of row.cells) {
      if (!range.intersectsNode(cell)) continue;
      const part = document.createRange();
      part.selectNodeContents(cell);
      if (cell.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset);
      if (cell.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset);
      const fragment = part.cloneContents();
      for (const br of fragment.querySelectorAll('br')) br.replaceWith('\n');
      cells.push(fragment.textContent);
    }
    if (cells.length) rows.push(cells.join('\t'));
  }
  return rows.join('\n');
}

export function tableSelection(range) {
  const [start, end] = tableCopyEdges(range);
  if ((!start && !end) || (start?.cell && start.cell === end?.cell)) return null;
  return { start: start?.table, end: end?.table, blocked: start?.complete === false || end?.complete === false };
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function escapeCellCharacter(c) {
  return c === '|' ? '\\|' : c === '\n' ? '<br>' : c === '\\' ? '&#92;' : c;
}

export function encodeCellText(text) {
  return text.replace(/\r\n?/g, '\n').replace(/[|\n\\]/g, escapeCellCharacter);
}

// Cell editors occupy a single rendered text run. Cross a style boundary by
// one visible character, even when its Markdown spelling is several code units.
export function nextCellRun(field, cell, region, forward) {
  const entries = inlineRuns(cell, field.raw);
  const index = entries.findIndex(entry => entry.node === region.originalText);
  const adjacent = index >= 0 && entries[index + (forward ? 1 : -1)];
  if (!adjacent) return null;
  const segments = graphemes.segment(adjacent.node.data);
  const gap = forward ? field.raw.slice(entries[index].end, adjacent.start)
    : field.raw.slice(adjacent.end, entries[index].start);
  // Crossing an explicit line break consumes the arrow on its own.
  const lineBreak = /<br\s*\/?\s*>/i.test(gap);
  const last = adjacent.node.length;
  const offset = forward ? (lineBreak ? 0 : segments.containing(0).segment.length)
    : (lineBreak ? last : segments.containing(last - 1).index);
  return field.start + adjacent.boundaries[offset];
}

export function tableCellAt(model, paper, pos) {
  let lo = 0, hi = model.offsets.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (model.offsets[mid] <= pos) lo = mid; else hi = mid;
  }
  let row = paper.querySelector('tr[data-table-line="' + lo + '"]');
  if (!row) row = paper.querySelector('thead > tr[data-table-line="' + (lo - 1) + '"]');
  if (!row) return null;
  // The alignment row has no visual row. Undo or a source-mode caret on
  // that line belongs to the corresponding header cell.
  const spans = fields(model, { dataset: { tableLine: lo }, cells: row.cells });
  const index = spans.findIndex((p, i) => pos <= p.start + p.raw.length ||
    (i + 1 < spans.length && pos < spans[i + 1].start));
  return row.cells[Math.min(row.cells.length - 1, index < 0 ? row.cells.length - 1 : index)];
}

export function cellRegion(model, cell, pos) {
  const field = fields(model, cell.parentElement)[cell.cellIndex];
  const hit = inlineAt(cell, field.raw, pos - field.start);
  const start = field.start + (hit?.start ?? field.raw.length);
  let raw = hit ? field.raw.slice(hit.start, hit.end) : '';
  let points = hit ? hit.boundaries.map(n => n - hit.start) : [0];
  const slot = document.createElement('span');
  slot.className = 'cell-edit';
  if (hit) hit.node.replaceWith(slot); else cell.append(slot);
  const region = {
    start, end: start + raw.length, slot, cell, originalText: hit?.node, value: hit?.node.data ?? '',
    sourcePosition(i) { return start + (points[i] ?? raw.length); },
    viewPosition(n) {
      const i = points.findIndex(v => v >= n - start);
      if (i < 0 || i >= this.value.length) return this.value.length;
      return i === 0 ? 0 : graphemes.segment(this.value).containing(i).index;
    },
    rewrite(value) {
      const delta = replacement(this.value, value);
      const a = points[delta.start], b = points[delta.end];
      const encoded = [], added = [];
      let size = a;
      for (let i = 0; i < delta.insert.length; i++) {
        const escaped = escapeCellCharacter(delta.insert[i]);
        encoded.push(escaped); size += escaped.length; added.push(size);
      }
      raw = raw.slice(0, a) + encoded.join('') + raw.slice(b);
      points = [...points.slice(0, delta.start + 1), ...added, ...points.slice(delta.end + 1).map(n => n + size - b)];
      if (field.prefix) {
        raw = field.prefix + raw + field.suffix;
        points = points.map(n => n + field.prefix.length);
        field.prefix = '';
      }
      this.value = value;
      return raw;
    }
  };
  return region;
}
