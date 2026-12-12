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
    for (const [prefix, selector] of [['# ', 'h1'], ['###### ', 'h6'], ['> ', 'blockquote']]) {
      const text = '上文\r\n\r\n' + prefix + '\r\n\r\n下文';
      await load(text);
      const empty = page.locator('#paper ' + selector);
      assert.ok(await empty.evaluate(e => e.offsetHeight + .5 >= parseFloat(getComputedStyle(e).lineHeight)),
        'unfocused empty blocks must remain clickable');
      await empty.click();
      await page.keyboard.insertText('第一字');
      assert.equal(await snapshot(), text.replace(prefix, prefix + '第一字'));
      await send({ type: 'command', id: 'undo' });
      assert.equal(await snapshot(), text);
    }
    await load('上文\n\n## ');
    await page.locator('#paper p').first().click();
    await key('Control+End');
    await send({ type: 'command', id: 'underline' });
    await page.keyboard.insertText('开头');
    await send({ type: 'command', id: 'underline' });
    await page.keyboard.insertText('后');
    assert.equal(await snapshot(), '上文\n\n## <u>开头</u>后', 'an empty format in a heading accepts the first keystroke');
    for (const [prefix, style, marker] of [['> ', 'strike', '~~'], ['> > ', 'bold', '**']]) {
      const text = '上文\n\n' + prefix;
      const after = '\r\n\r\n\r\n下文\r\n\r\n\r\n';
      await load(text + after);
      assert.equal(await blanks.count(), 2, 'a quote must not consume the next empty row');
      await page.locator('#paper blockquote').last().click();
      await send({type: 'command', id: style});
      assert.equal(await page.locator('#paper :is(hr,pre)').count(), 0, 'empty quote formatting stays editable');
      await page.keyboard.insertText('字');
      await send({type: 'command', id: style});
      await page.keyboard.insertText('外');
      assert.equal(await snapshot(), text + marker + '字' + marker + '外' + after);
      await load(text + '\r\n'.repeat(5));
      const rows = await blanks.last().evaluate(e => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight));
      assert.ok(Math.abs(rows - 5) < .05, 'an empty quote at EOF keeps every trailing row');
      await below(false);
      await page.keyboard.insertText('尾');
      assert.equal(await snapshot(), text + '\r\n'.repeat(5) + '尾');
    }
    const article = '# 标题\r\n\r\n中间\r\n\r\n**末段**\r\n\r\n\r\n';
    await load(article);
    await page.locator('#paper p').first().click();
    await key('Control+End');
    await page.keyboard.insertText('末');
    assert.equal(await snapshot(), article + '末', 'Ctrl+End reaches the final empty row across blocks');
    await key('Control+Home');
    await page.keyboard.insertText('首');
    assert.equal(await snapshot(), article.replace('标题', '首标题') + '末', 'Ctrl+Home preserves the heading prefix');
    await key('Control+End');
    await key('Enter');
    await key('Control+Home');
    assert.equal(await snapshot(), article.replace('标题', '首标题') + '末\r\n');
    for (const tail of ['**末尾**', '## **标题**', '[链接](a.md)', '![图像](https://images.example/a.png)', '正文  ', '末尾\n===']) {
      const text = '第一段\n\n' + tail;
      await load(text);
      await page.locator('#paper p').first().click();
      await key('Control+End');
      await key('Enter');
      await key('Enter');
      await page.keyboard.insertText('后');
      assert.equal(await snapshot(), text + '\n\n后', 'Ctrl+End cannot split the final Markdown construct');
      await load(text);
      const box = await page.locator('#paper > section').last().boundingBox();
      await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
      await key('Enter');
      await key('Enter');
      await below(false);
      await page.keyboard.insertText('后');
      assert.equal(await snapshot(), text + '\n\n后', 'a click past the last glyph leaves the markup intact');
    }
    const front = '---\ntitle: 文档\n---\n\n';
    for (const head of [front, '[ref]: a.md\n\n']) {
      await load(head + '正文\n\n末段');
      await page.locator('#paper p').last().click();
      await key('Control+Home');
      await page.keyboard.insertText('首');
      assert.ok((await snapshot()).startsWith(head.trimEnd() + '\n'), 'keep metadata and references intact');
    }
    await load('开头\n\n**最后**');
    await page.locator('#paper p').first().click();
    await below(false);
    await page.keyboard.insertText('续写');
    assert.equal(await snapshot(), '开头\n\n**最后**续写', 'an occupied last row also accepts input below the page');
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
  await checkStructuralGaps(page, send, snapshot);
  console.log('Passed trailing blank row retention, click placement, undo and subsequent input in both focus modes.');
}

async function checkStructuralGaps(page, send, snapshot) {
  const key = name => page.keyboard.press(name);
  const load = text => send({ type: 'load', text });
  const command = id => send({ type: 'command', id });
  const blank = page.locator('#paper > .blank-lines').first();
  for (const [block, selector, needsGap] of [
    ['2. 甲\n3. 乙', 'ol > li', true], ['1. \n2. 乙', 'ol > li', true], ['- \n- 乙', 'ul > li', true],
    ['标题\n---', 'h2', true], ['标题\n===', 'h1', true], ['---', 'hr', true],
    ['    第一行\n    第二行', 'pre', true], ['[TOC]', 'nav.toc', true],
    ['[id]: /notes\n\n[链接][id]', 'a', true], ['<span>\n文字\n</span>', 'span', true],
    ['1. 甲\n2. 乙', 'ol > li', false], ['- 甲', 'ul > li', false], ['# 标题', 'h1', false],
    ['~~~\n代码\n~~~', 'pre', false], ['> 引用', 'blockquote', false], ['|头|\n|---|\n|格|', 'td', false],
  ]) {
    const text = '上文\r\n\r\n' + block;
    await load(text);
    const element = page.locator('#paper ' + selector);
    const original = await element.allTextContents();
    assert.ok(original.length, block);
    await page.locator('#paper > section > p').first().click();
    await key('End');
    await key('Enter');
    assert.equal(await snapshot(), '上文\r\n\r\n\r\n' + block);
    await page.keyboard.insertText('填');
    await key('Escape');
    assert.equal(await snapshot(), '上文\r\n\r\n填\r\n' + (needsGap ? '\r\n' : '') + block);
    assert.deepEqual(await element.allTextContents(), original, block);
    await command('undo');
    assert.equal(await snapshot(), '上文\r\n\r\n\r\n' + block);
    await command('undo');
    assert.equal(await snapshot(), text);
  }

  for (const block of ['- 甲\n- 乙', '> 引用', '| 头 |\n| --- |\n| 甲 |', '[TOC]']) {
    await load(block + '\n');
    await blank.click();
    await key('ArrowUp');
    await key('ArrowDown');
    await page.keyboard.insertText('尾');
    assert.equal(await snapshot(), block + '\n\n尾');
    await command('undo');
    assert.equal(await snapshot(), block + '\n');
    await blank.click();
    await key('Enter');
    await page.keyboard.insertText('末');
    assert.equal(await snapshot(), block + '\n\n末', 'an existing separator must not be duplicated');
  }
  await load('\n2. 甲\n3. 乙');
  await blank.click();
  await page.keyboard.insertText('\u3000');
  await page.keyboard.insertText('开头');
  assert.equal(await snapshot(), '\u3000开头\n\n2. 甲\n3. 乙');
  assert.equal(await page.locator('#paper li').count(), 2);

  const session = await page.context().newCDPSession(page);
  try {
    for (const revealMarkupOnFocus of [true, false]) {
      await send({ type: 'preferences', editor: { revealMarkupOnFocus } });
      for (const [before, expected] of [
        ['前\r\n\n  \r\n标题\n---', '前\r\n\n 填字 \r\n\r\n标题\n---'],
        ['> 引用\r\n  \n', '> 引用\r\n\r\n 填字 \n'],
      ]) {
        await load(before);
        await blank.click();
        await key('Home');
        await key('ArrowRight');
        await session.send('Input.imeSetComposition', { text: '填字', selectionStart: 2, selectionEnd: 2 });
        assert.equal(await snapshot(), expected);
        await session.send('Input.insertText', { text: '填字' });
        assert.equal(await snapshot(), expected);
        await command('undo');
        assert.equal(await snapshot(), before);
        await command('redo');
        await page.keyboard.insertText('后');
        assert.equal(await snapshot(), expected.replace('填字', '填字后'));
      }
    }
  } finally { await session.detach(); }
}
