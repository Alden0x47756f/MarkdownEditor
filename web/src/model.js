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

export function replacement(before, after, caret = after.length) {
  let prefix = 0;
  let a = before.length;
  let b = after.length;
  // Repeated glyphs can make several patches appear equivalent. A native
  // caret just after typing/deleting disambiguates the changed occurrence.
  const limit = Math.min(a, b, caret - Math.max(0, b - a));
  while (prefix < limit && before[prefix] === after[prefix]) prefix++;
  while (a > prefix && b > prefix && before[a - 1] === after[b - 1]) { a--; b--; }
  const split = (text, i) => i > 0 && i < text.length &&
    /^(?:\r\n|[\uD800-\uDBFF][\uDC00-\uDFFF])$/.test(text.slice(i - 1, i + 1));
  if (split(before, prefix) || split(after, prefix)) prefix--;
  if (split(before, a) || split(after, b)) { a++; b++; }
  return { start: prefix, end: a, insert: after.slice(prefix, b) };
}

// A textarea exposes LF even when the backing file has mixed Windows/Unix endings.
// Translate just its changed span. Existing line endings around that span survive.
export function textareaEdit(raw, nextValue, preferredEol = '\n', retainLineEndings = false, caret) {
  const delta = replacement(normalize(raw), nextValue, caret);
  const start = rawIndex(raw, delta.start);
  const end = rawIndex(raw, delta.end);
  const endings = raw.slice(start, end).match(retainLineEndings ? /\r\n|\r|\n/g : /\r\n|\r|\n/);
  const eol = endings?.[0]
    || raw.slice(start).match(/\r\n|\r|\n/)?.[0] || preferredEol;
  let line = 0;
  const insert = delta.insert.replace(/\n/g, () => retainLineEndings ? endings?.[line++] ?? eol : eol);
  return { start, end, insert };
}

// Apply a non-user change (rebasing an image URL on Save As) through a
// history stack. Work from the current text toward older or future states.
// In each state 'current' is the string that would be replaced by 'other'.
function relocateStack(stack, current, other, at, before, after, from = stack.length - 1) {
  const delta = after.length - before.length;
  for (let i = from; i >= 0; i--) {
    const edit = stack[i], value = edit[current], next = edit[other];
    const end = edit.start + value.length;
    if (at + before.length <= edit.start) {
      edit.start += delta;
    } else if (end <= at) {
      at += next.length - value.length;
    } else {
      // A filename edit in the unchanged suffix can keep its original
      // granularity even after adding/removing parent directories.
      const index = edit.start - at;
      // A replacement URL can share the last letter of the old filename
      // (e.g. .png and .jpg). Never prepend a directory to an absolute URL.
      if (index >= 0 && end <= at + before.length && index + delta >= 0 &&
          (index > 0 || !/^(?:[a-z][\w+.-]*:|[\\/]|#)/i.test(next + before.slice(value.length))) &&
          before.slice(index) === after.slice(index + delta) && next.length + before.length > value.length) {
        before = before.slice(0, index) + next + before.slice(index + value.length);
        after = after.slice(0, index + delta) + next + after.slice(index + delta + value.length);
        edit.start += delta;
        continue;
      }
      // This edit introduced or replaced the URL itself. Include the full
      // destination on both sides and leave the earlier document untouched.
      const left = Math.max(0, index), right = Math.max(0, at + before.length - end);
      edit[current] = value.slice(0, Math.max(0, -index)) + after + value.slice(before.length - index);
      edit[other] = before.slice(0, left) + next + before.slice(before.length - right);
      edit.start = Math.min(edit.start, at);
      break;
    }
  }
}

export class DocumentText {
  constructor() { this.load(''); }
  load(text, defaultEol = '\n') {
    this.text = text;
    this.eol = text.match(/\r\n|\r|\n/)?.[0] || defaultEol;
    this.undoStack = [];
    this.redoStack = [];
    this.historySize = 0;
    this.beforeComposition = null;
  }
  // Native input events expose the current candidate to snapshot requests.
  // Only the final choice belongs in history. Cancellation must not erase
  // a selection or invalidate an existing redo branch.
  beginComposition() {
    this.beforeComposition = this.text;
  }
  endComposition(accept = true, caret, paddedColumn) {
    const before = this.beforeComposition;
    if (before === null) return;
    this.beforeComposition = null;
    if (!accept) { this.text = before; return; }
    if (before !== this.text) {
      const { start, end, insert } = replacement(before, this.text, caret);
      // A composed edit can also materialize the pipes of a short table row.
      const afterCaret = paddedColumn == null || caret == null ? 0 : Math.max(0, start + insert.length - caret);
      this.record(start, before.slice(start, end), insert, afterCaret, paddedColumn);
    }
  }
  replace(start, end, insert, afterCaret = 0) {
    const removed = this.text.slice(start, end);
    if (removed === insert) return false;
    // The two sides are complete lines, even when removing the text between
    // a lone CR and a lone LF. Extend the touching CR so it cannot consume
    // the next line's LF. Store that extra byte in this same undo operation.
    if (this.text[start - 1] === '\r' && insert.startsWith('\n')) insert = '\n' + insert;
    if ((insert.at(-1) ?? this.text[start - 1]) === '\r' && this.text[end] === '\n') insert += '\n';
    this.text = this.text.slice(0, start) + insert + this.text.slice(end);
    if (this.beforeComposition === null) this.record(start, removed, insert, afterCaret);
    return true;
  }
  // Only a cross-directory Save As requests these patches. The host needs the
  // enclosing Markdown to distinguish a restored image from a code example.
  relocationHistory() {
    const branches = [];
    for (const undo of [true, false]) {
      const stack = undo ? this.undoStack : this.redoStack;
      const steps = [];
      let last = 0;
      for (let i = stack.length - 1; i >= 0; i--) {
        const edit = stack[i];
        const insert = undo ? edit.removed : edit.insert;
        const candidate = /!\[|<img\b|\]:/i.test(insert);
        steps.push({ start: edit.start, drop: (undo ? edit.insert : edit.removed).length, insert, candidate });
        if (candidate) last = steps.length;
      }
      if (last) branches.push({ undo, steps: steps.slice(0, last) });
    }
    return branches;
  }
  // A Save As reply names spans in the submitted snapshot. An IME commit,
  // undo or paste can arrive before that reply. Apply the move at its exact
  // history position, then replay the later edits with their adjusted offsets.
  relocateSaved(snapshot, changes, positions, history = []) {
    const before = this.text;
    const live = positions;
    const attached = [];
    const travel = (redo, rewind) => {
      const edit = (redo ? this.redoStack : this.undoStack).at(-1);
      const old = redo ? edit.removed : edit.insert;
      const next = redo ? edit.insert : edit.removed;
      positions = positions.map((pos, i) => {
        // A caret in newly inserted text has no position at snapshot time.
        // Keep it attached to the same edit while its start offset moves.
        if (attached[i]) {
          if (attached[i].edit !== edit) return pos;
          pos = edit.start + Math.max(0, next.length - attached[i].tail);
          attached[i] = null;
          return pos;
        }
        if (pos <= edit.start) return pos;
        if (pos >= edit.start + old.length) return pos + next.length - old.length;
        if (rewind) attached[i] = { edit, tail: edit.start + old.length - pos };
        return edit.start;
      });
      this.history(redo);
    };
    let distance = 0;
    if (before !== snapshot.text) {
      const i = snapshot.undo ? this.undoStack.lastIndexOf(snapshot.undo) : -1;
      const j = this.redoStack.lastIndexOf(snapshot.undo);
      if (!snapshot.undo || i >= 0) distance = this.undoStack.length - 1 - i;
      else if (j >= 0) distance = j - this.redoStack.length;
      for (let n = 0; n < Math.abs(distance); n++) travel(distance < 0, true);
    }
    let saved;
    if (this.text === snapshot.text) {
      // A new edit replaces the redo branch. Never use its old depth indices.
      const valid = history.filter(h => {
        const stack = h.undo ? this.undoStack : this.redoStack;
        return stack.at(-1) === (h.undo ? snapshot.undo : snapshot.redo) && h.depth < stack.length;
      });
      positions = this.relocate(changes, positions, valid);
      saved = this.text;
    }
    for (let n = 0; n < Math.abs(distance); n++) travel(distance > 0, false);
    if (saved === undefined) {
      // If the branch was discarded, rebase only paths wholly outside the
      // changed span. Leave ambiguous text alone and keep the document dirty.
      const copy = new DocumentText();
      copy.load(snapshot.text);
      copy.relocate(changes);
      saved = copy.text;
      const edit = replacement(snapshot.text, before);
      const delta = before.length - snapshot.text.length;
      const safe = changes.flatMap(c => c.end <= edit.start ? [c] : c.start >= edit.end ?
        [{ ...c, start: c.start + delta, end: c.end + delta }] : []);
      positions = this.relocate(safe, live);
    }
    return { saved, positions };
  }
  relocate(changes, positions = [], history = []) {
    this.endComposition();
    // Start with the oldest restoration. Its offsets still refer to the
    // original document. Newer changes then move these edits along with it.
    for (const { undo, depth, start, end, insert } of history) {
      const stack = undo ? this.undoStack : this.redoStack;
      const i = stack.length - 1 - depth;
      const other = undo ? 'removed' : 'insert';
      const edit = stack[i], value = edit[other];
      relocateStack(stack, undo ? 'insert' : 'removed', other, edit.start + start,
        value.slice(start, end), insert, i - 1);
      edit[other] = value.slice(0, start) + insert + value.slice(end);
    }
    // Positions are UTF-16 offsets in the pre-save document. Walk from the
    // end so earlier image ranges remain valid, even for mixed line endings.
    let tail = this.text.length;
    const pieces = [];
    for (const { start, end, insert } of changes) {
      const before = this.text.slice(start, end);
      if (insert === before) continue;
      relocateStack(this.undoStack, 'insert', 'removed', start, before, insert);
      relocateStack(this.redoStack, 'removed', 'insert', start, before, insert);
      const delta = insert.length - before.length;
      positions = positions.map(pos => pos <= start ? pos : pos >= end ? pos + delta
        : Math.max(start, pos + delta));
      pieces.push(this.text.slice(end, tail), insert);
      tail = start;
    }
    pieces.push(this.text.slice(0, tail));
    this.text = pieces.reverse().join('');
    this.historySize = this.undoStack.reduce((sum, edit) => sum + edit.removed.length + edit.insert.length, 0);
    return positions;
  }
  // A shortcut inserts an empty pair so its exact location is visible. Once
  // the next edit fills or cancels it, undo should restore the original line,
  // not an empty Markdown construct (four stars alone are a thematic break).
  finishPlaceholder(pair) {
    const edit = this.undoStack.at(-1);
    if (!pair || this.undoStack.at(-2) !== pair) return;
    const offset = edit.start - pair.start;
    if (offset < 0 || offset + edit.removed.length > pair.insert.length) return;
    const suffix = pair.insert.slice(offset + edit.removed.length);
    const insert = pair.insert.slice(0, offset) + edit.insert + suffix;
    this.undoStack.length -= 2;
    this.historySize -= pair.removed.length + pair.insert.length + edit.removed.length + edit.insert.length;
    if (insert !== pair.removed)
      this.record(pair.start, pair.removed, insert, suffix.length + (edit.afterCaret || 0), pair.paddedColumn);
  }
  record(start, removed, insert, afterCaret = 0, paddedColumn) {
    const edit = { start, removed, insert };
    // A generated trailing separator belongs to this edit, but the next
    // character after a redo still belongs before that separator.
    if (afterCaret) edit.afterCaret = afterCaret;
    if (paddedColumn != null) edit.paddedColumn = paddedColumn;
    this.undoStack.push(edit);
    this.historySize += removed.length + insert.length;
    this.redoStack.length = 0;
    while (this.undoStack.length > 1 && (this.undoStack.length > 1200 || this.historySize > 4 * 1024 * 1024)) {
      const old = this.undoStack.shift();
      this.historySize -= old.removed.length + old.insert.length;
    }
  }
  history(redo) {
    this.endComposition();
    const edit = (redo ? this.redoStack : this.undoStack).pop();
    if (!edit) return null;
    (redo ? this.undoStack : this.redoStack).push(edit);
    const old = redo ? edit.removed : edit.insert;
    const next = redo ? edit.insert : edit.removed;
    this.text = this.text.slice(0, edit.start) + next + this.text.slice(edit.start + old.length);
    this.historySize += (redo ? 1 : -1) * (edit.removed.length + edit.insert.length);
    return edit.start + next.length - (redo ? edit.afterCaret || 0 : 0);
  }
}
