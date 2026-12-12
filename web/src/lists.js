import { replacement } from './model.js';
import { spacedMarker } from './editor-preferences.js';

const markerLine = /^((?:[ \t]*>[ \t]?)*)([ \t]*)([-+*]|\d{1,9}[.)])([ \t]+|$)/;
const taskStart = /^\[([ xX])\](?:[ \t]+|$)/;
const eolAtEnd = /(?:\r\n|\r|\n)$/;

export function listModel(tokens, text, offsets) {
  const items = [], parts = [], stack = [], lists = [];
  const continuationLines = new Set();
  let root;
  const lineEnd = line => {
    const end = offsets[line + 1] ?? text.length;
    return end - (text.slice(Math.max(offsets[line], end - 2), end).match(eolAtEnd)?.[0].length || 0);
  };
  // An indented, still-empty continuation has no inline token in CommonMark.
  // Keep its source position and its visual row together, even after a redraw.
  function addContinuations(item, first, after, nextParagraph) {
    const minimum = width(item.indent) + item.afterMarker - item.marker;
    let paragraph = false;
    for (let line = first; line < offsets.length; line++) {
      const end = lineEnd(line);
      const raw = text.slice(offsets[line], end);
      if (raw.trimEnd() === item.quote.trimEnd() && (!raw.startsWith(item.quote) ||
          width(raw.slice(item.quote.length)) < minimum)) {
        if (paragraph) break;
        paragraph = true;
        continue;
      }
      const indent = raw.slice(item.quote.length);
      if (!raw.startsWith(item.quote) || !/^[ \t]+$/.test(indent) || width(indent) < minimum) break;
      // Written paragraphs already express their separator, including one
      // made of spaces. Only materialize additional, independently empty rows.
      if (line + 1 === nextParagraph && !paragraph) break;
      const part = { id: parts.length, item, start: end, end, line, continuation: true, paragraph };
      parts.push(part); item.parts.push(part);
      continuationLines.add(line);
      item.root.map[1] = Math.max(item.root.map[1], line + 1);
      item.last = Math.max(item.last, line + 1);
      after.meta ??= {};
      after.meta.continuations ??= [];
      after.meta.continuations.push({ id: part.id, paragraph });
      paragraph = false;
    }
  }
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token.level === 0 && token.map) root = token;
    if (token.type === 'bullet_list_open' || token.type === 'ordered_list_open') {
      if (token.type === 'ordered_list_open' && lists.length > 0) {
        token.attrSet('type', lists.length === 1 ? 'I' : 'a');
      }
      lists.push({ members: [], start: Number(token.attrGet('start') || 1) });
    } else if (token.type === 'bullet_list_close' || token.type === 'ordered_list_close') lists.pop();
    else if (token.type === 'list_item_close') stack.pop();
    else if (token.type === 'list_item_open') {
      const [line,last] = token.map;
      const parent = stack.at(-1);
      const base = parent?.line === line ? parent.bodyStart : offsets[line];
      const raw = text.slice(base, lineEnd(line));
      const match = markerLine.exec(raw);
      if (!match) { stack.push(null); continue; }
      const list = lists.at(-1);
      const task = taskStart.exec(raw.slice(match[0].length));
      const marker = base + match[1].length + match[2].length;
      const afterMarker = base + match[0].length;
      const item = { id: items.length, line, last, lineEnd: lineEnd(line), quote: match[1], indent: match[2],
        marker, symbol: match[3], afterMarker, bodyStart: afterMarker + (task?.[0].length || 0),
        task: task ? task[1] : null, parent, list, previous: list.members.at(-1), depth: stack.length + 1,
        ordinal: list.start + list.members.length,
        token, root, parts: [] };
      token.attrSet('data-list-item', String(item.id));
      items.push(item); stack.push(item); list.members.push(item);
      if (task) token.attrJoin('class', 'task');
    } else if (token.type === 'inline') {
      const item = stack.at(-1);
      if (!item || !['paragraph_open', 'heading_open'].includes(tokens[i-1]?.type)) continue;
      const [first, last] = token.map;
      const firstBody = first === item.line;
      const row = text.slice(offsets[first], lineEnd(first));
      const start = firstBody ? item.bodyStart : offsets[first] + (/^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(row)[0].length);
      const part = { id: parts.length, item, start, end: lineEnd(last - 1) };
      item.parts.push(part); parts.push(part);
      let check = null;
      if (firstBody && item.task !== null) {
        const head = token.children[0];
        if (head?.type === 'text') head.content = head.content.replace(taskStart, '');
        check = new token.constructor('task_indicator', '', 0);
        check.meta = item.task !== ' ';
      }
      const open = new token.constructor('list_text_open', 'span', 1);
      open.attrSet('data-list-part', String(part.id));
      token.children.unshift(...(check ? [check, open] : [open]));
      token.children.push(new token.constructor('list_text_close', 'span', -1));
      const next = tokens[i + 2];
      addContinuations(item, last, tokens[i + 1], next?.type === 'paragraph_open' ? next.map[0] : null);
    }
  }
  // markdown-it omits the paragraph entirely for an empty list item.
  for (const item of items) {
    if (item.parts.some(part => part.start === item.bodyStart)) continue;
    if (item.bodyStart !== item.lineEnd) continue;
    const part = { id: parts.length, item, start: item.bodyStart, end: item.bodyStart };
    parts.push(part); item.parts.unshift(part);
    item.token.meta = { emptyPart: part.id };
    addContinuations(item, item.line + 1, item.token);
  }
  for (const item of items) {
    if (item.previous && !continuationLines.has(item.line - 1) &&
        text.slice(offsets[item.line - 1], lineEnd(item.line - 1)).trimEnd() === item.quote.trimEnd()) {
      item.token.attrJoin('class', 'list-item-separated');
    }
  }
  return { items, parts, continuationLines, orderedParts: [...parts].sort((a, b) => a.start - b.start) };
}

export function listRowAt(model, position) {
  const part = model.lists.parts.find(p => p.start <= position && position <= p.end);
  if (part) return part;
  const item = model.lists.items.findLast(item => model.offsets[item.line] <= position && position <= item.bodyStart);
  if (item) return item.parts[0];
}

export class ListRun {
  constructor(hit, base, text) {
    this.start = base + hit.start;
    this.originalText = hit.node;
    this.raw = text.slice(this.start, base + hit.end);
    this.value = hit.node.data;
    this.offsets = hit.boundaries.map(n => n - hit.start);
  }
  sourcePosition(index) { return this.start + (this.offsets[index] ?? this.raw.length); }
  viewPosition(offset) {
    const index = this.offsets.findIndex(value => value >= offset - this.start);
    return index < 0 ? this.value.length : index;
  }
  rewrite(value, eol, caret) {
    const delta = replacement(this.value, value, caret);
    const first = this.offsets[delta.start], last = this.offsets[delta.end];
    const offsets = this.offsets.slice(0, delta.start + 1);
    let inserted = '';
    for (let i = 0; i < delta.insert.length; i++) {
      inserted += delta.insert[i] === '\n' ? eol : delta.insert[i];
      offsets.push(first + inserted.length);
    }
    this.raw = this.raw.slice(0, first) + inserted + this.raw.slice(last);
    this.offsets = offsets.concat(this.offsets.slice(delta.end + 1).map(n => n + inserted.length - (last - first)));
    this.value = value;
    return this.raw;
  }
}

function width(prefix) { return [...prefix].reduce((n, ch) => ch === '\t' ? n + 4 - n % 4 : n + 1, 0); }
function rowEnd(text, offsets, last) {
  const end = offsets[last] ?? text.length;
  return end - (text.slice(Math.max(0, end - 2), end).match(eolAtEnd)?.[0].length || 0);
}

export function listIndent(model, item, out, start, end, indent = 2, ones = false) {
  const { text, offsets } = model;
  if (item.parent?.line === item.line) return null;
  let delta;
  if (out) {
    if (!item.parent) return null;
    delta = width(item.parent.indent) - width(item.indent);
  } else {
    if (!item.previous || item.depth >= 3 || model.lists.items.some(
      other => other.depth >= 3 && other.line >= item.line && other.line < item.last)) return null;
    const sibling = item.previous;
    delta = width(sibling.indent) + Math.max(indent, sibling.symbol.length + 1, sibling.afterMarker - sibling.marker) - width(item.indent);
  }
  if (delta === 0) return null;
  const edits = [];
  const ordered = /^\d/.test(item.symbol);
  let newOrdinal = 1;
  if (ordered) {
    if (out) newOrdinal = /^\d/.test(item.parent.symbol) ? item.parent.ordinal + 1 : 1;
    else {
      const lastChild = model.lists.items.findLast(child => child.parent === item.previous);
      if (lastChild?.symbol.at(-1) === item.symbol.at(-1)) newOrdinal = lastChild.ordinal + 1;
      if (item.depth === 2 && newOrdinal > 26) return null;
    }
  }
  for (let line = item.line; line < item.last; line++) {
    const raw = text.slice(offsets[line], rowEnd(text, offsets, line + 1));
    if (!raw.trim() && !model.lists.continuationLines.has(line)) continue;
    const [, quote, indent] = /^((?:[ \t]*>[ \t]?)*)([ \t]*)/.exec(raw);
    const a = offsets[line] + quote.length;
    edits.push({ start: a, end: a + indent.length, insert: ' '.repeat(Math.max(0, width(indent) + delta)) });
    if (line === item.line && ordered) edits.push({ start: item.marker, end: item.marker + item.symbol.length - 1,
      insert: String(ones ? 1 : newOrdinal) });
  }
  if (ordered) {
    // Siblings left behind close the gap. When moving out, following children
    // attach to the moved item, while its new outer siblings shift down by one.
    const siblings = out ? item.parent.list.members : item.list.members;
    for (const sibling of siblings) {
      if (sibling.line < item.last || !/^\d/.test(sibling.symbol)) continue;
      edits.push({ start: sibling.marker, end: sibling.marker + sibling.symbol.length - 1,
        insert: String(ones ? 1 : sibling.ordinal + (out ? 1 : -1)) });
    }
  }
  return batch(text, edits, start, end);
}

// Apply related marker edits in one undo transaction and map the caret with them.
function batch(text, edits, start, end = start) {
  if (!edits.length) return null;
  let chunk = '', cursor = edits[0].start;
  for (const edit of edits) {
    chunk += text.slice(cursor, edit.start) + edit.insert;
    cursor = edit.end;
  }
  const shifted = pos => pos + edits.reduce((sum, e) => sum +
    (pos >= e.end ? e.insert.length - (e.end - e.start) : 0), 0);
  return { start: edits[0].start, end: cursor, insert: chunk, caret: shifted(start), selectionEnd: shifted(end) };
}

export function leaveListItem(model, item, start, eol, options = {}) {
  if (item.parent) return listIndent(model, item, true, start, start, options.indent, options.ones);
  // A blank line prevents Markdown from treating the newly unmarked text
  // as a lazy continuation of the preceding item.
  const line = model.offsets[item.line];
  const prefix = item.previous ? item.quote + eol + item.quote : item.quote;
  const following = item.list.members[item.list.members.indexOf(item) + 1];
  if (following && following.line === item.line + 1) {
    const body = model.text.slice(item.bodyStart, item.lineEnd);
    return { start: line, end: item.lineEnd, insert: prefix + body + eol + item.quote.trimEnd(), caret: line + prefix.length };
  }
  return { start: line, end: item.bodyStart, insert: prefix, caret: line + prefix.length };
}

// After a continuation gets text, a soft break can become part of the
// previous inline token. Use physical lines and ownership, not the lifetime
// of a particular textarea, to find the exact separator to remove.
export function joinListContinuation(model, item, caret, forward) {
  const { text, offsets, lists } = model;
  const line = offsets.findLastIndex(offset => offset <= caret);
  let left = forward ? line : line - 1, right = left + 1;
  const endAt = i => rowEnd(text, offsets, i + 1);
  const blank = i => i > item.line && i < item.last && !lists.continuationLines.has(i) &&
    text.slice(offsets[i], endAt(i)).trimEnd() === item.quote.trimEnd();
  if (forward && blank(right)) right++;
  if (!forward && blank(left)) left--;
  if (left < item.line || right >= item.last || right >= offsets.length) return null;
  const start = endAt(left);
  const content = text.slice(offsets[right], endAt(right));
  const end = offsets[right] + /^(?:[ \t]*>[ \t]?)*[ \t]*/.exec(content)[0].length;
  if (caret !== (forward ? start : end)) return null;
  const owns = at => item.parts.some(part => part.start <= at && part.end >= at);
  if (!owns(start) || !owns(end)) return null;
  return { start, end, insert: '', caret: start };
}

// Delete at the last character joins the next sibling. A blank separator
// takes one keystroke of its own. Preserve nested blocks and task state.
export function joinListSibling(model, item, caret) {
  const { text, offsets } = model;
  const siblings = item.list.members;
  const index = siblings.indexOf(item);
  const next = siblings[index + 1];
  if (!next || item.parts.at(-1)?.end !== caret || next.parts[0]?.start !== next.bodyStart) return null;
  const line = offsets.findLastIndex(at => at <= caret);
  if (rowEnd(text, offsets, line + 1) !== caret) return null;
  if (next.line > line + 1) {
    const start = offsets[line + 1], end = offsets[line + 2];
    return text.slice(start, end).trimEnd() === item.quote.trimEnd() ? { start, end, insert: '', caret } : null;
  }
  if (next.line !== line + 1 || next.task?.toLowerCase() !== item.task?.toLowerCase()) return null;
  const gap = caret === item.bodyStart && !/[ \t]/.test(text[caret - 1]) ? ' ' : '';
  const edits = [{ start: caret, end: next.bodyStart, insert: gap }];
  // Renumber only a sequential run. Lists with repeated 1. markers or
  // manually chosen numbers keep those markers verbatim.
  if (/^\d/.test(next.symbol) && Number.parseInt(next.symbol, 10) === next.ordinal) {
    for (const sibling of siblings.slice(index + 2)) {
      if (Number.parseInt(sibling.symbol, 10) !== sibling.ordinal) break;
      edits.push({ start: sibling.marker, end: sibling.marker + sibling.symbol.length - 1, insert: String(sibling.ordinal - 1) });
    }
  }
  return batch(text, edits, next.bodyStart);
}

export function listEnter(model, part, start, end, eol, mode = 'item', pair = {}, options = {}) {
  const { text, offsets } = model;
  const { closing = '', opening = '' } = pair;
  const { item } = part;
  if (item.parent?.line === item.line) return null;
  const line = offsets.findLastIndex(offset => offset <= start);
  const newline = text.slice(rowEnd(text, offsets, line + 1), offsets[line + 1]).match(/^(?:\r\n|\r|\n)/)?.[0] || eol;
  const continuation = item.quote + item.indent + ' '.repeat(item.afterMarker - item.marker);
  if (mode !== 'item') {
    if (mode === 'line' && part.continuation && !part.paragraph && start === end) {
      const insert = item.quote.trimEnd() + newline + continuation;
      return { start: offsets[line], end, insert, caret: offsets[line] + insert.length };
    }
    const insert = closing + newline + (mode === 'paragraph' ? item.quote.trimEnd() + newline : '') + continuation + opening;
    return { start, end, insert, caret: start + insert.length };
  }
  if (start === end && !text.slice(item.bodyStart, rowEnd(text, offsets, item.last)).trim()) {
    return leaveListItem(model, item, start, newline, options);
  }
  const alphabetic = item.depth === 3 && /^\d/.test(item.symbol);
  const level = alphabetic && item.ordinal >= 26 ? item.parent : item;
  const ordered = /^\d/.test(level.symbol);
  const next = ordered ? (options.ones ? 1 : level.ordinal + 1) + level.symbol.at(-1) : level.symbol;
  const insert = closing + newline + level.quote + level.indent + spacedMarker(next, options) +
    (level.task === null ? '' : '[ ] ') + opening;
  const edits = [{ start, end, insert }];
  // Inserting earlier in a full alphabet moves the displaced z to the parent list.
  const displaced = alphabetic && level === item && item.list.members.find(member => member.ordinal === 26);
  if (ordered) {
    let number = Number.parseInt(next, 10);
    for (const sibling of level.list.members) {
      if (sibling.line <= level.line || (displaced && sibling.line >= displaced.line)) continue;
      const numeral = String(options.ones ? 1 : ++number);
      const old = sibling.symbol.slice(0, -1);
      if (old !== numeral) edits.push({ start: sibling.marker, end: sibling.marker + old.length, insert: numeral });
    }
  }
  if (displaced) {
    const promotion = listIndent(model, displaced, true, start, start, options.indent, options.ones);
    if (promotion) edits.push(promotion);
  }
  const result = batch(text, edits, start);
  result.caret = start + insert.length;
  result.selectionEnd = result.caret;
  return result;
}

export function formatList(model, kind, start, end, options = {}) {
  const { text, offsets } = model;
  const first = offsets.findLastIndex(offset => offset <= start);
  const last = offsets.findLastIndex(offset => offset <= (end > start ? end - 1 : end));
  const byLine = new Map(model.lists.items.map(item => [item.line, item]));
  const edits = [];
  let number = 0;
  for (let line = first; line <= last; line++) {
    const item = byLine.get(line);
    const raw = text.slice(offsets[line], rowEnd(text, offsets, line + 1));
    const prefix = raw.match(/^(?:[ \t]*>[ \t]?)*[ \t]*/)[0];
    const a = item?.marker ?? offsets[line] + prefix.length;
    const z = item?.bodyStart ?? a;
    const symbol = kind === 'orderedList' ? (options.ones ? 1 : ++number) + '.' : options.bulletMarker || '-';
    const marker = spacedMarker(symbol, options) + (kind === 'taskList' ? '[' + (item?.task ?? ' ') + '] ' : '');
    edits.push({ start: a, end: z, insert: marker });
  }
  return batch(text, edits, Math.max(start, edits[0].end), Math.max(end, edits[0].end));
}
