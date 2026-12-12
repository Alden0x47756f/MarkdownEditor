import assert from 'node:assert/strict';

export async function checkOrderedLevels(page, send, snapshot) {
  const inner = Array.from({ length: 26 }, (_, i) => '      ' + (i + 1) + '. 子项' + (i + 1));
  const fixture = ['1. 顶层', '   1. 分组', ...inner, '   2. 后组', '2. 末尾'].join('\r\n');
  const load = (text, source = false) => send({ type: 'load', text, source });
  const press = key => page.keyboard.press(key);
  const paper = page.locator('#paper');
  const source = page.locator('#source');
  await load(fixture);
  const cdp = await page.context().newCDPSession(page);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const markers = nodes.filter(node => node.role.value === 'ListMarker').map(node => node.name.value.trim());
    assert.deepEqual(markers.sort(), ['1.', '2.', 'I.', 'II.', ...Array.from('abcdefghijklmnopqrstuvwxyz', ch => ch + '.')].sort());
  } finally { await cdp.detach(); }
  await send({ type: 'exportHtml', token: 'list-levels', baseUrl: 'file:///document.md', outputUrl: 'file:///document.html' });
  await page.waitForFunction(() => window.records.some(r => r.type === 'htmlReady' && r.token === 'list-levels'));
  const types = await page.evaluate(() => {
    const { html } = window.records.findLast(r => r.type === 'htmlReady' && r.token === 'list-levels');
    return [...new DOMParser().parseFromString(html, 'text/html').querySelectorAll('ol')].map(ol => ol.type);
  });
  assert.deepEqual(types, ['', 'I', 'a']);
  await send({ type: 'exportEnd' });
  const promoted = fixture.replace('   2. 后组', '   2. \r\n   3. 后组');
  for (const sourceMode of [false, true]) {
    await load(fixture, sourceMode);
    if (sourceMode) await source.evaluate(el => {
      const pos = el.value.indexOf('子项26') + '子项26'.length;
      el.focus(); el.setSelectionRange(pos, pos);
    });
    else { await paper.getByText('子项26', { exact: true }).click(); await press('End'); }
    await press('Enter');
    assert.equal(await snapshot(), promoted);
    await press('Tab');
    assert.equal(await snapshot(), promoted, 'The full alphabet cannot absorb another sibling');
    await send({ type: 'command', id: 'undo' });
    assert.equal(await snapshot(), fixture);
  }
  await load(fixture);
  await paper.getByText('子项25', { exact: true }).click();
  await press('End');
  await press('Enter');
  const split = fixture.replace('      26. 子项26\r\n   2. 后组', '      26. \r\n   2. 子项26\r\n   3. 后组');
  assert.equal(await snapshot(), split);
  await send({ type: 'command', id: 'undo' });
  assert.equal(await snapshot(), fixture);
  console.log('Passed decimal, Roman and alphabetic markers, promotion after z, insertion before z and exact undo.');
}

export async function checkListStructure(page, send, snapshot) {
  const load = (text, source = false) => send({ type: 'load', text, source });
  const command = id => send({ type: 'command', id });
  const rows = page.locator('#paper [data-list-part]');
  for (const [initial, row, key, expected] of [
    ['8. 甲\r\n9. 乙\n   1. 丙\r   2. 丁\r\n10. 戊', 0, 'Enter',
      '8. 甲\r\n9. \r\n10. 乙\n    1. 丙\r    2. 丁\r\n11. 戊'],
    ['8. 甲\n9. 乙\n10. 丙\n    - 丁\n11. 戊', 0, 'Delete', '8. 甲乙\n9. 丙\n   - 丁\n10. 戊'],
    ['8. 甲\n9. 乙\n10. 丙\n    - 丁\n11. 戊', 2, 'Tab', '8. 甲\n9. 乙\n   1. 丙\n      - 丁\n10. 戊'],
    ['8. 甲\n9. 乙\n   1. 丙\n      - 丁\n10. 戊', 2, 'Shift+Tab', '8. 甲\n9. 乙\n10. 丙\n    - 丁\n11. 戊'],
    ['8. 甲\n9. 乙\n   1. 丙\n   2. 丁\n10. 戊', 2, 'Shift+Tab', '8. 甲\n9. 乙\n10. 丙\n    1. 丁\n11. 戊'],
  ]) {
    await load(initial);
    await rows.nth(row).click();
    await page.keyboard.press('End');
    await page.keyboard.press(key);
    assert.equal(await snapshot(), expected, 'renumber with children on ' + key);
    await command('undo');
    assert.equal(await snapshot(), initial);
    await command('redo');
    assert.equal(await snapshot(), expected);
    await load(expected);
    assert.equal(await page.locator('#paper li li').getByText('丁', { exact: true }).count(), 1);
  }
  for (const [initial, expected] of [
    ['- 甲\r\n  - 乙\n    - 丙\r  - 丁\r\n- 戊', '1. 甲\r\n   1. 乙\n      1. 丙\r   2. 丁\r\n2. 戊'],
    ['> - 甲\r\n>   - 乙\n>     - 丙\r>   - 丁\r\n> - 戊', '> 1. 甲\r\n>    1. 乙\n>       1. 丙\r>    2. 丁\r\n> 2. 戊'],
    ['- 甲\r\n  续\n\n  第二段\r\n  - 乙\r\n- 丙', '1. 甲\r\n   续\n\n   第二段\r\n   1. 乙\r\n2. 丙'],
    ['- 父\n  > - 甲\n  >   - 乙\n- 丙', '1. 父\n   > 1. 甲\n   >    1. 乙\n2. 丙'],
  ]) {
    await load(initial);
    await command('selectAll');
    await command('orderedList');
    assert.equal(await snapshot(), expected);
    await load(expected);
    await command('selectAll');
    await command('bulletList');
    assert.equal(await snapshot(), initial);
  }
  await load('- 甲\r\n- 乙\n- 丙\r- 丁\r\n- 戊', true);
  await page.locator('#source').evaluate(el => {
    el.focus();
    el.setSelectionRange(0, el.value.indexOf('丁'));
  });
  await command('orderedList');
  assert.equal(await snapshot(), '1. 甲\r\n2. 乙\n3. 丙\r- 丁\r\n- 戊');
  console.log('Passed marker-width changes, list nesting, quoted continuations and mixed line endings.');
}

export async function checkEmptyListChildren(page, send, snapshot) {
  const load = (text, options = {}) => send({ type: 'load', text, ...options });
  const paper = page.locator('#paper');
  for (const [tag, marker, next, indent] of [['ul', '- ', '- ', '  '], ['ol', '1. ', '2. ', '   ']]) {
    await load(marker + '321\r\n\r\n' + next + '44');
    await paper.getByText('321', { exact: true }).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    const raw = marker + '321\r\n' + indent + marker + '\r\n\r\n' + next + '44';
    assert.equal(await snapshot(), raw);
    const child = paper.locator(`li > ${tag} > li`);
    assert.equal(await child.count(), 1, 'Empty nested item after Enter and Tab');
    assert.equal(await child.getByRole('textbox', { name: '编辑列表项' }).count(), 1);
    await page.keyboard.insertText('child');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Tab');
    const grandchild = child.locator(`:scope > ${tag} > li`);
    assert.equal(await grandchild.count(), 1);
    await page.keyboard.insertText('grandchild');
    assert.ok((await snapshot()).includes('grandchild'));
    await load(raw);
    for (let i = 0; i < 2; i++) await send({ type: 'command', id: 'source' });
    assert.equal(await child.count(), 1);
    assert.equal(await paper.locator('h2').count(), 0);
    assert.equal(await snapshot(), raw);
    await load(raw, { readOnly: true });
    await send({ type: 'export', token: 'empty-' + tag });
    await page.waitForFunction(token => window.records.some(r => r.type === 'exportReady' && r.token === token), 'empty-' + tag);
    assert.equal(await page.locator(`#print li > ${tag} > li`).count(), 1);
    await send({ type: 'exportEnd' });
  }
  await load('Title\n-\n\n- Section\n  ---\n\n---\n\n> - parent\n>   +\n\n```\n- parent\n  -\n```');
  assert.deepEqual(await paper.locator('h2').allTextContents(), ['Title', 'Section']);
  assert.equal(await paper.locator('hr').count(), 1);
  assert.equal(await paper.locator('blockquote li > ul > li').count(), 1);
  assert.equal(await paper.locator('pre code').textContent(), '- parent\n  -\n');
}

export async function checkListMargins(page, send, snapshot) {
  const raw = '1. 父项\r\n   - 子项\r\n\r\n- [x] 已完成\r\n\r\n- **重点**\r\n\r\n  第二段';
  const parts = page.locator('#paper [data-list-part]');
  async function clickAfter(index) {
    const point = await parts.nth(index).evaluate(part => {
      const box = [...part.getClientRects()].at(-1);
      return [box.right + 24, (box.top + box.bottom) / 2];
    });
    await page.mouse.click(...point);
  }
  for (const revealMarkupOnFocus of [false, true]) {
    await send({type: 'preferences', editor: {revealMarkupOnFocus}});
    await send({type: 'load', text: raw});
    let expected = raw;
    for (const [index, text] of ['父项', '子项', '已完成', '**重点**', '第二段'].entries()) {
      await clickAfter(index);
      await page.keyboard.insertText('末');
      expected = expected.replace(text, text + '末');
      assert.equal(await snapshot(), expected);
    }
    // Click the same row again while its inline editor contains new text.
    await clickAfter(4);
    await page.keyboard.insertText('尾');
    assert.equal(await snapshot(), expected + '尾');
    await send({type: 'load', text: '- 第一行  \n  下一行'});
    const [firstLine, outerMargin] = await parts.first().evaluate(part => {
      const boxes = [...part.getClientRects()];
      const paper = document.querySelector('#paper').getBoundingClientRect();
      return [[boxes[0].right + 20, (boxes[0].top + boxes[0].bottom) / 2],
              [paper.right + 12, (boxes.at(-1).top + boxes.at(-1).bottom) / 2]];
    });
    await page.mouse.click(...firstLine);
    await page.keyboard.insertText('甲');
    assert.equal(await snapshot(), '- 第一行甲  \n  下一行');
    await page.mouse.click(...outerMargin);
    await page.keyboard.insertText('乙');
    assert.equal(await snapshot(), '- 第一行甲  \n  下一行乙');
  }
  console.log('Passed clicks after nested, checked, formatted and loose list rows in both editing preferences.');
}

export async function checkLists(page, send, snapshot) {
  await checkOrderedLevels(page, send, snapshot);
  await checkListStructure(page, send, snapshot);
  await checkEmptyListChildren(page, send, snapshot);
  const load = (text, options = {}) => send({ type: 'load', text, ...options });
  const cmd = id => send({ type: 'command', id });
  const editor = page.getByRole('textbox', { name: '编辑列表项' });
  const list = page.locator('#paper');
  for (const [id, first, second] of [
    ['bulletList', '- ', '- '], ['orderedList', '1. ', '2. '], ['taskList', '- [ ] ', '- [ ] '],
  ]) {
    await load('');
    await cmd(id);
    assert.equal(await snapshot(), first);
    assert.equal(await editor.inputValue(), '');
    assert.equal(await list.locator('li').count(), 1);
    await page.keyboard.insertText('甲乙');
    await editor.evaluate(el => el.setSelectionRange(1, 1));
    await page.keyboard.press('Enter');
    assert.equal(await snapshot(), first + '甲\n' + second + '乙');
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('正文');
    assert.equal(await snapshot(), first + '甲\n' + second + '乙\n\n正文');
  }
  for (const [marker, tag] of [['- ', 'ul'], ['1. ', 'ol']]) {
    await load(marker + '父\n' + marker + '子');
    await list.getByText('子', { exact: true }).click();
    await page.keyboard.press('Tab');
    assert.equal(await list.locator(tag + ' ' + tag).count(), 1);
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('孙');
    await page.keyboard.press('Tab');
    assert.equal(await list.locator(tag + ' ' + tag + ' ' + tag).count(), 1);
    await page.keyboard.press('Tab');
    assert.equal(await list.locator(tag + ' ' + tag + ' ' + tag + ' ' + tag).count(), 0);
    await page.keyboard.press('Shift+Tab');
    assert.equal(await list.locator(tag + ' ' + tag + ' ' + tag).count(), 0);
  }
  const text = '> - [ ] **第一项**\r\n>   - [X] 二\r\n>   - [ ] 三\n> - [ ] 第四项';
  await load(text);
  const boxes = list.getByRole('checkbox');
  await boxes.nth(1).click();
  const off = text.replace('[X]', '[ ]');
  assert.equal(await snapshot(), off);
  await boxes.nth(1).press('Space');
  assert.equal(await snapshot(), off.replace('[ ] 二', '[x] 二'));
  await cmd('undo'); assert.equal(await snapshot(), off);
  await cmd('undo'); assert.equal(await snapshot(), text);
  await list.getByText('第一项', { exact: true }).click();
  assert.equal(await editor.inputValue(), '第一项');
  assert.equal(await editor.locator('xpath=ancestor::strong').count(), 1);
  assert.equal(await list.locator('li').count(), 4);
  await editor.fill('更新');
  assert.equal(await snapshot(), text.replace('第一项', '更新'));
  await load('- **甲乙**');
  await list.getByText('甲乙', { exact:true }).click();
  await editor.evaluate(el => el.setSelectionRange(1, 1));
  await page.keyboard.press('Enter');
  assert.equal(await snapshot(), '- **甲**\n- **乙**');
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  assert.equal(await snapshot(), '- **甲**\n- **乙**\n- ');
  await load('');
  await page.keyboard.type('- ');
  assert.equal(await editor.inputValue(), '');
  await page.keyboard.type('[ ] ');
  assert.equal(await boxes.count(), 1);
  await page.keyboard.insertText('手打清单');
  assert.equal(await snapshot(), '- [ ] 手打清单');
  await load('<ul><li>HTML 项</li></ul>');
  await list.getByText('HTML 项', { exact:true }).click();
  assert.equal(await list.locator('textarea').count(), 0);
  await load('1. 原始\r\n2. 后续', { source: true });
  const source = page.locator('#source');
  await source.evaluate(el => { el.focus(); el.setSelectionRange(5, 5); });
  await page.keyboard.press('Enter');
  assert.equal(await snapshot(), '1. 原始\r\n2. \r\n3. 后续');
  await load('- [ ] 只读', {readOnly:true});
  await boxes.click();
  assert.equal(await snapshot(), '- [ ] 只读');
  await load('甲😀\n\n- [ ] 分页', {readOnly:true, taskPage:7});
  await boxes.click();
  assert.equal(await snapshot(), '甲😀\n\n- [x] 分页');
  assert.deepEqual(await page.evaluate(() => window.records.filter(r => r.type === 'togglePageTask').at(-1)),
    {type:'togglePageTask',taskPage:7,offset:8,expected:' '});
  await send({ type: 'settings', shortcuts: { 'Ctrl+[': 'indent', 'Ctrl+]': 'outdent' } });
  const listText = '- parent\r\n- child';
  for (const sourceMode of [false, true]) {
    await load(listText, { source: sourceMode });
    if (sourceMode) await source.evaluate(el => { el.focus(); el.setSelectionRange(el.value.length, el.value.length); });
    else await list.getByText('child', { exact: true }).click();
    for (const [key, id] of [['Control+BracketLeft','indent'], ['Control+BracketRight','outdent']]) {
      await page.keyboard.press(key);
      assert.equal(await page.evaluate(() => window.records.findLast(r => r.type === 'requestCommand').id), id);
      await cmd(id);
      assert.equal(await snapshot(), id === 'indent' ? '- parent\r\n  - child' : listText);
    }
  }
  await load('one\r\ntwo\nthree', { source: true });
  await source.evaluate(el => { el.focus(); el.select(); });
  await cmd('indent');
  assert.equal(await snapshot(), '  one\r\n  two\n  three');
  await cmd('undo');
  assert.equal(await snapshot(), 'one\r\ntwo\nthree');
  console.log('Passed rich list creation, continuation, split, nesting, tasks, source editing, undo and paged task updates.');
  await checkListMargins(page, send, snapshot);
}
