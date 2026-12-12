import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentText, lineOffsets, normalize, replacement, textareaEdit } from '../src/model.js';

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
