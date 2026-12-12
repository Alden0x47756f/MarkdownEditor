import assert from 'node:assert/strict';

export async function checkBlockBoundaries(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const press = async (...keys) => { for (const key of keys) await page.keyboard.press(key); };
  const click = text => page.getByText(text, { exact: true }).click();
  const undo = () => send({ type: 'command', id: 'undo' });
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const [id, marker] of [['codeBlock', '\x60\x60\x60'], ['mathBlock', '$$'],
    ['hr', '---'], ['toc', '[TOC]'], ['table', '|  |\n| --- |']]) {
    const before = '前 **甲乙丙丁** 后';
    await load(before);
    await page.locator('#paper strong').evaluate(el => getSelection().setBaseAndExtent(el.firstChild, 1, el.firstChild, 3));
    if (id === 'table') await send({ type: 'insertTable', columns: 1, rows: 1 });
    else await send({ type: 'command', id });
    const wrap = id === 'codeBlock' || id === 'mathBlock';
    const block = wrap ? marker + '\n乙丙\n' + marker : marker;
    const left = wrap ? '甲' : '甲乙丙';
    assert.equal(await snapshot(), '前 **' + left + '**\n\n' + block + '\n\n**丁** 后', id);
    await undo();
    assert.equal(await snapshot(), before);
  }
  for (const [text, left, right, expected] of [
    ['前 *甲乙* 后', 'em', 'em', '前 \n\n~~~\n甲乙\n~~~\n\n 后'],
    ['前 [甲乙](https://example.org) 后', 'a', 'a', '前 \n\n~~~\n甲乙\n~~~\n\n 后'],
    ['前 **甲乙** 和 *丙丁* 后', 'strong', 'em', '前 **甲**\n\n~~~\n乙 和 丙\n~~~\n\n*丁* 后']
  ]) {
    await load(text);
    await page.locator('#paper p').evaluate((p, [a, b]) => getSelection().setBaseAndExtent(
      p.querySelector(a).firstChild, a === b ? 0 : 1, p.querySelector(b).firstChild, a === b ? 2 : 1), [left, right]);
    await send({ type: 'command', id: 'codeBlock' });
    assert.equal(await snapshot(), expected.replaceAll('~~~', '\x60\x60\x60'));
    await undo();
    assert.equal(await snapshot(), text);
  }
  for (const mark of ['**', '*', '\x60', '***', '~~']) {
    for (const [gap, key] of [['\r\n\r\n', 'Delete'], ['\n\n', 'Backspace'], ['\r\n', 'Delete'], [' + ', 'Backspace']]) {
      const original = '前' + mark + '甲' + mark + gap + mark + '乙' + mark + '后';
      await load(original);
      if (gap === ' + ') {
        await page.locator('#paper p').click({ position: { x: 1, y: 8 } });
        await page.locator('#paper p').evaluate(p => {
          const node = [...p.childNodes].find(n => n.data === ' + ');
          getSelection().setBaseAndExtent(node, 0, node, 3);
        });
      } else if (key === 'Delete') {
        await page.locator('#paper p').first().click({ position: { x: 1, y: 8 } });
        await press('End');
      } else {
        await page.locator('#paper p').last().click({ position: { x: 320, y: 8 } });
        await press('Home');
      }
      await press(key);
      assert.equal(await snapshot(), '前' + mark + '甲乙' + mark + '后', original);
      await page.keyboard.insertText('字');
      assert.equal(await snapshot(), '前' + mark + '甲字乙' + mark + '后', 'caret stays at the join');
      await undo();
      await undo();
      assert.equal(await snapshot(), original);
    }
  }

  for (const [block, field] of [
    ['~~~js\r\ncode\r\n~~~', '编辑代码'], ['$$\r\nx\r\n$$', '编辑公式'],
    ['- 项目', '编辑列表项'], ['## 后一标题', '编辑当前段落'], ['> 引用', '编辑当前段落'],
    ['标题\r\n===', '编辑当前段落'], ['[TOC]'],
  ]) {
    const original = '前文\r\n\r\n' + block + '\r\n\r\n后文';
    await load(original);
    await click('前文');
    await press('End', 'Delete');
    assert.equal(await snapshot(), original, 'Delete preserves ' + block);
    if (field) assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), field);
    if (!block.startsWith('##') && !block.startsWith('>')) {
      await click('后文');
      await press('Home', 'Backspace');
      assert.equal(await snapshot(), original, 'Backspace preserves ' + block);
      if (field) assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), field);
    }
  }
  for (const forward of [true, false]) {
    const original = '甲\r\n\r\n\r\n\r\n乙';
    await load(original);
    await click(forward ? '甲' : '乙');
    await press(forward ? 'End' : 'Home');
    const key = forward ? 'Delete' : 'Backspace';
    await press(key);
    assert.equal(await snapshot(), '甲\r\n\r\n\r\n乙');
    await press(key);
    assert.equal(await snapshot(), '甲\r\n\r\n乙');
    await press(key);
    assert.equal(await snapshot(), '甲乙');
    await undo(); await undo(); await undo();
    assert.equal(await snapshot(), original);
  }
  for (const [raw, target] of [
    ['前 **文字**', 'p'], ['[文字](https://example.org)', 'p'],
    ['# 文字 ###', 'h1'], ['文字\r\n===', 'h1'], ['前 ' + '\x60文字\x60', 'p']
  ]) {
    await load(raw);
    await page.locator('#paper ' + target).click({ position: { x: 1, y: 6 } });
    await press('End', 'Enter');
    await page.keyboard.insertText('新段');
    assert.equal(await snapshot(), raw + (raw.includes('\r') ? '\r\n' : '\n') + '新段');
    assert.equal(await page.locator('#paper > section > p').last().innerText().then(t => t.split('\n').at(-1)), '新段');
  }
  console.log('Passed structural boundaries, one-row whitespace deletion and formatted line endings.');
}
