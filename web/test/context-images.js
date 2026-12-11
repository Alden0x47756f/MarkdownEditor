import assert from 'node:assert/strict';

export async function checkContextAndImages(page, send, snapshot) {
  const url = 'https://images.example/success.png', image = `![](${url})`;
  for (const [raw, caret, expected, selector] of [
    ['---', 1, '---\n\n' + image, 'hr'],
    ['---\r\n\r\n正文', 3, '---\r\n\r\n' + image + '\r\n\r\n正文', 'hr'],
    ['第一段\n\n\n---', 5, '第一段\n\n' + image + '\n\n---', 'hr'],
    ['# 标题', 0, image + '\n\n# 标题', 'h1'],
    ['标题\n===', 5, '标题\n===\n\n' + image, 'h1'],
    ['[TOC]', 5, '[TOC]\n\n' + image, '.toc'],
    ['~~~js\n42\n~~~', 2, '~~~js\n42\n~~~\n\n' + image, 'pre code'],
    ['| A |\n|---|\n| B |', 8, '| A |\n|---|\n| B |\n\n' + image, 'table'],
    ['普通正文\n\n---', 2, '普通' + image + '正文\n\n---', 'hr'],
  ]) {
    await send({ type: 'load', text: raw, source: true });
    await page.locator('#source').evaluate((s, at) => { s.focus(); s.setSelectionRange(at, at); }, caret);
    await send({ type: 'insertImage', url });
    assert.equal(await snapshot(), expected, raw);
    await send({ type: 'command', id: 'source' });
    assert.equal(await page.locator('#paper ' + selector).count(), 1, raw);
    assert.equal(await page.locator('#paper img').count(), 1, raw);
    await send({ type: 'command', id: 'undo' });
    assert.equal(await snapshot(), raw);
  }
  await send({type: 'load', text: ''});
  await send({type: 'command', id: 'hr'});
  await send({type: 'insertImage', url});
  assert.equal(await snapshot(), '---\n\n' + image);
  assert.equal(await page.locator('#paper hr').count(), 1);
  await send({type: 'load', text: '保留选中文字。'});
  const p = page.locator('#paper p');
  await p.click();
  const point = await p.evaluate(el => {
    const range = document.createRange();
    range.setStart(el.firstChild, 2); range.setEnd(el.firstChild, 4);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    const rect = range.getBoundingClientRect();
    return [rect.left + rect.width / 2, rect.top + rect.height / 2];
  });
  await page.mouse.click(...point, {button: 'right'});
  assert.equal(await page.evaluate(() => window.records.filter(x => x.type === 'contextMenu').at(-1)?.selection), true);
  await send({type: 'command', id:'deleteSelection'});
  assert.equal(await snapshot(), '保留文字。');
  console.log('Passed right-click selection and image insertion beside structural blocks, including undo and CRLF.');
}
