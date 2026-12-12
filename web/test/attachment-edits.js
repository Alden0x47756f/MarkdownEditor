import assert from 'node:assert/strict';

export async function checkAttachmentEdits(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const undo = () => send({ type: 'command', id: 'undo' });
  const image = page.locator('#paper img').first();
  const link = page.locator('#paper a').first();
  const file = 'https://images.example/附件.png';
  const picture = '![版本[2]](' + file + ')';
  const linked = '[' + picture + '](manual.md)';
  // Make the one-pixel test image large enough to click without hitting a
  // neighboring character, including inside a table cell.
  const style = await page.addStyleTag({ content: '#paper img { width: 42px; height: 28px; }' });

  // The same word occurs in the hidden attachment path and the next
  // visible text. Only the latter should change when the user types there.
  for (const [prefix, mark, suffix = ''] of [
    ['甲', picture],
    ['> 前文\r\n> ', '![图\\]示](' + file + ')'],
    ['- ', '[标签](a\\)附件.md)', '\n- 下一条'],
    ['| A | B |\n| --- | --- |\n| ', '[标签](a\\(附件.md)', ' | 下一列 |'],
    ['甲', '[标签](file.md "备注)附件")'],
    ['甲', '![图](' + file + ' "备注)附件")'],
    ['甲', '![图][附件]', '\n\n[附件]: ' + file],
  ]) {
    const original = prefix + mark + '附件' + suffix;
    await load(original);
    const target = mark.startsWith('!') ? image : link;
    const point = await target.evaluate(el => {
      const range = document.createRange();
      range.setStart(el.nextSibling, 1);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return [rect.x, rect.y + rect.height / 2];
    });
    await page.mouse.click(...point);
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), prefix + mark + '附新件' + suffix);
    await undo();
    assert.equal(await snapshot(), original);
  }

  for (const [prefix, mark, suffix] of [
    ['前', picture, '后'], ['前 ', '**' + linked + '**', ' 后'],
    ['前', '![图](https://images.example/a\\)附件.png)', '后'],
    ['前', '![图](' + file + ' "备注)附件")', '后'],
    ['> 前文\r\n> ', '**' + picture + '**', ' 后'],
    ['> 标题\n>\n> ', picture, ' 后'],
    ['- 前文\r\n  ', '**' + picture + '**', ' 后'],
    ['前[图', picture, '文字](manual.md)后'],
    ['- 前', linked, '后\n- 下一条'], ['- ', picture, '\n- 下一条'],
    ['| A | B |\n| --- | --- |\n| 前', picture, '后 | 下一列 |'],
    ['| A | B |\n| --- | --- |\n| ', linked, ' | 下一列 |'],
  ]) {
    const original = prefix + mark + suffix;
    await load(original);
    await image.click();
    await page.keyboard.press('Delete');
    assert.equal(await snapshot(), prefix + suffix);
    await undo();
    assert.equal(await snapshot(), original);
  }

  for (const forward of [true, false]) {
    const original = '甲乙' + linked + '丙丁';
    await load(original);
    const point = await page.locator('#paper p').first().evaluate((el, left) => {
      const range = document.createRange();
      range.setStart(left ? el.firstChild : el.lastChild, 1);
      range.collapse(true);
      const rect = range.getBoundingClientRect();
      return [rect.x, rect.y + rect.height / 2];
    }, forward);
    await page.mouse.click(...point);
    await page.keyboard.press(forward ? 'ArrowRight' : 'ArrowLeft');
    await page.keyboard.press(forward ? 'Delete' : 'Backspace');
    assert.equal(await snapshot(), '甲乙丙丁');
    await undo();
    assert.equal(await snapshot(), original);
  }

  for (const mark of ['[链**接**](file.md)', '**[链*接*](file.md)**',
    '[链接](a\\)附件.md)', '[链接](file.md "注)释")', '<https://example.test/link>']) {
    const original = '前 ' + mark + ' 后';
    await load(original);
    const box = await link.boundingBox();
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 1, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width - 1, y, { steps: 9 });
    await page.mouse.up();
    await page.keyboard.press('Backspace');
    assert.equal(await snapshot(), '前  后', mark);
    await undo();
    assert.equal(await snapshot(), original);
  }
  await load('前' + linked + '后');
  await image.click({ modifiers: ['Control'] });
  assert.equal(await page.evaluate(() => window.records.findLast(m => m.type === 'link')?.url), 'manual.md');
  assert.equal(await snapshot(), '前' + linked + '后');
  await style.evaluate(el => el.remove());
  console.log('Passed escaped attachment paths, nested image labels, formatted link selections and image clicks in lists and tables.');
}
