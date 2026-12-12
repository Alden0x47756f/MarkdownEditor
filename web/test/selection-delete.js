import assert from 'node:assert/strict';

export async function checkSelectionDeletion(page, send, snapshot) {
  async function point(needle, offset) {
    return page.locator('#paper').evaluate((root, [needle, offset]) => {
      const tree = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node; (node = tree.nextNode());) {
        const start = node.data.indexOf(needle);
        if (start < 0) continue;
        const caret = new Range();
        caret.setStart(node, start + offset);
        caret.collapse(true);
        const box = caret.getBoundingClientRect();
        return [box.x, box.y + box.height / 2];
      }
      throw new Error('Missing text: ' + needle);
    }, [needle, offset]);
  }
  async function drag(start, end) {
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(...end, { steps: 10 });
    await page.mouse.up();
    assert.ok(await page.evaluate(() => !getSelection().isCollapsed ||
      document.activeElement.selectionStart < document.activeElement.selectionEnd));
  }

  // Start on a wrapped line in one item and end inside inline code in another.
  const start = 'the selected text', end = 'last.value';
  const sample = [
    '### Selection sample', '',
    '- **First item** contains a short introduction.',
    '- **Second item** contains ' + 'enough words to wrap across the editor. '.repeat(4) + 'Keep ' + start + '.',
    '- **Middle item** with `inline code` and ordinary text.',
    '- **Last item** ends with `' + end + '`.', '', '后文',
  ].join('\r\n');
  await page.setViewportSize({width: 1120, height: 1280});
  for (const [reverse, key] of [[false, 'Backspace'], [true, 'Delete']]) {
    await send({type: 'load', text: sample});
    await page.getByText('First item', {exact: true}).click(); // Leave a different editing host active.
    const a = await point(start, 0), b = await point(end, end.length);
    await drag(reverse ? b : a, reverse ? a : b);
    const selected = await page.evaluate(() => getSelection().toString());
    assert.ok(selected.startsWith(start) && selected.endsWith(end), selected);
    await page.keyboard.press(key);
    const expected = sample.slice(0, sample.indexOf(start)) + sample.slice(sample.indexOf(end) + end.length + 1);
    assert.equal(await snapshot(), expected);
    await page.keyboard.insertText('续');
    assert.equal(await snapshot(), expected.replace('Keep .', 'Keep 续.'));
    await send({type: 'command', id: 'undo'});
    await send({type: 'command', id: 'undo'});
    assert.equal(await snapshot(), sample);
  }
  const crossBlock = '# Heading\r\n\r\nBefore **Alpha** tail\r\n\r\n- middle\r\n- \x60Bravo\x60 after\r\n\r\nEnd';
  const joined = '# Heading\r\n\r\nBefore **Al**\x60vo\x60 after\r\n\r\nEnd';
  for (const action of ['Backspace', 'cut', 'deleteSelection']) {
    await send({type: 'load', text: crossBlock});
    const a = await point('Alpha', 2), b = await point('Bravo', 3);
    await drag(a, b);
    if (action === 'cut') await page.keyboard.press('Control+x');
    else if (action === 'Backspace') await page.keyboard.press(action);
    else await send({type: 'command', id: action});
    assert.equal(await snapshot(), joined, action);
    await send({type: 'command', id: 'undo'});
    assert.equal(await snapshot(), crossBlock);
  }
  const fullMark = '前文 **this entire\r\nbold run** 后文';
  await send({type: 'load', text: fullMark});
  await drag(await point('this entire', 0), await point('bold run', 'bold run'.length));
  await page.keyboard.press('Backspace');
  assert.equal(await snapshot(), '前文  后文');
  console.log('Passed forward/reverse list selections, cross-block cut and deletion, formatting boundaries, caret and undo.');
  await checkLocalDrag(page, send, snapshot, point, drag);
  await checkDragFromCaret(page, send, snapshot, point, drag);
  await checkCodeEdges(page, send, snapshot, point, drag);
  await checkSelectionReplacement(page, send, snapshot, point, drag);
  await checkTableSelectionDeletion(page, send, snapshot, point, drag);
  await page.setViewportSize({width: 1100, height: 800});
}

async function checkDragFromCaret(page, send, snapshot, point, drag) {
  for (const [text, result] of [
    ['abcdef\n\nghijkl', 'abjkl'],
    ['## abcdef\n\n## ghijkl', '## abjkl'],
    ['- abcdef\n- ghijkl', '- abjkl'],
    ['~~~js\nabcdef\n~~~\n\nghijkl', '~~~js\nab\n~~~\njkl'],
    ['| 名 |\n| --- |\n| abcdef |\n| ghijkl |', '| 名 |\n| --- |\n| abcdef |\n| ghijkl |']
  ]) {
    for (const backwards of [false, true]) {
      await send({ type: 'load', text });
      const a = await point('abcdef', 2), b = await point('ghijkl', 3);
      await page.mouse.click(...await point(backwards ? 'ghijkl' : 'abcdef', 1));
      await drag(backwards ? b : a, backwards ? a : b);
      const selected = await page.evaluate(() => getSelection().toString());
      assert.match(selected, /cdef[\s\S]*ghi/, 'drag out of active editor in ' + text);
      await page.keyboard.press('Backspace');
      assert.equal(await snapshot(), result);
    }
  }
  for (const separator of [' ', '\n\n']) {
    const text = '**abcdef**' + separator + 'ghijkl';
    await send({ type: 'load', text });
    await page.mouse.click(...await point('abcdef', 1));
    await drag(await point('abcdef', 2), await point('ghijkl', 3));
    await page.keyboard.press('Backspace');
    assert.equal(await snapshot(), '**ab**jkl');
  }
}

async function checkCodeEdges(page, send, snapshot, point, drag) {
  const sample = '前文内容\r\n\r\n~~~~js\r\nABCDE\r\nFGHIJ\r\n~~~~\r\n\r\n后文内容\r\n\r\n## 末尾';
  for (const [a, b, expected] of [
    [['ABCDE', 2], ['后文内容', 2], '前文内容\r\n\r\n~~~~js\r\nAB@\r\n~~~~\r\n内容\r\n\r\n## 末尾'],
    [['前文内容', 2], ['ABCDE', 2], '前文@\r\n~~~~js\r\nCDE\r\nFGHIJ\r\n~~~~\r\n\r\n后文内容\r\n\r\n## 末尾'],
    [['ABCDE', 0], ['后文内容', 2], '前文内容\r\n\r\n@内容\r\n\r\n## 末尾'],
    [['前文内容', 2], ['FGHIJ', 5], '前文@\r\n\r\n后文内容\r\n\r\n## 末尾']
  ]) {
    for (const input of ['', '补']) {
      await send({ type: 'load', text: sample });
      const start = await point(...a), end = await point(...b);
      if (input) {
        await drag(end, start);
        await page.keyboard.insertText(input);
      } else {
        await drag(start, end);
        await page.keyboard.press('Backspace');
      }
      assert.equal(await snapshot(), expected.replace('@', input));
      assert.equal(await page.locator('#paper h2').innerText(), '末尾');
      await send({ type: 'command', id: 'undo' });
      assert.equal(await snapshot(), sample);
    }
  }
}

async function checkLocalDrag(page, send, snapshot, point, drag) {
  for (const text of ['abcdef', '## abcdef', '- abcdef', '| 列 |\n| --- |\n| abcdef |', '~~~js\nabcdef\n~~~']) {
    for (const backwards of [false, true]) {
      await send({ type: 'load', text });
      const a = await point('abcdef', 1), b = await point('abcdef', 4);
      await drag(backwards ? b : a, backwards ? a : b);
      assert.equal(await page.evaluate(() => getSelection().toString()), 'bcd');
      if (backwards) {
        await page.keyboard.press('Backspace');
        assert.equal(await snapshot(), text.replace('bcd', ''));
      } else {
        // Replacing a selection with identical text still moves the caret.
        await page.keyboard.insertText('bcd');
        await page.keyboard.insertText('续');
        assert.equal(await snapshot(), text.replace('bcd', 'bcd续'));
      }
      await send({ type: 'command', id: 'undo' });
      assert.equal(await snapshot(), text);
    }
  }
}

async function checkSelectionReplacement(page, send, snapshot, point, drag) {
  const examples = [
    ['前文\r\n\r\nABCDEF\r\n\r\nUVWXYZ', 'ABCDEF', 'UVWXYZ', '前文\r\n\r\nA@Z'],
    ['- 前文\n- ABCDEF\n- UVWXYZ', 'ABCDEF', 'UVWXYZ', '- 前文\n- A@Z'],
    ['前文\n\n| 列 |\n| --- |\n| ab**cd**ef |', 'ab', 'ef', '前文\n\n| 列 |\n| --- |\n| a@f |'],
  ];
  const session = await page.context().newCDPSession(page);
  try {
    for (const [text, first, last, expected] of examples) {
      for (const [action, insert] of [['key', 'x'], ['paste', '替换'], ['ime', '拼音'], ['text', '续']]) {
        await send({ type: 'load', text });
        await page.mouse.click(...await point('前文', 1));
        const a = await point(first, 1), b = await point(last, last.length - 1);
        if (action === 'paste' || action === 'ime') await drag(b, a);
        else await drag(a, b);
        if (action === 'paste') {
          await page.evaluate(value => {
            const clipboardData = new DataTransfer();
            clipboardData.setData('text/plain', value);
            document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
          }, insert);
        } else if (action === 'ime') {
          await session.send('Input.imeSetComposition', { text: insert, selectionStart: 2, selectionEnd: 2 });
          await session.send('Input.insertText', { text: insert });
        } else if (action === 'key') await page.keyboard.press(insert);
        else await page.keyboard.insertText(insert);
        assert.equal(await snapshot(), expected.replace('@', insert), action + ' replaces the visible selection');
        await send({ type: 'command', id: 'undo' });
        assert.equal(await snapshot(), text);
      }
    }
    const marked = '前文 **apple** 尾\r\n\r\n- 一\r\n- \x60Bravo\x60 后文';
    for (const action of ['cancel', 'commit', 'Enter']) {
      await send({ type: 'load', text: marked });
      await drag(await point('apple', 2), await point('Bravo', 3));
      if (action === 'Enter') {
        await page.keyboard.press('Enter');
        assert.equal(await snapshot(), '前文 **ap**\r\n\x60vo\x60 后文');
      } else {
        const compose = text => session.send('Input.imeSetComposition', {
          text, selectionStart: text.length, selectionEnd: text.length
        });
        await compose('pin');
        assert.equal(await snapshot(), '前文 **appin**\x60vo\x60 后文');
        if (action === 'cancel') {
          await compose('');
          assert.equal(await snapshot(), marked);
          await page.keyboard.insertText('拼');
        } else await session.send('Input.insertText', { text: '拼' });
        assert.equal(await snapshot(), '前文 **ap拼**\x60vo\x60 后文');
      }
      await send({ type: 'command', id: 'undo' });
      assert.equal(await snapshot(), marked);
    }
  } finally { await session.detach(); }
  console.log('Passed typing, pasting and IME over a drag selection outside the previous editing host.');
}

async function checkTableSelectionDeletion(page, send, snapshot, point, drag) {
  const before = '前段开始。\r\n\r\n', after = '\r\n后段结尾。';
  const table = '| 表头甲 | 表头乙 |\r\n| :--- | ---: |\r\n| 数据甲 | 末格乙 |';
  const tableDocument = before + table + '\r\n' + after;
  const load = () => send({type: 'load', text: tableDocument});
  const command = id => send({type: 'command', id});
  async function select(a, b) { await drag(await point(...a), await point(...b)); }
  const copiedText = () => page.evaluate(() => {
    const clipboardData = new DataTransfer();
    document.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
    return clipboardData.getData('text/plain');
  });
  for (const [a, b, expected] of [
    [['表头乙', 1], ['末格乙', 2], '头乙\n数据甲\t末格'],
    [['末格乙', 2], ['表头乙', 1], '头乙\n数据甲\t末格'],
    [['表头甲', 0], ['末格乙', 3], table],
    [['数据甲', 1], ['后段结尾。', 2], '据甲\t末格乙\r\n\r\n后段'],
  ]) {
    await load();
    await select(a, b);
    assert.equal(await copiedText(), expected);
  }
  for (const [a, b, key] of [
    [['数据甲', 1], ['后段结尾。', 2], 'Backspace'],
    [['后段结尾。', 2], ['数据甲', 1], 'Delete'],
    [['前段开始。', 2], ['表头甲', 1], 'Backspace'],
    [['前段开始。', 2], ['表头甲', 1], 'Control+Backspace'],
    [['表头甲', 1], ['末格乙', 3], 'deleteSelection'],
    [['表头甲', 0], ['末格乙', 2], 'Control+x'],
  ]) {
    await load();
    await select(a, b);
    if (key === 'deleteSelection') await command(key); else await page.keyboard.press(key);
    assert.equal(await snapshot(), tableDocument, 'partial table selection: ' + key);
  }
  await load();
  await select(['数据甲', 1], ['后段结尾。', 2]);
  const cut = await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'existing clipboard');
    const event = new ClipboardEvent('cut', { clipboardData, bubbles: true, cancelable: true });
    document.activeElement.dispatchEvent(event);
    return [event.defaultPrevented, clipboardData.getData('text/plain')];
  });
  assert.deepEqual(cut, [true, 'existing clipboard']);
  assert.equal(await snapshot(), tableDocument);
  const stopped = await page.locator('#paper').evaluate(root => {
    const event = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', bubbles: true, cancelable: true });
    root.dispatchEvent(event);
    return event.defaultPrevented;
  });
  assert.ok(stopped);
  assert.equal(await snapshot(), tableDocument);
  for (const [a, b, key, expected] of [
    [['表头甲', 0], ['末格乙', 3], 'Backspace', before + after],
    [['末格乙', 3], ['表头甲', 0], 'Delete', before + after],
    [['表头甲', 0], ['后段结尾。', 2], 'Backspace', before + '结尾。'],
    [['前段开始。', 2], ['末格乙', 3], 'Delete', '前段' + after],
    [['前段开始。', 2], ['后段结尾。', 2], 'Backspace', '前段结尾。'],
  ]) {
    await load();
    await select(a, b);
    await page.keyboard.press(key);
    assert.equal(await snapshot(), expected, 'whole table between selection edges');
    assert.equal(await page.locator('#paper table').count(), 0);
    await command('undo');
    assert.equal(await snapshot(), tableDocument);
  }
  await load();
  await page.getByText('数据甲', {exact: true}).click();
  await page.keyboard.press('End');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Backspace');
  assert.equal(await snapshot(), tableDocument.replace('数据甲', '数据'));
  await command('undo');
  assert.equal(await snapshot(), tableDocument);
  await send({type: 'preferences', editor: {copyLine: true}});
  await page.locator('#paper th').first().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Control+x');
  assert.equal(await snapshot(), tableDocument, 'cut-current-line cannot remove a table header');
  await send({type: 'preferences', editor: {copyLine: false}});

  for (const grid of ['| 首列 | 末列 |\r\n| :--- | ---: |', '|  | B |\r\n| --- | --- |\r\n| C |   |']) {
    await send({type: 'load', text: before + grid + '\r\n' + after});
    const cells = page.locator('#paper :is(th,td)');
    const from = await cells.first().boundingBox(), to = await cells.last().boundingBox();
    await drag([from.x + 8, from.y + from.height / 2], [to.x + to.width - 8, to.y + to.height / 2]);
    await page.keyboard.press('Backspace');
    assert.equal(await snapshot(), before + after, 'hidden alignment row and empty edge cells');
    await command('undo');
    assert.equal(await snapshot(), before + grid + '\r\n' + after);
  }
  const two = before + table + '\r\n\r\n中段\r\n\r\n' + table.replace('末格乙', '次表末格') + '\r\n' + after;
  await send({type: 'load', text: two});
  await select(['数据甲', 1], ['次表末格', 2]);
  assert.equal(await copiedText(), '据甲\t末格乙\r\n\r\n中段\r\n\r\n表头甲\t表头乙\n数据甲\t次表');
  await select(['前段开始。', 2], ['次表末格', 2]);
  await page.keyboard.press('Delete');
  assert.equal(await snapshot(), two, 'a partial second table protects the entire selection');

  const htmlTable = '<table><tr><th>首列</th><th>次列</th></tr>\r\n' +
    '<tr><td>首值</td><td>末值</td></tr></table>';
  const rawHtml = before + htmlTable + '\r\n' + after;
  await send({type: 'load', text: rawHtml});
  await select(['首值', 1], ['后段结尾。', 2]);
  await page.keyboard.press('Backspace');
  assert.equal(await snapshot(), rawHtml, 'partial raw HTML table selection');
  await send({type: 'load', text: rawHtml});
  await select(['末值', 2], ['首列', 0]);
  await page.keyboard.press('Delete');
  assert.equal(await snapshot(), before + after, 'standalone raw HTML table');
  await command('undo');
  assert.equal(await snapshot(), rawHtml);
  const sharedHtml = before + htmlTable + '<p>同一块的后文</p>\r\n' + after;
  await send({type: 'load', text: sharedHtml});
  await select(['首列', 0], ['末值', 2]);
  await page.keyboard.press('Backspace');
  assert.equal(await snapshot(), sharedHtml, 'unmapped table and siblings in one HTML block');

  for (const [text, pos, key] of [['前段开始。', 'End', 'Delete'], ['后段结尾。', 'Home', 'Backspace']]) {
    await load();
    await page.getByText(text, {exact: true}).click();
    await page.keyboard.press(pos);
    await page.keyboard.press(key);
    assert.ok((await snapshot()).includes(table));
    assert.equal(await page.locator('#paper table').count(), 1, 'block boundary keeps the rendered table');
    assert.equal(await page.locator('#paper table tr').count(), 2);
    assert.equal(await page.locator('#paper table td').last().evaluate(td => td.querySelector('textarea')?.value ?? td.textContent), '末格乙');
  }
  console.log('Passed partial-table deletion guards, whole-table mouse selections in both directions, cell text and undo.');
}
