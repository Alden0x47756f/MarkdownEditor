import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentText, lineOffsets, normalize, replacement, textareaEdit } from '../src/model.js';

test('moving a document changes image paths without consuming undo or redo', () => {
  const doc = new DocumentText();
  doc.load('前😀\r\n![甲](a.png)\n后');
  const suffix = '\n![乙](b.png)';
  doc.replace(doc.text.length, doc.text.length, suffix);
  const at = doc.text.indexOf('后');
  doc.replace(at, at, '备注');
  doc.replace(0, 1, '首');
  doc.history(false);
  const moves = ['b.png', 'a.png'].map(path => {
    const start = doc.text.indexOf(path);
    return { start, end: start + path.length, insert: '../' + path };
  });
  assert.deepEqual(doc.relocate(moves, [at, at + 2]), [at + 3, at + 5]);
  const saved = '前😀\r\n![甲](../a.png)\n备注后\n![乙](../b.png)';
  assert.equal(doc.text, saved);
  doc.history(true);
  assert.equal(doc.text, saved.replace('前', '首'));
  doc.history(false);
  doc.history(false);
  assert.equal(doc.text, saved.replace('备注', ''));
  doc.history(false);
  assert.equal(doc.text, '前😀\r\n![甲](../a.png)\n后');
  assert.equal(doc.historySize, 0);
  doc.history(true);
  doc.history(true);
  assert.equal(doc.text, saved);
});

test('editing part of an image destination before Save As never splices adjacent text', () => {
  const doc = new DocumentText();
  doc.load('![a](a.png) 结束');
  doc.replace(5, 6, 'b');
  doc.relocate([{ start: 5, end: 10, insert: '../b.png' }]);
  doc.history(false);
  assert.equal(doc.text, '![a](../a.png) 结束');
  doc.history(true);
  assert.equal(doc.text, '![a](../b.png) 结束');
});

test('late path changes follow edits and the live caret across a save acknowledgement', () => {
  const doc = new DocumentText();
  const raw = '前\n![图](a.png)\r\n尾';
  const capture = () => ({ text: doc.text, undo: doc.undoStack.at(-1), redo: doc.redoStack.at(-1) });
  for (const op of ['insert', 'undo', 'branch']) {
    doc.load(raw);
    const prefix = '新输入的文字比原来图片所在位置还要长';
    if (op !== 'insert') doc.replace(0, 0, prefix);
    const stamp = capture();
    const start = stamp.text.indexOf('a.png');
    if (op === 'insert') doc.replace(0, 0, prefix);
    else doc.history(false);
    if (op === 'branch') doc.replace(0, 1, '另');
    const caret = doc.text.indexOf('\n');
    const expected = doc.text.replace('a.png', '../a.png');
    const startOfLine = doc.text.startsWith(prefix) ? prefix.length : 0;
    const result = doc.relocateSaved(stamp, [{ start, end: start + 5, insert: '../a.png' }], [startOfLine, caret, doc.text.length]);
    assert.equal(doc.text, expected);
    assert.equal(result.saved, stamp.text.replace('a.png', '../a.png'));
    assert.deepEqual(result.positions, [startOfLine, caret, expected.length], op);
    doc.history(op === 'undo');
    assert.equal(doc.text, op === 'branch' ? raw.replace('a.png', '../a.png') : result.saved);
    doc.history(op !== 'undo');
    assert.equal(doc.text, expected);
  }
});

test('Save As maps deleted images on both history branches and keeps older edits aligned', () => {
  const doc = new DocumentText();
  doc.load('![a](a.png)\r\n末尾');
  doc.replace(doc.text.length, doc.text.length, '字');
  assert.deepEqual(doc.relocationHistory(), []);
  doc.replace(0, 11, '');
  doc.replace(doc.text.length, doc.text.length, '![b](b.png)');
  doc.history(false);
  assert.deepEqual(doc.relocationHistory().map(branch => branch.steps.map(step => step.insert)),
    [['![a](a.png)'], ['![b](b.png)']]);
  doc.relocate([], [], [
    { undo: true, depth: 0, start: 5, end: 10, insert: '../a.png' },
    { undo: false, depth: 0, start: 5, end: 10, insert: '../b.png' },
  ]);
  doc.history(true);
  assert.equal(doc.text, '\r\n末尾字![b](../b.png)');
  doc.history(false);
  doc.history(false);
  assert.equal(doc.text, '![a](../a.png)\r\n末尾字');
  doc.history(false);
  assert.equal(doc.text, '![a](../a.png)\r\n末尾');
  assert.equal(doc.historySize, 0);
  doc.history(true);
  doc.history(true);
  assert.equal(doc.text, '\r\n末尾字');
});

test('a replacement never places history carets between UTF-16 halves or CR and LF', () => {
  assert.deepEqual(replacement('a😀b', 'a😁b'), {start: 1, end: 3, insert: '😁'});
  assert.deepEqual(replacement('a\r\nb', 'a\nb'), {start: 1, end: 3, insert: '\n'});
});

test('cancelled composition leaves the redo stack intact', () => {
  const doc = new DocumentText();
  doc.load('甲乙');
  doc.replace(1, 2, '丙');
  doc.history(false);
  doc.beginComposition();
  doc.replace(1, 2, 'p');
  doc.replace(1, 2, 'pin');
  doc.endComposition(false);
  assert.equal(doc.text, '甲乙');
  assert.equal(doc.history(false), null);
  assert.equal(doc.history(true), 2);
  assert.equal(doc.text, '甲丙');
});

test('edits preserve original mixed line endings and UTF-16 surrogate pairs', () => {
  const file = '第一行\r\n第二😀\n第三行\r结尾';
  const value = normalize(file).replace('第二😀', '新😀🙂');
  const { start, end, insert } = textareaEdit(file, value, '\r\n');
  const text = new DocumentText();
  text.load(file);
  text.replace(start, end, insert);
  assert.equal(text.text, '第一行\r\n新😀🙂\n第三行\r结尾');
  text.history(false);
  assert.equal(text.text, file);
  text.history(true);
  assert.equal(text.text, '第一行\r\n新😀🙂\n第三行\r结尾');
});

test('line start mapping includes final empty line and lone CR', () => {
  assert.deepEqual(lineOffsets('a\r\nb\rc\nd\n'), [0, 3, 5, 7, 9]);
});

test('replacement newlines adopt adjacent original convention', () => {
  const file = 'one\r\ntwo\nend';
  const patch = textareaEdit(file, 'o\nne\ntwo\nend');
  assert.equal(file.slice(0, patch.start) + patch.insert + file.slice(patch.end), 'o\r\nne\r\ntwo\nend');
});

test('native edits keep the actual caret boundary among repeated characters', () => {
  assert.deepEqual(replacement('😀😀', '😀', 0), { start: 0, end: 2, insert: '' });
  assert.deepEqual(replacement('ababa', 'abababa', 3), { start: 1, end: 1, insert: 'ba' });
  const raw = 'A\r\n\n\r\nB';
  assert.deepEqual(textareaEdit(raw, 'A\n\nB', '\n', false, 1), { start: 1, end: 3, insert: '' });
  assert.deepEqual(textareaEdit(raw, 'A\n\nB', '\n', false, 2), { start: 3, end: 4, insert: '' });
});

test('joining a lone CR to a lone LF preserves both logical line breaks', () => {
  for (const [text, first, last, insert] of [
    ['A\rB\nC', 2, 3, ''], ['A\rB', 2, 2, '\n'], ['A\nB', 1, 1, '\r'],
    ['A\rB\nC', 2, 3, '\nX\r']
  ]) {
    const doc = new DocumentText();
    doc.load(text);
    const expected = normalize(text.slice(0, first)) + normalize(insert) + normalize(text.slice(last));
    doc.replace(first, last, insert);
    assert.equal(normalize(doc.text), expected);
    doc.history(false);
    assert.equal(doc.text, text);
    doc.history(true);
    assert.equal(normalize(doc.text), expected);
  }
});
