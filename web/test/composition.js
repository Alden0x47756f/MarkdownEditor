import assert from 'node:assert/strict';

const fixtures = [
  ['abc\r\n\r\n尾', 'p'], ['## abc', 'h2'], ['- abc\r\n- 尾', '[data-list-part]'],
  ['| A | B |\r\n| --- | --- |\r\n| abc | 乙 |', 'td'],
  ['~~~js\r\nabc\r\n~~~', 'pre code'], ['$$\r\nabc\r\n$$', 'eqn'], ['abc\r\n\r\n尾', '#source']
];

export async function checkComposition(page, send, snapshot) {
  const session = await page.context().newCDPSession(page);
  const command = id => send({ type: 'command', id });
  const compose = text => session.send('Input.imeSetComposition', {
    text, selectionStart: text.length, selectionEnd: text.length
  });
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  try {
    for (const [raw, selector] of fixtures) {
      for (const cancel of [true, false]) {
        const source = selector === '#source';
        await send({ type: 'load', text: raw, source });
        if (source) await page.locator('#source').focus();
        else await page.locator('#paper ' + selector).first().click();
        for (const key of ['Control+Home', 'ArrowRight', 'Shift+ArrowRight']) await page.keyboard.press(key);
        await compose('p');
        await compose('pin');
        assert.equal(await snapshot(), raw.replace('abc', 'apinc'), 'pending ' + selector);
        if (cancel) {
          await compose('');
          assert.equal(await snapshot(), raw, 'cancel restores selection ' + selector);
          await command('undo');
          assert.equal(await snapshot(), raw, 'no history entry when cancelling ' + selector);
        } else {
          await session.send('Input.insertText', { text: '拼' });
          assert.equal(await snapshot(), raw.replace('abc', 'a拼c'), 'commit ' + selector);
          await command('undo');
          assert.equal(await snapshot(), raw, 'undo whole composition ' + selector);
          await command('redo');
          assert.equal(await snapshot(), raw.replace('abc', 'a拼c'), 'redo ' + selector);
        }
      }
    }
  } finally { await session.detach(); }
  console.log('Passed IME drafts, cancelled selections and single-step undo across seven editing surfaces.');
}

export async function checkModeSelection(page, send, snapshot) {
  const toggle = () => send({ type: 'command', id: 'source' });
  for (const [raw, selector] of fixtures.slice(0, -1)) {
    await send({ type: 'load', text: raw });
    await page.locator('#paper ' + selector).first().click();
    for (const key of ['Home', 'ArrowRight', 'Shift+ArrowRight']) await page.keyboard.press(key);
    await toggle();
    const selected = await page.locator('#source').evaluate(e => e.value.slice(e.selectionStart, e.selectionEnd));
    assert.equal(selected, 'b', 'rendered to source in ' + selector);
    await toggle();
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), raw.replace('abc', 'a新c'), 'back to ' + selector);
  }
  console.log('Passed selection and focus preservation when switching document modes.');
}
