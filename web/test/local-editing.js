import assert from 'node:assert/strict';

export async function checkLocalEditing(page, send, snapshot) {
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  const message = () => page.evaluate(() => window.records.findLast(r => r.type === 'change'));
  await send({ type: 'load', text: '保存起点' });
  await page.getByText('保存起点', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('一');
  assert.deepEqual(await message(), { type: 'change', modified: true });
  await send({ type: 'saveSnapshot', token: 'save-point' });
  await page.keyboard.insertText('二');
  await send({ type: 'saved' });
  assert.equal((await message()).modified, true);
  await send({ type: 'command', id: 'undo' });
  assert.deepEqual(await message(), { type: 'change', modified: false });
  assert.equal(await snapshot(), '保存起点一');
  await send({ type: 'command', id: 'undo' });
  assert.equal((await message()).modified, true);
  await send({ type: 'command', id: 'redo' });
  assert.equal((await message()).modified, false);
  // Reading a snapshot after an edit is not a successful disk commit.
  await page.keyboard.insertText('三');
  await send({ type: 'saveSnapshot', token: 'save-failed' });
  await send({ type: 'command', id: 'undo' });
  assert.equal((await message()).modified, false);
  // Save As can acknowledge an older document if input finishes between
  // taking the snapshot and replacing a slow network file.
  const originalPath = '![图](a.png)', movedPath = '![图](../a.png)';
  const captured = 'pin\r\n\r\n' + originalPath + '\r\n\r\n保留正文';
  const at = captured.indexOf('a.png');
  const changes = [{ start: at, end: at + 5, insert: '../a.png' }];
  const relocated = captured.replace(originalPath, movedPath);
  for (const [from, to] of [['pin', '拼'], ['a.png', '换图.png'], ['保留正文', '仍然保留'],
    ['a.png', 'https://example.org/other.jpg']]) {
    // A renamed file keeps its directory. A completely new URL supersedes it.
    const expected = relocated.replace(to.startsWith('https:') ? '../a.png' : from, to);
    await send({ type: 'load', text: captured, source: true });
    await send({ type: 'moveSnapshot', token: 'old-paths' });
    await page.locator('#source').evaluate((el, word) => {
      el.focus();
      const start = el.value.indexOf(word);
      el.setSelectionRange(start, start + word.length);
    }, from);
    await page.keyboard.insertText(to);
    await send({ type: 'saved', changes });
    assert.equal(await snapshot(), expected);
    assert.equal((await message()).modified, true);
    await send({ type: 'command', id: 'undo' });
    assert.equal(await snapshot(), relocated);
    assert.equal((await message()).modified, false);
    await send({ type: 'command', id: 'redo' });
    assert.equal(await snapshot(), expected);
  }
  const original = ['编辑第一段', '编辑第二段', '下一段', '![图片](<../插图/a%23 b.png>)', '~~~js\nconst a = 1;\n~~~',
    ...Array.from({ length: 130 }, (_, i) => '第 ' + i + ' 段 **备注**')].join('\r\n\r\n');
  await send({ type: 'load', text: original });
  const nodes = await page.locator('#paper').evaluateHandle(root => [
    root.querySelector('img'), root.querySelector('pre'), root.lastElementChild
  ]);
  const preserved = async action => assert.equal(await nodes.evaluate(list => list.every(el => el?.isConnected)), true, action);
  await page.getByText('编辑第一段', { exact: true }).click();
  await page.getByText('编辑第二段', { exact: true }).click();
  await preserved('moving focus must not reload an unrelated image or code block');
  await page.keyboard.press('End');
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const text of ['pin', '拼', '拼音']) await cdp.send('Input.imeSetComposition',
      { text, selectionStart: text.length, selectionEnd: text.length });
    await cdp.send('Input.insertText', { text: '拼音' });
  } finally { await cdp.detach(); }
  await page.keyboard.insertText('，继续。');
  await preserved('Chinese input and punctuation');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('新段');
  await preserved('insert paragraph');
  assert.equal(await snapshot(), original.replace('编辑第二段\r\n\r\n', '编辑第二段拼音，继续。\r\n\r\n新段\r\n'));
  await page.locator('#paper pre').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('// 测试');
  assert.ok((await snapshot()).includes('const a = 1;// 测试'));
  await page.keyboard.press('Escape');
  await nodes.dispose();
  // Re-rendering a changed block preserves the destinations of reference links.
  await send({ type: 'load', text: '标题\n\n[资料][a]\n\n[a]: old.md' });
  await page.getByText('标题', { exact: true }).click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('二');
  await page.getByText('资料', { exact: true }).click();
  assert.equal(await page.locator('#paper a').getAttribute('href'), 'old.md');
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  console.log('Passed unrelated DOM preservation through focus changes, IME, punctuation and paragraph insertion.');
}
