import assert from 'node:assert/strict';

export async function checkEditorPreferences(page, send, snapshot) {
  const command = id => send({ type: 'command', id });
  const load = (text, source = false, defaultEol = '\n') => send({ type: 'load', text, source, defaultEol });
  const prefs = (editor, markdown = {}) => send({ type: 'preferences', editor, markdown });
  const select = (from, to = from) => page.locator('textarea:visible').evaluate((input, [a, b]) => {
    input.focus();
    input.setSelectionRange(a, b);
  }, [from, to]);
  const clipboard = type => page.evaluate(type => {
    const clipboardData = new DataTransfer();
    document.activeElement.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
    return { text: clipboardData.getData('text/plain'), html: clipboardData.getData('text/html') };
  }, type);
  for (const source of [false, true]) {
    await load('', source, '\r\n');
    await prefs({ pairBrackets: true, pairMarkdown: true });
    await select(0);
    await page.keyboard.press('(');
    assert.equal(await snapshot(), '()');
    await page.keyboard.press('Backspace');
    assert.equal(await snapshot(), '');
    await page.keyboard.press('*');
    await page.keyboard.insertText('note');
    await page.keyboard.press('*');
    assert.equal(await snapshot(), '*note*');
    await page.keyboard.press('Enter');
    assert.equal(await snapshot(), '*note*\r\n');
    await prefs({ pairBrackets: false, pairMarkdown: false });
    await page.keyboard.press('[');
    assert.equal(await snapshot(), '*note*\r\n[');
  }
  await prefs({ copyLine: true, copyMarkdown: true });
  for (const [key, expected] of [['Delete', 'A\r\n\r\nB'], ['Backspace', 'A\n\r\nB']]) {
    const raw = 'A\r\n\n\r\nB';
    await load(raw, true);
    await select(2);
    await page.keyboard.press(key);
    assert.equal(await snapshot(), expected);
    await command('undo');
    assert.equal(await snapshot(), raw);
    await command('redo');
    assert.equal(await snapshot(), expected);
  }
  for (const source of [false, true]) {
    await load('A\rB\nC', source);
    if (!source) await page.locator('#paper p').click();
    await select(2);
    await page.keyboard.press('Delete');
    assert.equal(await snapshot(), 'A\r\n\nC');
    await command('undo');
    assert.equal(await snapshot(), 'A\rB\nC');
    await command('redo');
    assert.equal(await snapshot(), 'A\r\n\nC');
  }
  await load('😀😀', true);
  await select(0);
  await page.keyboard.press('Delete');
  await command('undo');
  assert.equal(await snapshot(), '😀😀');
  assert.equal(await page.locator('#source').evaluate(input => input.selectionStart), 2);
  await load('one\r\ntwo\nthree', true, '\r\n');
  await select(6);
  assert.equal((await clipboard('copy')).text, 'two\n');
  assert.equal((await clipboard('cut')).text, 'two\n');
  assert.equal(await snapshot(), 'one\r\nthree');
  await command('undo');
  assert.equal(await snapshot(), 'one\r\ntwo\nthree');
  for (const copyMarkdown of [true, false]) {
    await prefs({ copyMarkdown });
    await load('Hello **world**!');
    await page.locator('#paper p').evaluate(p => {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(p);
      selection.removeAllRanges();
      selection.addRange(range);
    });
    const copied = await clipboard('copy');
    assert.equal(copied.text, copyMarkdown ? 'Hello **world**!' : 'Hello world!');
    assert.match(copied.html, /<strong>world<\/strong>/);
    await page.locator('#paper strong').evaluate(strong => {
      const range = document.createRange();
      range.selectNodeContents(strong);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    });
    assert.equal((await clipboard('copy')).text, copyMarkdown ? '**world**' : 'world');
  }
  await prefs({ copyLine: false, copyMarkdown: true });
  for (const [markdown, tag, opening, closing] of [
    ['\x60\x60a\x60b\x60\x60', 'code', '\x60\x60', '\x60\x60'],
    ['\x60\x60 \x60a\x60 \x60\x60', 'code', '\x60\x60 ', ' \x60\x60'],
    ['<b>甲乙丙</b>', 'b', '<b>', '</b>'], ['***甲乙丙***', 'strong', '***', '***'],
    ['[甲乙丙](path.md)', 'a', '[', '](path.md)']
  ]) {
    await load('前 ' + markdown + ' 后');
    const run = page.locator('#paper ' + tag);
    await run.evaluate(el => getSelection().setBaseAndExtent(el.firstChild, 0, el.firstChild, 3));
    assert.equal((await clipboard('copy')).text, markdown);
    assert.equal((await clipboard('cut')).text, markdown);
    assert.equal(await snapshot(), '前  后');
    await command('undo');
    assert.equal(await snapshot(), '前 ' + markdown + ' 后');
    if (tag === 'code') continue;
    await load(markdown + ' 后');
    await run.evaluate(el => getSelection().setBaseAndExtent(el.firstChild, 0, el.firstChild, 2));
    assert.equal((await clipboard('copy')).text, '甲乙');
    await run.evaluate(el => getSelection().setBaseAndExtent(el.firstChild, 1, el.closest('p').lastChild, 2));
    assert.equal((await clipboard('copy')).text, opening + '乙丙' + closing + ' 后');
  }
  // A selection ending at column zero of the next row stops before that
  // row. Styling must not homogenize any of the selected line separators.
  await prefs({ revealMarkupOnFocus: false, indent: 2, alignIndent: false }, { headingStyle: 'atx' });
  const mixed = 'aaa\r\nbbb\nccc\rddd';
  for (const source of [true, false]) {
    for (const [id, prefix] of [['quote', '> '], ['h2', '## '], ['indent', '  ']]) {
      await load(mixed, source);
      if (source) await select(0, 12);
      else {
        await page.locator('#paper p').click();
        await page.locator('#paper p').evaluate(p => getSelection().setBaseAndExtent(p.firstChild, 0, p.firstChild, 12));
      }
      await command(id);
      assert.equal(await snapshot(), mixed.replace(/aaa|bbb|ccc/g, word => prefix + word), id + ' source=' + source);
      await command('undo');
      assert.equal(await snapshot(), mixed);
    }
  }
  for (const [id, prefix] of [['quote', '> # '], ['h2', '## '], ['paragraph', ''], ['indent', '  # '], ['bulletList', '- # ']]) {
    await load('# aaa\r\n# bbb\n# ccc\r# ddd');
    await page.locator('#paper h1').evaluateAll(rows =>
      getSelection().setBaseAndExtent(rows[0].firstChild, 0, rows[3].firstChild, 0));
    await command(id);
    assert.equal(await snapshot(), mixed.replace(/aaa|bbb|ccc/g, word => prefix + word).replace('ddd', '# ddd'), id);
  }
  await load('> aaa\r\n> bbb\n> ccc\r> ddd');
  await page.locator('#paper blockquote p').evaluate(p =>
    getSelection().setBaseAndExtent(p.firstChild, 0, p.firstChild, 12));
  await command('quote');
  assert.equal(await snapshot(), '> > aaa\r\n> > bbb\n> > ccc\r> ddd');
  await prefs({ revealMarkupOnFocus: true, indent: 4, alignIndent: true }, { headingStyle: 'setext', bulletMarker: '+', orderedStyle: 'one' });
  await load('A\r\nlong title\n---\r\n\r\nBody', true);
  await select(3);
  await command('headingUp');
  assert.equal(await snapshot(), 'A\r\nlong title\n===\r\n\r\nBody');
  await command('paragraph');
  assert.equal(await snapshot(), 'A\r\nlong title\r\n\r\nBody');
  await load('Heading', true);
  await select(2);
  await command('h2');
  assert.equal(await snapshot(), 'Heading\n---');
  await command('headingUp');
  assert.equal(await snapshot(), 'Heading\n===');
  await command('headingDown');
  assert.equal(await snapshot(), 'Heading\n---');
  await command('paragraph');
  assert.equal(await snapshot(), 'Heading');
  await load('A\nlong title\n---\n\nBody', true);
  await select(3);
  await command('headingUp');
  assert.equal(await snapshot(), 'A\nlong title\n===\n\nBody');
  await command('headingDown');
  await command('headingDown');
  assert.equal(await snapshot(), '### A long title\n\nBody');
  await load('## First\n### Second', true);
  await select(0, 19);
  await command('headingUp');
  assert.equal(await snapshot(), 'First\n===\nSecond\n---');
  await load('underlined', true);
  await select(0, 10);
  await command('underline');
  assert.equal(await snapshot(), '<u>underlined</u>');
  await command('source');
  assert.equal(await page.locator('#paper u').textContent(), 'underlined');
  await load('a\nb', true);
  await select(0, 3);
  await command('orderedList');
  assert.equal(await snapshot(), '1.  a\n1.  b');
  await load('x', true);
  await select(1);
  await command('bulletList');
  assert.equal(await snapshot(), '+   x');
  await command('undo');
  await command('quote');
  assert.equal(await snapshot(), '>   x');
  await prefs({ indent: 2, alignIndent: false, pairBrackets: true, pairMarkdown: false, copyLine: false, copyMarkdown: true },
    { headingStyle: 'atx', bulletMarker: '-', orderedStyle: 'increment' });
  console.log('Passed editor preferences: pairs, copy/cut, mixed line endings, list markers, heading style and alignment.');
}
