import assert from 'node:assert/strict';

const fixtures = [
  ['abc\r\n\r\n尾', 'p'], ['## abc', 'h2'], ['- abc\r\n- 尾', '[data-list-part]'],
  ['| A | B |\r\n| --- | --- |\r\n| abc | 乙 |', 'td'],
  ['~~~js\r\nabc\r\n~~~', 'pre code'], ['$$\r\nabc\r\n$$', 'eqn'], ['abc\r\n\r\n尾', '#source']
];

export async function checkComposition(page, send, snapshot) {
  const session = await page.context().newCDPSession(page);
  const command = id => send({ type: 'command', id });
  const compose = text => session.send('Input.imeSetComposition', {
    text, selectionStart: text.length, selectionEnd: text.length
  });
  const selectMiddleCharacter = () => page.locator('#paper .inline-mark-source').evaluate(el => {
    const text = el.firstChild, at = text.data.indexOf('中');
    getSelection().setBaseAndExtent(text, at, text, at + 1);
  });
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  try {
    for (const [raw, selector] of fixtures) {
      for (const cancel of [true, false]) {
        const source = selector === '#source';
        await send({ type: 'load', text: raw, source });
        if (source) await page.locator('#source').focus();
        else await page.locator('#paper ' + selector).first().click();
        for (const key of ['Control+Home', 'ArrowRight', 'Shift+ArrowRight']) await page.keyboard.press(key);
        await compose('p');
        await compose('pin');
        assert.equal(await snapshot(), raw.replace('abc', 'apinc'), 'pending ' + selector);
        if (cancel) {
          await compose('');
          assert.equal(await snapshot(), raw, 'cancel restores selection ' + selector);
          await command('undo');
          assert.equal(await snapshot(), raw, 'no history entry when cancelling ' + selector);
        } else {
          await session.send('Input.insertText', { text: '拼' });
          assert.equal(await snapshot(), raw.replace('abc', 'a拼c'), 'commit ' + selector);
          await command('undo');
          assert.equal(await snapshot(), raw, 'undo whole composition ' + selector);
          await command('redo');
          assert.equal(await snapshot(), raw.replace('abc', 'a拼c'), 'redo ' + selector);
        }
      }
    }
    // The rendered host is detached on a mode switch. Preserve its pending
    // candidate, including the separator needed after a list or a table.
    for (const block of ['- 甲', '| 标题 |\r\n| --- |\r\n| 甲 |']) {
      const marked = block.replace('甲', '**前中后**');
      for (const [raw, selector, expected] of [
        [block + '\r\n', '.blank-lines', block + '\r\n\r\npin'],
        [marked, 'strong', marked.replace('中', 'pin')],
      ]) {
        await send({ type: 'load', text: raw });
        await page.locator('#paper ' + selector).click();
        if (selector === 'strong') await selectMiddleCharacter();
        await compose('p');
        await compose('pin');
        assert.equal(await snapshot(), expected, 'pending candidate ' + raw);
        await command('source');
        assert.equal(await page.locator('#source').inputValue(), expected.replaceAll('\r\n', '\n'), raw);
        await command('source');
        assert.equal(await snapshot(), expected, 'return to rendered mode ' + raw);
        await command('undo');
        assert.equal(await snapshot(), raw, 'undo composition after mode switch ' + raw);
        await command('redo');
        assert.equal(await snapshot(), expected, 'redo composition after mode switch ' + raw);
      }
    }
    // Blur commits the candidate between mousedown and click. Re-rendering
    // that same table or list must not swallow the target of the click.
    for (const raw of [
      '- **前中后**\r\n- 留',
      '| 名 | 备注 |\r\n| --- | --- |\n| **前中后** | 留 |',
    ]) {
      await send({ type: 'load', text: raw });
      await page.locator('#paper strong').click();
      await selectMiddleCharacter();
      await compose('p');
      await compose('pin');
      await page.getByText('留', { exact: true }).click();
      const committed = raw.replace('中', 'pin');
      assert.equal(await snapshot(), committed);
      await page.keyboard.press('End');
      await page.keyboard.insertText('定');
      assert.equal(await snapshot(), committed.replace('留', '留定'), 'input follows the click ' + raw);
      await command('undo');
      assert.equal(await snapshot(), committed);
      await command('undo');
      assert.equal(await snapshot(), raw);
    }
    for (const [raw, selector] of fixtures) {
      const source = selector === '#source';
      await send({ type: 'load', text: raw, source });
      if (source) await page.locator('#source').focus();
      else await page.locator('#paper ' + selector).first().click();
      for (const key of ['Control+Home', 'ArrowRight', 'Shift+ArrowRight']) await page.keyboard.press(key);
      await page.keyboard.insertText('真');
      await compose('pin');
      await page.keyboard.press('Control+z');
      assert.equal(await snapshot(), raw.replace('abc', 'a真c'), 'undo only the current candidate ' + selector);
      await command('undo');
      assert.equal(await snapshot(), raw, 'undo the preceding edit ' + selector);
    }
    for (const type of ['export', 'exportHtml']) {
      await send({ type: 'load', text: '# 标题\r\n\r\n正文' });
      await page.locator('#paper h1').click();
      await page.keyboard.press('End');
      await compose('输入');
      const token = 'ime-' + type;
      await send({ type, token, baseUrl: 'file:///source.md', outputUrl: 'file:///result.html' });
      await page.waitForFunction(key => window.records.some(r => r.token === key), token);
      assert.equal(await page.locator('#print h1').textContent(), '标题输入');
      await send({ type: 'exportEnd' });
      await command('undo');
      assert.equal(await snapshot(), '# 标题\r\n\r\n正文');
    }
    // Chromium sometimes emits a normal DOM edit while the IME range is
    // still active. The following letter must survive a move to another cell.
    for (const raw of ['- **前中后**\r\n- 留', '| 名 | 备注 |\r\n| --- | --- |\n| *前中后* | 留 |']) {
      for (const key of ['Enter', 'Shift+Enter', 'Space', 'Tab', 'Control+b', 'x']) {
        await send({ type: 'load', text: raw });
        await page.locator('#paper strong,#paper em').click();
        await selectMiddleCharacter();
        await compose('pin');
        await compose('拼');
        await page.keyboard.press(key);
        if (key !== 'x') await page.keyboard.press('x');
        await page.getByText('留', { exact: true }).click();
        const text = await snapshot();
        if (key === 'Control+b') {
          assert.ok(text.includes('拼') && text.includes('x') && !text.includes('中'), key + ': ' + text);
        } else assert.equal(text, raw.replace('中', '拼x'), key);
      }
    }
  } finally { await session.detach(); }
  console.log('Passed IME drafts, cancelled selections and single-step undo across seven editing surfaces.');
}

export async function checkModeSelection(page, send, snapshot) {
  const toggle = () => send({ type: 'command', id: 'source' });
  for (const [raw, selector] of fixtures.slice(0, -1)) {
    await send({ type: 'load', text: raw });
    await page.locator('#paper ' + selector).first().click();
    for (const key of ['Home', 'ArrowRight', 'Shift+ArrowRight']) await page.keyboard.press(key);
    await toggle();
    const selected = await page.locator('#source').evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd));
    assert.equal(selected, 'b', 'rendered to source in ' + selector);
    await toggle();
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), raw.replace('abc', 'a新c'), 'back to ' + selector);
  }
  console.log('Passed selection and focus preservation when switching document modes.');
}
