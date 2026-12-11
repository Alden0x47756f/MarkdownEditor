import assert from 'node:assert/strict';

export async function checkSelectAll(page, send, snapshot) {
  const markdown = ['---', 'title: 单位', '---', '', '## 标题', '',
    '- [x] **任务**', '', '| 列 |', '| --- |', '| 值 |', '',
    '```js', 'hello()', '```', '', '---', '', '[尾部引用]: ./资料.md', ''].join('\r\n');
  const select = () => page.keyboard.press('Control+a');
  const command = id => send({ type: 'command', id });
  for (const selector of ['h2', 'strong', 'td', 'pre[data-fence]']) {
    await send({ type: 'load', text: markdown });
    await page.locator('#paper ' + selector).click();
    await select();
    const selection = await page.locator('#paper').evaluate(p => {
      const range = getSelection().getRangeAt(0);
      return [range.startContainer.nodeName, range.startOffset, range.endContainer.nodeName,
        range.endOffset, p.childNodes.length, getSelection().toString()];
    });
    assert.deepEqual(selection.slice(0, 4), ['ARTICLE', 0, 'ARTICLE', selection[4]],
      'whole rendered document from ' + selector + ': ' + JSON.stringify(selection));
    await page.evaluate(() => document.addEventListener('copy', e => {
      window.copiedDocument = e.clipboardData.getData('text/plain');
    }, { once: true }));
    await command('copyMarkdown');
    assert.equal(await page.evaluate(() => window.copiedDocument), markdown);
    if (selector === 'pre[data-fence]') {
      await page.keyboard.insertText('新文档');
      assert.equal(await snapshot(), '新文档');
    } else {
      await page.keyboard.press('Backspace');
      assert.equal(await snapshot(), '');
    }
    await command('undo');
    assert.equal(await snapshot(), markdown);
  }
  for (const reveal of [false, true]) {
    await send({ type: 'preferences', editor: { revealMarkupOnFocus: reveal } });
    await send({ type: 'load', text: '```\n单一代码块\n```' });
    await page.locator('#paper pre').click();
    await select();
    assert.ok(await page.locator('#paper').isVisible());
    await page.keyboard.type('R');
    assert.equal(await snapshot(), 'R', 'replacing the code-only document, reveal=' + reveal);
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const text of ['---', '[ref]: ./file.md']) {
    await send({ type: 'load', text });
    await page.locator('#paper').focus();
    await select();
    await page.keyboard.press('Delete');
    assert.equal(await snapshot(), '');
    await command('undo');
    assert.equal(await snapshot(), text);
  }
  await send({ type: 'load', text: markdown, source: true });
  await select();
  assert.ok(await page.locator('#source').evaluate(s => s.selectionStart === 0 && s.selectionEnd === s.value.length));
  await page.keyboard.press('Delete');
  assert.equal(await snapshot(), '');
  await command('undo');
  assert.equal(await snapshot(), markdown);
  console.log('Passed document-wide Ctrl+A from heading, list, table, code and source, exact copy, replacement, deletion and undo.');
}
