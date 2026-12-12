import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { checkWriting } from './writing.js';
import { checkTyping } from './typing.js';
import { checkInlineBreaks, checkFormatToggles, checkRunDeletion } from './inline-boundaries.js';
import { checkComposition, checkModeSelection } from './composition.js';
import { checkLocalEditing } from './local-editing.js';
import { checkArrowNavigation } from './arrow-navigation.js';
import { checkBlankLines } from './blank-lines.js';
import { checkInlineCaret } from './inline-caret.js';
import { checkBoldSelection } from './bold-selection.js';
import { checkRenderedEditing } from './rendered-edit.js';
import { checkLinkActivation } from './links.js';
import { checkContextAndImages } from './context-images.js';
import { checkThemes } from './appearance.js';
import { checkLists } from './lists.js';
import { checkBlockKeys } from './block-keys.js';
import { checkBlockBoundaries } from './block-boundaries.js';
import { checkHorizontalRules } from './horizontal-rules.js';
import { checkListBreaks } from './list-breaks.js';
import { checkSelectionDeletion } from './selection-delete.js';
import { checkSelectAll } from './select-all.js';
import { checkTables } from './tables.js';
import { checkViewport } from './page-viewport.js';
import { checkEditorPreferences } from './editor-preferences.js';
import { checkMarkdownPreferences } from './markdown-preferences.js';

const executablePath = [process.env.BROWSER_EXE,
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(path => path && existsSync(path));
const browser = await chromium.launch({ executablePath, headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', woff2: 'font/woff2' };
  await page.route('https://editor.local/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(1);
    const file = new URL('../dist/' + path, import.meta.url);
    await route.fulfill({ contentType: types[path.split('.').at(-1)], body: await readFile(file) });
  });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1sAAAAASUVORK5CYII=', 'base64');
  await page.route('https://document.local/**', async route => {
    const path = new URL(route.request().url()).searchParams.get('path');
    assert.equal(path, '../插图/a# b.png');
    await route.fulfill({ contentType: 'image/png', body: png });
  });
  await page.route('https://images.example/**', route =>
    route.request().url().endsWith('missing.png') ? route.abort() : route.fulfill({ contentType: 'image/png', body: png }));
  await page.addInitScript(() => {
    window.records = [];
    const listeners = [];
    window.chrome.webview = {
      postMessage(message) { window.records.push(message); },
      addEventListener(_, listener) { listeners.push(listener); },
    };
    window.deliver = data => listeners.forEach(listener => listener({ data }));
  });
  const send = msg => page.evaluate(msg => window.deliver(msg), msg);
  const snapshot = async () => {
    await send({ type: 'snapshot', token: 'check' });
    return page.evaluate(() => window.records.filter(x => x.type === 'snapshot').at(-1).text);
  };
  await page.goto('https://editor.local/index.html');
  await page.waitForFunction(() => window.records.some(x => x.type === 'ready'));
  await checkHorizontalRules(page, send, snapshot);
  await checkBlockKeys(page, send, snapshot);
  await checkBlockBoundaries(page, send, snapshot);
  await checkTyping(page, send, snapshot);
  await checkInlineBreaks(page, send, snapshot);
  await checkRunDeletion(page, send, snapshot);
  await checkFormatToggles(page, send, snapshot);
  await checkComposition(page, send, snapshot);
  await checkModeSelection(page, send, snapshot);
  await checkLocalEditing(page, send, snapshot);
  await checkListBreaks(page, send, snapshot);
  await checkArrowNavigation(page, send, snapshot);
  await checkBlankLines(page, send, snapshot);
  await checkInlineCaret(page, send, snapshot);
  await checkBoldSelection(page, send, snapshot);
  await checkSelectionDeletion(page, send, snapshot);
  await checkSelectAll(page, send, snapshot);
  await checkRenderedEditing(page, send, snapshot);
  await checkLinkActivation(page, send, snapshot);
  await checkContextAndImages(page, send, snapshot);
  // The original writing suite asserts the exact contents/carets of the
  // optional focused-block source editor as well as structured controls.
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  const chapters = Array.from({ length: 12 }, (_, i) => `## Chapter ${i + 1}\n\nParagraph ${i + 1}.`);
  const sample = ['---\ntitle: Handbook\n---', '# Handbook', '| Name | Value |\n| --- | --- |\n| A | B |',
    ...chapters].join('\n\n');
  await send({ type: 'load', text: sample });
  assert.equal(await page.locator('#paper .metadata').count(), 1);
  assert.ok(await page.locator('#paper table').count() > 0);
  assert.ok((await page.locator('#paper h2').count()) > 10);
  assert.equal(await snapshot(), sample);
  const text = ['# 首章', '[TOC]', '## 重复', '## 重复', '正文 **加粗** *斜体* ~~删除~~ 和 $x^2$。',
    '> 引用', '- [x] 任务', '| A | B |\n| --- | --- |\n| 1 | 2 |',
    '\x60\x60\x60go\nfunc main() {}\n\x60\x60\x60', '$$\n\\frac{1}{2}\n$$',
    '![本地](<../插图/a%23 b.png?rev=2#icon>) ![网页](https://images.example/success.png)',
    '[链接](https://example.com)', '尾部😀'].join('\r\n\r\n');
  await send({ type: 'load', text });
  for (const selector of ['strong', 'em', 's', 'table', '.check.checked', 'pre code', 'blockquote',
    '.katex-display', '.katex', '.toc', 'h2[id="重复-1"]']) assert.ok(await page.locator('#paper ' + selector).count(), selector);
  assert.equal(await page.locator('#paper .toc a').count(), 3);
  await page.getByRole('link', { name: '链接', exact: true }).click({modifiers: ['Control']});
  assert.equal(await page.evaluate(() => window.records.filter(r => r.type === 'link').at(-1).url), 'https://example.com');
  await page.getByText('尾部😀', { exact: true }).click();
  await page.getByRole('textbox', { name: '编辑当前段落' }).fill('修改🙂');
  assert.equal(await snapshot(), text.replace('尾部😀', '修改🙂'));
  await send({ type: 'command', id: 'undo' });
  assert.equal(await snapshot(), text);
  await send({ type: 'command', id: 'redo' });
  await send({ type: 'command', id: 'source' });
  const source = page.getByRole('textbox', { name: 'Markdown 源代码' });
  assert.ok(await source.isVisible());
  await source.fill((await source.inputValue()) + '\n附录');
  assert.equal(await snapshot(), text.replace('尾部😀', '修改🙂\r\n附录'));
  await send({ type: 'export', token: 'pdf' });
  await page.waitForFunction(() => window.records.some(r => r.type === 'exportReady' && r.token === 'pdf'));
  assert.deepEqual(await page.evaluate(() => window.records.find(r => r.token === 'pdf').missing), []);
  await page.emulateMedia({ media: 'print' });
  assert.ok(await page.locator('#print table').isVisible());
  assert.ok(await page.locator('#print .katex-display').isVisible());
  assert.ok((await page.pdf({ printBackground: true })).byteLength > 10000);
  await page.emulateMedia({ media: 'screen' });
  await send({ type: 'exportEnd' });
  await send({ type: 'load', readOnly: true, text: '段落\n\n![丢失](https://images.example/missing.png)' });
  await page.getByText('段落', { exact: true }).click();
  await send({ type: 'insert', text: '不能加入' });
  assert.equal(await page.locator('.block-input').count(), 0);
  assert.equal(await snapshot(), '段落\n\n![丢失](https://images.example/missing.png)');
  await send({ type: 'export', token: 'missing' });
  await page.waitForFunction(() => window.records.some(r => r.type === 'exportReady' && r.token === 'missing'));
  assert.deepEqual(await page.evaluate(() => window.records.find(r => r.token === 'missing').missing), ['https://images.example/missing.png']);
  await send({ type: 'exportEnd' });
  await send({ type: 'exportContext',
    referenceDefinitions: '[图]: <../插图/a%23 b.png?rev=2#icon>\n[资料]: https://example.org/global',
    tocItems: [{ level: 1, title: '当前' }, { level: 2, title: '下一段' }] });
  const segment = '# 当前\n\n[TOC]\n\n![外部定义图][图] 和 [资料]\n\n[资料]: https://example.org/local';
  await send({ type: 'load', text: segment, readOnly: true });
  assert.equal(await snapshot(), segment);
  assert.equal(await page.locator('#paper .toc a').textContent(), '当前');
  assert.equal(await page.locator('#paper .toc span').textContent(), '下一段');
  assert.equal(await page.locator('#paper p a').getAttribute('href'), 'https://example.org/local');
  assert.equal(await page.locator('#paper img').count(), 1);
  assert.deepEqual(await page.evaluate(() => window.records.filter(r => r.type === 'outline').at(-1).items), [{ title: '当前', level: 1, line: 0 }]);
  await send({ type: 'load', text: '## 下一段\n\n[资料]\n\n![外部定义图][图]', readOnly: true });
  await send({ type: 'export', token: 'refs' });
  await page.waitForFunction(() => window.records.some(r => r.type === 'exportReady' && r.token === 'refs'));
  assert.deepEqual(await page.evaluate(() => window.records.find(r => r.token === 'refs').missing), []);
  assert.equal(await page.locator('#print p a').getAttribute('href'), 'https://example.org/global');
  assert.ok(await page.locator('#print img').evaluate(img => img.naturalWidth > 0));
  await send({ type: 'exportEnd' });
  await send({ type: 'exportContext' });
  await send({ type: 'load', text: '## 新文档\n\n[TOC]\n\n[资料]' });
  assert.equal(await page.locator('#paper .toc a').textContent(), '新文档');
  assert.equal(await page.locator('#paper p a').count(), 0);
  await checkTables(page, send, snapshot);
  await checkWriting(page, send, snapshot);
  await checkLists(page, send, snapshot);
  await checkViewport(page, send);
  await checkThemes(page, send, snapshot);
  await send({ type: 'preferences', editor: { revealMarkupOnFocus: true } });
  await checkEditorPreferences(page, send, snapshot);
  await checkMarkdownPreferences(page, send, snapshot);
  assert.deepEqual(errors, []);
  console.log('Passed desktop editor browser checks: front matter, GFM, formulas, TOC, images, edits, history, source, PDF, read-only and missing resources.');
} finally { await browser.close(); }
