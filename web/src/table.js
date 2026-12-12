import { graphemes, inlineAt, inlineHit } from './inline-hit.js';
import { replacement } from './model.js';
import { needsTablePipe, parseTableRow } from './table-grid.js';

export function tableMarkdown(columns, rows) {
  const line = text => '| ' + Array(columns).fill(text).join(' | ') + ' |';
  return [line(''), line('---'), ...Array(rows - 1).fill(line(''))].join('\n');
}

// Only strip markers that actually contain the table. "1. text" and
// "> text" can also be literal first header cells without an outer pipe.
export function tableContainers(model, table) {
  const first = Number(table.rows[0].dataset.tableLine);
  const containers = [];
  for (let node = table.parentElement; node; node = node.parentElement) {
    if (node.tagName === 'BLOCKQUOTE' ||
        (node.tagName === 'LI' && model.lists.items[node.dataset.listItem]?.line === first)) {
      containers.unshift(node.tagName);
    }
  }
  return containers;
}

// markdown-it exposes physical row numbers. Locate individual fields without
// rewriting the row, including its quote/list prefix, alignment or whitespace.
function fields(model, row, n = Number(row.dataset.tableLine), text = model.text) {
  const base = model.offsets[n];
  // An active cell can grow or gain missing columns before the next layout.
  // Its edits always stay on this row (line breaks are encoded as <br>).
  const end = (model.offsets[n + 1] ?? model.text.length) + (text.length - model.text.length);
  const line = text.slice(base, end).replace(/[\r\n]+$/, '');
  const table = row.closest('table');
  const parsed = parseTableRow(line, tableContainers(model, table), n === Number(table.rows[0].dataset.tableLine));
  let start = parsed.prefix.length + Number(parsed.leading);
  const bounds = [];
  for (const value of parsed.cells) {
    const inset = value.trim() ? value.length - value.trimStart().length : Math.min(1, value.length);
    const text = value.trim();
    bounds.push({ start: base + start + inset, raw: text, prefix: '', suffix: '' });
    start += value.length + 1;
  }
  const count = bounds.length;
  // The two outside pipes are optional in a GFM row, until the first or
  // last field is emptied. Otherwise its separator becomes the outer pipe.
  if (count && !parsed.leading) bounds[0].openLeft = true;
  if (count && !parsed.trailing) bounds[count - 1].openRight = true;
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

export function cellSource(model, cell, text) {
  return fields(model, cell.parentElement, undefined, text)[cell.cellIndex];
}

function cellFrame(field, value, header) {
  const empty = !value.trim();
  const prefix = field.openLeft && (empty || needsTablePipe(value, header)) ? '| ' : '';
  const suffix = field.openRight && empty ? ' |' : '';
  return prefix || suffix ? { prefix, suffix } : null;
}

export function editedCellFrame(model, cell, first, last, delta, value = '') {
  // Avoid splitting a wide table row on ordinary inline keystrokes.
  const header = cell?.tagName === 'TH';
  if (!cell || (value.trim() && !needsTablePipe(value, header))) return null;
  const field = cellSource(model, cell);
  if (!field || first !== field.start || last !== field.start + field.raw.length + delta) return null;
  return cellFrame(field, value, header);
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

function escapeCellCharacter(c, literal) {
  return c === '|' ? '\\|' : c === '\n' ? '<br>' : c === '\\' && !literal ? '&#92;' : c;
}

export function encodeCellText(text, literal) {
  return text.replace(/\r\n?/g, '\n').replace(/[|\n\\]/g, c => escapeCellCharacter(c, literal));
}

export function tableCellAt(model, paper, pos, priorCell, paddedColumn) {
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
  const spans = fields(model, row, lo);
  // Undo or cancelling a shortcut can remove the pipes added for a short
  // row. The column distinguishes the missing fields at the same offset.
  const column = paddedColumn ?? (priorCell?.parentElement?.dataset.tableLine === row.dataset.tableLine
    ? priorCell.cellIndex : undefined);
  if (spans[column]?.prefix && spans[column].start === pos) return row.cells[column];
  const index = spans.findIndex((p, i) => pos <= p.start + p.raw.length ||
    (i + 1 < spans.length && pos < spans[i + 1].start));
  return row.cells[Math.min(row.cells.length - 1, index < 0 ? row.cells.length - 1 : index)];
}

export function cellRegion(model, cell, pos) {
  const field = fields(model, cell.parentElement)[cell.cellIndex];
  const hit = inlineAt(cell, field.raw, pos - field.start);
  const literal = hit?.node.parentElement.closest('code');
  const start = field.start + (hit?.start ?? field.raw.length);
  let raw = hit ? field.raw.slice(hit.start, hit.end) : '';
  const rest = field.raw.slice(start - field.start + raw.length);
  let points = hit ? hit.boundaries.map(n => n - hit.start) : [0];
  const slot = document.createElement('span');
  slot.className = 'cell-edit';
  if (hit) hit.node.replaceWith(slot); else cell.append(slot);
  const region = {
    start, end: start + raw.length, slot, cell, originalText: hit?.node, value: hit?.node.data ?? '',
    get needsCellPadding() { return !!field.prefix; },
    sourcePosition(i) { return start + (points[i] ?? raw.length); },
    viewPosition(n) {
      const i = points.findIndex(v => v >= n - start);
      if (i < 0 || i >= this.value.length) return this.value.length;
      return i === 0 ? 0 : graphemes.segment(this.value).containing(i).index;
    },
    rewrite(value, eol, caret) {
      const delta = replacement(this.value, value, caret);
      const a = points[delta.start], b = points[delta.end];
      const encoded = [], added = [];
      let size = a;
      for (let i = 0; i < delta.insert.length; i++) {
        const escaped = escapeCellCharacter(delta.insert[i], literal);
        encoded.push(escaped); size += escaped.length; added.push(size);
      }
      raw = raw.slice(0, a) + encoded.join('') + raw.slice(b);
      points = [...points.slice(0, delta.start + 1), ...added, ...points.slice(delta.end + 1).map(n => n + size - b)];
      if (start === field.start && (field.openLeft || field.openRight)) {
        const frame = cellFrame(field, raw.slice(points[0]) + rest, cell.tagName === 'TH');
        if (frame?.prefix) { field.prefix = frame.prefix; field.openLeft = false; }
        if (frame?.suffix) { field.suffix = frame.suffix; field.openRight = false; }
      }
      if (field.prefix || field.suffix) {
        raw = field.prefix + raw + field.suffix;
        points = points.map(n => n + field.prefix.length);
        field.prefix = field.suffix = '';
      }
      this.value = value;
      return raw;
    }
  };
  return region;
}
