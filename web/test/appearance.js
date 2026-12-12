import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const themes = JSON.parse(readFileSync(new URL('../src/themes.json', import.meta.url), 'utf8'));

function contrast(a, b) {
  function luminance(hex) {
    const [r, g, b] = hex.match(/\w\w/g).map(part => {
      const value = parseInt(part, 16) / 255;
      return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    });
    return .2126 * r + .7152 * g + .0722 * b;
  }
  const [dark, light] = [luminance(a), luminance(b)].sort((a, b) => a - b);
  return (light + .05) / (dark + .05);
}

async function appearance(page, selector) {
  return page.locator(selector).evaluate(root => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    function color(element, prop = 'color') {
      ctx.fillStyle = getComputedStyle(element)[prop];
      ctx.fillRect(0, 0, 1, 1);
      return '#' + [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3)
        .map(channel => channel.toString(16).padStart(2, '0')).join('');
    }
    const find = css => root.querySelector(css);
      const typography = css => {
        const { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing } = getComputedStyle(find(css));
        return { fontFamily, fontSize, fontWeight, lineHeight, letterSpacing };
      };
    return {
      paper: color(root, 'backgroundColor'), text: color(find('p')), link: color(find('a')),
        heading: color(find('h1')), title: typography('h1'), body: typography('p'), mono: typography('pre'),
      quote: color(find('blockquote')), formula: color(find('.katex')),
      cell: color(find('th')), headFill: color(find('th'), 'backgroundColor'),
      codeFill: color(find('pre'), 'backgroundColor'), code: color(find('pre')),
      keyword: color(find('.hljs-keyword')), comment: color(find('.hljs-comment')),
      string: color(find('.hljs-string')), number: color(find('.hljs-number')),
      rounding: getComputedStyle(find('pre')).borderRadius,
    };
  });
}

export async function checkThemes(page, send, snapshot) {
  const before = '# 主题与排版\n\n正文 $a+b$ [链接](https://example.org)\n\n> 引用\n\n'
    + '| A | B |\n|---|---|\n|1|2|\n\n~~~js\nconst label = "示例"; // 注释\nlet count = 2;\n~~~';
  await send({ type: 'load', text: before });
  await send({ type: 'export', token: 'themes' });
  await page.waitForFunction(() => window.records.some(r => r.token === 'themes'));
  const typefaces = new Set();
  for (const [theme, options] of Object.entries(themes)) {
    let light;
    for (const nightMode of [false, true]) {
      const palette = options[nightMode ? 'dark' : 'light'];
      await send({ type: 'theme', theme, nightMode });
      const result = await appearance(page, '#page');
      assert.equal(result.paper, palette.paper);
      assert.equal(result.rounding, '3px');
      assert.ok(contrast(result.codeFill, result.paper) < 1.25, theme + ' code surface blends with the page');
      assert.equal(result.link, palette.link);
      assert.equal(result.text, palette.text);
      if (!nightMode) light = result;
      typefaces.add(result.title.fontFamily);
      for (const fg of ['heading', 'text', 'quote', 'formula', 'link']) {
        assert.ok(contrast(result[fg], result.paper) >= 4.5, theme + ' ' + nightMode + ' ' + fg);
      }
      for (const fg of ['code', 'keyword', 'comment', 'string', 'number']) {
        assert.ok(contrast(result[fg], result.codeFill) >= 4.5, theme + ' ' + nightMode + ' ' + fg);
      }
      assert.ok(contrast(result.cell, result.headFill) >= 4.5);
      await page.emulateMedia({ media: 'print' });
      assert.deepEqual(await appearance(page, '#print'), { ...light, paper: '#ffffff' },
        theme + ' exports its own typography and light palette on white paper');
      assert.equal(await page.locator('html').evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 255)');
      await page.emulateMedia({ media: 'screen' });
    }
  }
  assert.equal(typefaces.size, 6);
  await send({ type: 'preferences', fontSize: 19 });
  await page.emulateMedia({ media: 'print' });
  assert.equal((await appearance(page, '#print')).body.fontSize, '19px');
  await page.emulateMedia({ media: 'screen' });
  await send({ type: 'preferences', fontSize: 0 });
  await send({ type: 'exportEnd' });
  await page.locator('#paper pre').click();
  const edit = page.getByRole('textbox', { name: '编辑代码' });
  await edit.evaluate(el => el.setSelectionRange(6, 11));
  await send({ type: 'theme', theme: 'claude', nightMode: false });
  assert.deepEqual(await edit.evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd,
    getComputedStyle(el).color === getComputedStyle(el.parentElement).color]), [true, 6, 11, true]);
  await send({ type: 'command', id: 'source' });
  await send({ type: 'theme', theme: 'opencode', nightMode: true });
  const source = page.locator('#source');
  assert.equal(await source.evaluate(el => getComputedStyle(el).color), 'rgb(253, 252, 252)');
  assert.equal(await snapshot(), before);
  await send({ type: 'theme', theme: '__proto__', nightMode: false });
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'meta');
  await page.addInitScript(() => { window.__editorAppearance = { theme: 'apple', nightMode: true }; });
  await page.reload();
  await page.waitForFunction(() => window.records.some(r => r.type === 'ready'));
  assert.deepEqual(await page.locator('html').evaluate(el => [
    el.dataset.theme, el.dataset.night, getComputedStyle(el).backgroundColor,
  ]), ['apple', 'true', 'rgb(0, 0, 0)']);
  console.log('Passed six light/dark palettes, typography, syntax contrast, white print layout and editor state checks.');
}
