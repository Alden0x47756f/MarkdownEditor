import assert from 'node:assert/strict';

export async function checkMarkdownPreferences(page, send, snapshot) {
  const set = markdown => send({ type: 'preferences', markdown });
  const load = text => send({ type: 'load', text });
  const tick = '\x60'.repeat(3);
  const doc = ['#标题', 'https://example.org H~2~O x^2^ ==A== $x$ \\(w\\)', '> [!WARNING]\n> 内容',
    '$$\nz\n$$', tick + 'math\nq\n' + tick, 'a  b\nc<br>d'].join('\n\n');
  await set({ strict: false, autoLinks: false, inlineMath: false, mathBrackets: true, mathFence: true, subscript: true,
    superscript: true, highlight: true, alerts: true, mathNumbers: 'all', editWhitespace: 'lines', printWhitespace: 'collapse' });
  await load(doc);
  const has = async (sel, count = 1) => assert.equal(await page.locator('#paper ' + sel).count(), count, sel);
  await has('h1'); await has('a', 0); await has('sub'); await has('sup'); await has('mark');
  await has('[data-alert="WARNING"]'); await has('eq[data-tex="w"]'); await has('eq[data-tex="x"]', 0);
  await has('eqn[data-equation="1"]'); await has('eqn[data-equation="2"]');
  assert.equal(await page.locator('#paper > :last-child p').evaluate(el => getComputedStyle(el).whiteSpace), 'pre-line');
  assert.equal(await snapshot(), doc);
  await send({ type: 'export', token: 'md-options' });
  await page.waitForFunction(() => window.records.some(r => r.token === 'md-options' && r.type === 'exportReady'));
  assert.equal(await page.locator('#print eqn[data-equation]').count(), 2);
  assert.equal(await page.locator('#print > :last-child p').evaluate(el => getComputedStyle(el).whiteSpace), 'normal');
  await send({ type: 'exportEnd' });
  await set({ strict: true, autoLinks: true, inlineMath: true, mathBrackets: false, mathFence: false,
    subscript: false, superscript: false, highlight: false, alerts: false });
  await has('h1', 0); await has('a'); await has('sub',0); await has('sup',0); await has('mark',0);
  await has('[data-alert]',0); await has('eq[data-tex="x"]'); await has('eq[data-tex="w"]',0);
  await has('eqn',1);
  await set({ highlight: true, subscript: true, superscript: true });
  await load('== 高亮 == H~ 2~O X^2 ^ a * b * c');
  await has('mark'); await has('sub'); await has('sup'); await has('em', 0);
  await set({ highlight: false, subscript: false, superscript: false });
  await has('mark', 0); await has('sub', 0); await has('sup', 0);
  const looseList = '10. aaa\n  1. nested\n\n  bbb';
  await load(looseList);
  await has('li ol', 0);
  await set({ strict: false });
  await has('li ol');
  assert.ok(await page.locator('#paper li').first().innerText().then(s => s.includes('bbb')));
  assert.equal(await snapshot(), looseList);
  assert.equal(await page.evaluate(() => Boolean(window.MathJax)), false, 'normal stanzas must not load MathJax');
  await load('含 $x^2$ 公式');
  for (const kind of ['svg', 'mathml', 'tex']) {
    await set({ mathClipboard: kind });
    const rich = await page.evaluate(() => {
      const p = document.querySelector('#paper p');
      const range = document.createRange();
      range.selectNodeContents(p);
      const s = window.getSelection();
      s.removeAllRanges(); s.addRange(range);
      const transfer = new DataTransfer();
      p.dispatchEvent(new ClipboardEvent('copy', { clipboardData: transfer, bubbles: true, cancelable: true }));
      s.removeAllRanges();
      return transfer.getData('text/html');
    });
    assert.ok(rich.includes({ svg: '<svg', mathml: '<math', tex: '$x^2$' }[kind]), rich);
  }
  assert.equal(await page.evaluate(() => Boolean(window.MathJax)), false);
  await set({ inlineMath: true, physics: true });
  await load('$\\dv{x}{t}$');
  await page.waitForSelector('#paper eq svg [data-mml-node="mfrac"]');
  assert.equal(await page.locator('#paper eq [data-mml-node="merror"]').count(), 0);
  await set({ physics: false, codeNumbers: true, codeWrap: true, codeOutdent: true, codeIndent: 2, languageWhen: 'always', codeLanguage: 'go' });
  await load('');
  await send({ type: 'command', id: 'codeBlock' });
  let code = page.getByRole('textbox', { name: '编辑代码' });
  await code.fill('  a\n  b');
  await code.evaluate(el => el.select());
  await page.keyboard.press('Shift+Tab');
  assert.equal(await code.inputValue(), 'a\nb');
  assert.equal(await snapshot(), tick + 'go\na\nb\n' + tick);
  await set({ codeOutdent: false });
  await code.evaluate(el => { el.focus(); el.setSelectionRange(0, 1); });
  await send({ type: 'command', id: 'indent' });
  assert.equal(await code.inputValue(), '  a\nb');
  await send({ type: 'command', id: 'outdent' });
  assert.equal(await code.inputValue(), 'a\nb');
  await has('.code-gutter > span', 2);
  await load(tick + 'js\nabcdef\nghijkl\n' + tick);
  const xy = await page.locator('#paper pre code').evaluate(el => {
    const r = new Range();
    r.setStart(el.firstChild, 2);
    r.collapse(true);
    const box = r.getBoundingClientRect();
    return [box.left, box.top + box.height / 2];
  });
  await page.mouse.click(...xy);
  await page.keyboard.insertText('中');
  assert.equal(await snapshot(), tick + 'js\nab中cdef\nghijkl\n' + tick, 'line numbers do not shift the caret');
  for (const [language, src] of [['flow','a=>start: 开始\nb=>end: 结束\na->b'],['sequence','A->B: ping'],['mermaid','flowchart TD\nA --> B']]) {
    const raw = tick + language + '\n' + src + '\n' + tick;
    await set({ diagrams: true });
    await load(raw);
    const chart = page.locator('#paper [data-chart] svg');
    await chart.waitFor({ timeout: 15000 });
    await chart.click();
    assert.equal(await code.inputValue(), src);
    assert.equal(await snapshot(), raw);
    await send({ type: 'export', token: 'chart-' + language });
    await page.waitForFunction(token => window.records.some(r => r.token === token && r.type === 'exportReady'), 'chart-' + language);
    assert.equal(await page.locator('#print [data-chart] svg').count(), 1);
    await send({ type: 'exportEnd' });
    await set({ diagrams: false });
    await has('[data-chart]',0);
  }
  await set({ mathNumbers: 'all', mathBrackets: true, mathFence: true });
  const counts = { dollars: 4, brackets: 2, fences: 1 };
  await send({ type: 'load', readOnly: true, taskPage: 1, text: '尾部\n$$\n\n$$z$$',
    syntax: { equations: counts, mathClose: '$$' } });
  await has('eqn[data-equation="8"] code');
  await has('eqn[data-equation="9"][data-tex="z"]');
  await send({ type: 'load', readOnly: true, taskPage: 2, text: 'q\n~~~\n\n$$z$$',
    syntax: { equations: counts, fence: { marker: '~', width: 3, info: 'math' } } });
  await has('eqn[data-equation="7"]');
  await has('eqn[data-equation="8"][data-tex="z"]');
  await set({ mathBrackets: false, mathFence: false });
  await has('eqn[data-equation="5"][data-tex="z"]');
  console.log('Passed Markdown switchable syntax, physics, code settings, offline diagrams and print layout.');
}
