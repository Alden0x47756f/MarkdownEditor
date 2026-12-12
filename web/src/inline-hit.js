import { lineOffsets } from './model.js';
import { inlineLinkEnd } from './markdown.js';

// Associate rendered text runs with their original inline Markdown. Positions
// remain UTF-16 source offsets, even when one glyph came from an HTML entity.
export function decodeRun(raw) {
  let text = '';
  const offsets = [0];
  for (let i = 0; i < raw.length;) {
    let value = raw[i++];
    // Markdown displays NUL as U+FFFD. Match the displayed glyph while
    // preserving its original character in the backing document.
    if (value === '\0') value = '\uFFFD';
    if (value === '\r') { if (raw[i] === '\n') i++; value = '\n'; }
    else if (value === '\\' && i < raw.length && /[!-/:-@\[-`{-~]/.test(raw[i])) value = raw[i++];
    else if (value === '&') {
      const match = /^[\w#]{1,32};/.exec(raw.slice(i, i + 33));
      if (match) {
        const entity = document.createElement('textarea');
        entity.innerHTML = '&' + match[0];
        if (entity.value !== '&' + match[0]) { value = entity.value; i += match[0].length; }
      }
    }
    text += value;
    for (let j = 0; j < value.length; j++) offsets.push(i);
  }
  return { text, offsets };
}

const runCache = new WeakMap();
export function resetInlineMap(root) { runCache.delete(root); }
const delimiters = {
  STRONG: ['**', '__'], EM: ['*', '_'], S: ['~~'], SUB: ['~'], SUP: ['^'], MARK: ['=='],
};
export function inlineRuns(root, raw) {
  const cached = runCache.get(root);
  if (cached?.raw === raw) return cached.entries;
  const { text, offsets } = decodeRun(raw);
  const found = [], atoms = [], spans = new WeakMap();
  let lines, linkSource;
  let cursor = 0;
  function skipLink(first, image) {
    // Retain UTF-16 offsets when flattening CRLF and quote continuations.
    // An escaped parenthesis or a bracket in the alt text is still escaped.
    linkSource ??= raw.replace(/\r(?=\n)/g, ' ').replace(/\r/g, '\n')
      .replace(/\n(?:[ \t]*>[ \t]?)+/g, prefix => '\n' + ' '.repeat(prefix.length - 1));
    const end = inlineLinkEnd(linkSource, offsets[first], image);
    while (cursor < text.length && offsets[cursor] < end) cursor++;
  }
  function visit(node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.matches('textarea,.katex,[role="checkbox"]')) return;
      if (node.classList.contains('inline-mark-source')) {
        const start = Number(node.dataset.sourceStart);
        const value = node.textContent;
        const boundaries = [start];
        let end = start;
        for (let i = 0; i < value.length; i++) {
          end += value[i] === '\n' && raw.startsWith('\r\n', end) ? 2 : 1;
          boundaries.push(end);
        }
        if (node.firstChild) found.push({ node: node.firstChild, start, end, boundaries });
        while (cursor < text.length && offsets[cursor] < end) cursor++;
        return;
      }
      // A quote's next paragraph or a wrapped list item can start with
      // an image, including one inside emphasis. There is no text node
      // to consume the hidden continuation prefix in front of the image.
      if ((!cursor || text[cursor - 1] === '\n' || text[cursor] === '\n') &&
          node.matches('p,h1,h2,h3,h4,h5,h6,a,img,strong,em,b,i,u,s,del,mark,sub,sup')) {
        const prefix = /^(?:[ \t]*>[ \t]?|\n)*[ \t]*/.exec(text.slice(cursor))[0];
        if (prefix && (node.matches('a,img') || node.querySelector('a,img'))) cursor += prefix.length;
      }
      if (node.matches('h1,h2,h3,h4,h5,h6,p')) {
        cursor += /^(?:[ \t]*>[ \t]?)+/.exec(text.slice(cursor))?.[0].length || 0;
        if (node.tagName !== 'P') cursor += /^[ \t]*#{1,6}(?:[ \t]+|$)/.exec(text.slice(cursor))?.[0].length || 0;
      }
      const first = cursor;
      const html = text[cursor] === '<' && new RegExp('^<' + node.tagName + '(?:\\s[^>]*)?>', 'i').exec(text.slice(cursor));
      let marker = '', close = '';
      if (html) { cursor += html[0].length; close = '</' + node.tagName.toLowerCase() + '>'; }
      else if (node.matches('a') && text[cursor] === '[') { cursor++; close = ']'; }
      else if (node.matches('a') && text.startsWith('<' + node.textContent + '>', cursor)) { cursor++; close = '>'; }
      else if (node.matches('code') && !node.closest('pre')) {
        marker = /^`+/.exec(text.slice(cursor))?.[0] || '';
      } else marker = delimiters[node.tagName]?.find(m => text.startsWith(m, cursor)) || '';
      if (marker) { cursor += marker.length; close = marker; }
      const inner = cursor;
        let codeBounds;
      let atom = true;
      if (marker && node.tagName === 'CODE' && node.firstChild?.nodeType === Node.TEXT_NODE) {
        // CommonMark code spans normalize line endings and trim a padding
        // space, but preserve literal escapes, entities and all other text.
        const first = offsets[cursor], source = raw.slice(first);
        const width = new RegExp('(?<!`)`{' + marker.length + '}(?!`)').exec(source)?.index;
        if (width != null) {
          const body = source.slice(0, width);
            const positions = [first];
            const cell = node.closest('td,th');
            let flat = '';
          for (let i = 0; i < body.length;) {
              // The table parser consumes the backslash before a pipe
              // before CommonMark parses even literal code spans.
              if (cell && body.startsWith('\\|', i)) i++;
              if (body.startsWith('\r\n', i)) i++;
              const c = body[i++];
              flat += c === '\n' || c === '\r' ? ' ' : c === '\0' ? '\uFFFD' : c;
            positions.push(first + i);
          }
          const padded = flat.startsWith(' ') && flat.endsWith(' ') && /[^ ]/.test(flat);
          const begin = padded ? 1 : 0;
          if (flat.slice(begin, padded ? -1 : undefined) === node.textContent) {
            const boundaries = positions.slice(begin, begin + node.textContent.length + 1);
              codeBounds = boundaries;
            found.push({ node: node.firstChild, start: boundaries[0], end: boundaries.at(-1), boundaries });
          }
          while (cursor < text.length && offsets[cursor] < first + width) cursor++;
        }
        atom = false;
      } else if (node.matches('br')) {
        // <br/> has no space before the slash, so the generic HTML matcher
        // above may not have advanced. A hard break can also use two spaces.
        if (!html) cursor += /^(?:<br\s*\/?>|(?: {2,}|\\)\n)/i.exec(text.slice(cursor))?.[0].length || 0;
      } else if (node.matches('img')) {
        if (!html && raw.startsWith('![', offsets[first])) skipLink(first, true);
      } else if (node.matches('eq,eqn')) {
        const tex = node.dataset.tex;
        // Search the raw source, since TeX backslashes are not Markdown escapes.
        const at = tex && raw.indexOf(tex, offsets[cursor]);
        if (typeof at === 'number' && at >= 0) {
          const end = at + tex.length;
          while (cursor < text.length && offsets[cursor] < end) cursor++;
        }
        cursor += /^(?:\s*\$\$|\$|\)|\])/.exec(text.slice(cursor))?.[0].length || 0;
      } else if (node.matches('hr[data-rule-line]')) {
        // A quote or list can own text on both sides of the rule. Resume the
        // source map at its actual line end, including container prefixes.
        lines ??= lineOffsets(raw);
        const line = Number(node.dataset.ruleLine) - Number(root.dataset.sourceLine || 0);
        const end = lines[line + 1] ?? raw.length;
        while (cursor < text.length && offsets[cursor] < end) cursor++;
      } else if (node.matches('.toc,hr,.metadata,.graphic-preview')) {
        if (node.parentElement === root || root.childElementCount === 1) cursor = text.length;
      } else {
        atom = false;
        for (const child of node.childNodes) visit(child);
      }
      const insideEnd = cursor;
      if (close === ']') skipLink(first, false);
      else if (close && text.slice(cursor, cursor + close.length).toLowerCase() === close) cursor += close.length;
      const span = { first: offsets[first], inner: codeBounds?.[0] ?? offsets[inner],
        insideEnd: codeBounds?.at(-1) ?? offsets[insideEnd], last: offsets[cursor], atom };
      spans.set(node, span);
      if (atom && span.first < span.last && node.matches('br,img,eq')) atoms.push(span);
      // Removing a linked or styled image that is the wrapper's only
      // content should remove the empty wrapper and its destination too.
      if (!atom && close && node.childNodes.length === 1) {
        const child = spans.get(node.firstChild);
        const image = child?.atom && node.querySelector('img');
        if (image && child.first === span.inner && child.last === span.insideEnd) {
          span.atom = true;
          spans.set(image, span);
          atoms.push(span);
        }
      }
      return;
    }
    if (!node.data || (node.data === '\n' && node.parentElement.matches('section,blockquote,ul,ol,li,div'))) return;
    // A soft break in a quote has a visible newline but no visible quote prefix.
    let boundaries = [], next = cursor;
    for (const chunk of node.data.match(/[^\n]+|\n/g) || []) {
      const start = text.indexOf(chunk, next);
      if (start < 0) { boundaries = []; break; }
      boundaries.pop();
      next = start + chunk.length;
      for (let i = start; i <= next; i++) boundaries.push(offsets[i]);
    }
    if (!boundaries.length) return;
    cursor = next;
    found.push({ node, start: boundaries[0], end: boundaries.at(-1), boundaries });
  }
  for (const child of root.childNodes) visit(child);
  runCache.set(root, { raw, entries: found, spans, atoms });
  return found;
}

export function touchingAtom(root, raw, offset, forward) {
  inlineRuns(root, raw);
  return runCache.get(root).atoms.find(span => (forward ? span.first : span.last) === offset);
}

export function inlineSpan(root, raw, node) {
  inlineRuns(root, raw);
  return runCache.get(root).spans.get(node);
}

export function inlineHit(root, raw, node, offset) {
  const entries = inlineRuns(root, raw);
  const point = entries.find(row => row.node === node);
  if (!point) return null;
  return { ...point, position: point.boundaries[Math.min(offset, point.boundaries.length - 1)] };
}

export function inlineAt(root, raw, rawOffset) {
  const entries = inlineRuns(root, raw);
  const entry = entries.find(row => row.start <= rawOffset && row.end >= rawOffset)
    || entries.find(row => row.start >= rawOffset) || entries.at(-1);
  return entry ? { ...entry, position: Math.max(entry.start, Math.min(entry.end, rawOffset)) } : null;
}

export const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// A list or cell textarea edits only one text node. The next visible
// character may have a longer source spelling (entities, escapes, emoji).
export function adjacentGlyph(root, raw, originalText, forward) {
  const entries = inlineRuns(root, raw);
  const index = entries.findIndex(entry => entry.node === originalText);
  const adjacent = index >= 0 && entries[index + (forward ? 1 : -1)];
  if (!adjacent) return null;
  const start = forward ? entries[index].end : adjacent.end;
  const end = forward ? adjacent.start : entries[index].start;
  const gap = raw.slice(start, end);
  const breaks = [...gap.matchAll(/<br\s*\/?\s*>|\r\n|\r|\n/gi)];
  if (breaks.length) {
    const br = forward ? breaks[0] : breaks.at(-1);
    return { first: start + br.index, last: start + br.index + br[0].length,
      caret: forward ? adjacent.start : adjacent.end };
  }
  const text = adjacent.node.data;
  const cluster = graphemes.segment(text).containing(forward ? 0 : text.length - 1);
  if (!cluster) return null;
  const first = adjacent.boundaries[cluster.index], last = adjacent.boundaries[cluster.index + cluster.segment.length];
  return { first, last, caret: forward ? last : first };
}
