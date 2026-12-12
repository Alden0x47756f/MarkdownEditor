import assert from 'node:assert/strict';

export async function checkBlockKeys(page, send, snapshot) {
  const load = (text, source = false) => send({ type: 'load', text, source });
  const press = key => page.keyboard.press(key);
  const type = value => page.keyboard.insertText(value);
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const [before, position, key, after] of [
    ['A\r\n\n\r\nB', 2, 'Delete', 'A\r\n\r\nB'],
    ['A\r\n\n\r\nB', 2, 'Backspace', 'A\n\r\nB'],
    ['A\rB\nC', 2, 'Delete', 'A\r\n\nC'],
    ['aaa\r\nbbb\nccc\rddd', 1, 'Enter', 'a\r\naa\r\nbbb\nccc\rddd'],
    ['aaa\r\nbbb\nccc\rddd', 7, 'Delete', 'aaa\r\nbbbccc\rddd']
  ]) {
    const code = body => '~~~js\n' + body + '\n~~~';
    await load(code(before));
    await page.locator('#paper pre code').click();
    const input = page.locator('#paper textarea:visible');
    await input.evaluate((field, n) => field.setSelectionRange(n, n), position);
    await press(key);
    assert.equal(await snapshot(), code(after));
    const visible = await input.inputValue();
    await send({ type: 'command', id: 'undo' });
    assert.equal(await snapshot(), code(before));
    await send({ type: 'command', id: 'redo' });
    assert.equal(await snapshot(), code(after));
    assert.equal(await input.inputValue(), visible);
  }
  for (const [list, tail, eol] of [
    ['- 甲\n- 末项', '', '\n'],
    ['1. 父项\r\n   - 末项', '\r\n\r\n后文', '\r\n'],
    ['- [x] 末项', '\n\n后文', '\n'],
  ]) {
    const gap = eol + eol;
    await load(list + gap + '删' + tail);
    await page.getByText('删', { exact: true }).click();
    await press('End');
    await press('Backspace');
    assert.equal(await snapshot(), list + gap + tail);
    await press('Backspace');
    assert.equal(await snapshot(), list + tail, 'Backspace from empty paragraph after ' + list);
    const item = page.getByRole('textbox', { name: '编辑列表项' });
    assert.equal(await item.count(), 1, 'focus returns to last list item');
    assert.equal(await item.evaluate(el => document.activeElement === el && el.selectionStart === el.value.length), true);
    await type('续');
    assert.equal(await snapshot(), list + '续' + tail);
    await send({ type: 'command', id: 'undo' });
    await send({ type: 'command', id: 'undo' });
    assert.equal(await snapshot(), list + gap + tail);
  }
  const formatted = '- 前项\r\n- **末项**', tail = '\r\n\r\n后文';
  await load(formatted + '\r\n'.repeat(4) + '删' + tail);
  await page.getByText('删', { exact: true }).click();
  await press('End');
  await press('Backspace');
  for (const breaks of [3, 2, 0]) {
    await press('Backspace');
    assert.equal(await snapshot(), formatted + '\r\n'.repeat(breaks) + tail);
  }
  await type('续');
  assert.equal(await snapshot(), formatted + '续' + tail);
  await load(formatted + '\r\n\r\n删' + tail);
  await page.getByText('删', { exact: true }).click();
  await press('End');
  await press('Backspace');
  await press('Backspace');
  await press('Backspace');
  assert.equal(await snapshot(), '- 前项\r\n- **末**' + tail);
  for (const marker of ['- ', '1. ', '- [ ] ']) {
    await load(marker + '甲');
    await page.locator('#paper [data-list-part]').click();
    await press('Home');
    await press('Backspace');
    assert.equal(await snapshot(), '甲');
    assert.equal(await page.locator('#paper li').count(), 0);
    await load(marker + '甲\n' + marker + '丙');
    await page.locator('#paper [data-list-part]').first().click();
    await press('End');
    await press('Enter');
    await press('Enter');
    await type('插在中间');
    assert.equal(await page.locator('#paper > section > p').innerText(), '插在中间');
    assert.deepEqual(await page.locator('#paper [data-list-part]').allInnerTexts(), ['甲','丙']);
    for (const source of [false, true]) {
      await load(marker + '甲', source);
      if (source) await page.locator('#source').focus();
      else await page.locator('#paper [data-list-part]').click();
      await press('End');
      await press('Enter');
      await press('Enter');
      await type('正文');
      assert.equal(await snapshot(), marker + '甲\n\n正文');
      if (!source) assert.equal(await page.locator('#paper > section > p').innerText(), '正文');
    }
    for (const [key, gap] of [['Shift+Enter', '\n'], ['Control+Enter', '\n\n']]) {
      const indent = marker.startsWith('1') ? '   ' : '  ';
      await load(marker + '甲');
      await page.locator('#paper [data-list-part]').click();
      await press('End');
      await press(key);
      assert.equal(await page.getByRole('textbox', {name:'编辑列表项'}).count(), 1);
      await type('乙');
      assert.equal(await snapshot(), marker + '甲' + gap + indent + '乙');
      await press('Escape');
      assert.equal(await page.locator('#paper li').count(), 1);
      assert.ok((await page.locator('#paper li').innerText()).includes('乙'));
      if (key === 'Control+Enter') assert.equal(await page.locator('#paper li p').count(), 2);
    }
  }
  for (const raw of ['# 标题\r\n\r\n正文','标题\r\n===\r\n\r\n正文']) {
    await load(raw);
    await page.locator('#paper h1').click();
    await press('Home');
    await press('Enter');
    assert.equal(await snapshot(), '\r\n' + raw);
    assert.equal(await page.locator('#paper h1').innerText(), '标题');
    await type('在上方');
    assert.ok((await snapshot()).startsWith('在上方\r\n'));
  }
  for (const [raw, start, expected] of [
    ['# 标题\r\n正文', 2, '\r\n# 标题\r\n正文'],
    ['~~~\n# 字面值\n~~~', 6, '~~~\n# \n字面值\n~~~']
  ]) {
    await load(raw, true);
    await page.locator('#source').evaluate((input, at) => { input.focus(); input.setSelectionRange(at, at); }, start);
    await press('Enter');
    assert.equal(await snapshot(), expected);
  }
  await load('');
  for (let count = 1; count <= 4; count++) {
    await press('Enter');
    assert.equal(await snapshot(), '\n'.repeat(count));
  }
  await type('正文');
  assert.equal(await snapshot(), '\n\n\n\n正文');
  assert.ok(await page.locator('#paper .blank-line-text').evaluate(el =>
    el.getBoundingClientRect().height >= 3 * parseFloat(getComputedStyle(el).lineHeight)));
  console.log('Passed empty lines, heading-start Enter, list marker Backspace, exit, line and paragraph continuations.');
}
