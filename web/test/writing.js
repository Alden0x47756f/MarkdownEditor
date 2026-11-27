import assert from 'node:assert/strict';

export async function checkWriting(page, send, snapshot) {
  const load = (text, source = false) => send({ type: 'load', text, source });
  const command = id => send({ type: 'command', id });
  const code = page.getByRole('textbox', { name: '编辑代码', exact: true });
  const paragraph = page.getByRole('textbox', { name: '编辑当前段落', exact: true });
  const place = (field, a, b = a) => field.evaluate((el, [s, e]) => el.setSelectionRange(s, e), [a, b]);
  const ticks = '\x60\x60\x60';
  const continued = '- [ ] 这是代码\r\n' + ticks + '\r\n\r\n- [ ] 真正的任务';
  await send({ type: 'load', readOnly: true, taskPage: 17, pageStart: '2048', pageEnd: '2100',
    documentSize: '2100', syntax: { fence: { marker: '\x60', width: 3, info: 'js' } }, text: continued });
  assert.equal(await page.locator('#paper pre code').textContent(), '- [ ] 这是代码\n');
  assert.equal(await page.locator('#paper .check').count(), 1);
  await page.locator('#paper .check').click();
  assert.equal(await snapshot(), continued.replace('- [ ] 真正', '- [x] 真正'));
  await send({ type: 'load', readOnly: true, taskPage: 18, syntax: { midLine: true }, text: '- [ ] 这是被截开的行' });
  assert.equal(await page.locator('#paper .check').count(), 0);
  assert.equal(await page.locator('#paper p').textContent(), '- [ ] 这是被截开的行');
  await checkNestedWindow(page, send, snapshot);
  const geometry = () => page.evaluate(() => {
    const pre = document.querySelector('#paper pre').getBoundingClientRect();
    const next = document.querySelector('#paper > :last-child').getBoundingClientRect();
    return [pre.top, pre.height, next.top];
  });
  for (const body of ['', '一行😀', 'const x = 1;\n\n', '中\tword'.repeat(140), '    缩进\n    代码']) {
    const fenced = !body.startsWith('    ');
    const raw = (fenced ? ticks + 'js\n' + body + '\n' + ticks : body) + '\n\n后续段落';
    await load(raw);
    const before = await geometry();
    const left = await page.locator('#paper pre').evaluate(el => { el.scrollLeft = 450; return el.scrollLeft; });
    await page.locator('#paper pre').click({ position: { x: 16, y: 12 } });
    assert.ok(await code.isVisible());
    assert.deepEqual(await geometry(), before, 'editing should preserve code and following block bounds');
    assert.equal(await page.locator('#paper pre').evaluate(el => el.scrollLeft), left);
    await code.fill(await code.inputValue() + '\n新行');
    const edited = await geometry();
    await page.locator('#page').click({ position: { x: 1, y: 1 } });
    assert.deepEqual(await geometry(), edited, 'preview should preserve the edited height');
  }
  await load('');
  assert.equal(await page.locator('#paper').textContent(), '');
  assert.equal(await paragraph.getAttribute('placeholder'), null);
  assert.equal(await snapshot(), '');
  assert.ok(await paragraph.evaluate(el => el === document.activeElement));
  const session = await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition', { text: '部门', selectionStart: 2, selectionEnd: 2 });
  await session.send('Input.insertText', { text: '部门' });
  await session.detach();
  assert.equal(await snapshot(), '部门');
  await load('');
  await paragraph.click();
  await page.keyboard.insertText('点击输入');
  assert.equal(await snapshot(), '点击输入');
  const skeletons = {
    bold: ['****', 2], italic: ['**', 1], strike: ['~~~~', 2], inlineCode: ['\x60\x60', 1], mathInline: ['$$', 1],
    link: ['[]()', 1], quote: ['> ', 2],
    mathBlock: ['$$\n\n$$', 3], toc: ['[TOC]', 5],
    hr: ['---', 3], paragraph: ['', 0], ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => ['h' + (i + 1), ['#'.repeat(i + 1) + ' ', i + 2]])),
  };
  for (const [id, [raw, caret]] of Object.entries(skeletons)) {
    await load('');
    await command(id);
    assert.equal(await snapshot(), raw, id + ' skeleton');
    assert.equal(await paragraph.evaluate(e => e.selectionStart), caret, id + ' caret');
  }
  await load('原[图]\\名', true);
  const source = page.getByRole('textbox', { name: 'Markdown 源代码' });
  await place(source, 0, 6);
  await send({ type: 'insertImage', url: 'assets/p.png' });
  assert.equal(await snapshot(), '![原\\[图\\]\\\\名](assets/p.png)');
  await load('');
  await send({ type: 'insertImage', url: 'assets/p.png' });
  assert.equal(await snapshot(), '![](assets/p.png)');
  await load('');
  await command('codeBlock');
  assert.equal(await snapshot(), ticks + '\n\n' + ticks);
  assert.equal(await code.inputValue(), '');
  assert.ok(await code.evaluate(el => el === document.activeElement && el.closest('pre') !== null));
  await page.keyboard.insertText('一');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await page.keyboard.insertText('二');
  assert.equal(await code.inputValue(), '一\n    二');
  await page.keyboard.press('Escape');
  const onlyCode = ticks + '\n一\n    二\n' + ticks;
  assert.equal(await snapshot(), onlyCode);
  await page.keyboard.insertText('下一段');
  assert.equal(await snapshot(), onlyCode + '\n\n下一段');
  await command('undo');
  assert.equal(await snapshot(), onlyCode);
  const original = '# 段落\r\n\r\n  ~~~js extra\r\n  let x = 1;\n    x();\r\n  ~~~~~  \r\n\r\n尾部';
  await load('  ~~~  js option  \r\n  原码\r\n  ~~~');
  await page.locator('#paper pre[data-fence]').click();
  const language = page.getByRole('textbox', { name: '代码语言', exact: true });
  assert.equal(await language.inputValue(), 'js option');
  await language.fill('python');
  await language.press('Enter');
  assert.equal(await code.inputValue(), '原码');
  assert.equal(await snapshot(), '  ~~~  python  \r\n  原码\r\n  ~~~');
  await command('undo');
  assert.equal(await snapshot(), '  ~~~  js option  \r\n  原码\r\n  ~~~');
  await load(original);
  await page.locator('#paper pre[data-fence]').click();
  assert.equal(await code.inputValue(), 'let x = 1;\n  x();');
  assert.equal(await snapshot(), original);
  await code.fill('let x = 1;\n  x();\n~~~~~~');
  const updated = original.replace('~~~js', '~~~~~~~js').replace('  ~~~~~  \r\n', '  ~~~~~~\r\n  ~~~~~~~  \r\n');
  assert.equal(await snapshot(), updated);
  await command('undo');
  assert.equal(await snapshot(), original);
  await command('redo');
  assert.equal(await snapshot(), updated);
  await command('source');
  assert.equal(await source.inputValue(), updated.replace(/\r\n/g, '\n'));
  await send({ type: 'export', token: 'body-only' });
  await page.waitForFunction(() => window.records.some(r => r.token === 'body-only'));
  assert.equal(await page.locator('#print pre code').textContent(), 'let x = 1;\n  x();\n~~~~~~\n');
  await send({ type: 'exportEnd' });
  await load('    first\r\n\tsecond\r\n\r\n后续');
  await page.locator('#paper pre').click();
  assert.equal(await code.inputValue(), 'first\nsecond');
  await code.fill('first\nsecond\n新增');
  assert.equal(await snapshot(), '    first\r\n\tsecond\r\n    新增\r\n\r\n后续');
  await page.keyboard.press('Control+Enter');
  assert.equal(await paragraph.inputValue(), '后续');
  await load('> - ~~~go\n>   func()\n>   ~~~\n>\n> 说明');
  await page.locator('#paper pre').click();
  assert.equal(await code.inputValue(), 'func()');
  await code.fill('func()\nreturn');
  assert.equal(await snapshot(), '> - ~~~go\n>   func()\n>   return\n>   ~~~\n>\n> 说明');
  await load('前😀后');
  await page.getByText('前😀后', { exact: true }).click();
  await place(paragraph, 1, 3);
  await command('codeBlock');
  assert.equal(await snapshot(), '前\n\n' + ticks + '\n😀\n' + ticks + '\n\n后');
  assert.equal(await code.inputValue(), '😀');
  await command('undo');
  assert.equal(await snapshot(), '前😀后');
  await load('');
  await page.keyboard.type(ticks + 'typescript');
  await page.keyboard.press('Enter');
  assert.ok(await code.evaluate(el => el === document.activeElement));
  assert.equal(await code.inputValue(), '');
  assert.equal(await snapshot(), ticks + 'typescript\n\n' + ticks);
  await page.keyboard.insertText('const value = 1;');
  await page.keyboard.press('Control+Enter');
  await page.keyboard.insertText('接续段落');
  assert.equal(await snapshot(), ticks + 'typescript\nconst value = 1;\n' + ticks + '\n\n接续段落');
  await load('');
  await send({ type: 'insert', text: '已有段落\n\n' + ticks + 'go\nreturn\n' + ticks });
  assert.equal(await code.inputValue(), 'return');
  assert.equal(await page.locator('#paper p').textContent(), '已有段落');
  await load('  ~~~\n\tvalue\n  ~~~');
  await page.locator('pre[data-fence]').click();
  assert.equal(await code.inputValue(), '  value');
  await code.fill('  value2');
  assert.equal(await snapshot(), '  ~~~\n\tvalue2\n  ~~~');
  const multi = '甲😀起\r\n\r\n下段乙';
  await load(multi);
  await page.evaluate(() => {
    document.querySelector('#paper').focus();
    const paragraphs = document.querySelectorAll('#paper p');
    const range = document.createRange();
    range.setStart(paragraphs[0].firstChild, 1);
    range.setEnd(paragraphs[1].firstChild, 2);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  });
  await command('codeBlock');
  assert.equal(await snapshot(), ['甲', '', ticks, '😀起', '', '下段', ticks, '', '乙'].join('\r\n'));
  assert.equal(await code.inputValue(), '😀起\n\n下段');
  await command('undo');
  assert.equal(await snapshot(), multi);
  console.log('Passed empty document and IME, format skeletons/carets, image alt, fenced and indented code editing, nested fences, history and print checks.');
}

async function checkNestedWindow(page, send, snapshot) {
  for (const [prefix, continuation] of [['> ', '> '], ['- ', '  '], ['> 1. - ', '>      ']]) {
    const fence = { marker:'~', width:3, info:'md', prefix, continuation };
    const literals = ['- [ ] 代码任务', '', '| A | B |', '| --- | --- |', '| 1 | 2 |'];
    const genuine = '\n- [ ] 真实任务\n\n| H |\n| --- |\n| data |\n\n尾部';
    const window = lines => lines.map(s => continuation + s).join('\r\n');
    const load = (text, syntax) => send({ type:'load', readOnly:true, taskPage:50, syntax,
      text, pageStart:'8388608', pageEnd:String(8388608 + Buffer.byteLength(text)), documentSize:'16000000' });
    const check = async text => {
      assert.equal(await page.locator('#paper .check').count(),1);
      assert.equal(await page.locator('#paper table').count(),1);
      assert.equal(await page.locator('#paper pre code').first().textContent(), literals.join('\n') + '\n');
      await page.locator('#paper .check').click();
      assert.equal(await snapshot(), text.replace('- [ ] 真实', '- [x] 真实'));
    };
    const full = window([...literals, '~~~']) + genuine;
    await load(full,{ fence });
    await check(full);
    const mid = full.slice(continuation.length);
    await load(mid,{ fence, midLine:true, afterLine:fence });
    await check(mid);
    // Splits through the opening and closing delimiters must resume parsing
    // subsequent physical lines using the state on the other side of the cut.
    await load('~md\r\n' + full,{ midLine:true, afterLine:fence });
    assert.equal(await page.locator('#paper .check').count(),1);
    assert.equal(await page.locator('#paper table').count(),1);
    await load('~' + genuine,{ midLine:true, fence, afterLine:null });
    assert.equal(await page.locator('#paper .check').count(),1);
    assert.equal(await page.locator('#paper table').count(),1);
  }
  console.log('Passed nested fences beyond the paging threshold, literal tasks/tables and clipped opening/closing markers.');
}
