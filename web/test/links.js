import assert from 'node:assert/strict';

export async function checkLinkActivation(page, send, snapshot) {
  const raw = '参见 Claude.com 和 [部门资料](guide.md)。';
  const load = (readOnly = false) => send({type: 'load', text: raw, readOnly});
  const automatic = page.getByRole('link', {name: 'Claude.com', exact: true});
  const explicit = page.getByRole('link', {name: '部门资料', exact: true});
  const opened = () => page.evaluate(() => window.records.filter(msg => msg.type === 'link').map(msg => msg.url));
  const cursor = link => link.evaluate(el => getComputedStyle(el).cursor);
  const point = (link, offset) => link.evaluate((anchor, i) => {
    const range = new Range();
    range.setStart(anchor.firstChild, i);
    range.collapse(true);
    const rect = range.getBoundingClientRect();
    return [rect.left, rect.top + rect.height / 2];
  }, offset);

  await send({type: 'preferences', editor: {revealMarkupOnFocus: false}});
  await load();
  const previous = await opened();
  await automatic.hover();
  assert.equal(await cursor(automatic), 'text');
  await page.keyboard.down('Control');
  assert.equal(await cursor(automatic), 'pointer');
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  assert.equal(await cursor(automatic), 'text');
  await page.keyboard.up('Control');
  await page.keyboard.down('Control');
  assert.equal(await cursor(automatic), 'pointer');
  await page.keyboard.up('Control');
  assert.equal(await cursor(automatic), 'text');
  for (const [link, offset, expected] of [[automatic, 3, 'Cla新ude.com'], [explicit, 2, '部门新资料']]) {
    await load();
    const label = await link.textContent();
    await page.mouse.click(...await point(link, offset));
    await page.keyboard.insertText('新');
    assert.equal(await snapshot(), raw.replace(label, expected));
    assert.deepEqual(await opened(), previous);
  }
  await load();
  const start = await point(automatic, 1), end = await point(automatic, 6);
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, {steps: 5});
  await page.mouse.up();
  assert.equal(await page.evaluate(() => getSelection().toString()), 'laude');
  assert.deepEqual(await opened(), previous);
  for (const link of [explicit, automatic]) {
    await load();
    const label = await link.textContent();
    const left = await point(link, 0), right = await point(link, label.length);
    await page.mouse.move(left[0] + 2, left[1]);
    await page.mouse.down();
    await page.mouse.move(right[0] - 1, right[1], { steps: 10 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => getSelection().toString()), label);
    assert.deepEqual(await opened(), previous);
  }

  const url = await automatic.getAttribute('href');
  await automatic.click({modifiers: ['Control']});
  assert.deepEqual(await opened(), [...previous, url]);
  await load(true);
  await page.keyboard.down('Control');
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...end, {steps: 5});
  await page.mouse.up();
  await page.keyboard.up('Control');
  assert.deepEqual(await opened(), [...previous, url]);
  await explicit.click();
  assert.deepEqual(await opened(), [...previous, url]);
  await explicit.click({modifiers: ['Control']});
  assert.deepEqual(await opened(), [...previous, url, 'guide.md']);
  await explicit.focus();
  await page.keyboard.press('Enter');
  assert.deepEqual(await opened(), [...previous, url, 'guide.md', 'guide.md']);
  await send({type: 'load', text: '[TOC]\n\n' + '段落\n\n'.repeat(80) + '# 尾部'});
  const entry = page.locator('#paper .toc a');
  assert.equal(await cursor(entry), 'pointer');
  await entry.click();
  assert.ok(await page.evaluate(() => window.scrollY > 0));
  console.log('Passed ordinary link editing and dragging, Ctrl-click, modifier cursor, keyboard activation and TOC navigation.');
}
