import assert from 'node:assert/strict';

export async function checkArrowNavigation(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const arrow = direction => page.keyboard.press('Arrow' + direction);
  const focus = () => page.evaluate(() => {
    const node = document.activeElement;
    return [node.closest('.block')?.dataset.index, node.closest('[data-list-part]')?.dataset.listPart ?? null];
  });
  const click = async (selector, index) => {
    const xy = await page.locator('#paper ' + selector).evaluate((el, index) => {
      const r = new Range();
      r.setStart(el.firstChild, index); r.collapse(true);
      const b = r.getBoundingClientRect();
      return [b.x + .1, b.y + b.height / 2];
    }, index);
    await page.mouse.click(...xy);
  };
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const eol of ['\n','\r\n']) {
    const list = ['1. 23123','2. 332','3. 21'].join(eol);
    const leading = eol.repeat(4) + list;
    await load(leading);
    await page.locator('.blank-line-text').click({ position: { x: 3, y: 4 } });
    for (let row = 1; row < 4; row++) {
      await arrow('Down');
      assert.equal(await page.evaluate(() => getSelection().focusOffset), row);
    }
    await arrow('Down');
    assert.deepEqual(await focus(), ['1','0']);
    await arrow('Down');
    assert.deepEqual(await focus(), ['1','1']);
    await arrow('Up'); await arrow('Up'); await arrow('Up');
    await page.keyboard.insertText('空行');
    assert.equal(await snapshot(), eol.repeat(2) + '空行' + eol.repeat(2) + list);

    for (const gap of [eol, eol + eol]) {
      const quote = '> 引用';
      await load(quote + gap + list);
      await page.locator('#paper blockquote p').click();
      await page.keyboard.press('End');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Enter');
      const saved = quote + eol.repeat(4) + list;
      assert.equal(await snapshot(), saved);
      await arrow('Down');
      assert.deepEqual(await focus(), ['2','0']);
      assert.equal(await snapshot(), saved);
      await load(saved);
      await page.locator('[data-list-part]').first().click();
      await arrow('Up'); await arrow('Up');
      await page.keyboard.insertText('独立一行');
      assert.equal(await snapshot(), quote + eol.repeat(2) + '独立一行' + eol.repeat(2) + list);
    }
  }
  const raw = '# 标题第一行\r\n\r\n1. 一个项目\r\n2. 第二项\r\n\r\n- [x] 123123\r\n\r\n\r\n```\r\nprint("hello")\r\n```\r\n\r\n最后一个段落';
  await load(raw);
  await click('h1', 3);
  const path = [['0', null], ['1', '0'], ['1', '1'], ['2', '2'], ['3', null], ['4', null], ['5', null]];
  for (const [key, targets] of [['Down', path.slice(1)], ['Up', path.slice(0, -1).reverse()]]) {
    for (const target of targets) {
      await arrow(key);
      assert.deepEqual(await focus(), target, key + ' to ' + JSON.stringify(target));
    }
  }
  assert.equal(await snapshot(), raw);

  const multiline = '首行前文 **粗体文字** 末尾\n短\n第三行有足够的文字继续';
  await load(multiline);
  await click('strong', 2);
  const boxes = () => page.evaluate(() => {
    const b = getSelection().getRangeAt(0).getBoundingClientRect();
    return [b.x, b.y + b.height / 2];
  });
  const initial = await boxes();
  await arrow('Down');
  const middle = await boxes();
  assert.ok(middle[1] > initial[1] + 8);
  await arrow('Down');
  const bottom = await boxes();
  assert.ok(bottom[1] > middle[1] + 8);
  assert.ok(Math.abs(initial[0] - bottom[0]) <= 12, [initial, middle, bottom]);
  await arrow('Up'); await arrow('Up');
  assert.ok(Math.abs((await boxes())[0] - initial[0]) <= 12);
  assert.equal(await snapshot(), multiline);
  await page.setViewportSize({width: 550, height: 700});
  const wrapped = '开头 ' + '按屏幕行移动光标并保留横向位置'.repeat(14);
  for (const [doc, selector] of [[wrapped, 'p'], ['## ' + wrapped, 'h2'], ['- ' + wrapped, '[data-list-part]']]) {
    await load(doc);
    await click(selector, 2);
    await arrow('Down');
    await arrow('Down');
    await arrow('Up');
    await arrow('Up');
    await page.keyboard.insertText('〇');
    assert.equal(await snapshot(), doc.replace('开头', '开头〇'), selector);
  }
  await page.setViewportSize({width: 1100, height: 800});
  await load('前段\n\n- 项一\n- 项二\n\n后段');
  await click('section:first-child p', 1);
  await page.keyboard.press('End');
  await arrow('Right');
  assert.deepEqual(await focus(), ['1','0']);
  await arrow('Left');
  assert.deepEqual(await focus(), ['0',null]);
  await send({ type: 'command', id: 'selectAll' });
  await arrow('Right'); await arrow('Left'); await arrow('Up');
  assert.deepEqual(await focus(), ['1','1']);
  await page.keyboard.insertText('测');
  assert.ok((await snapshot()).includes('- 测项二') || (await snapshot()).includes('- 项测二'));
  const firstLine = 'abcdefghijklmn', secondLine = '👩🏽‍💻e\u0301🙂末尾';
  const boundaries = new Set([...new Intl.Segmenter().segment(secondLine)].map(cluster => cluster.index));
  boundaries.add(secondLine.length);
  for (const column of [0,1,2,3,4,5,6,7,8]) {
    const code = '```\n' + firstLine + '\n' + secondLine + '\n```';
    await load(code);
    await page.locator('#paper pre code').click();
    const field = page.locator('#paper pre textarea');
    await field.evaluate((el, i) => el.setSelectionRange(i, i), column);
    await arrow('Down');
    const offset = await field.evaluate(el => el.selectionStart) - firstLine.length - 1;
    assert.ok(boundaries.has(offset), 'visual column ' + column + ' split a grapheme at ' + offset);
    await page.keyboard.insertText('〇');
    assert.equal(await snapshot(), code.replace(secondLine, secondLine.slice(0, offset) + '〇' + secondLine.slice(offset)));
  }
  console.log('Passed visual-line caret navigation through headings, markup, lists, task items, blank rows and code.');
}
