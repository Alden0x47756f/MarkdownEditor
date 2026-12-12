import assert from 'node:assert/strict';

export async function checkInlineBreaks(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const undo = () => send({ type: 'command', id: 'undo' });
  const place = async (selector, offset) => {
    await page.locator('#paper ' + selector).first().click();
    await page.evaluate(offset => {
      const input = document.activeElement;
      if (input.tagName === 'TEXTAREA') input.setSelectionRange(offset, offset);
      else {
        const mark = input.querySelector('.inline-mark-source');
        getSelection().collapse(mark.firstChild, mark.textContent.indexOf('ABC') + offset);
      }
    }, offset);
  };
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const [selector, open, close] of [
    ['strong', '**', '**'], ['em', '*', '*'], ['code', '\x60', '\x60'],
    ['u', '<u>', '</u>'], ['a', '[', '](file.md)'], ['strong', '***', '***'],
  ]) {
    const wrapped = text => open + text + close;
    const tail = '\r\n2. 下一个';
    const original = '1. 前' + wrapped('ABC') + '后' + tail;
    for (const [position, left, right] of [
      [0, '', wrapped('ABC')], [1, wrapped('A'), wrapped('BC')], [3, wrapped('ABC'), '']
    ]) {
      await load(original);
      await place(selector, position);
      await page.keyboard.press('Enter');
      assert.equal(await snapshot(), '1. 前' + left + '\r\n2. ' + right + '后\r\n3. 下一个', selector + position);
      await page.keyboard.insertText('新');
      const inserted = right && position === 1 ? wrapped('新BC') : '新' + right;
      assert.equal(await snapshot(), '1. 前' + left + '\r\n2. ' + inserted + '后\r\n3. 下一个');
      await undo();
      await undo();
      assert.equal(await snapshot(), original);
    }
  }
  for (const [prefix, suffix] of [['', ''], ['# ', ''], ['- ', ''], ['> ', ''],
    ['| 名称 |\n| --- |\n| ', ' |']]) {
    const original = prefix + '**ABC**' + suffix;
    await load(original);
    await place('strong', 3);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    assert.equal(await snapshot(), prefix + suffix, 'empty format in ' + prefix);
    assert.equal(await page.locator('#paper hr').count(), 0);
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), prefix + '新' + suffix);
    await undo();
    await undo();
    assert.equal(await snapshot(), prefix + '**A**' + suffix);
  }
  for (const prefix of ['', '# ', '> ']) {
    const original = prefix + '前**ABC**后';
    await load(original);
    await place('strong', 1);
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), prefix + '前**A**\n' + (prefix === '> ' ? prefix : '') + '**新BC**后');
    await undo();
    await undo();
    assert.equal(await snapshot(), original);
  }
  for (const [text, expected] of [
    ['- **甲**', '- 乙'], ['| 名称 |\n| --- |\n| **甲** |', '| 名称 |\n| --- |\n| 乙 |']
  ]) {
    await load(text);
    await send({ type: 'command', id: 'source' });
    await page.locator('#source').evaluate(input => {
      const start = input.value.indexOf('甲');
      input.setSelectionRange(start, start + 1);
    });
    await send({ type: 'command', id: 'source' });
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText('乙');
    assert.equal(await snapshot(), expected);
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  console.log('Passed balanced styled list splits, empty formatting cleanup and byte-exact undo.');
}
