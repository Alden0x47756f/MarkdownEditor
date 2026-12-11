import { clipboardHtml, markdownOptions } from './markdown-options.js';
import { getMathEngine } from './markdown-graphics.js';

function portableUrl(value, documentUrl, destination) {
  if (!value || value.startsWith('#')) return value;
  let address = value.replace(/\\/g, '/');
  if (/^[a-z]:\//i.test(address)) address = 'file:///' + address;
  else if (address.startsWith('//')) address = (value.startsWith('\\\\') ? 'file:' : 'https:') + address;
  let url;
  try { url = new URL(address, documentUrl || destination); } catch { return value; }
  if (url.protocol !== 'file:') return url.href;
  const target = new URL(destination);
  const original = url.pathname.split('/'), folder = target.pathname.split('/').slice(0, -1);
  if (url.host.toLowerCase() !== target.host.toLowerCase() || original[1]?.toLowerCase() !== folder[1]?.toLowerCase()) return url.href;
  let common = 0;
  while (common < folder.length && common < original.length && folder[common].toLowerCase() === original[common].toLowerCase()) common++;
  let path = '../'.repeat(folder.length - common) + original.slice(common).join('/');
  if (path.split('/')[0].includes(':')) path = './' + path;
  return (path || './') + url.search + url.hash;
}

// Export document structure and artwork. The editor's measurement spans, hit
// targets and source copies of rendered diagrams belong only to its live view.
export async function plainHtml(root, documentUrl, destination) {
  const template = document.createElement('template');
  template.innerHTML = root.innerHTML;
  const fragment = template.content;
  if (markdownOptions.printWhitespace !== 'collapse') {
    const walker = document.createTreeWalker(fragment, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (text.parentElement.closest('p,[data-list-part]') && !text.parentElement.closest('pre,code,svg,math,[data-tex]'))
        textNodes.push(text);
    }
    for (const text of textNodes) {
      const value = text.previousSibling?.nodeName === 'BR' ? text.data.replace(/^\n/, '') : text.data;
      if (!/[\n]| {2}/.test(text.data)) continue;
      const nodes = [];
      for (const [i, line] of value.split('\n').entries()) {
        if (i) nodes.push(document.createElement('br'));
        nodes.push(markdownOptions.printWhitespace === 'preserve' ? line.replace(/ {2,}/g, run => '\u00a0'.repeat(run.length - 1) + ' ') : line);
      }
      text.replaceWith(...nodes);
    }
  }
  for (const frame of fragment.querySelectorAll('.code-frame')) {
    const graphic = frame.querySelector(':scope > .graphic-preview.complete');
    if (graphic?.firstElementChild) {
      const figure = document.createElement('figure');
      figure.append(...graphic.children); frame.replaceWith(figure);
    } else {
      const pre = document.createElement('pre'), code = document.createElement('code');
      const source = frame.querySelector('pre code');
      code.textContent = source?.textContent || '';
      const language = [...(source?.classList || [])].find(name => name.startsWith('language-'));
      if (language) code.className = language;
      pre.append(code); frame.replaceWith(pre);
    }
  }
  for (const formula of fragment.querySelectorAll('eqn[data-tex]')) {
    const block = document.createElement('div');
    formula.replaceWith(block); block.append(formula);
    if (formula.dataset.equation) block.append(' (' + formula.dataset.equation + ')');
  }
  for (const alert of fragment.querySelectorAll('.markdown-alert')) {
    const label = document.createElement('strong');
    label.textContent = alert.dataset.alertTitle; alert.prepend(label);
  }
  for (const check of fragment.querySelectorAll('[role=checkbox]')) {
    const box = document.createElement('input');
    box.type = 'checkbox'; box.disabled = true;
    if (check.getAttribute('aria-checked') === 'true') box.setAttribute('checked', '');
    check.replaceWith(box, ' ');
  }
  for (const toc of fragment.querySelectorAll('nav.toc')) {
    const list = document.createElement('ul');
    for (const entry of toc.querySelectorAll(':scope > a, :scope > span')) {
      const item = document.createElement('li');
      item.append(entry); list.append(item);
    }
    toc.append(list);
  }
  fragment.querySelectorAll('.explicit-break,.code-gutter').forEach(el => el.remove());
  for (const img of fragment.querySelectorAll('img[data-original-src]')) {
    img.setAttribute('src', portableUrl(img.dataset.originalSrc, documentUrl, destination));
  }
  for (const a of fragment.querySelectorAll('a[href]')) {
    a.setAttribute('href', portableUrl(a.getAttribute('href'), documentUrl, destination));
  }
  for (const block of fragment.querySelectorAll('section.block')) block.replaceWith(...block.childNodes);
  for (const el of fragment.querySelectorAll('*')) {
    if (el.closest('svg, math, [data-tex]')) continue;
    for (const attr of [...el.attributes]) {
      if (attr.name === 'style' && el.matches('td,th') && /^(left|right|center)$/.test(el.style.textAlign))
        el.setAttribute('align', el.style.textAlign);
      if (attr.name.startsWith('data-') || attr.name === 'style' || attr.name === 'tabindex' ||
          attr.name === 'class' && !el.matches('code[class^=language-]')) el.removeAttribute(attr.name);
    }
  }
  const svg = markdownOptions.mathClipboard === 'svg' && fragment.querySelector('[data-tex]');
  if (svg) await getMathEngine();
  return clipboardHtml(template.innerHTML, svg ? window.MathJax : null);
}
