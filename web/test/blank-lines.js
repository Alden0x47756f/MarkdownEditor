import assert from 'node:assert/strict';

export async function checkBlankLines(page, send, snapshot) {
  const key = name => page.keyboard.press(name);
  const load = (text, defaultEol = '\n') => send({ type: 'load', text, defaultEol });
  const blanks = page.locator('#paper > .blank-lines');
  const below = async outside => {
    const box = await page.locator('#paper').boundingBox();
    const last = await page.locator('#paper > :last-child').boundingBox();
    await page.mouse.click(box.x + box.width / 2, (outside ? box.y + box.height : last.y + last.height) + 8);
  };
  for (const revealMarkupOnFocus of [false, true]) {
    await send({ type: 'preferences', editor: { revealMarkupOnFocus } });
    for (const eol of ['\n', '\r\n']) {
      const text = '开头' + eol.repeat(2) + '最后一段';
      const end = text + eol.repeat(4);
      await load(text, eol);
      await page.locator('#paper p').last().click();
      await key('End');
      for (let i = 0; i < 4; i++) await key('Enter');
      assert.equal(await snapshot(), end);
      await below(false);
      assert.equal(await snapshot(), end);
      await page.keyboard.insertText('续写');
      assert.equal(await snapshot(), end + '续写', 'a click below the last paragraph must accept input at EOF');
      await send({ type: 'command', id: 'undo' });
      assert.equal(await snapshot(), end);
      await page.locator('#paper p').first().click();
      await below(true);
      await key('x');
      assert.equal(await snapshot(), end + 'x', 'the page padding also targets the final row');
      await load(end);
      await page.locator('#paper p').first().click();
      await key('Escape');
      assert.equal(await blanks.count(), 1);
      const rows = await blanks.evaluate(el => el.getBoundingClientRect().height / parseFloat(getComputedStyle(el).lineHeight));
      assert.ok(Math.abs(rows - 4) < .05, 'all four empty rows remain after leaving the paragraph');
      for (let row = 1; row <= 4; row++) {
        await load(end);
        const box = await blanks.boundingBox();
        await page.mouse.click(box.x + box.width - 5, box.y + (row - .5) * box.height / 4);
        await page.keyboard.insertText('填');
        assert.equal(await snapshot(), text + eol.repeat(row) + '填' + eol.repeat(4 - row));
      }
    }
    for (const block of ['', '**加粗**', '# 标题', '- 项目', '> 引用', '---', '|头|\n|---|\n|格|', '~~~\n内容\n~~~', '$$\nx\n$$']) {
      const end = block + '\n\n\n';
      await load(end);
      await below(false);
      await below(false);
      await page.keyboard.insertText('末');
      assert.equal(await snapshot(), end + '末', block);
    }
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  await load('段落\n\n'.repeat(70) + '末尾');
  await page.locator('#paper p').last().click();
  await key('End');
  for (let i = 0; i < 24; i++) await key('Enter');
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
  assert.ok(await blanks.last().evaluate(el => el.getBoundingClientRect().bottom <= innerHeight + 6),
    'the caret on a newly typed empty row must stay within the viewport');
  await page.keyboard.insertText('尾');
  assert.equal(await snapshot(), '段落\n\n'.repeat(70) + '末尾' + '\n'.repeat(24) + '尾');
  console.log('Passed trailing blank row retention, click placement, undo and subsequent input in both focus modes.');
}
