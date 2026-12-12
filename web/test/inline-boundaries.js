import assert from 'node:assert/strict';
import { checkAttachmentEdits } from './attachment-edits.js';

export async function checkRunDeletion(page, send, snapshot) {
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  await checkCellEscapes(page, send, snapshot);
  await checkAttachmentEdits(page, send, snapshot);
  for (const [prefix, suffix, selector] of [
    ['', '\r\n\r\n末尾', 'p'],
    ['- ', '\r\n- 末尾', '[data-list-part]'],
    ['| 甲 | 乙 |\n| --- | --- |\n| ', ' | 末尾 |', 'td']
  ]) {
    for (const [mark, left, right] of [
      ['**甲乙**', '**乙**', '**甲**'], ['**单**', '', ''], ['\x60a\x60', '', ''],
      ['[链接](https://example.org)', '[接](https://example.org)', '[链](https://example.org)'],
      ['<u>👩‍💻👨‍👩‍👧‍👦</u>', '<u>👨‍👩‍👧‍👦</u>', '<u>👩‍💻</u>'],
      ['![图](https://images.example/success.png)', '', ''], ['$x$', '', ''], ['<br/>', '', ''],
    ]) {
      for (const forward of [true, false]) {
        const original = prefix + 'abc' + mark + 'def' + suffix;
        await send({ type: 'load', text: original });
        const point = await page.locator('#paper ' + selector).first().evaluate((el, forward) => {
          const range = new Range();
          range.setStart(forward ? el.firstChild : el.lastChild, forward ? 2 : 1);
          range.collapse(true);
          const r = range.getBoundingClientRect();
          return [r.x, r.y + r.height / 2];
        }, forward);
        await page.mouse.click(...point);
        await page.keyboard.press(forward ? 'ArrowRight' : 'ArrowLeft');
        if (forward) await page.keyboard.insertText('补');
        await page.keyboard.press(forward ? 'Delete' : 'Backspace');
        const result = prefix + 'abc' + (forward ? '补' + left : right) + 'def' + suffix;
        assert.equal(await snapshot(), result, selector + ' deletes one visible character across ' + mark);
        await send({ type: 'command', id: 'undo' });
        assert.equal(await snapshot(), forward ? original.replace('abc', 'abc补') : original);
      }
    }
  }
  console.log('Passed deletion across styled text, images, formulas, breaks and emoji in paragraphs, lists and tables.');
}

async function checkCellEscapes(page, send, snapshot) {
  for (const [mark, selector] of [['**', 'strong'], ['\x60', 'code']]) {
    const original = '| 甲 | 乙 |\n| --- | --- |\n| 前 ' + mark + 'a\\|b' + mark + ' 后 | 末尾 |';
    const cells = page.locator('#paper td');
    for (const [key, offset, visible] of [
      ['Delete', 1, 'ab'], ['Backspace', 3, 'ab'], ['x', 2, 'ax|b'], ['\\', 1, 'a\\|b'], ['|', 3, 'a||b']
    ]) {
      await send({ type: 'load', text: original });
      const point = await cells.first().locator(selector).evaluate(el => {
        const r = new Range();
        r.setStart(el.firstChild, 1);
        r.collapse(true);
        const box = r.getBoundingClientRect();
        return [box.x, box.y + box.height / 2];
      });
      await page.mouse.click(...point);
      assert.equal(await page.evaluate(() => getSelection().focusOffset), mark.length + 1);
      await page.locator('#paper .inline-mark-source').evaluate((el, pos) => {
        getSelection().collapse(el.firstChild, pos);
      }, mark.length + offset);
      await page.keyboard.press(key);
      await page.keyboard.press('Escape');
      assert.deepEqual(await cells.allTextContents(), ['前 ' + visible + ' 后', '末尾'], mark + key);
      await send({ type: 'command', id: 'undo' });
      assert.equal(await snapshot(), original);
    }
  }
}

export async function checkFormatToggles(page, send, snapshot) {
  const load = (text, source = false) => send({ type: 'load', text, source });
  const command = id => send({ type: 'command', id });
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const [id, expected] of [
    ['bold', '**ABC**'], ['italic', '*ABC*'], ['underline', '<u>ABC</u>'],
    ['strike', '~~ABC~~'], ['inlineCode', '\x60ABC\x60']
  ]) {
    for (const [prefix, suffix, selector] of [
      ['前', '后', 'p'], ['- 前', '后', '[data-list-part]'],
      ['| 名称 |\r\n| --- |\r\n| 前', '后 |', 'td'], ['# 前', '后', null]
    ]) {
      const original = prefix + 'ABC' + suffix;
      await load(original, !selector);
      if (selector) await page.locator('#paper ' + selector).evaluate(el => {
        getSelection().setBaseAndExtent(el.firstChild, 4, el.firstChild, 1);
      });
      else await page.locator('#source').evaluate(el => el.setSelectionRange(3, 6));
      await command(id);
      assert.equal(await snapshot(), prefix + expected + suffix);
      await command(id);
      assert.equal(await snapshot(), original, 'toggle ' + id + ' in ' + selector);
      await command('undo');
      assert.equal(await snapshot(), prefix + expected + suffix);
    }
  }
  for (const [original, formatted] of [
    ['甲12\r\n\r\n乙34', '甲**12**\r\n\r\n**乙3**4'],
    ['# 甲12\r\n\n## 乙34', '# 甲**12**\r\n\n## **乙3**4'],
    ['- 甲12\n- [x] 乙34', '- 甲**12**\n- [x] **乙3**4'],
    ['> 甲12\r\n> \r\n> 乙34', '> 甲**12**\r\n> \r\n> **乙3**4'],
    ['甲12\n\n~~~js\nx\n~~~\n\n乙34', '甲**12**\n\n~~~js\nx\n~~~\n\n**乙3**4']
  ]) {
    await load(original);
    await page.locator('#paper').evaluate(el => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let left, right;
      while (walker.nextNode()) {
        if (walker.currentNode.data === '甲12') left = walker.currentNode;
        if (walker.currentNode.data === '乙34') right = walker.currentNode;
      }
      getSelection().setBaseAndExtent(left, 1, right, 2);
    });
    await command('bold');
    assert.equal(await snapshot(), formatted);
    assert.equal(await page.locator('#paper strong').count(), 2);
    await command('bold');
    assert.equal(await snapshot(), original, 'toggle across blocks');
    await command('undo');
    assert.equal(await snapshot(), formatted);
    await command('undo');
    assert.equal(await snapshot(), original);
  }
  for (const [original, id, formatted] of [
    ['**ABC**', 'italic', '***ABC***'],
    ['*ABC*', 'bold', '***ABC***'],
    ['\x60ABC\x60', 'bold', '**\x60ABC\x60**']
  ]) {
    await load(original);
    await page.locator('#paper p').evaluate(el => {
      const range = document.createRange();
      range.selectNodeContents(el.firstElementChild);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    });
    await command(id);
    assert.equal(await snapshot(), formatted);
    await command(id);
    assert.equal(await snapshot(), original);
  }
  await load('**甲** 中间 **乙**');
  await command('selectAll');
  await command('bold');
  assert.equal(await snapshot(), '**甲 中间 乙**');
  await command('undo');
  assert.equal(await snapshot(), '**甲** 中间 **乙**');
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  console.log('Passed inline format toggles, multiline wrapping and protected Markdown prefixes.');
}

export async function checkInlineBreaks(page, send, snapshot) {
  const load = text => send({ type: 'load', text });
  const undo = () => send({ type: 'command', id: 'undo' });
  const place = async (selector, offset) => {
    await page.locator('#paper ' + selector).first().click();
    await page.evaluate(offset => {
      const input = document.activeElement;
      if (input.tagName === 'TEXTAREA') input.setSelectionRange(offset, offset);
      else {
        const mark = input.querySelector('.inline-mark-source');
        getSelection().collapse(mark.firstChild, mark.textContent.indexOf('ABC') + offset);
      }
    }, offset);
  };
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: false } });
  for (const [selector, open, close] of [
    ['strong', '**', '**'], ['em', '*', '*'], ['code', '\x60', '\x60'],
    ['u', '<u>', '</u>'], ['a', '[', '](file.md)'], ['strong', '***', '***'],
  ]) {
    const wrapped = text => open + text + close;
    const tail = '\r\n2. 下一个';
    const original = '1. 前' + wrapped('ABC') + '后' + tail;
    for (const [position, left, right] of [
      [0, '', wrapped('ABC')], [1, wrapped('A'), wrapped('BC')], [3, wrapped('ABC'), '']
    ]) {
      await load(original);
      await place(selector, position);
      await page.keyboard.press('Enter');
      assert.equal(await snapshot(), '1. 前' + left + '\r\n2. ' + right + '后\r\n3. 下一个', selector + position);
      await page.keyboard.insertText('新');
      const inserted = right && position === 1 ? wrapped('新BC') : '新' + right;
      assert.equal(await snapshot(), '1. 前' + left + '\r\n2. ' + inserted + '后\r\n3. 下一个');
      await undo();
      await undo();
      assert.equal(await snapshot(), original);
    }
  }
  for (const [prefix, suffix] of [['', ''], ['# ', ''], ['- ', ''], ['> ', ''],
    ['| 名称 |\n| --- |\n| ', ' |']]) {
    const original = prefix + '**ABC**' + suffix;
    await load(original);
    await place('strong', 3);
    for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace');
    assert.equal(await snapshot(), prefix + suffix, 'empty format in ' + prefix);
    assert.equal(await page.locator('#paper hr').count(), 0);
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), prefix + '新' + suffix);
    await undo();
    await undo();
    assert.equal(await snapshot(), prefix + '**A**' + suffix);
  }
  for (const prefix of ['', '# ', '> ']) {
    const original = prefix + '前**ABC**后';
    await load(original);
    await place('strong', 1);
    await page.keyboard.press('Enter');
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), prefix + '前**A**\n' + (prefix === '> ' ? prefix : '') + '**新BC**后');
    await undo();
    await undo();
    assert.equal(await snapshot(), original);
  }
  for (const [text, expected] of [
    ['- **甲**', '- 乙'], ['| 名称 |\n| --- |\n| **甲** |', '| 名称 |\n| --- |\n| 乙 |']
  ]) {
    await load(text);
    await send({ type: 'command', id: 'source' });
    await page.locator('#source').evaluate(input => {
      const start = input.value.indexOf('甲');
      input.setSelectionRange(start, start + 1);
    });
    await send({ type: 'command', id: 'source' });
    await page.keyboard.press('Backspace');
    await page.keyboard.insertText('乙');
    assert.equal(await snapshot(), expected);
  }
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  console.log('Passed balanced styled list splits, empty formatting cleanup and byte-exact undo.');
}
