import assert from 'node:assert/strict';

export async function checkBoldSelection(page, send, snapshot) {
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  const load = text => send({ type: 'load', text });
  const toggle = () => page.keyboard.press('Control+b');
  const undo = () => send({ type: 'command', id: 'undo' });
  const selection = () => page.evaluate(() => getSelection().toString());
  const select = async (selector, first, last, drag = false) => {
    const points = await page.locator(selector ? '#paper ' + selector : '#paper').first().evaluate((el, [a, b, drag]) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const chars = [];
      while (walker.nextNode()) {
        const n = walker.currentNode;
        for (let i = 0; i < n.length; i++) {
          if (!/[\n\r]/.test(n.data[i])) chars.push([n, i]);
        }
      }
      const [start, i] = chars[a], [end, j] = chars[b - 1];
      if (!drag) {
        getSelection().setBaseAndExtent(end, j + 1, start, i);
        return;
      }
      return [[start, i], [end, j + 1]].map(([node, offset]) => {
        const r = new Range();
        r.setStart(node, offset);
        r.collapse(true);
        const rect = r.getBoundingClientRect();
        return [rect.x, rect.y + rect.height / 2];
      });
    }, [first, last, drag]);
    if (!drag) return;
    await page.mouse.move(...points[0]);
    await page.mouse.down();
    await page.mouse.move(...points[1], { steps: 6 });
    await page.mouse.up();
  };
  for (const [prefix, suffix, selector] of [
    ['', '', 'p'], ['## ', '\n\n尾', 'h2'], ['> ', '\r\n\r\n尾', 'blockquote p'],
    ['- ', '\n- 尾', '[data-list-part]'], ['| 一 | 二 |\r\n| --- | --- |\n| ', ' | 尾 |', 'td']
  ]) {
    const original = prefix + '前**中文**后' + suffix;
    await load(original);
    await select(selector, 2, 4, true);
    assert.equal(await selection(), '文后');
    await toggle();
    assert.equal(await snapshot(), prefix + '前**中文后**' + suffix);
    assert.equal(await selection(), '文后');
    await toggle();
    assert.equal(await snapshot(), prefix + '前**中**文后' + suffix);
    await undo();
    await undo();
    assert.equal(await snapshot(), original);
  }
  for (const prefix of ['## ', '> ', '- ', '- [ ] ', '1. ']) {
    await load(prefix + '标题');
    await page.keyboard.press('Control+a');
    await toggle();
    assert.equal(await snapshot(), prefix + '**标题**');
    await toggle();
    assert.equal(await snapshot(), prefix + '标题');
  }
  for (const [original, first, last, expected] of [
    ['前**中文**后', 0, 1, '**前中文**后'],
    ['前**中文**后', 3, 4, '前**中文后**'],
    ['前**中文**后', 0, 2, '**前中文**后'],
    ['**甲乙**中**丙丁**', 1, 4, '**甲乙中丙丁**'],
    ['__中文__', 0, 1, '中**文**'],
    ['前** 中文 **后', 2, 4, '前 中文 后'],
    ['前  后', 1, 3, '前  后'],
    ['**甲乙\r\n丙丁**', 1, 3, '**甲**乙\r\n丙**丁**'],
    ['**甲乙\n丙丁**', 1, 2, '**甲**乙\n**丙丁**'],
    ['甲**乙\n丙**丁', 0, 4, '**甲乙\n丙丁**'],
    ['**甲乙**\r\n\n丙丁', 0, 4, '**甲乙**\r\n\n**丙丁**'],
    ['__甲乙__\n\n丙丁', 0, 4, '__甲乙__\n\n**丙丁**']
  ]) {
    await load(original);
    await select(null, first, last);
    await toggle();
    assert.equal(await snapshot(), expected, original);
    await undo();
    assert.equal(await snapshot(), original);
  }
  for (const [original, first, last, bold, other] of [
    ['前*中文*后', 2, 4, '文后', 'em'],
    ['前***中文***后', 1, 2, '文', 'em'],
    ['前~~中文~~后', 1, 2, '中', 's'],
    ['前[中文](file.md)后', 2, 4, '文后', 'a'],
    ['前中。后', 1, 3, '中。'],
    ['前****中文****后', 1, 3, '']
  ]) {
    await load(original);
    const p = page.locator('#paper p');
    const visible = await p.innerText();
    await select('p', first, last);
    await toggle();
    assert.equal(await p.innerText(), visible, original);
    assert.equal((await p.locator('strong,b').allTextContents()).join(''), bold, original);
    if (other) assert.equal(await p.locator(other).textContent(), '中文');
    if (other === 'a') assert.ok((await snapshot()).includes('](file.md)'));
    await undo();
    assert.equal(await snapshot(), original);
  }
  console.log('Passed mixed, adjacent, nested and multiline emphasis selections, including real list and table drags.');
}
