import assert from 'node:assert/strict';

export async function checkInlineCaret(page, send, snapshot) {
  const cmd = id => send({type: 'command', id});
  const key = name => page.keyboard.press(name);
  const type = text => page.keyboard.insertText(text);
  const load = (text = '', source = false) => send({type: 'load', text, source, defaultEol: '\r\n'});
  for (const revealMarkupOnFocus of [false, true]) {
    await send({type: 'preferences', editor: {revealMarkupOnFocus, pairMarkdown: false}});
    for (const source of [false, true]) {
      for (const [id, open, close = open] of [
        ['bold', '**'], ['italic', '*'], ['strike', '~~'], ['underline', '<u>', '</u>'], ['inlineCode', '\x60']
      ]) {
        const toggle = () => id === 'bold' ? key('Control+b') : cmd(id);
        await load('', source);
        await toggle();
        await type('测');
        await type('试');
        await toggle();
        assert.equal(await snapshot(), open + '测试' + close, 'finish ' + id + ' without adding markup');
        await type('普通');
        assert.equal(await snapshot(), open + '测试' + close + '普通', 'continue outside ' + id);
        await cmd('undo');
        assert.equal(await snapshot(), open + '测试' + close);
        await load('', source);
        await toggle();
        await key('Backspace');
        await type('普通');
        assert.equal(await snapshot(), '普通', 'empty ' + id + ' pair is one unit');
      }
      for (const cancel of ['Enter', 'Delete', 'Control+b']) {
        await load('', source);
        await type('前');
        await key('Control+b');
        await key(cancel);
        await type('后');
        assert.equal(await snapshot(), cancel === 'Enter' ? '前\r\n后' : '前后', cancel + ' empty bold pair');
      }
    }
    for (const [prefix, suffix, selector] of [
      ['# 标题', '', 'h1'], ['> 引用', '', 'blockquote p'], ['- 列表', '', 'li'],
      ['|列|\n|---|\n|表格', '|', 'td']
    ]) {
      await load(prefix + suffix);
      await page.locator('#paper ' + selector).click();
      await key('End');
      await key('Control+b');
      await type('粗体');
      await key('Control+b');
      await type('普通');
      assert.equal(await snapshot(), prefix + '**粗体**普通' + suffix, selector);
      await key('Escape');
      assert.equal(await page.locator('#paper ' + selector + ' strong').innerText(), '粗体');
    }
    const prefix = '开头\r\n\r\n首行\r\n\r\n';
    const start = async () => {
      await load('开头\r\n\r\n首行');
      await page.locator('#paper p').last().click();
      for (const name of ['End', 'Enter', 'Enter', 'Control+b']) await key(name);
    };
    await start();
    await type('首字');
    await cmd('undo');
    assert.equal(await snapshot(), prefix, 'undo first text and its empty wrapper together');
    assert.equal(await page.locator('#paper hr').count(), 0);
    await cmd('redo');
    assert.equal(await snapshot(), prefix + '**首字**');
    await start();
    await key('Escape');
    assert.equal(await snapshot(), prefix);
    for (const spaces of ['', '  ']) {
      await start();
      if (spaces) await type(spaces);
      await cmd('undo');
      await cmd('redo');
      assert.equal(await page.locator('#paper hr').count(), 0);
      await type('重做');
      assert.equal(await snapshot(), prefix + '**' + spaces + '重做**', 'redo restores the active style');
      await cmd('undo');
      assert.equal(await snapshot(), prefix);
      for (const action of ['source', 'Enter', 'Control+b', 'End', 'saveSnapshot', 'moveSnapshot']) {
        await start();
        if (spaces) await type(spaces);
        if (action === 'source') { await cmd('source'); await cmd('source'); }
        else if (action.endsWith('Snapshot')) {
          await send({type: action, token: 'pending-pair'});
          const text = await page.evaluate(() => window.records.filter(x => x.token === 'pending-pair').at(-1).text);
          assert.equal(text, prefix + spaces, 'unused delimiters never go to disk');
        } else await key(action);
        assert.equal(await snapshot(), prefix + spaces + (action === 'Enter' ? '\r\n' : ''), action);
        await type('后');
        assert.equal(await snapshot(), prefix + spaces + (action === 'Enter' ? '\r\n' : '') + '后', action);
      }
    }
    await start();
    await key('Space');
    await key('Backspace');
    await key('Enter');
    await type('后');
    assert.equal(await snapshot(), prefix + '\r\n后');
    await start();
    await key('Control+i');
    await key('Space');
    await key('Enter');
    await type('后');
    assert.equal(await snapshot(), prefix + ' \r\n后');
    for (const keys of [['Control+b'], ['Control+i'], ['Control+b', 'Control+i']]) {
      for (const word of ['字', ' 字', ' 字 ']) {
        await load('首行');
        await page.locator('#paper p').click();
        for (const k of ['End', 'Enter', 'Enter', ...keys]) await key(k);
        await type(word);
        for (const c of word) await key('Backspace');
        assert.equal(await snapshot(), '首行\r\n\r\n', 'remove the whole style while keeping its line');
        await key('Enter');
        await type('后');
        assert.equal(await snapshot(), '首行\r\n\r\n\r\n后');
      }
    }
    for (const [text, shortcut] of [['_中文_', 'Control+i'], ['__中文__', 'Control+b']]) {
      const original = '开头\r\n\r\n' + text;
      await load(original);
      await page.locator('#paper p').first().click();
      for (const name of ['Control+End', shortcut, shortcut]) await key(name);
      await cmd('source');
      await type('后缀');
      assert.equal(await snapshot(), original + '后缀', 'source input leaves previous underscore delimiters literal');
      await cmd('undo');
      assert.equal(await snapshot(), original);
    }
    for (const [source, style, child] of [
      ['** 中文 **', 'b', 'i'], ['**中文**', 'b', 'i'],
      ['__中文__', 'b', 'i'], ['_中文_', 'i'], ['__word__', 'b']
    ]) {
      await load('开头\n\n' + source);
      await page.locator('#paper p').first().click();
      await key('Control+End');
      await key('Control+' + style);
      if (child) await key('Control+' + child);
      await type('中');
      if (child) await key('Control+' + child);
      await key('Control+' + style);
      await type('x');
      await key('Escape');
      const paragraph = page.locator('#paper p').last();
      const text = source.replace(/[*_]/g, '') + '中';
      assert.equal(await paragraph.textContent(), text + 'x');
      assert.deepEqual(await paragraph.locator(style === 'b' ? 'strong' : 'em').allTextContents(), [text]);
      if (child) assert.equal(await paragraph.locator('em').textContent(), '中');
    }
    for (const e of [' 空格 ', ' 空格']) {
      await load('');
      await key('Control+i');
      await type(e);
      await key('Escape');
      assert.equal(await page.locator('#paper li').count(), 0, 'leading spaces do not turn italic into a list');
      assert.equal((await page.locator('#paper em').allTextContents()).join('').trim(), '空格');
      await cmd('undo');
      assert.equal(await snapshot(), '');
    }
    await start();
    await page.locator('#paper p').first().click();
    assert.equal(await snapshot(), prefix, 'leaving a pending pair does not create a horizontal rule');
    await start();
    await key('Space');
    await key('Space');
    await type('中');
    await key('Control+b');
    await type('外');
    assert.equal(await snapshot(), prefix + '**  中**外');
    await start();
    await key('Control+i');
    await type('两种');
    await key('Control+i');
    await type('加粗');
    await key('Control+b');
    await type('普通');
    assert.equal(await snapshot(), prefix + '***两种*加粗**普通');
    await start();
    for (const name of ['Control+i','Control+b']) await key(name);
    await type('斜体');
    await key('Control+i');
    await type('普通');
    assert.equal(await snapshot(), prefix + '*斜体*普通');
    const spaced = '前\r\n\n  \r\n2. 甲\n3. 乙';
    await load(spaced);
    await page.locator('#paper .blank-line-text').click();
    for (const name of ['Home','ArrowRight','Control+b']) await key(name);
    await type('中');
    assert.equal(await snapshot(), '前\r\n\n **中** \r\n\r\n2. 甲\n3. 乙');
    await cmd('undo');
    assert.equal(await snapshot(), spaced, 'the original spaces and mixed line breaks survive undo');
    for (const [before, after, expected] of [
      ['| 头 |\n| --- |\n| 甲 |\n', '', '| 头 |\n| --- |\n| 甲 |\n\n**填**'],
      ['', '\r\n2. 甲\r\n3. 乙', '**填**\r\n\r\n2. 甲\r\n3. 乙'],
      ['前\n\n', '\n标题\n---', '前\n\n**填**\n\n标题\n---']
    ]) {
      await load(before + after);
      await page.locator('#paper .blank-line-text').last().click({position:{x:1, y:4}});
      await key('Control+b');
      await key('Backspace');
      assert.equal(await snapshot(), before + after);
      await key('Control+b');
      await type('填');
      assert.equal(await snapshot(), expected);
      await cmd('undo');
      assert.equal(await snapshot(), before + after);
      await cmd('redo');
      assert.equal(await snapshot(), expected);
    }
  }
  await send({type:'preferences', editor:{revealMarkupOnFocus:false}});
  console.log('Passed inline shortcuts without selections, exiting marks and cancelling empty pairs.');
}
