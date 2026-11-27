import assert from 'node:assert/strict';

export async function checkHorizontalRules(page, send, snapshot) {
  const load = (text, options = {}) => send({ type: 'load', text, ...options });
  const rules = page.locator('#paper hr');
  const press = key => page.keyboard.press(key);
  const type = text => page.keyboard.insertText(text);
  const undo = async () => {
    // The desktop host normally dispatches this request back to the WebView.
    const from = await page.evaluate(() => window.records.length);
    await press('Control+z');
    const id = await page.evaluate(from => window.records.slice(from).find(r => r.type === 'requestCommand')?.id, from);
    assert.equal(id, 'undo');
    await send({ type: 'command', id });
  };
  const clickRule = async side => {
    const box = await rules.first().boundingBox();
    assert.ok(box, 'horizontal rule is rendered');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + side * 3);
  };

  for (const revealMarkupOnFocus of [false, true]) {
    await send({ type: 'preferences', editor: { revealMarkupOnFocus } });
    const text = '# 上文\r\n---\r\n下文';
    for (const [side, expected] of [[-1, text.replace('上文', '上文字')], [1, text.replace('下文', '字下文')]]) {
      await load(text);
      await clickRule(side);
      assert.equal(await snapshot(), text, 'clicking alone preserves the document');
      await type('字');
      assert.equal(await snapshot(), expected, 'type on the chosen side of the line');
      assert.equal(await rules.count(), 1);
    }

    // Consecutive rules have no caret stop. Navigation alone never edits the input.
    const consecutive = '# 上文\n---\n***\n下文';
    await load(consecutive);
    await page.locator('#paper h1').click();
    await press('ArrowDown');
    const focusedBlock = () => page.evaluate(() => document.activeElement.closest('.block')?.dataset.index);
    assert.equal(await focusedBlock(), '3', 'Down lands beyond both rules');
    await press('ArrowUp');
    assert.equal(await focusedBlock(), '0', 'Up lands above both rules');
    assert.equal(await snapshot(), consecutive);

    // The rule and its line ending are one deletion. Text on either side survives.
    for (const [before, marker, eol] of [['# 标题\n', '---', '\n'], ['前文\r\n\r\n', '* * *', '\r\n'], ['', '___', '\n']]) {
      const original = before + marker + eol + '后文';
      await load(original);
      await page.getByText('后文', { exact: true }).click();
      await press('Home');
      await press('Backspace');
      assert.equal(await snapshot(), before + '后文', 'Backspace at start of next line');
      assert.equal(await rules.count(), 0);
      await undo();
      assert.equal(await snapshot(), original, 'one undo restores the original bytes');
      assert.equal(await rules.count(), 1);
    }
  }

  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  await load('***\r\n\r\n\r\n正文');
  await page.getByText('正文', { exact: true }).click();
  await press('Home');
  await press('Backspace');
  assert.equal(await snapshot(), '***\r\n\r\n正文', 'consume the visible blank line before reaching the rule');
  for (const side of [-1, 1]) {
    await load('---');
    await clickRule(side);
    assert.equal(await snapshot(), '---', 'clicking at a document boundary creates no saved blank lines');
    await type('边界');
    const text = await snapshot();
    assert.match(text, side < 0 ? /^边界\n+---$/ : /^---\n+边界$/);
    await load(text);
    assert.equal(await rules.count(), 1, 'rule still renders after reopening');
    assert.equal(await page.locator('#paper p').innerText(), '边界');
  }
  await load('---');
  await clickRule(1);
  await press('Backspace');
  assert.equal(await snapshot(), '', 'Backspace on the empty line below the final rule');
  await undo();
  assert.equal(await snapshot(), '---');

  await load('');
  await send({ type: 'command', id: 'hr' });
  assert.equal(await snapshot(), '---');
  await type('正文');
  assert.match(await snapshot(), /^---\n+正文$/);
  assert.equal(await rules.count(), 1);

  // A marker in the full source view or a fenced code block is ordinary text.
  await load('# 标题\n---\n正文', { source: true });
  await page.locator('#source').focus();
  await press('Control+Home');
  await press('ArrowDown');
  await press('End');
  await press('Backspace');
  assert.equal(await snapshot(), '# 标题\n--\n正文');
  await load('~~~txt\n---\n正文\n~~~');
  await page.locator('#paper pre code').click();
  await press('Control+End');
  await press('Home');
  await press('Backspace');
  assert.equal(await snapshot(), '~~~txt\n---正文\n~~~');
  assert.equal(await rules.count(), 0);

  const quote = '> 上文\n> ***\n> 下文';
  for (const [text, parent] of [[quote, 'blockquote'], ['- 上文\n\n  ***\n\n  下文', 'li']]) {
    for (const [side, expected] of [[-1, text.replace('上文', '上文字')], [1, text.replace('下文', '字下文')]]) {
      await load(text);
      await clickRule(side);
      await type('字');
      assert.equal(await snapshot(), expected, 'type next to a horizontal rule inside ' + parent);
      assert.equal(await page.locator('#paper ' + parent + ' hr').count(), 1);
      await load(expected);
      assert.deepEqual(await page.locator('#paper ' + parent + ' p').allInnerTexts(),
        side < 0 ? ['上文字', '下文'] : ['上文', '字下文']);
    }
  }
  await load(quote);
  const quotedLines = page.locator('#paper blockquote p');
  await quotedLines.first().click();
  await press('ArrowDown');
  const currentParagraph = () => page.evaluate(() => {
    const node = getSelection().focusNode;
    return (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest('p')?.textContent;
  });
  assert.equal(await currentParagraph(), '下文');
  await press('ArrowUp');
  assert.equal(await currentParagraph(), '上文');
  assert.equal(await snapshot(), quote);
  await quotedLines.last().click();
  await press('Home');
  await press('Backspace');
  assert.equal(await snapshot(), '> 上文\n> 下文', 'delete only the quoted rule');
  await undo();
  assert.equal(await snapshot(), quote);

  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  await load(quote);
  await clickRule(1);
  await press('ArrowUp');
  await type('字');
  assert.match(await snapshot(), /^> [^\n]*字[^\n]*\n> \*\*\*\n> 下文$/);
  for (const home of [false, true]) {
    await load(quote);
    await clickRule(1);
    if (home) await press('Home');
    await press('Backspace');
    assert.equal(await snapshot(), '> 上文\n> 下文', 'delete from the quoted content start or the source line start');
    await undo();
    assert.equal(await snapshot(), quote);
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  console.log('Passed horizontal rule click, navigation, atomic deletion, undo, boundary and source checks.');
}
