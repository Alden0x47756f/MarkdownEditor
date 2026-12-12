import { inlineMarkup } from './markdown.js';
import { inlineSpan } from './inline-hit.js';

export const editableMarks = 'strong,b,em,i,u,s,del,mark,sub,sup,code';

// Collect pairs from the same parser as the preview. For example, a closing
// link includes its destination, and the two sides of <u> have different widths.
export function markRanges(raw, base = 0) {
  if (!/[*_~\x60<\[=^]/.test(raw)) return [];
  const template = document.createElement('template');
  template.innerHTML = inlineMarkup(raw);
  const root = template.content;
  const spans = [];
  for (const node of root.querySelectorAll(editableMarks + ',a')) {
    const span = inlineSpan(root, raw, node);
    if (!span || span.first >= span.inner || span.insideEnd >= span.last) continue;
    spans.push({ tag: node.tagName, first: base + span.first, inner: base + span.inner,
      insideEnd: base + span.insideEnd, last: base + span.last });
  }
  return spans.reverse();
}

export function splitMarks(text, start, end, spans) {
  let closing = '', opening = '';
  for (const span of spans) {
    if (start < span.inner || end > span.insideEnd) continue;
    // At either visible edge, keep the entire run on the nonempty side.
    if (start === end && start === span.inner) start = end = span.first;
    else if (start === end && end === span.insideEnd) start = end = span.last;
    else {
      if (start === span.inner) start = span.first;
      else closing += text.slice(span.insideEnd, span.last);
      if (end === span.insideEnd) end = span.last;
      else opening = text.slice(span.first, span.inner) + opening;
    }
  }
  return { start, end, closing, opening };
}

export function expandEmptyMarks(raw, first, last) {
  for (const span of markRanges(raw)) {
    if (first === span.inner && last === span.insideEnd) {
      first = span.first;
      last = span.last;
    }
  }
  return { first, last };
}
