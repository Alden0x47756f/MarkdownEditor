import assert from 'node:assert/strict';

export async function checkTables(page, send, snapshot) {
  const load = (text, source = false) => send({ type: 'load', text, source });
  const command = id => send({ type: 'command', id });
  const insert = (columns, rows) => send({ type: 'insertTable', columns, rows });
  const input = page.getByRole('textbox', { name: '编辑单元格' });
  await load('');
  await command('table');
  assert.ok(await page.evaluate(() => window.records.some(e => e.type === 'requestCommand' && e.id === 'table')));
  assert.equal(await snapshot(), '');
  await insert(3, 4);
  const table = page.locator('#paper table');
  assert.equal(await table.locator('tr').count(), 4);
  assert.equal(await table.locator('th').count(), 3);
  assert.equal(await table.locator('td').count(), 9);
  assert.ok(await table.evaluate(t => Math.abs(t.getBoundingClientRect().width - t.closest('.block').clientWidth) < 2));
  await page.keyboard.insertText('部门');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('A|B');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('第一行');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.insertText('第二行');
  await page.keyboard.press('Escape');
  assert.equal(await table.locator('th').nth(1).innerText(), 'A|B');
  assert.equal(await table.locator('td').nth(1).innerText(), '第一行\n第二行');
  const saved = await snapshot();
  await load(saved);
  assert.equal(await table.locator('th').first().innerText(), '部门');
  await load('> | label | value |\r\n> |:---|---:|\n> | **bold** | A\\|B |\r\n> | short |\n\nend');
  await table.locator('strong').click();
  assert.equal(await input.inputValue(), 'bold');
  assert.equal(await input.evaluate(el => !!el.closest('td strong')), true);
  await input.fill('改动');
  await table.locator('td').nth(1).click();
  assert.equal(await input.inputValue(), 'A|B');
  assert.equal(await input.evaluate(el => {
    el.select();
    const clipboardData = new DataTransfer();
    el.dispatchEvent(new ClipboardEvent('copy', { clipboardData, bubbles: true, cancelable: true }));
    return clipboardData.getData('text/plain');
  }), 'A|B');
  await input.fill('A|B|C');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await input.fill('补齐');
  const filled = await snapshot();
  assert.match(filled, /> \| \*\*改动\*\* \| A\\\|B\\\|C \|\r\n> \| short \| 补齐 \|/);
  await command('undo');
  assert.ok(!(await snapshot()).includes('补齐'));
  await command('redo');
  assert.equal(await snapshot(), filled);
  await command('source');
  assert.equal(await page.locator('#source').inputValue(), filled.replaceAll('\r\n', '\n'));
  await load('', true);
  await insert(1, 1);
  assert.equal(await snapshot(), '|  |\n| --- |');
  await command('source');
  assert.equal(await table.locator('th').count(), 1);
  const html = '<table><tr><td>保留排版</td></tr></table>';
  await load(html);
  await table.locator('td').click();
  assert.equal(await table.locator('td').innerText(), '保留排版');
  assert.equal(await page.locator('#paper textarea').count(), 0);
  assert.equal(await snapshot(), html);
  await checkTableArrows(page, send, snapshot);
  await checkCellBoundaries(page, send, snapshot);
  await checkOpenEdges(page, send, snapshot);
  await checkShortRows(page, send, snapshot);
  await checkTableContainers(page, send, snapshot);
  await checkTableTools(page, send, snapshot);
  console.log('Passed sized tables, rich cell editing and navigation, escaped pipes, padded rows, mixed EOL, undo/redo, source and reopen.');
}

async function checkShortRows(page, send, snapshot) {
  const header = '上文\r\n\r\n| A | B | C |\n|---|---|---|\r\n';
  const cells = page.locator('#paper td');
  const key = name => page.keyboard.press(name);
  const command = id => send({ type: 'command', id });
  for (const [row, padded] of [['甲', '甲 |  | '], ['| 甲 |', '| 甲 |  | ']]) {
    for (const [via, shortcut, marker] of [['click', 'Control+b', '**'], ['arrow', 'Control+i', '*'], ['end', '', '']]) {
      const original = header + row;
      await send({ type: 'load', text: original });
      if (via === 'end') {
        await page.locator('#paper p').first().click();
        await key('Control+End');
      } else if (via === 'arrow') {
        await cells.nth(1).click();
        await key('ArrowRight');
      } else await cells.last().click();
      assert.equal(await snapshot(), original, 'focus must not write missing cells');
      assert.equal(await cells.last().locator('textarea:focus').count(), 1);
      if (shortcut) await key(shortcut);
      await page.keyboard.insertText('字');
      const saved = header + padded + marker + '字' + marker + ' |';
      assert.equal(await snapshot(), saved);
      await key('Escape');
      assert.deepEqual(await cells.allTextContents(), ['甲', '', '字']);
      await command('undo');
      assert.equal(await snapshot(), original);
      assert.equal(await cells.last().locator('textarea:focus').count(), 1, 'undo must return to the same empty column');
      await command('redo');
      await page.keyboard.insertText('后');
      assert.equal(await snapshot(), saved.replace('字', '字后'));
    }
  }
  for (const cancel of ['Control+b', 'Backspace']) {
    await send({ type: 'load', text: header + '甲' });
    await cells.last().click();
    await key('Control+b');
    await key(cancel);
    assert.equal(await snapshot(), header + '甲');
    await page.keyboard.insertText('替');
    assert.equal(await snapshot(), header + '甲 |  | 替 |');
  }
  // Spaces around a cell are table padding. They must not turn the
  // delimiters of an italic run into operators between adjacent cells.
  for (const row of ['| 甲 |  |  |', '| 甲 |']) {
    for (const [style, tag] of [['italic', 'em'], ['bold', 'strong'], ['underline', 'u']]) {
      await send({type: 'load', text: header + row});
      await cells.last().click();
      await command(style);
      await page.keyboard.insertText(' 字 ');
      const styled = await snapshot();
      await command(style);
      assert.equal(await snapshot(), styled, 'leave ' + style + ' without inserting another pair');
      await page.keyboard.insertText('外');
      await key('Escape');
      assert.equal(await cells.last().locator(tag).textContent(), ' 字 ');
      assert.deepEqual(await cells.allTextContents(), ['甲', '', ' 字 外']);
      await command('undo');
      assert.equal(await snapshot(), styled);
      await command('undo');
      assert.equal(await snapshot(), header + row);
    }
  }
  const session = await page.context().newCDPSession(page);
  try {
    for (const compose of [false, true]) {
      await send({ type: 'load', text: header + '甲' });
      await cells.nth(1).click();
      if (compose) await session.send('Input.imeSetComposition', { text: '字', selectionStart: 1, selectionEnd: 1 });
      await session.send('Input.insertText', { text: '字' });
      await key('Escape');
      await command('undo');
      assert.equal(await snapshot(), header + '甲');
      assert.equal(await cells.nth(1).locator('textarea:focus').count(), 1);
      await command('redo');
      await page.keyboard.insertText('后');
      assert.equal(await snapshot(), header + '甲 | 字后 |');
    }
  } finally { await session.detach(); }
}

export async function checkOpenEdges(page, send, snapshot) {
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  const command = id => send({ type: 'command', id });
  const input = page.locator('#paper textarea[aria-label="编辑单元格"]');
  const base = '甲 | 乙\r\n--- | ---\n丙 | 丁\r\n\r\n后文';
  for (const [tag, index, item, expected, cut] of [
    ['th', 0, '甲', '| ', false], ['th', 1, '乙', ' |', true],
    ['td', 0, '丙', '| ', true], ['td', 1, '丁', ' |', false]
  ]) {
    await send({ type: 'load', text: base });
    await page.locator('#paper ' + tag).nth(index).click();
    await input.evaluate(el => el.select());
    if (cut) await input.evaluate(el => {
      el.dispatchEvent(new ClipboardEvent('cut', { clipboardData: new DataTransfer(), bubbles: true, cancelable: true }));
    });
    else await page.keyboard.press('Backspace');
    const cleared = base.replace(item, expected);
    assert.equal(await snapshot(), cleared);
    await command('undo');
    assert.equal(await snapshot(), base);
    await command('redo');
    assert.equal(await snapshot(), cleared);
    await page.keyboard.insertText('中文かな');
    const rewritten = base.replace(item, index ? '中文かな |' : '| 中文かな');
    assert.equal(await snapshot(), rewritten);
    await send({ type: 'load', text: rewritten });
    assert.equal(await page.locator('#paper ' + tag).nth(index).textContent(), '中文かな');
  }
  for (const [value, mode] of [['**甲**', 'text'], ['**甲**', 'markup'], ['**甲**乙', 'drag']]) {
    const original = '> A | B\n> --- | ---\n> ' + value + ' | 末列';
    await send({ type: 'load', text: original });
    const cell = page.locator('#paper td').first();
    if (mode === 'drag') {
      const [first, last] = await cell.evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const { left, right, top, height } = range.getBoundingClientRect();
        return [[left + 1, top + height / 2], [right - 1, top + height / 2]];
      });
      await page.mouse.move(...first);
      await page.mouse.down();
      await page.mouse.move(...last, { steps: 8 });
      await page.mouse.up();
    } else if (mode === 'markup') {
      await cell.locator('strong').click();
      await cell.locator('.inline-mark-source').evaluate(el => getSelection().selectAllChildren(el));
    } else {
      await cell.click();
      await input.evaluate(el => el.select());
    }
    await page.keyboard.press('Delete');
    const cleared = original.replace(value, '| ');
    assert.equal(await snapshot(), cleared);
    await send({ type: 'load', text: cleared });
    assert.deepEqual(await page.locator('#paper td').allTextContents(), ['', '末列']);
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
}

export async function checkTableContainers(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const command = id => send({ type: 'command', id });
  const input = page.locator('#paper textarea[aria-label="编辑单元格"]');
  const cells = page.locator('#paper th, #paper td');
  for (const [raw, first, last = '乙', path = '丁'] of [
    ['1. 甲 | 乙\r\n--- | ---\n丙 | 丁', '1. 甲'],
    ['> 甲 | 乙\n--- | ---\n丙 | 丁', '> 甲'],
    ['> - 甲 | 乙\n> --- | ---\n> 丙 | 丁', '- 甲'],
    ['- > 1. 甲 | 乙\n  > --- | ---\n  > 丙 | 丁', '1. 甲'],
    ['- | 甲 | 乙 |\n  | --- | --- |\n  | 丙 | 丁 |', '甲'],
    ['甲|D:\\\n---|---\n丙|C:\\目录\\', '甲', 'D:\\', 'C:\\目录\\']
  ]) {
    await load(raw);
    await cells.first().click();
    assert.equal(await input.inputValue(), first);
    await page.keyboard.press('Alt+ArrowRight');
    await page.keyboard.press('Escape');
    const moved = await snapshot();
    await command('undo');
    assert.equal(await snapshot(), raw);
    await load(moved);
    assert.deepEqual(await cells.allTextContents(), [last, first, path, '丙']);
    assert.equal(await page.locator('#paper li table').count(), Number(raw.startsWith('- ')));
    assert.equal(await page.locator('#paper blockquote table').count(), Number(raw.includes('\n>') || raw.startsWith('- >')));
  }
  const header = '1. 甲 | 乙\n--- | ---\n丙 | 丁';
  await load(header);
  await cells.first().click();
  await page.keyboard.press('Alt+ArrowDown');
  await load(await snapshot());
  assert.deepEqual(await cells.allTextContents(), ['丙', '丁', '1. 甲', '乙']);
  await load('- | 甲 | 乙 |\r\n  | --- | --- |\n  丙|丁\r  戊|己');
  await cells.first().click();
  await page.keyboard.press('Alt+ArrowDown');
  await load(await snapshot());
  assert.equal(await page.locator('#paper li table').count(), 1);
  assert.deepEqual(await cells.allTextContents(), ['丙', '丁', '甲', '乙', '戊', '己']);
  const raw = '> 甲 | 乙\r\n> --- | ---\n> 丙 | 丁\n> 戊 | 己';
  for (const value of ['- 计划', '1. 待办', '> 引用', '# 标题', '~~~', '3.5 kg']) {
    await load(raw);
    await cells.nth(2).click();
    await input.evaluate(el => el.select());
    await page.keyboard.insertText(value);
    await page.keyboard.insertText('追加');
    await page.keyboard.press('Escape');
    const result = raw.replace('丙', (value === '3.5 kg' ? '' : '| ') + value + '追加');
    assert.equal(await snapshot(), result);
    await load(result);
    assert.deepEqual(await cells.allTextContents(), ['甲', '乙', value + '追加', '丁', '戊', '己']);
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  const marked = raw.replace('丙', '**丙**');
  await load(marked);
  await cells.nth(2).locator('strong').click();
  await cells.nth(2).locator('.inline-mark-source').evaluate(el => getSelection().selectAllChildren(el));
  await page.keyboard.insertText('1. 事项');
  await page.keyboard.insertText('追記');
  assert.equal(await snapshot(), raw.replace('丙', '| 1. 事项追記'));
  await command('undo');
  await command('undo');
  assert.equal(await snapshot(), marked);
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
}

export async function checkCellBoundaries(page, send, snapshot) {
  const table = '| A | B |\r\n| --- | --- |\r\n| **甲** | 乙 |';
  const original = '前文\r\n\r\n' + table + '\r\n\r\n后文';
  const load = () => send({ type: 'load', text: original });
  const command = id => send({ type: 'command', id });
  const marked = page.locator('#paper td strong');
  const plain = page.locator('#paper td').last();
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const [text, escaped] of [['|', '\\|'], ['\n', '<br>'], ['A|B\r\nC\\D', 'A\\|B<br>C&#92;D']]) {
    await load();
    await marked.click();
    await page.locator('#paper .inline-mark-source').evaluate(el => getSelection().collapse(el.firstChild, 3));
    if (text === '\n') await page.keyboard.press('Shift+Enter');
    else if (text === '|') await page.keyboard.insertText(text);
    else await page.evaluate(value => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', value);
      document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
    }, text);
    const edited = original.replace('甲', '甲' + escaped);
    assert.equal(await snapshot(), edited);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#paper td').count(), 2);
    assert.equal(await plain.innerText(), '乙');
    assert.equal(await marked.innerText(), '甲' + text.replace('\r\n', '\n'));
    await command('undo');
    assert.equal(await snapshot(), original);
    await command('redo');
    assert.equal(await snapshot(), edited);
  }
  for (const target of [marked, plain]) {
    for (const [id, block] of [['codeBlock', '\x60\x60\x60\r\n\r\n\x60\x60\x60'],
      ['mathBlock', '$$\r\n\r\n$$'], ['hr', '---'], ['toc', '[TOC]'], ['table', '|  |\r\n| --- |']]) {
      await load();
      await target.click();
      if (id === 'table') await send({ type: 'insertTable', columns: 1, rows: 1 });
      else await command(id);
      assert.equal(await snapshot(), original.replace('后文', () => block + '\r\n\r\n后文'), id);
      await command('undo');
      assert.equal(await snapshot(), original);
    }
  }
  await load();
  await page.locator('#paper th').first().click();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.insertText('续');
  assert.equal(await snapshot(), original.replace('前文', '前文续'));
  for (const id of ['bold', 'italic', 'link', 'h1', 'bulletList', 'quote', 'codeBlock', 'indent']) {
    await load();
    await page.locator('#paper table').evaluate(el => {
      getSelection().setBaseAndExtent(el.rows[0].cells[0].firstChild, 0, el.rows[1].cells[1].firstChild, 1);
    });
    await command(id);
    assert.equal(await snapshot(), original, 'no cross-cell syntax from ' + id);
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  console.log('Passed escaped marked cells, block insertion beside tables and cross-cell format guards.');
}

async function checkTableArrows(page, send, snapshot) {
  const raw = '前文\r\n\r\n| 甲 | 乙 | 丙 |\r\n| --- | --- | --- |\r\n|  | ABC |  |\r\n| 左 | abc**粗**def | 右 |\r\n\r\n后文';
  const cell = (row, col) => page.locator('#paper tr').nth(row).locator('th,td').nth(col);
  const assertCell = async (row, col) => assert.equal(
    await cell(row, col).evaluate(el => el.contains(document.activeElement)), true, 'expected cell ' + row + ',' + col);
  await send({type:'load', text:raw});
  await cell(1,1).click();
  const input = page.getByRole('textbox', {name:'编辑单元格'});
  await input.press('Home');
  await input.press('ArrowRight');
  assert.equal(await input.evaluate(el => el.selectionStart), 1);
  await input.press('ArrowUp');
  await assertCell(0,1);
  await page.keyboard.press('ArrowDown');
  await assertCell(1,1);
  await input.press('End');
  await input.press('ArrowRight');
  await assertCell(1,2);
  await input.press('ArrowLeft');
  await assertCell(1,1);
  assert.equal(await input.evaluate(el => el.selectionStart), 3);
  await input.press('Home');
  await input.press('ArrowLeft');
  await assertCell(1,0);
  await input.press('ArrowUp');
  await assertCell(0,0);
  await input.press('ArrowDown');
  await assertCell(1,0);
  await input.press('ArrowDown');
  await assertCell(2,0);
  await input.press('End');
  await input.press('ArrowRight');
  await assertCell(2,1);
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('ArrowRight');
    await assertCell(2,1);
  }
  await page.keyboard.press('ArrowRight');
  await assertCell(2,2);
  await page.keyboard.press('ArrowLeft');
  await assertCell(2,1);
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press('ArrowLeft');
    await assertCell(2,1);
  }
  await page.keyboard.press('ArrowLeft');
  await assertCell(2,0);
  assert.equal(await snapshot(), raw);
  await cell(1,1).click();
  await input.press('End');
  await page.keyboard.insertText('123');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText('新');
  assert.equal(await snapshot(), raw.replace('ABC |  |', 'ABC123 | 新 |'));
  await send({type:'preferences', editor:{revealMarkupOnFocus:false}});
  const complex = '| Head | Val |\n| --- | --- |\n| L **👩‍🔧** R | part<br>line |\n|  |  |';
  await send({type:'load', text:complex});
  await cell(1,0).locator('strong').click();
  assert.ok(await cell(1,0).locator('.inline-mark-source').count());
  await page.keyboard.press('ArrowDown');
  await assertCell(2,0);
  await input.press('ArrowRight');
  await assertCell(2,1);
  await input.press('ArrowUp');
  await assertCell(1,1);
  await input.press('Home');
  await input.press('End');
  await input.press('ArrowRight');
  assert.equal(await input.inputValue(), 'line');
  assert.equal(await input.evaluate(el => el.selectionStart), 0);
  await input.press('ArrowLeft');
  assert.equal(await input.inputValue(), 'part');
  await input.press('Home');
  await input.press('ArrowLeft');
  assert.equal(await input.inputValue(), ' R');
  await input.press('Home');
  await input.press('ArrowLeft');
  assert.equal(await input.inputValue(), '👩‍🔧');
  assert.equal(await input.evaluate(el => el.selectionStart), 0);
  await input.press('Shift+ArrowRight');
  assert.equal(await input.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd)), '👩‍🔧');
  await page.keyboard.press('ArrowUp');
  await assertCell(0,0);
  assert.equal(await snapshot(), complex);
  await send({type:'load', text:raw});
  await cell(0,1).click();
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.evaluate(() => document.activeElement.closest('.block')?.innerText.trim()), '前文');
  await cell(2,1).click();
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.closest('.block')?.innerText.trim()), '后文');
  assert.equal(await snapshot(), raw);
  for (const [row, arrow, prefix] of [[0, 'ArrowDown', ''], [2, 'ArrowUp', '前']]) {
    const text = '| ABCD |\n| --- |\n| ' + prefix + '👩‍🔧正文 |\n| ABCD |';
    await send({type:'load', text});
    await cell(row, 0).click();
    await input.press('Home');
    for (let i = 0; i <= prefix.length; i++) await input.press('ArrowRight');
    await page.keyboard.press(arrow);
    await assertCell(1, 0);
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), text.replace('👩‍🔧', '新👩‍🔧'));
  }
  await send({type:'preferences', editor:{revealMarkupOnFocus:true}});
  await page.mouse.move(1, 1);
}

async function checkTableTools(page, send, snapshot) {
  const raw = '| A | B |\r\n| --- | ---: |\n| **甲** | a\\|b |\r\n| c | d |\n';
  const prefix = '前文😀\n\n', suffix = '\n后文';
  const load = (text, extras = {}) => send({ type: 'load', text, ...extras });
  const table = page.locator('#paper table');
  const tools = page.getByRole('toolbar', { name: /^表格工具/ });
  const more = tools.getByRole('button', { name: '更多操作' });
  const cell = (r,c) => table.locator('tr').nth(r).locator('th,td').nth(c);
  const menuAction = async name => {
    await more.click();
    await page.getByRole('menuitem', { name, exact: true }).click();
  };
  const command = id => send({ type: 'command', id });
  // A previous test may leave the pointer over the incoming table.
  await page.mouse.move(1, 1);
  await load(prefix + raw + suffix);
  assert.equal(await tools.count(), 0);
  await cell(1,1).hover();
  assert.equal(await tools.getAttribute('aria-label'), '表格工具，第 2 行第 2 列');
  const rowHeight = await cell(1,1).evaluate(td => td.offsetHeight);
  assert.ok(rowHeight >= 65 && rowHeight < 95, 'two-line default height: ' + rowHeight);
  await tools.getByRole('button', { name: '居中对齐' }).click();
  assert.equal(await snapshot(), prefix + raw.replace(' ---: ', ' :---: ') + suffix);
  assert.equal(await cell(0,1).evaluate(th => getComputedStyle(th).textAlign), 'center');
  await command('undo');
  assert.equal(await snapshot(), prefix + raw + suffix);

  // A committed cell remains the operation target while the pointer crosses other rows.
  await cell(2,1).click();
  await cell(0,0).hover();
  assert.equal(await tools.getAttribute('aria-label'), '表格工具，第 3 行第 2 列');
  await menuAction('上方插入行');
  assert.equal(await table.locator('tr').count(), 4);
  await page.keyboard.press('Control+Enter');
  assert.equal(await table.locator('tr').count(), 5);
  await menuAction('删除行');
  await cell(2,1).click();
  await menuAction('删除行');
  assert.equal(await snapshot(), prefix + raw + suffix);
  await cell(1,1).click();
  await page.keyboard.press('Alt+ArrowLeft');
  assert.equal(await cell(0,0).innerText(), 'B');
  assert.equal(await cell(0,0).evaluate(th => getComputedStyle(th).textAlign), 'right');
  await page.keyboard.press('Alt+ArrowDown');
  assert.equal(await cell(1,1).innerText(), 'c');
  await menuAction('右侧插入列');
  assert.equal(await table.locator('th').count(), 3);
  await menuAction('删除列');
  assert.equal(await table.locator('th').count(), 2);
  await menuAction('复制表格');
  assert.equal(await page.evaluate(() => window.records.findLast(x => x.type === 'copyTable').text),
    (await snapshot()).slice(prefix.length, -suffix.length));
  const beforeFormatting = await snapshot();
  await menuAction('格式化表格源码');
  assert.ok((await snapshot()).includes('a\\|b'));
  assert.equal(await table.locator('strong').count(), 1);
  await command('undo');
  assert.equal(await snapshot(), beforeFormatting);

  await cell(0,0).click();
  await page.keyboard.press('Alt+F10');
  assert.equal(await tools.getByRole('button', { name: '调整表格大小' }).evaluate(b => b === document.activeElement), true);
  await page.keyboard.press('Enter');
  const req = await page.evaluate(() => window.records.findLast(x => x.type === 'resizeTable'));
  assert.deepEqual([req.columns, req.rows], [2,3]);
  await send({ type: 'tableDimensions', token: req.token, columns: 3, rows: 4 });
  assert.equal(await table.locator('th').count(), 3);
  assert.equal(await table.locator('tr').count(), 4);
  await command('undo');
  assert.equal(await snapshot(), beforeFormatting);
  await cell(1,0).click();
  await send({ type: 'export', token: 'table-tools-print' });
  assert.equal(await page.locator('#print table').count(), 1);
  assert.equal(await page.locator('#print [role=toolbar],#print [role=menuitem]').count(), 0);
  await send({ type: 'exportEnd' });
  await tools.getByRole('button', { name: '删除表格', exact: true }).click();
  assert.equal(await snapshot(), prefix + suffix);
  await command('undo');
  assert.equal(await snapshot(), beforeFormatting);

  await load('| only |\n| --- |');
  await cell(0,0).hover();
  await more.click();
  assert.ok(await page.getByRole('menuitem',{ name: '删除行',exact:true }).isDisabled());
  assert.ok(await page.getByRole('menuitem',{ name: '删除列',exact:true }).isDisabled());
  await page.keyboard.press('Escape');
  assert.equal(await more.getAttribute('aria-expanded'), 'false');
  await menuAction('下方插入行');
  assert.equal(await table.locator('tr').count(), 2);

  const paging = { readOnly: true, taskPage: 27, pageStart: '250', pageEnd: '325', documentSize: '9999' };
  await load(prefix + raw + suffix, paging);
  await cell(1,0).hover();
  await tools.getByRole('button',{ name:'居中对齐' }).click();
  const edit = await page.evaluate(() => window.records.findLast(x => x.type === 'editPageTable'));
  assert.deepEqual([edit.taskPage,edit.start,edit.before,edit.after], [27,prefix.length,raw,raw.replace(' --- ', ' :---: ')]);
  await load(raw, paging);
  await cell(1,1).hover();
  assert.equal(await tools.count(), 0);
  await load('| 首列 |\n| --- |\n' + '| 文本 |\n'.repeat(90));
  await cell(50,0).hover();
  assert.ok(await tools.evaluate(el => el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= innerHeight));
  await send({ type: 'settings', shortcuts: { 'Ctrl+Shift+Backspace': 'tableDeleteRow' } });
  await load(raw);
  await cell(1,0).click();
  await page.keyboard.press('Control+Shift+Backspace');
  assert.equal(await page.evaluate(() => window.records.findLast(r => r.type === 'requestCommand').id), 'tableDeleteRow');
  await command('tableDeleteRow');
  assert.equal(await table.locator('tr').count(), 2);
  await command('undo');
  assert.equal(await snapshot(), raw);
  await load('paragraph', { source:true });
  await page.locator('#source').focus();
  const deletes = () => page.evaluate(() => window.records.filter(r => r.id === 'tableDeleteRow').length);
  const count = await deletes();
  await page.keyboard.press('Control+Shift+Backspace');
  assert.equal(await deletes(), count);
  console.log('Passed table toolbar targets, row height, align/insert/move/delete/format/copy/resize/undo, keyboard, PDF exclusion and paged guards.');
}
