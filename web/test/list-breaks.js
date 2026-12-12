import assert from 'node:assert/strict';

export async function checkListBreaks(page, send, snapshot) {
  const load = (text, source = false) => send({ type: 'load', text, source });
  const rows = page.locator('#paper li');
  const gaps = () => rows.evaluateAll(items => {
    const top = items.map(item => item.getBoundingClientRect().top);
    const continuation = items[0].querySelector('.list-continuation');
    return {
      siblings: top[2] - top[1], line: parseFloat(getComputedStyle(items[0]).lineHeight),
      continuation: continuation && continuation.getBoundingClientRect().top - top[0]
    };
  });
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const [first, second, third, indent] of [
    ['1. 231231', '2. 332', '3. 21', '   '],
    ['- 231231', '- 332', '- 21', '  '],
    ['> - [x] 231231', '> - [ ] 332', '> - [ ] 21', '>   '],
  ]) {
    const eol = '\r\n', separator = indent.startsWith('>') ? '>' : '';
    const tail = eol + second + '\n' + third, initial = first + tail;
    for (const keys of [['Shift+Enter'], ['Shift+Enter', 'Shift+Enter'], ['Control+Enter']]) {
      await load(initial);
      const before = await gaps();
      await rows.first().locator('[data-list-part]').click();
      await page.keyboard.press('End');
      for (const key of keys) await page.keyboard.press(key);
      const paragraph = keys.length === 2 || keys[0] === 'Control+Enter';
      const expected = first + eol + (paragraph ? separator + eol : '') + indent + tail;
      assert.equal(await snapshot(), expected);
      assert.equal(await rows.first().locator('.list-continuation textarea:focus').count(), 1);
      const checkLayout = async () => {
        const after = await gaps();
        assert.ok(Math.abs(after.siblings - before.siblings) < 0.1, 'two untouched rows keep their spacing');
        if (paragraph) assert.ok(after.continuation > before.line + 2, 'paragraph spacing');
        else assert.ok(Math.abs(after.continuation - before.line) < 1, 'continuation directly below text');
      };
      await checkLayout();
      await page.keyboard.press('ArrowDown');
      assert.equal(await snapshot(), expected);
      await load(await snapshot());
      await checkLayout();
      await rows.first().locator('.list-continuation [data-list-part]').click();
      await page.keyboard.insertText('续');
      assert.equal(await snapshot(), expected.replace(indent + tail, indent + '续' + tail));
      await page.keyboard.press('Escape');
      assert.equal(await rows.count(), 3);
      assert.equal(await rows.first().locator('p').count(), paragraph ? 2 : 0);
      assert.ok(Math.abs((await gaps()).siblings - before.siblings) < 0.1);
    }
  }
  for (const [raw, prefix] of [['1. root\n   - child', '     '], ['> - item', '>   ']]) {
    const separator = prefix.startsWith('>') ? '>' : '';
    for (const source of [false, true]) {
      await load(raw, source);
      if (source) await page.locator('#source').focus();
      else await rows.last().locator('[data-list-part]').click();
      await page.keyboard.press('Control+End');
      await page.keyboard.press('Shift+Enter');
      await page.keyboard.press('Shift+Enter');
      const saved = await snapshot();
      assert.equal(saved, raw + '\n' + separator + '\n' + prefix);
      await load(saved);
      assert.equal(await rows.last().locator('.list-continuation.list-paragraph-gap').count(), 1);
      assert.equal(await page.locator('#paper > .blank-line').count(), 0);
    }
  }
  await load('1. one\n   \n   second paragraph\n2. two\n\n3. three');
  assert.equal(await rows.first().locator('p').count(), 2);
  assert.equal(await rows.first().locator('.list-continuation').count(), 0);
  const authored = await gaps();
  await rows.first().getByText('second paragraph', {exact: true}).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+Enter');
  assert.ok(Math.abs((await gaps()).siblings - authored.siblings) < 0.1, 'explicit sibling paragraph spacing survives');
  await checkListJoining(page, send, snapshot);
}

export async function checkListJoining(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
  const undo = () => send({ type: 'command', id: 'undo' });
  const rows = page.locator('#paper [data-list-part]');
  for (const [prefix, tail] of [['- ', '- 尾'], ['1. ', '2. 尾'], ['> - [x] ', '> - [ ] 尾'], ['1. 父\r\n   - ', '2. 尾']]) {
    const original = prefix + '甲乙\r\n' + tail;
    for (const keys of [['Shift+Enter'], ['Control+Enter'], ['Shift+Enter', 'Shift+Enter']]) {
      await load(original);
      await rows.nth(prefix.includes('\n') ? 1 : 0).click();
      await press('End', ...keys);
      const split = await snapshot();
      assert.notEqual(split, original);
      await press('Backspace');
      assert.equal(await snapshot(), original, 'empty list continuation ' + keys);
      await undo();
      assert.equal(await snapshot(), split);
      await page.keyboard.insertText('丙');
      await press('Home', 'Backspace');
      assert.equal(await snapshot(), original.replace('甲乙', '甲乙丙'), 'nonempty list continuation ' + keys);
      await page.keyboard.insertText('续');
      assert.equal(await snapshot(), original.replace('甲乙', '甲乙续丙'), 'caret stays at join');
      await load(split);
      await rows.nth(prefix.includes('\n') ? 1 : 0).click();
      await press('End', 'Delete');
      assert.equal(await snapshot(), original, 'delete toward a continuation ' + keys);
    }
  }
  for (const key of ['Shift+Enter', 'Control+Enter']) {
    const original = '- 甲乙\n- 丙丁';
    await load(original);
    await rows.first().click();
    await press('Home', 'ArrowRight', key, 'Backspace');
    assert.equal(await snapshot(), original);
  }
  for (const [original, result, row = 0] of [
    ['- 甲\n- 乙\n- 丙', '- 甲乙\n- 丙'],
    ['- **甲**\n- **乙**\n- 丙', '- **甲乙**\n- 丙'],
    ['> 1. *甲*\r\n>\r\n>    *乙*', '> 1. *甲乙*'],
    ['3. 甲\r\n4. 乙\r\n5. 丙', '3. 甲乙\r\n4. 丙'],
    ['1. 甲\n1. 乙\n1. 丙', '1. 甲乙\n1. 丙'],
    ['> - 甲\n> - **乙**', '> - 甲**乙**'],
    ['1. 主\n   1. 甲\n   2. 乙\n2. 丙', '1. 主\n   1. 甲乙\n2. 丙', 1],
    ['- 甲\n\n- 乙', '- 甲\n- 乙'],
    ['- [ ] 甲\n- [ ] 乙', '- [ ] 甲乙'],
    ['- [x] 甲\n- [ ] 乙', null],
    ['- 甲\n  - 子项\n- 乙', null],
    ['- 甲\n\n正文', null],
  ]) {
    await load(original);
    await rows.nth(row).click();
    await press('End', 'Delete');
    assert.equal(await snapshot(), result ?? original, original);
    if (result) {
      await page.keyboard.insertText('续');
      assert.equal(await snapshot(), result.replace('甲', '甲续'));
      await undo(); await undo();
      assert.equal(await snapshot(), original);
    }
  }
  await load('- 前 **粗** 后\n- 第二项');
  await rows.first().click({ position: { x: 3, y: 6 } });
  await press('End');
  await page.keyboard.insertText('末');
  await press('Home');
  await page.keyboard.insertText('首');
  assert.equal(await snapshot(), '- 首前 **粗** 后末\n- 第二项');
  console.log('Passed list continuation joins, nested list undo and visual Home/End.');
}
