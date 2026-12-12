import blockNames from 'markdown-it/lib/common/html_blocks.mjs';
import { markdownOptions } from './markdown-options.js';

const quote = /^[ \t]*>[ \t]?/;
const list = /^[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]+/;
const blockTags = new Set([...blockNames, 'script', 'pre', 'style', 'textarea']);

// An unbounded body row can become a heading, list, quote, fence or code
// block on the next parse. Add a pipe only when the first field needs it.
export function needsTablePipe(value, header = false) {
  if (/^(?: {4}| {0,3}\t)/.test(value)) return true;
  if (header) return false;
  const start = value.trimStart();
  if (/^(?:>|(?:#{1,6}|[-+*]|\d{1,9}[.)])(?:[ \t]|$)|~{3,}|\x60{3,}|<[!?])/.test(start)) return true;
  if (!markdownOptions.strict && /^#{1,6}[^#\s]/.test(start)) return true;
  const tag = /^<\/?([a-z0-9]+)(?=\s|\/?>|$)/i.exec(start);
  return !!tag && blockTags.has(tag[1].toLowerCase());
}

export function parseTableRow(line, containers = [], header = false) {
  let pos = 0;
  for (const kind of containers) {
    if (kind === 'LI' && !header) continue;
    const marker = kind === 'LI' ? list : quote;
    pos += marker.exec(line.slice(pos))?.[0].length ?? 0;
  }
  const prefix = line.slice(0, pos) + /^[ \t]*/.exec(line.slice(pos))[0];
  const body = line.slice(prefix.length);
  const last = body.trimEnd().length;
  const bars = [];
  // GFM first splits on pipes that are not immediately preceded by a backslash.
  // Inline code, links and emphasis are parsed only after this pass.
  for (let i = 0; i < last; i++) if (body[i] === '|' && body[i - 1] !== '\\') bars.push(i);
  const leading = bars[0] === 0;
  const trailing = bars.at(-1) === last - 1;
  let start = leading ? 1 : 0;
  const cells = [];
  for (const bar of bars.slice(leading ? 1 : 0)) { cells.push(body.slice(start, bar)); start = bar + 1; }
  if (!trailing) cells.push(body.slice(start, last));
  return { prefix, body, cells, leading, trailing, end: prefix.length + last };
}

function displayWidth(text) {
  let width = 0;
  for (const c of text) {
    if (/\p{M}|[\u200d\ufe0e\ufe0f]/u.test(c)) continue;
    width += /[\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60]|\p{Extended_Pictographic}|\p{Script=Han}/u.test(c) ? 2 : 1;
  }
  return width;
}

export class TableGrid {
  constructor(raw, width, defaultEol, containers) {
    this.width = width;
    this.listHeader = containers?.includes('LI');
    const physical = [];
    for (const match of raw.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g)) {
      if (!match[0]) continue;
      physical.push({ ...parseTableRow(match[1], containers, physical.length === 0), eol: match[2] });
    }
    this.lastEol = physical.at(-1).eol;
    this.newline = physical[0].eol || defaultEol;
    const [header, divider, ...body] = physical;
    this.originalHeader = header;
    this.divider = divider;
    this.rows = [header, ...body];
    this.firstPrefix = header.prefix;
    this.continuation = divider.prefix;
  }

  blank() {
    return { prefix: this.continuation, body: null, cells: Array(this.width).fill('  '), eol: this.newline };
  }

  moveRow(from, to) {
    [this.rows[from], this.rows[to]] = [this.rows[to], this.rows[from]];
  }

  columns(change) {
    for (const row of [this.divider, ...this.rows]) {
      const fill = row === this.divider ? ' --- ' : '  ';
      while (row.cells.length < this.width) row.cells.push(fill);
      change(row.cells, fill);
      row.body = null;
    }
  }

  format() {
    const widths = Array(this.width).fill(3);
    for (const row of [this.divider, ...this.rows]) {
      for (let i = 0; i < this.width; i++)
        widths[i] = Math.max(widths[i], Math.min(80, displayWidth((row.cells[i] || '').trim())));
    }
    this.columns((cells) => {
      for (let i = 0; i < this.width; i++) {
        const value = cells[i].trim();
        if (cells === this.divider.cells) {
          const left = value.startsWith(':') ? ':' : '', right = value.endsWith(':') ? ':' : '';
          cells[i] = ' ' + left + '-'.repeat(Math.max(3, widths[i] - left.length - right.length)) + right + ' ';
        } else cells[i] = ' ' + value + ' '.repeat(Math.max(0, widths[i] - displayWidth(value))) + ' ';
      }
    });
  }

  apply(action, row, col, dimensions) {
    let r = row, c = col;
    switch (action) {
      case 'left': case 'center': case 'right':
        this.divider.cells[col] = { left: ' :--- ', center: ' :---: ', right: ' ---: ' }[action];
        this.divider.body = null;
        break;
      case 'above': case 'below':
        r += Number(action === 'below');
        this.rows.splice(r, 0, this.blank());
        break;
      case 'before': case 'after':
        c += Number(action === 'after');
        this.columns((cells, fill) => cells.splice(c, 0, fill));
        this.width++;
        break;
      case 'up': case 'down':
        r += action === 'up' ? -1 : 1;
        if (r < 0 || r >= this.rows.length) return null;
        this.moveRow(row, r);
        break;
      case 'moveLeft': case 'moveRight':
        c += action === 'moveLeft' ? -1 : 1;
        if (c < 0 || c >= this.width) return null;
        this.columns(cells => { [cells[col], cells[c]] = [cells[c], cells[col]]; });
        break;
      case 'deleteRow':
        if (this.rows.length === 1) return null;
        this.rows.splice(row, 1);
        break;
      case 'deleteColumn':
        if (this.width === 1) return null;
        this.columns(cells => cells.splice(col, 1));
        this.width--;
        break;
      case 'resize': {
        const { columns, rows } = dimensions;
        if (columns === this.width && rows === this.rows.length) return null;
        if (rows < this.rows.length) this.rows.length = rows;
        if (columns !== this.width) {
          this.columns((cells, fill) => {
            if (columns < this.width) cells.splice(columns, this.width - columns);
            else cells.splice(this.width, 0, ...Array(columns - this.width).fill(fill));
          });
          this.width = columns;
        }
        while (this.rows.length < rows) this.rows.push(this.blank());
        break;
      }
      case 'format': this.format(); break;
      case 'deleteTable': return { raw: '', row: 0, col: 0 };
      default: return null;
    }
    // GFM pads short body rows and ignores their extra fields. When such a row
    // becomes the header it must have exactly as many fields as the divider.
    const header = this.rows[0];
    if (header !== this.originalHeader && (header.cells.length !== this.width || !header.body?.includes('|'))) {
      this.width = Math.max(this.width, header.cells.length);
      while (header.cells.length < this.width) header.cells.push('  ');
      while (this.divider.cells.length < this.width) this.divider.cells.push(' --- ');
      header.body = this.divider.body = null;
    }
    // Without the leading pipe a promoted row can absorb the enclosing
    // list marker as literal header text and detach the entire table.
    if (this.listHeader && header !== this.originalHeader && !header.leading) header.body = null;
    const physical = [this.rows[0], this.divider, ...this.rows.slice(1)];
    const raw = physical.map((line, i) => {
      // A list marker belongs to the first physical line, including after a header move.
      const prefix = i === 0 ? this.firstPrefix : line.prefix === this.firstPrefix ? this.continuation : line.prefix;
      // A moved header may no longer have table precedence. A path ending
      // in a backslash must not escape a newly appended column separator.
      let text = line.body;
      if (text === null || (i > 1 && line === this.originalHeader && needsTablePipe(text))) {
        text = '|' + line.cells.map(value => value.endsWith('\\') ? value + ' ' : value).join('|') + '|';
      }
      return prefix + text + (i === physical.length - 1 ? this.lastEol : line.eol || this.newline);
    }).join('');
    return { raw, row: Math.min(r, this.rows.length - 1), col: Math.min(c, this.width - 1) };
  }
}
