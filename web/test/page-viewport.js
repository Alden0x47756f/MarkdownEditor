import assert from 'node:assert/strict';

export async function checkViewport(page, send) {
  const lines = Array.from({ length: 600 }, (_, i) => '- 第 ' + i + ' 条记录🙂\r\n');
  const before = lines.slice(0, 320).join('');
  const removed = lines.slice(0, 160).join('');
  const next = lines.slice(160, 480).join('');
  const bytes = text => String(Buffer.byteLength(text));
  const load = (generation, start, text, anchor) => send({ type: 'load', taskPage: generation, readOnly: true,
    text, pageStart: bytes(start), pageEnd: bytes(start + text), documentSize: bytes(lines.join('')), anchor });
  const position = label => page.getByText(label, { exact: true }).evaluate(el => el.getBoundingClientRect().top);
  const movement = (id, direction) => page.waitForFunction(([id, direction]) =>
    window.records.findLast(r => r.type === 'pageViewport' && r.taskPage === id && r.direction === direction), [id, direction]);
  await load(39, removed, '---\r\n\r\n# 中途标题\r\n\r\n正文\r\n\r\n---\r\n\r\n末段');
  assert.equal(await page.locator('#paper .metadata').count(), 0);
  assert.equal(await page.locator('#paper hr').count(), 2);
  assert.equal(await page.locator('#paper h1').innerText(), '中途标题');
  await load(40, '', before);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 40));
  const forward = await (await movement(40, 1)).jsonValue();
  const visibleText = before.slice(0, forward.offset).split('\r\n').length - 1;
  const label = '第 ' + visibleText + ' 条记录🙂';
  const y = await position(label);
  assert.ok(visibleText > 160 && visibleText < 320);
  await load(41, removed, next, { offset: forward.offset - removed.length, pixelY: forward.pixelY });
  assert.ok(Math.abs(await position(label) - y) <= 1, 'the same list row should keep its screen position');
  await send({ type: 'pageScroll', direction: -1, page: true });
  await movement(41, 0);
  await page.evaluate(() => window.scrollTo(0, 0));
  const backward = await (await movement(41, -1)).jsonValue();
  assert.ok(backward.offset < 1600);
  await load(42, '', before, { offset: backward.offset + removed.length, pixelY: backward.pixelY });
  assert.ok(await page.evaluate(() => scrollY) > 0);
  // A single wrapped paragraph has no block boundary to anchor to.
  const paragraph = '文本🙂abcdefghijklmnopqrstuvwxyz'.repeat(2400);
  const paragraphLoad = (id, start, end, anchor) => send({ type: 'load', taskPage: id, readOnly: true,
    text: paragraph.slice(start, end), pageStart: bytes(paragraph.slice(0, start)),
    pageEnd: bytes(paragraph.slice(0, end)), documentSize: bytes(paragraph), anchor });
  await paragraphLoad(43, 0, 30000);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 40));
  const point = await (await movement(43, 1)).jsonValue();
  assert.ok(point.offset > 15000);
  await paragraphLoad(44, 15000, 45000, { offset: point.offset - 15000, pixelY: point.pixelY });
  const after = await page.locator('#paper p').evaluate((p, at) => {
    const range = document.createRange();
    range.setStart(p.firstChild, at); range.setEnd(p.firstChild, at + 1);
    return range.getBoundingClientRect().top;
  }, point.offset - 15000);
  assert.ok(Math.abs(after - point.pixelY) <= 1);
  await checkEscapedParagraph(page, send, movement);
  await send({ type: 'load', text: '正常文档' });
  assert.ok(!await page.locator('html').evaluate(el => el.classList.contains('paged-preview')));
  console.log('Passed overlapping rendered windows, scroll in both directions, viewport anchoring and cleanup.');
}

async function checkEscapedParagraph(page, send, movement) {
  const sample = Array.from({ length: 12000 }, (_, i) => 'T' + String(i).padStart(5, '0') + '&amp;\\* ').join('');
  const chunk = 32 * 1024;
  const load = (generation, start, anchor) => send({ type: 'load', taskPage: generation, readOnly: true,
    text: sample.slice(start, start + 2 * chunk), pageStart: String(start), pageEnd: String(start + 2 * chunk),
    documentSize: String(sample.length), anchor });
  // Pick a unique visible token independently of the page's reported offset.
  const markerAt = () => page.locator('#paper p').evaluate(p => {
    const at = document.caretRangeFromPoint(p.getBoundingClientRect().left + 8, 24);
    return at.startContainer.data.slice(at.startOffset).match(/T\d{5}/)[0];
  });
  const markerY = label => page.locator('#paper p').evaluate((p, label) => {
    const at = p.firstChild.data.indexOf(label);
    const range = document.createRange();
    range.setStart(p.firstChild, at);
    range.setEnd(p.firstChild, at + 1);
    return range.getBoundingClientRect().top;
  }, label);
  await load(45, 0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight - innerHeight - 60));
  const forward = await (await movement(45, 1)).jsonValue();
  const marker = await markerAt();
  assert.ok(Math.abs(sample.indexOf(marker) - forward.offset) < 16, 'source offset should track the visible token');
  const y = await markerY(marker);
  await load(46, chunk, { offset: forward.offset - chunk, pixelY: forward.pixelY });
  assert.ok(Math.abs(await markerY(marker) - y) <= 1, 'entities and escapes should keep the visible line anchored');
  await page.evaluate(() => window.scrollTo(0, 75));
  const backward = await (await movement(46, -1)).jsonValue();
  const backMarker = await markerAt();
  const backY = await markerY(backMarker);
  assert.ok(Math.abs(sample.indexOf(backMarker) - (chunk + backward.offset)) < 16);
  await load(47, 0, { offset: chunk + backward.offset, pixelY: backward.pixelY });
  assert.ok(Math.abs(await markerY(backMarker) - backY) <= 1);
}
