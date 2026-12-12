import MarkdownIt from 'markdown-it';
import setextHeading from 'markdown-it/lib/rules_block/lheading.mjs';
import parseInlineImage from 'markdown-it/lib/rules_inline/image.mjs';
import parseInlineLink from 'markdown-it/lib/rules_inline/link.mjs';
import emphasis from 'markdown-it/lib/rules_inline/emphasis.mjs';
import katex from 'katex';
import texmath from 'markdown-it-texmath';
import sub from 'markdown-it-sub';
import sup from 'markdown-it-sup';
import mark from 'markdown-it-mark';
import { markdownOptions as prefs } from './markdown-options.js';
import DOMPurify from 'dompurify';
import hljs from 'highlight.js/lib/core';
import javascript from 'highlight.js/lib/languages/javascript';
import python from 'highlight.js/lib/languages/python';
import csharp from 'highlight.js/lib/languages/csharp';
import go from 'highlight.js/lib/languages/go';
import bash from 'highlight.js/lib/languages/bash';
import json from 'highlight.js/lib/languages/json';
import sql from 'highlight.js/lib/languages/sql';
import { contentEnd, lineOffsets } from './model.js';
import { listModel } from './lists.js';
import 'katex/dist/katex.min.css';

for (const [name, language] of Object.entries({ javascript, python, csharp, go, bash, json, sql })) {
  hljs.registerLanguage(name, language);
}

function highlight(code, language) {
  if (!language || code.length > 131072 || !hljs.getLanguage(language)) return '';
  return hljs.highlight(code, { language, ignoreIllegals: true }).value;
}

const md = new MarkdownIt({ html: true, linkify: true, highlight });
const esc = md.utils.escapeHtml;
md.use(sub).use(sup).use(mark);

// Opening quotes, code and links can sit next to CJK text without a space.
// Let the regular inline parser own nesting, escaping and link destinations.
const ideograph = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const boldRuns = new WeakMap();
md.inline.ruler.at('emphasis', (state, silent) => {
  const first = state.pos;
  if (!emphasis.tokenize(state, silent)) return false;
  const { src, pos, delimiters } = state;
  const width = pos - first;
  if (src[first] !== '*' || width > 3) return true;
  const before = src.slice(Math.max(0, first - 2), first);
  const after = src.slice(pos, Math.min(state.posMax, pos + 2));
  const open = ideograph.test(before.at(-1)) && /^[\p{P}\p{S}]/u.test(after);
  const close = ideograph.test(after[0]) && /[\p{P}\p{S}]$/u.test(before);
  const start = delimiters.length - width;
  for (let i = start; i < delimiters.length; i++) {
    if (open) delimiters[i].open = true;
    if (close) delimiters[i].close = true;
  }
  if (width < 2) return true;

  // Padded bold can enclose multiple tokens. Pair it before balancing, so
  // in "甲** A **乙** B **丙" the two middle markers don't emphasize 乙.
  const prior = boldRuns.get(delimiters);
  const leftSpace = /[ \t\u3000]$/u.test(before);
  const rightSpace = /^[ \t\u3000]/u.test(after);
  if (prior && (delimiters[start].close || leftSpace)) {
    boldRuns.delete(delimiters);
    if (prior.space || leftSpace) {
      const body = src.slice(prior.pos, first);
      if (body.trim() && !/[\r\n]/.test(body)) {
        // A third adjacent star can start or finish nested italics.
        for (let n = 0; n < prior.width; n++) {
          delimiters[prior.start + n].open = true;
          delimiters[prior.start + n].close = false;
        }
        for (let n = 0; n < width; n++) {
          delimiters[start + n].open = false;
          delimiters[start + n].close = true;
        }
      }
    }
  } else if (delimiters[start].open || rightSpace) {
    boldRuns.set(delimiters, { start, pos, width, space: rightSpace });
  }
  return true;
});

// A prefix being typed is not necessarily a list or a fence. Keep the
// incomplete line editable (including empty shortcut pairs with no glyphs)
// until it becomes unambiguous. Loads, exports and other lines parse normally.
md.block.ruler.before('table', 'typing_prefix', (state, line, end, silent) => {
  if (line !== state.env.typingLine) return false;
  // A quote has already removed its '>' prefix here. A pending pair in
  // that paragraph can otherwise start a fenced block or a rule.
  if (state.level !== 0 && state.parentType !== 'blockquote') return false;
  const text = state.src.slice(state.bMarks[line], state.eMarks[line]);
  if (!/^ {0,3}(?:[-+*]|\d{1,9}[.)]|#{1,6}|\*(?:[ \t]*\*)+[ \t]*|-{3,}|_{3,}|\x60{3,}[^\x60]*|~{3,}.*|\[\]\(\)|<u><\/u>)$/.test(text)) return false;
  if (silent) return true;
  const token = state.push('typing_prefix', 'p', 0);
  token.map = [line, line + 1];
  token.content = text;
  state.line = line + 1;
  return true;
});
md.renderer.rules.typing_prefix = (tokens, i) => '<p>' + esc(tokens[i].content) + '</p>\n';

// Recover padded pairs left literal by the standard delimiter rules. At this
// stage escapes, code and link destinations are already separate from text.
const paddedTags = { '**': 'strong', '__': 'strong', '*': 'em', '_': 'em', '~~': 's', '==': 'mark', '~': 'sub', '^': 'sup' };
md.inline.ruler2.after('fragments_join', 'padded_marks', state => {
  const result = [];
  for (const token of state.tokens) {
    let cursor = 0;
    if (token.type === 'text' && /[ \t\u3000]/.test(token.content)) {
      const pairs = /(?<![*_~=^])(\*\*?|__?|~~?|==|\^)((?:(?!\1)[^\r\n])+?)\1(?![*_~=^])/gu;
      for (const match of token.content.matchAll(pairs)) {
        const [, marker, body] = match;
        if (!body.trim() || !/^[ \t\u3000]|[ \t\u3000]$/.test(body)) continue;
        if (marker === '==' && !prefs.highlight || marker === '~' && !prefs.subscript ||
            marker === '^' && !prefs.superscript) continue;
        // Leave spaced operators such as a * b * c literal.
        if (marker.length === 1 && /\s/.test(token.content[match.index - 1] ?? '') &&
            /\s/.test(token.content[match.index + match[0].length] ?? '') &&
            /^\s.*\s$/u.test(body)) continue;
        const tag = paddedTags[marker];
        const text = (value, level) => {
          const part = new state.Token('text', '', 0);
          part.level = level;
          part.content = value;
          result.push(part);
        };
        if (match.index > cursor) text(token.content.slice(cursor, match.index), token.level);
        const open = new state.Token(tag + '_open', tag, 1);
        const close = new state.Token(tag + '_close', tag, -1);
        open.level = close.level = token.level;
        open.markup = close.markup = marker;
        result.push(open);
        text(body, token.level + 1);
        result.push(close);
        cursor = match.index + match[0].length;
      }
    }
    if (cursor) token.content = token.content.slice(cursor);
    if (!cursor || token.content) result.push(token);
  }
  state.tokens.length = 0;
  for (const token of result) state.tokens.push(token);
});

// While editing, a newly indented marker is a child item even before its first
// character is typed. Let the ordinary list rule consume the untouched source.
function emptyChildMarker(state, line) {
  if (state.listIndent < 0 || state.blkIndent <= state.listIndent) return false;
  const indent = state.sCount[line] - state.blkIndent;
  if (indent < 0 || indent > 3) return false;
  const start = state.bMarks[line] + state.tShift[line];
  return /^(?:[-*+]|\d{1,9}[.)])[ \t]*$/.test(state.src.slice(start, state.eMarks[line]));
}
md.block.ruler.before('paragraph', 'empty_child_marker', (state, line, end, silent) =>
  silent && state.parentType === 'paragraph' && emptyChildMarker(state, line), { alt: ['paragraph'] });
md.block.ruler.at('lheading', (state, start, end) => {
  const before = state.tokens.length, previousLine = state.line;
  if (!setextHeading(state, start, end)) return false;
  // Setext checks its underline before consulting paragraph terminators. On a
  // lone nested dash, let the paragraph and list rules process the two blocks.
  if (!emptyChildMarker(state, state.line - 1)) return true;
  state.tokens.length = before;
  state.line = previousLine;
  return false;
});

// A list rule delegates each item's body to the same block tokenizer. In loose
// mode accept a two-space continuation where a wide marker would normally
// need more. Keep the physical source and markdown-it line maps intact.
const tokenizeBlocks = md.block.tokenize;
md.block.tokenize = function (state, start, end) {
  const required = state.blkIndent, count = state.sCount[start];
  if (!prefs.strict && state.parentType === 'list' && state.tokens.at(-1)?.type === 'list_item_open') {
    const prefix = state.src.slice(state.bMarks[start], state.bMarks[start] + state.tShift[start]);
    const marker = /(?:[-+*]|\d{1,9}[.)]) +$/.exec(prefix);
    const minimum = marker && required - marker[0].length + 2;
    if (marker && minimum < required) {
      for (let line = start + 1; line < end; line++) {
        if (state.isEmpty(line)) continue;
        if (state.sCount[line] < minimum) break;
        if (state.sCount[line] < required) {
          state.blkIndent = minimum;
          state.sCount[start] -= required - minimum;
          break;
        }
      }
    }
  }
  try { return tokenizeBlocks.call(this, state, start, end); }
  finally { state.blkIndent = required; state.sCount[start] = count; }
};
md.block.ruler.before('heading', 'relaxed_heading', (state, line, end, silent) => {
  if (prefs.strict || state.sCount[line] - state.blkIndent >= 4) return false;
  const source = state.src.slice(state.bMarks[line] + state.tShift[line], state.eMarks[line]);
  const match = /^(#{1,6})([^#\s].*)$/.exec(source);
  if (!match) return false;
  if (silent) return true;
  const tag = 'h' + match[1].length;
  const open = state.push('heading_open', tag, 1);
  open.map = [line, line + 1];
  open.markup = match[1];
  const inline = state.push('inline', '', 0);
  inline.map = open.map;
  inline.content = match[2].replace(/[ \t]+#+[ \t]*$/, '').trim();
  inline.children = [];
  state.push('heading_close', tag, -1).markup = match[1];
  state.line = line + 1;
  return true;
}, { alt: ['paragraph', 'reference', 'blockquote'] });
md.renderer.rules.table_open = (tokens, i) => {
  let columns = 0;
  for (let j = i + 1; j < tokens.length && tokens[j].type !== 'tr_close'; j++)
    if (tokens[j].type === 'th_open') columns++;
  return '<div class="table-shell" tabindex="0" role="group" aria-label="表格"><div class="table-scroll"><table data-table-end="' +
    tokens[i].map[1] + '" style="--table-cols:' + columns + '">';
};
md.renderer.rules.table_close = () => '</table></div></div>';
md.renderer.rules.tr_open = (tokens, i) => '<tr data-table-line="' + tokens[i].map[0] + '">';
for (const type of ['list_item_open', 'paragraph_close', 'heading_close']) {
  md.renderer.rules[type] = (tokens, i, options, env, renderer) => {
    const meta = tokens[i].meta;
    let html = renderer.renderToken(tokens, i, options);
    if (meta?.emptyPart != null) html += '<span data-list-part="' + meta.emptyPart + '"></span>';
    for (const part of meta?.continuations ?? []) {
      html += '<div class="list-continuation' + (part.paragraph ? ' list-paragraph-gap' : '') +
        '"><span data-list-part="' + part.id + '"></span></div>';
    }
    return html;
  };
}
for (const type of ['fence', 'code_block']) {
  const renderCode = md.renderer.rules[type];
  md.renderer.rules[type] = (tokens, i, ...options) => {
    const token = tokens[i], language = token.info?.trim().split(/\s+/)[0]?.toLowerCase();
    const diagram = type === 'fence' && prefs.diagrams && ['flow', 'sequence', 'mermaid'].includes(language);
    const equation = type === 'fence' && prefs.mathFence && language === 'math';
    const code = renderCode(tokens, i, ...options)
      .replace('<pre>', '<pre data-fence="' + tokens[i].map[0] + '"><span class="code-body">')
      .replace('</code></pre>', '</code></span></pre>');
    const preview = diagram ? '<div class="graphic-preview" data-chart="' + language + '"></div>' :
      equation ? '<div class="graphic-preview complete">' + formulaHtml(token.content, true, token.meta?.equation) + '</div>' : '';
    return '<div class="code-frame' + (type === 'fence' ? ' fenced' : '') + '">' + preview + code + '</div>';
  };
}
md.core.ruler.before('inline', 'shared_references', state => {
  if (state.env.sharedReferences) {
    // The block pass has collected references defined in this segment. Inline
    // links can fall back to the shared dictionary without copying it every page.
    state.env.references = Object.assign(Object.create(state.env.sharedReferences), state.env.references);
  }
});
export function formulaHtml(tex, block, number) {
  const tag = block ? 'eqn' : 'eq';
  const rendered = katex.renderToString(tex, { displayMode: block, throwOnError: false, trust: false, maxExpand: 500, maxSize: 20 });
  return '<' + tag + ' data-tex="' + esc(tex) + '"' + (block && !tex.trim() ? ' class="empty-equation"' : '') + (number ? ' data-equation="' + esc(String(number)) + '"' : '')
    + '>' + rendered + '</' + tag + '>';
}

// The delimiter sets share token names in texmath. Give each parsing rule
// a distinct name so turning off dollar-inline keeps brackets and $$ intact.
for (const family of ['dollars', 'brackets']) {
  for (const kind of ['inline', 'block']) {
    for (const original of texmath.rules[family][kind]) {
      const rule = { ...original, name: family + '_' + original.name };
      const parse = texmath[kind](rule);
      md[kind].ruler.before(kind === 'inline' ? 'escape' : 'fence', rule.name, (...args) => {
        if (family === 'brackets' && !prefs.mathBrackets) return false;
        if (family === 'dollars' && kind === 'inline' && !rule.displayMode && !prefs.inlineMath) return false;
        return parse(...args);
      });
      md.renderer.rules[rule.name] = (tokens, i) => {
        const t = tokens[i];
        return formulaHtml(t.content, kind === 'block' || rule.displayMode, original.name.endsWith('_eqno') ? t.info : t.meta?.equation);
      };
    }
  }
}
const legacyDollar = texmath.inline({ name: 'legacy_math', tag: '$', rex: /\$([^$\n]+?)\$/gy });
md.inline.ruler.before('dollars_math_inline', 'legacy_math', (state, silent) =>
  prefs.inlineMath && prefs.legacyMath && legacyDollar(state, silent));
md.renderer.rules.legacy_math = (tokens, i) => formulaHtml(tokens[i].content, false);

function allowedUrl(value) {
  const url = value.trim();
  return !/[\u0000-\u001f]/.test(url) && (
    !/^[a-z][a-z\d+.-]*:/i.test(url) || /^(https?:|mailto:|file:|[a-z]:[\\/]|data:image\/(?:png|jpeg|gif|webp|avif);base64,)/i.test(url)
  );
}
md.validateLink = allowedUrl;

export function imageUrl(path) {
  if (!allowedUrl(path) || /^mailto:/i.test(path)) return '';
  if (/^(https?:|data:)/i.test(path)) return path;
  if (path.startsWith('//')) return 'https:' + path;
  const filename = path.split(/[?#]/, 1)[0];
  const fragment = path.includes('#') ? path.slice(path.indexOf('#')) : '';
  let decoded = filename;
  // The native file-URI resolver will decode the absolute path itself.
  if (!/^file:/i.test(filename)) {
    try { decoded = decodeURIComponent(filename); } catch { /* A literal percent sign is valid in a filename. */ }
  }
  return 'https://document.local/resource?path=' + encodeURIComponent(decoded) + fragment;
}

const imageRule = md.renderer.rules.image;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const img = tokens[idx];
  const original = img.attrGet('src') || '';
  img.attrSet('data-original-src', original);
  img.attrSet('src', imageUrl(original));
  const html = imageRule(tokens, idx, options, env, self);
  img.attrSet('src', original);
  return html;
};

const safeTags = ['a', 'b', 'strong', 'i', 'em', 'u', 'del', 's', 'sup', 'sub', 'kbd', 'br', 'pre',
  'code', 'p', 'div', 'span', 'details', 'summary', 'img', 'ul', 'ol', 'li', 'blockquote', 'table',
  'thead', 'tbody', 'tr', 'td', 'th', 'hr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'mark'];
function cleanHtml(html) {
  const fragment = DOMPurify.sanitize(html, { ALLOWED_TAGS: safeTags,
    ALLOWED_ATTR: ['href', 'src', 'title', 'alt', 'colspan', 'rowspan', 'open'], ALLOW_DATA_ATTR: false, RETURN_DOM_FRAGMENT: true });
  fragment.querySelectorAll('img').forEach(img => {
    const original = img.getAttribute('src') || '';
    img.dataset.originalSrc = original;
    img.setAttribute('src', imageUrl(original));
  });
  const template = document.createElement('template');
  template.content.append(fragment);
  return template.innerHTML;
}
md.renderer.rules.html_block = (tokens, i) => cleanHtml(tokens[i].content);
md.renderer.rules.html_inline = (tokens, i) => {
  const html = tokens[i].content;
  if (/^<br\s*\/?>$/i.test(html)) return '<span class="explicit-break" aria-hidden="true"></span><br>';
  if (/^<\/?(?:b|strong|i|em|u|del|s|sup|sub|kbd|mark)>$/i.test(html)) return html;
  if (/^<\/a>$/i.test(html)) return '</a>';
  const cleaned = cleanHtml(html);
  return /^<a\s/i.test(html) ? cleaned.replace(/<\/a>$/i, '') : cleaned;
};

md.block.ruler.before('hr', 'metadata', (state, line, end, silent) => {
  if (line !== 0 || state.env.hasEarlierPage || state.src.slice(state.bMarks[0], state.eMarks[0]).trimEnd() !== '---') return false;
  let close = 1;
  for (; close < end; close++) {
    const row = state.src.slice(state.bMarks[close], state.eMarks[close]).trimEnd();
    if (row === '---' || row === '...') break;
  }
  if (close === end) return false;
  if (silent) return true;
  const token = state.push('metadata', '', 0);
  token.map = [0, close + 1];
  token.content = state.getLines(1, close, 0, false);
  state.line = close + 1;
  return true;
});
md.renderer.rules.metadata = (tokens, i) => '<details class="metadata"><summary>文档属性 <small>YAML</small></summary><pre>'
  + esc(tokens[i].content) + '</pre></details>';

function slug(title) {
  return title.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s+/g, '-') || 'section';
}

function headingId(title, used, suffixes) {
  const stem = slug(title);
  let id = stem, suffix = suffixes.get(stem) || 1;
  while (used.has(id)) id = stem + '-' + suffix++;
  suffixes.set(stem, suffix);
  used.add(id);
  return id;
}

export function htmlOutline(context) {
  const used = new Set(), suffixes = new Map();
  return { used: new Set(), suffixes: new Map(), toc: context.tocItems?.map(item => ({
    ...item, id: headingId(item.title, used, suffixes),
  })) };
}

function plainInline(token) {
  return (token?.children || []).map(child =>
    child.type === 'softbreak' || child.type === 'hardbreak' ? ' ' : ['text', 'code_inline', 'image'].includes(child.type)
      || child.tag === 'math' ? child.content : ''
  ).join('');
}

export function exportContext({ referenceDefinitions, tocItems }) {
  let sharedReferences;
  if (typeof referenceDefinitions === 'string' && referenceDefinitions) {
    const env = { references: Object.create(null) };
    md.parse(referenceDefinitions, env);
    sharedReferences = env.references;
  }
  return { sharedReferences, tocItems: Array.isArray(tocItems) ? tocItems : null };
}

function tocEntries(outline, fullOutline) {
  if (!fullOutline) return outline;
  const headings = fullOutline.map(item => ({
    title: String(item.title ?? ''), level: Math.min(6, Math.max(1, Number(item.level) || 1)),
  }));
  const key = heading => heading.level + '/' + heading.title;
  const globalCounts = new Map();
  for (const h of headings) globalCounts.set(key(h), (globalCounts.get(key(h)) ?? 0) + 1);
  const localIds = new Map();
  for (const h of outline) {
    if (!localIds.has(key(h))) localIds.set(key(h), []);
    localIds.get(key(h)).push(h.id);
  }
  const used = new Map();
  for (const h of headings) {
    const k = key(h);
    const ids = localIds.get(k);
    // Identical titles outside the segment cannot be linked to the local one
    // reliably. Render their labels until a global destination is available.
    if (ids && ids.length === globalCounts.get(k)) {
      const i = used.get(k) ?? 0;
      h.id = ids[i];
      used.set(k, i + 1);
    }
  }
  return headings;
}

function parseWindow(text, env, syntax) {
  const fence = syntax?.fence;
  const after = syntax?.afterLine;
  const mathClose = syntax?.mathClose || (syntax?.midLine && syntax?.afterMathClose);
  const countedLine = syntax?.midLine && (
    syntax.afterEquations?.dollars > syntax.equations?.dollars ||
    (prefs.mathBrackets && syntax.afterEquations?.brackets > syntax.equations?.brackets));
  if (mathClose === '$$' || (prefs.mathBrackets && mathClose === '\\]') || countedLine) {
    // A viewport can start after the opening delimiter or even inside a
    // single physical formula line. Keep that excerpt literal; resume normal
    // Markdown at the next complete block without consuming its delimiter.
    const closedOnFirst = countedLine || (syntax.midLine && syntax.mathClose && !syntax.afterMathClose);
    const closer = closedOnFirst ? 0 : text.indexOf(mathClose);
    let afterLine = text.length;
    if (closer >= 0) {
      const from = closedOnFirst ? 0 : closer + mathClose.length;
      const eol = /\r\n|[\r\n]/.exec(text.slice(from));
      if (eol) afterLine = from + eol.index + eol[0].length;
    }
    const excerpt = md.parse('x', env)[0];
    excerpt.type = 'math_excerpt';
    excerpt.content = text.slice(0, afterLine).trimEnd();
    const lineCount = (text.slice(0, afterLine).match(/\r\n|[\r\n]/g) || []).length;
    excerpt.map = [0, lineCount + (afterLine === text.length && !/[\r\n]$/.test(text) ? 1 : 0)];
    const tail = afterLine < text.length ? parseWindow(text.slice(afterLine), env, {}) : [];
    for (const token of tail) if (token.map) token.map = token.map.map(line => line + lineCount);
    return [excerpt, ...tail];
  }
  if (syntax?.midLine && Object.hasOwn(syntax, 'afterLine') &&
      (fence?.marker !== after?.marker || fence?.width !== after?.width || fence?.prefix !== after?.prefix)) {
    // A byte boundary can split the opening or closing delimiter itself.
    // The clipped first line is literal. Parse later lines in their true scope.
    const ending = /\r\n|\r|\n/.exec(text);
    const head = text.slice(0, ending?.index ?? text.length);
    const first = md.parse(fence ? '~~~\nx\n~~~' : 'x', env);
    const body = first.find(t => t.type === 'inline' || t.type === 'fence');
    body.content = head;
    if (body.children) body.children[0].content = head;
    else body.info = fence.info || '';
    for (const token of first) if (token.map) token.map = [0, 1];
    if (!ending) return first;
    const tail = parseWindow(text.slice(ending.index + ending[0].length), env, { fence: after });
    for (const token of tail) if (token.map) token.map = token.map.map(n => n + 1);
    return first.concat(tail);
  }
  if (fence && (fence.marker === '~' || fence.marker === '\x60') &&
      Number.isInteger(fence.width) && fence.width >= 3 && fence.width <= 2048) {
    const header = (fence.prefix || '') + fence.marker.repeat(fence.width) + (fence.info || '') + '\n';
    // A run of backticks midway through a physical line cannot close a fence.
    const guard = syntax.midLine ? '\u2060' : '';
    const tokens = md.parse(header + (syntax.midLine ? fence.continuation || '' : '') + guard + text, env);
    for (const token of tokens) {
      if (token.map) token.map = token.map.map(n => Math.max(0, n - 1));
    }
    const code = guard && tokens.find(t => t.type === 'fence');
    if (code?.content?.startsWith(guard)) code.content = code.content.slice(guard.length);
    return tokens;
  }
  if (syntax?.midLine) {
    // A clipped ordinary line can start with text such as "- [ ]". Prevent its
    // leading characters becoming a new Markdown block marker at the cut.
    const tokens = md.parse('\u2060' + text, env);
    const inline = tokens.find(t => t.type === 'inline');
    if (inline?.content.startsWith('\u2060')) inline.content = inline.content.slice(1);
    const first = inline?.children?.[0];
    if (first?.type === 'text' && first.content.startsWith('\u2060')) first.content = first.content.slice(1);
    return tokens;
  }
  return md.parse(text, env);
}

// Editing a revealed mark replaces its original DOM element. Parse only its
// inline source when a command needs the original delimiter boundaries.
export function inlineMarkup(text) {
  return md.renderInline(text);
}

// Find the end of an already rendered link or image in the author's source.
// Use the same rules that rendered it, without emitting tokens or decoding
// escapes first. A local editing host may not contain reference definitions.
export function inlineLinkEnd(raw, start, image) {
  const state = new md.inline.State(raw, md, {}, []);
  state.pos = start;
  if ((image ? parseInlineImage : parseInlineLink)(state, true)) return state.pos;
  const label = md.helpers.parseLinkLabel(state, start + Number(image), false);
  if (label < 0) return start;
  const ref = label + 1;
  if (raw[ref] !== '[') return ref;
  const close = md.helpers.parseLinkLabel(state, ref, false);
  return close < 0 ? ref : close + 1;
}

// Source ranges which can accept an inline style. Token maps exclude things
// like fence contents, Setext underlines and table delimiters. The original
// offsets retain CRLF and the indentation of quoted and nested list items.
export function textLineRanges(text, first, last, groupMarks = false) {
  const offsets = lineOffsets(text);
  const tokens = md.parse(text, {});
  const ranges = [];
  for (const [i, token] of tokens.entries()) {
    if (token.type !== 'inline' || !token.map ||
        !['paragraph_open', 'heading_open'].includes(tokens[i - 1]?.type)) continue;
    const [line, after] = token.map;
    if (offsets[line] >= last || offsets[after] <= first || /^\[toc\]$/i.test(token.content.trim())) continue;
    const rows = token.content.split('\n');
    // Shift+Enter can leave a single pair of delimiters around multiple
    // physical lines. Such a pair must be toggled in its paragraph context.
    const joined = groupMarks && rows.length > 1 && token.children.some(t =>
      t.level > 0 && (t.type === 'softbreak' || t.type === 'hardbreak'));
    let group;
    for (let n = line; n < after; n++) {
      const source = text.slice(offsets[n], contentEnd(text, offsets[n], offsets[n + 1]));
      let body = rows[n - line]?.trim();
      if (!body) continue;
      if (n === line && tokens[i - 2]?.type === 'list_item_open')
        body = body.replace(/^\[[ xX]\][ \t]+/, '');
      const index = source.lastIndexOf(body);
      if (index < 0) continue;
      const start = offsets[n] + index;
      const a = Math.max(first, start), b = Math.min(last, start + body.length);
      if (joined) {
        if (!group) group = [a, b, start, start + body.length];
        group[1] = b;
        group[3] = start + body.length;
      } else if (a < b) ranges.push([a, b]);
    }
    if (group && group[0] < group[1]) ranges.push(group);
  }
  return ranges;
}

export function layout(text, context = {}) {
  md.options.linkify = prefs.autoLinks;
  for (const [name, enabled] of [['sub', prefs.subscript], ['sup', prefs.superscript], ['mark', prefs.highlight]]) {
    md.inline.ruler[enabled ? 'enable' : 'disable'](name);
  }
  const offsets = lineOffsets(text);
  const env = { sharedReferences: context.sharedReferences, hasEarlierPage: context.hasEarlierPage };
  if (context.typingPosition != null) env.typingLine = offsets.findLastIndex(at => at <= context.typingPosition);
  const tokens = parseWindow(text, env, context.windowSyntax);
  const lists = listModel(tokens, text, offsets);
  const outline = [];
  const usedIds = context.htmlOutline?.used ?? new Set();
  const nextSuffix = context.htmlOutline?.suffixes ?? new Map();
  const groups = [];
  const fences = [];
  const nestedRules = new Map();
  const prior = context.windowSyntax?.equations;
  const repeatedFence = /^math(?:\s|$)/i.test(context.windowSyntax?.fence?.info?.trim() || '');
  let current, equations = prior ? prior.dollars + (prefs.mathBrackets ? prior.brackets : 0)
    + (prefs.mathFence ? prior.fences - Number(repeatedFence) : 0) : context.equationOffset || 0;
  const alertNames = { NOTE: '备注', TIP: '提示', IMPORTANT: '重要', WARNING: '警告', CAUTION: '注意' };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (prefs.mathNumbers === 'all' && (token.type === 'math_excerpt' || token.type.includes('_math_block') ||
        (token.type === 'fence' && prefs.mathFence && /^math(?:\s|$)/i.test(token.info.trim())))) {
      token.meta = { ...token.meta, equation: ++equations };
    }
    if (prefs.alerts && token.type === 'blockquote_open' && tokens[i + 1]?.type === 'paragraph_open') {
      const inline = tokens[i + 2];
      const first = inline?.children?.[0];
      const label = first?.type === 'text' && /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]$/i.exec(first.content);
      if (label) {
        const name = label[1].toUpperCase();
        token.attrSet('class', 'markdown-alert');
        token.attrSet('data-alert', name);
        token.attrSet('data-alert-title', alertNames[name]);
        inline.children.splice(0, inline.children[1]?.type === 'softbreak' ? 2 : 1);
      }
    }
    if (token.type === 'fence' || token.type === 'code_block') fences.push(token);
    if (token.type === 'hr' && token.level > 0 && token.map) {
      const line = token.map[0], start = offsets[line];
      const end = contentEnd(text, start, offsets[line + 1]);
      nestedRules.set(line, { start, end });
      token.attrSet('data-rule-line', String(line));
      current.hasNestedRule = true;
    }
    if (token.level === 0 && token.map) {
      current = { begin: i, end: tokens.length, first: token.map[0], last: token.map[1] };
      if (groups.length) groups[groups.length - 1].end = i;
      groups.push(current);
    }
    if (token.type === 'heading_open') {
      const title = plainInline(tokens[i + 1]);
      const id = headingId(title, usedIds, nextSuffix);
      token.attrSet('id', id);
      outline.push({ title, level: Number(token.tag[1]), line: token.map[0], id,
        underline: token.markup === '=' || token.markup === '-' ? token.map[1] - 1 : null });
    }
  }
  const blocks = groups.map(group => {
    const start = offsets[group.first];
    if (group.hasNestedRule) {
      // The reveal-on-focus editor can expose just the clicked paragraph,
      // keeping thematic breaks inside the same list or quote non-editable.
      for (let i = group.begin; i < group.end; i++) {
        const token = tokens[i];
        if (token.map && (token.type === 'paragraph_open' || token.type === 'heading_open'))
          token.attrSet('data-edit-lines', token.map.join(':'));
      }
    }
    let last = group.last;
    if (context.editableGaps && ['ordered_list_open','bullet_list_open','blockquote_open'].includes(tokens[group.begin].type)) {
      // Lists and empty blockquotes may claim the following blank lines.
      // Give them back to the editor, preserving explicit list continuations.
      while (last > group.first + 1 && !lists.continuationLines.has(last - 1) &&
          !text.slice(offsets[last - 1], offsets[last] ?? text.length).trim()) last--;
    }
    const end = contentEnd(text, start, offsets[last]);
    return { start, end, line: group.first, last, type: tokens[group.begin].type, html: () => {
      const body = tokens.slice(group.begin, group.end);
      if (body.length === 3 && body[0].type === 'paragraph_open' && /^\[toc\]$/i.test(body[1].content.trim())) {
        const entries = context.htmlOutline?.toc ?? tocEntries(outline, context.tocItems);
        return '<nav class="toc" aria-label="目录"><strong>目录</strong>' + entries.map(h =>
          '<' + (h.id ? 'a href="#' + esc(encodeURIComponent(h.id)) + '"' : 'span')
            + ' style="--indent:' + (h.level - 1) + '">' + esc(h.title) + (h.id ? '</a>' : '</span>')
        ).join('') + '</nav>';
      }
      return md.renderer.render(body, md.options, env);
    } };
  });
  return { text, blocks, outline, offsets, fences, nestedRules, lists, equations };
}
md.renderer.rules.task_indicator = (tokens, i) => '<span class="check' + (tokens[i].meta ? ' checked' : '')
  + '" role="checkbox" tabindex="0" aria-checked="' + tokens[i].meta + '" aria-label="任务完成状态">' + (tokens[i].meta ? '✓' : '') + '</span>';
md.renderer.rules.math_excerpt = (tokens, i) => '<eqn' + (tokens[i].meta?.equation ? ' data-equation="' + tokens[i].meta.equation + '"' : '')
  + '><code>' + esc(tokens[i].content) + '</code></eqn>';
