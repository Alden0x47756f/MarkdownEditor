export const normalize = text => text.replace(/\r\n?/g, '\n');

export function lineOffsets(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\r' && text[i + 1] === '\n') i++;
    if (text[i] === '\r' || text[i] === '\n') starts.push(i + 1);
  }
  return starts;
}

// A parser line range includes its final newline; an editable range ends before it.
export function contentEnd(text, start, next = text.length) {
  if (next > start && text[next - 1] === '\n') next--;
  if (next > start && text[next - 1] === '\r') next--;
  return next;
}

export function rawIndex(text, index) {
  let cursor = 0;
  for (let count = 0; count < index && cursor < text.length; count++, cursor++) {
    if (text[cursor] === '\r' && text[cursor + 1] === '\n') cursor++;
  }
  return cursor;
}

export function replacement(before, after) {
  let prefix = 0;
  let a = before.length;
  let b = after.length;
  while (prefix < a && prefix < b && before[prefix] === after[prefix]) prefix++;
  while (a > prefix && b > prefix && before[a - 1] === after[b - 1]) { a--; b--; }
  return { start: prefix, end: a, insert: after.slice(prefix, b) };
}

// A textarea exposes LF even when the backing file has mixed Windows/Unix endings.
// Translate just its changed span. Existing line endings around that span survive.
export function textareaEdit(raw, nextValue, preferredEol = '\n') {
  const delta = replacement(normalize(raw), nextValue);
  const start = rawIndex(raw, delta.start);
  const end = rawIndex(raw, delta.end);
  const eol = raw.slice(start, end).match(/\r\n|\r|\n/)?.[0]
    || raw.slice(start).match(/\r\n|\r|\n/)?.[0] || preferredEol;
  return { start, end, insert: delta.insert.replace(/\n/g, eol) };
}

export class DocumentText {
  constructor() { this.load(''); }
  load(text, defaultEol = '\n') {
    this.text = text;
    this.eol = text.match(/\r\n|\r|\n/)?.[0] || defaultEol;
    this.undoStack = [];
    this.redoStack = [];
    this.historySize = 0;
  }
  replace(start, end, insert) {
    const removed = this.text.slice(start, end);
    if (removed === insert) return false;
    const edit = { start, removed, insert };
    this.text = this.text.slice(0, start) + insert + this.text.slice(end);
    this.undoStack.push(edit);
    this.historySize += removed.length + insert.length;
    this.redoStack.length = 0;
    while (this.undoStack.length > 1 && (this.undoStack.length > 1200 || this.historySize > 4 * 1024 * 1024)) {
      const old = this.undoStack.shift();
      this.historySize -= old.removed.length + old.insert.length;
    }
    return true;
  }
  history(redo) {
    const edit = (redo ? this.redoStack : this.undoStack).pop();
    if (!edit) return null;
    (redo ? this.undoStack : this.redoStack).push(edit);
    const old = redo ? edit.removed : edit.insert;
    const next = redo ? edit.insert : edit.removed;
    this.text = this.text.slice(0, edit.start) + next + this.text.slice(edit.start + old.length);
    this.historySize += (redo ? 1 : -1) * (edit.removed.length + edit.insert.length);
    return edit.start + next.length;
  }
}
