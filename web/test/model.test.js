import test from 'node:test';
import assert from 'node:assert/strict';
import { DocumentText, lineOffsets, normalize, textareaEdit } from '../src/model.js';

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
