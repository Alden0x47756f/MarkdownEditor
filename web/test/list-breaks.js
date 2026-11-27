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
}
