import assert from 'node:assert/strict';

export async function checkTyping(page, send, snapshot) {
  const load = (text = '') => send({ type: 'load', text, defaultEol: '\r\n' });
  const type = text => page.keyboard.type(text);
  const press = key => page.keyboard.press(key);
  const command = id => send({ type: 'command', id });
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false, pairMarkdown: false } });
  for (const value of ['-1.5', '+86', '1.2', '1)abc', '*abc*', '**abc**', '***abc***', '- item', '1. item', '- [x] ok']) {
    await load();
    await type(value);
    assert.equal(await snapshot(), value, 'typed ' + value);
    await press('Escape');
    assert.equal(await snapshot(), value, 'blur ' + value);
    if (value === '- [x] ok') assert.equal(await page.locator('#paper .check.checked').count(), 1);
  }
  for (const [id, expected] of Object.entries({
    bold: '**中文**', italic: '*中文*', strike: '~~中文~~', underline: '<u>中文</u>',
    inlineCode: '\x60中文\x60', mathInline: '$中文$', link: '[中文]()'
  })) {
    await load();
    await command(id);
    await page.keyboard.insertText('中文');
    assert.equal(await snapshot(), expected, 'type inside empty ' + id);
    await command('undo');
    await command('undo');
    assert.equal(await snapshot(), '');
    await command('redo');
    await command('redo');
    assert.equal(await snapshot(), expected);
  }
  await load();
  await type('1.');
  assert.equal(await page.locator('#paper p').textContent(), '1.');
  await press('Backspace');
  assert.equal(await snapshot(), '1');
  await load();
  await type('---');
  await press('Enter');
  await type('end');
  assert.equal(await snapshot(), '---\r\nend');
  assert.equal(await page.locator('#paper hr').count(), 1);
  for (const [opener, closer] of [['\x60\x60\x60js', '\x60\x60\x60'], ['~~~python', '~~~'], ['$$', '$$']]) {
    await load();
    await type(opener);
    assert.equal(await snapshot(), opener);
    await press('Enter');
    await type('x');
    const raw = opener + '\r\nx\r\n' + closer;
    assert.equal(await snapshot(), raw);
    await press('Control+Enter');
    await page.keyboard.insertText('后文');
    assert.equal(await snapshot(), raw + '\r\n\r\n后文');
    await load('\r\n\r\n已有内容');
    await page.locator('#paper .blank-line-text').click({ position: { x: 1, y: 3 } });
    await type(opener);
    await press('Enter');
    await type('x');
    assert.equal(await snapshot(), raw + '\r\n\r\n已有内容');
    assert.equal(await page.locator('#paper > section > p').last().innerText(), '已有内容');
  }
  console.log('Passed character-by-character Markdown, numeric prefixes, empty formatting and typed fences.');
}
