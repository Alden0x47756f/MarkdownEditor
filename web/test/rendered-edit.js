import assert from 'node:assert/strict';

export async function checkRenderedEditing(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const command = id => send({ type: 'command', id });
  const pref = enabled => send({ type: 'preferences', editor: { revealMarkupOnFocus: enabled } });
  const select = (selector, start, end = start) => page.locator('#paper ' + selector).evaluate((el, [a,b]) => {
    const node = el.firstChild;
    getSelection().setBaseAndExtent(node, a, node, b);
  }, [start,end]);
  await load('A\rB\nC');
  await page.locator('#paper p').click();
  await select('p', 2);
  await page.keyboard.press('Delete');
  assert.equal(await snapshot(), 'A\r\n\nC');
  await page.keyboard.insertText('新');
  assert.equal(await snapshot(), 'A\r\n新\nC');
  await command('undo');
  await command('undo');
  assert.equal(await snapshot(), 'A\rB\nC');
  for (const [text, row] of [['- 😀😀', 'li'], ['|X|Y|\n|-|-|\n|😀😀|字|', 'td'], ['~~~\n😀😀\n~~~', 'pre']]) {
    await load(text);
    await page.locator('#paper ' + row).first().click();
    await page.keyboard.press('Home');
    await page.keyboard.press('Delete');
    assert.equal(await snapshot(), text.replace('😀😀', '😀'));
    await command('undo');
    assert.equal(await snapshot(), text);
    assert.equal(await page.evaluate(() => document.activeElement.selectionStart), 2, row);
  }
  const padded = '| 来源 | 大小 |\n| --- | --- |\n| 魔**塔 **社区 | 1.38** G**B |';
  await load(padded);
  assert.deepEqual(await page.locator('#paper td strong').allTextContents(), ['塔 ', ' G']);
  assert.equal(await snapshot(), padded);
  await load('** 两边 ** 和 * 斜体* 与 ~~删除 ~~ 及 <u> 下划线 </u> 和 `** 保留 **`');
  for (const [tag, text] of [['strong', ' 两边 '], ['em', ' 斜体'], ['s', '删除 '], ['u', ' 下划线 '], ['code', '** 保留 **']])
    assert.equal(await page.locator('#paper ' + tag).textContent(), text);
  for (const [id, marker] of [['bold', '**'], ['italic', '*'], ['strike', '~~'], ['inlineCode', '`']]) {
    await load('前  内容  后');
    await select('p', 1, 7);
    await command(id);
    assert.equal(await snapshot(), '前  ' + marker + '内容' + marker + '  后');
  }
  await load('## A B');
  await page.locator('#paper h2').click();
  await select('h2', 1);
  await page.keyboard.press('Space');
  await page.keyboard.press('Space');
  assert.equal(await snapshot(), '## A   B');
  const headingWidth = await page.locator('#paper h2').evaluate(el => {
    const range = document.createRange();
    const node = el.firstChild;
    const width = end => {
      range.setStart(node, 1);
      range.setEnd(node, end);
      return range.getBoundingClientRect().width;
    };
    return [width(2), width(4)];
  });
  assert.ok(headingWidth[0] > 0 && headingWidth[1] > 2 * headingWidth[0]);

  const raw = '# 部门笔记\r\n\r\n正文 **粗体** 与 [资料](https://example.org)\n\n> 引用。';
  // Use actual glyph coordinates: setting the DOM selection ourselves would
  // hide a jump caused by re-rendering the previously exposed inline mark.
  async function clickText(selector, offset) {
    const point = await page.locator('#paper ' + selector).evaluate((el, index) => {
      const node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      const range = document.createRange();
      range.setStart(node, index);
      range.collapse(true);
      const box = range.getBoundingClientRect();
      return [box.left + 0.1, box.top + box.height / 2];
    }, offset);
    await page.mouse.click(...point);
  }
  for (const [text, from, to] of [
    ['**甲乙** `甲乙`', 'strong', 'code'],
    ['> **甲乙** `甲乙`', 'strong', 'code'],
    ['> **甲乙** **甲乙**', 'strong:first-of-type', 'strong:last-of-type'],
    ['***甲乙*** `甲乙`', 'strong', 'code'],
    ['**甲乙**\r\n\r\n> 甲乙', 'strong', 'blockquote p'],
    ['> 甲乙\r\n\r\n**甲乙**', 'blockquote p', 'strong'],
    ['- **甲乙** `甲乙`', 'strong', 'code'],
    ['| 内容 |\n| --- |\n| **甲乙** `甲乙` |', 'strong', 'code'],
  ]) {
    await load(text);
    await clickText(from, 1);
    await clickText(to, 1);
    await page.keyboard.insertText('新');
    const at = text.lastIndexOf('甲乙') + 1;
    assert.equal(await snapshot(), text.slice(0, at) + '新' + text.slice(at), text);
    await command('undo');
    assert.equal(await snapshot(), text);
  }
  await load('**甲乙**\n\n> `引用文字`');
  await clickText('strong', 1);
  await page.keyboard.insertText('加长');
  await clickText('blockquote code', 2);
  await page.keyboard.insertText('新');
  assert.equal(await snapshot(), '**甲加长乙**\n\n> `引用新文字`');
  await load(raw);
  await page.locator('#paper h1').click();
  assert.equal(await page.locator('#paper textarea').count(), 0);
  assert.equal(await page.locator('#paper h1').innerText(), '部门笔记');
  await select('h1', 2, 4);
  await page.keyboard.insertText('周报');
  assert.equal(await page.locator('#paper h1').innerText(), '部门周报');
  assert.equal(await snapshot(), raw.replace('笔记', '周报'));
  await command('undo');
  assert.equal(await snapshot(), raw);
  await page.locator('#paper p').first().click({ position: { x: 2, y: 6 } });
  await select('strong', 0, 2);
  await page.keyboard.insertText('重点');
  assert.equal(await page.locator('#paper strong').innerText(), '重点');
  assert.equal(await snapshot(), raw.replace('粗体', '重点'));
  await command('italic');
  await page.keyboard.insertText('甲');
  assert.ok((await snapshot()).includes('**重点*甲***'));
  assert.equal(await page.locator('#paper strong em').innerText(), '甲');
  await page.locator('#paper blockquote p').click();
  await select('blockquote p', 2);
  await page.keyboard.insertText('文字');
  assert.equal(await page.locator('#paper blockquote p').innerText(), '引用文字。');
  assert.ok((await snapshot()).endsWith('> 引用文字。'));
  await pref(true);
  assert.equal(await page.locator('#paper textarea').inputValue(), '> 引用文字。');
  await pref(false);
  assert.equal(await page.locator('#paper textarea').count(), 0);
  assert.equal(await page.locator('#paper blockquote p').innerText(), '引用文字。');
  await command('source');
  assert.ok(await page.locator('#source').isVisible());
  const before = await snapshot();
  await command('source');
  assert.equal(await snapshot(), before);
  await load('');
  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: '部门', selectionStart: 2, selectionEnd: 2 });
  assert.equal(await snapshot(), '部门');
  await session.send('Input.insertText', { text: '部门' });
  await session.detach();
  assert.equal(await snapshot(), '部门');
  assert.equal(await page.locator('#paper p').innerText(), '部门');
  await command('h3');
  assert.equal(await page.locator('#paper h3').innerText(), '部门');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('新段');
  assert.equal(await page.locator('#paper p').innerText(), '新段');
  assert.equal(await snapshot(), '### 部门\n新段');
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowLeft');
  assert.ok(await page.locator('#paper h3').evaluate(h => h.contains(getSelection().anchorNode)));
  await page.keyboard.press('ArrowRight');
  assert.ok(await page.locator('#paper p').evaluate(p => p.contains(getSelection().anchorNode)));
  await page.keyboard.press('Backspace');
  assert.equal(await snapshot(), '### 部门新段');
  await command('undo');
  assert.equal(await snapshot(), '### 部门\n新段');
  await load('# # 和 **\\***');
  await page.locator('#paper h1').click();
  await select('h1', 0, 1);
  await page.keyboard.insertText('题');
  assert.equal(await snapshot(), '# 题 和 **\\***');
  await select('strong', 0, 1);
  await page.keyboard.insertText('星号');
  assert.equal(await snapshot(), '# 题 和 **星号**');
  await load('首段\r\n\r\n次段');
  await page.locator('#paper p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Delete');
  assert.equal(await snapshot(), '首段次段');
  await command('selectAll');
  await page.keyboard.insertText('# 新题');
  assert.equal(await snapshot(), '# 新题');
  assert.equal(await page.locator('#paper h1').innerText(), '新题');
  await load('Intro [x](https://example.org/x) x **bold**.');
  await page.locator('#paper p').click({ position: { x: 2, y: 6 } });
  await page.locator('#paper p').evaluate(p => getSelection().setBaseAndExtent(p.childNodes[2], 1, p.childNodes[2], 2));
  await page.keyboard.insertText('y');
  assert.equal(await snapshot(), 'Intro [x](https://example.org/x) y **bold**.');
  for (const [markdown, a, b, expected] of [
    ['**abc** def', 1, 2, '**aX**ef'],
    ['abc **def**', 1, 2, 'aX**f**'],
    ['[abc](dest) def', 1, 2, '[aX](dest)ef'],
    ['abc [def](dest)', 1, 2, 'aX[f](dest)'],
    ['**abc** def', 0, 2, 'Xef'],
    ['abc [def](dest)', 1, 3, 'aX'],
  ]) {
    await load(markdown);
    await page.locator('#paper p').click({ position: { x: 400, y: 10 } });
    await page.locator('#paper p').evaluate((p, [a,b]) => {
      const left = p.firstChild, right = p.lastChild;
      getSelection().setBaseAndExtent(left.firstChild || left, a, right.firstChild || right, b);
    }, [a,b]);
    await page.keyboard.type('X');
    assert.equal(await snapshot(), expected, markdown);
    await command('undo');
    assert.equal(await snapshot(), markdown);
  }
  for (const type of ['cut', 'paste']) {
    await load('**abc** [def](dest)');
    await page.locator('#paper p').click({ position: { x: 400, y: 10 } });
    await page.locator('#paper p').evaluate((p, type) => {
      getSelection().setBaseAndExtent(p.firstChild.firstChild, 1, p.lastChild.firstChild, 2);
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', 'Z');
      document.activeElement.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
    }, type);
    assert.equal(await snapshot(), type === 'cut' ? '**a**[f](dest)' : '**aZ**[f](dest)');
  }
  const inputEvent = (inputType, text) => page.evaluate(([inputType, text]) => {
    const dataTransfer = new DataTransfer();
    if (text) dataTransfer.setData('text/plain', text);
    document.activeElement.dispatchEvent(new InputEvent('beforeinput',
      { inputType, dataTransfer, bubbles: true, cancelable: true }));
  }, [inputType, text]);
  await load('甲保留乙');
  await clickText('p', 1);
  await select('p', 1, 3);
  for (const html of ['', '<img src="file:///example.png">']) {
    await page.evaluate(html => {
      const clipboardData = new DataTransfer();
      if (html) clipboardData.setData('text/html', html);
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, html);
    assert.equal(await snapshot(), '甲保留乙', 'an unsupported clipboard must not erase the selection');
    assert.equal(await page.evaluate(() => getSelection().toString()), '保留');
  }
  await inputEvent('insertFromPaste');
  assert.equal(await snapshot(), '甲保留乙');
  await inputEvent('insertFromDrop', '插入');
  assert.equal(await snapshot(), '甲插入乙');
  await command('undo');
  assert.equal(await snapshot(), '甲保留乙');
  for (const symbol of ['😀', '👨‍👩‍👧‍👦', 'e\u0301']) {
    for (const backward of [true, false]) {
      await load('甲' + symbol + '乙');
      await clickText('p', 1);
      await select('p', backward ? 1 + symbol.length : 1);
      await inputEvent(backward ? 'deleteContentBackward' : 'deleteContentForward');
      assert.equal(await snapshot(), '甲乙', 'deletion with no target range removes one whole grapheme');
      await command('undo');
      assert.equal(await snapshot(), '甲' + symbol + '乙');
    }
  }
  const controlText = 'HEAD\0TAIL\u2028行\u2029尾\r\n正文';
  await load(controlText);
  await clickText('p', 1);
  await page.keyboard.press('Control+Home');
  await page.keyboard.insertText('X');
  await page.keyboard.press('Control+End');
  await page.keyboard.insertText('Y');
  assert.equal(await snapshot(), 'X' + controlText + 'Y');
  await load('a `&amp;` z');
  await page.locator('#paper p').click({ position: { x: 2, y: 6 } });
  await select('code', 1, 4);
  await page.keyboard.insertText('copy');
  assert.equal(await snapshot(), 'a `&copy;` z');
  await load('甲 $x^2$ 乙');
  await page.locator('#paper eq').click();
  const formula = page.getByRole('textbox', { name: '编辑公式' });
  assert.equal(await formula.inputValue(), 'x^2');
  await formula.fill('y^3');
  assert.equal(await page.locator('#paper eq').getAttribute('data-tex'), 'y^3');
  assert.equal(await snapshot(), '甲 $y^3$ 乙');
  await load('甲 ![乙](https://images.example/success.png) 乙');
  await page.locator('#paper img').evaluate(img => { img.width = 40; img.height = 40; });
  await page.locator('#paper img').click();
  await page.keyboard.insertText('插图');
  assert.equal(await snapshot(), '甲 插图 乙');

  for (const [syntax, selector, spelling] of [
    ['# 甲 **strong** 尾', 'h1 strong', '**strong**'],
    ['前 _em_ 后', 'p em', '_em_'],
    ['前 <u>under</u> 后', 'p u', '<u>under</u>'],
    ['- 甲 **strong** 乙', 'li strong', '**strong**'],
    ['| 甲 | 乙 |\n| --- | --- |\n| **strong** | _em_ |', 'td strong', '**strong**'],
  ]) {
    await load(syntax + '\n\n下一段');
    await page.locator('#paper ' + selector).click();
    assert.equal(await page.locator('#paper .inline-mark-source').textContent(), spelling, syntax);
    assert.equal(await snapshot(), syntax + '\n\n下一段');
    await select('.inline-mark-source', 0, spelling.length);
    await page.keyboard.insertText('普通');
    await page.getByText('下一段', { exact: true }).click();
    assert.equal(await page.locator('.inline-mark-source').count(), 0);
    assert.equal(await snapshot(), syntax.replace(spelling, '普通') + '\n\n下一段');
    await command('undo');
    assert.equal(await snapshot(), syntax + '\n\n下一段');
  }
  await load('前 **加粗** 后');
  await page.locator('#paper strong').click();
  await select('.inline-mark-source', 6);
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await select('.inline-mark-source', 0, 2);
  await page.keyboard.press('Delete');
  await page.keyboard.press('End');
  assert.equal(await page.locator('.inline-mark-source').count(), 0);
  assert.equal(await snapshot(), '前 加粗 后');
  await load('前一段\n\n这里选择文字再继续');
  const points = await page.locator('#paper p').last().evaluate(el => [2,6].map(i => {
    const range = document.createRange();
    range.setStart(el.firstChild, i);
    range.collapse(true);
    const box = range.getBoundingClientRect();
    return [box.x, box.y + box.height / 2];
  }));
  await page.mouse.move(...points[0]);
  await page.mouse.down();
  await page.mouse.move(...points[1], { steps: 8 });
  await page.mouse.up();
  assert.equal(await page.evaluate(() => getSelection().toString()), '选择文字');
  await page.keyboard.press('Control+i');
  assert.equal(await snapshot(), '前一段\n\n这里*选择文字*再继续');
  assert.equal(await page.locator('#paper em').innerText(), '选择文字');
  for (const [id, expected] of Object.entries({
    bold: '**文字**', italic: '*文字*', underline: '<u>文字</u>', strike: '~~文字~~',
    inlineCode: '\x60文字\x60', mathInline: '$文字$', link: '[文字]()',
  })) {
    await load('前文字后');
    await select('p', 3, 1);
    if (id === 'inlineCode') await page.keyboard.press('Control+Shift+Backquote');
    else await command(id);
    assert.equal(await snapshot(), '前' + expected + '后', id);
  }
  await load('');
  await command('mathBlock');
  const blockMath = page.getByRole('textbox', { name: '编辑公式' });
  assert.ok(await blockMath.evaluate(el => el === document.activeElement));
  await page.keyboard.insertText('x^2');
  assert.equal(await snapshot(), '$$\nx^2\n$$');
  assert.equal(await page.locator('#paper eqn').getAttribute('data-tex'), 'x^2');
  await page.keyboard.press('Escape');
  await page.locator('#paper eqn').click();
  assert.equal(await blockMath.inputValue(), 'x^2');
  await blockMath.fill('');
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('#paper eqn').evaluate(el => el.getBoundingClientRect().height > 12));
  assert.equal(await snapshot(), '$$\n\n$$');
  await page.locator('#paper eqn').click();
  await page.keyboard.press('Control+Enter');
  await page.keyboard.insertText('下一段');
  assert.equal(await snapshot(), '$$\n\n$$\n\n下一段');
  console.log('Passed rendered heading, quote, inline markup, IME, source fidelity, undo and preference switching.');
}
