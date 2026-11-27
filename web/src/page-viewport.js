import { decodeRun } from './inline-hit.js';

// The native scrollbar addresses the whole file. The browser lays out only its
// current overlapping window. Keep a visible source character at the same Y
// when that window moves, including within a single very long paragraph.
function lowerBound(offsets, target) {
  let low = 0, high = offsets.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (offsets[mid] < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

function sourceRuns(paper, model) {
  const runs = [];
  const byNode = new WeakMap();
  for (const block of paper.children) {
    const span = model.blocks[Number(block.dataset.index)];
    if (!span) continue;
    const raw = model.text.slice(span.start, span.end);
    const hasEscapes = /[&\\]/.test(raw);
    let decoded;
    let cursor = 0;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement.closest('.table-tools,.check,.toc,.katex')) continue;
      // Code displays entities and escapes literally. Ordinary inline content
      // renders them as characters, whose raw UTF-16 widths can differ.
      const mapped = hasEscapes && !node.parentElement.closest('code, pre') && (decoded ??= decodeRun(raw));
      const source = mapped ? mapped.text : raw;
      const entries = [];
      for (const line of node.data.matchAll(/[^\r\n]+/g)) {
        const start = mapped ? lowerBound(mapped.offsets, cursor) : cursor;
        const found = source.indexOf(line[0], start);
        if (found < 0) continue;
        const end = found + line[0].length;
        const offsets = mapped ? mapped.offsets.slice(found, end + 1).map(i => span.start + i) : null;
        cursor = mapped ? mapped.offsets[end] : end;
        entries.push({ node, from: line.index, length: line[0].length, offsets,
          offset: offsets ? offsets[0] : span.start + found, end: span.start + cursor });
      }
      if (entries.length) {
        byNode.set(node, entries);
        runs.push(...entries);
      }
    }
  }
  return { byNode, runs };
}

function characterTop(run, index) {
  const range = document.createRange();
  const from = run.from + Math.max(0, Math.min(index, run.length - 1));
  range.setStart(run.node, from);
  range.setEnd(run.node, from + 1);
  return range.getBoundingClientRect().top;
}

export function pageViewport(paper, model, data, send) {
  if (!data.readOnly || !Number.isSafeInteger(data.taskPage) ||
      ![data.pageStart, data.pageEnd, data.documentSize].every(v => /^\d+$/.test(v))) return null;
  const hasPrevious = BigInt(data.pageStart) > 0n;
  const hasNext = BigInt(data.pageEnd) < BigInt(data.documentSize);
  const root = document.documentElement;
  root.classList.add('paged-preview');
  root.classList.toggle('has-previous', hasPrevious);
  root.classList.toggle('has-next', hasNext);
  const controller = new AbortController();
  const opts = { passive: true, signal: controller.signal };
  let lastY = 0, requested = false, frame = 0;
  let cache, first;
  function index() {
    if (!cache || first !== paper.firstChild) {
      first = paper.firstChild;
      cache = sourceRuns(paper, model);
    }
    return cache;
  }
  function visiblePoint() {
    const x = Math.max(1, paper.getBoundingClientRect().left + 8);
    const range = document.caretRangeFromPoint(x, Math.min(24, innerHeight / 2));
    const run = range && index().byNode.get(range.startContainer)?.findLast(r => r.from <= range.startOffset);
    if (run) {
      const delta = Math.min(range.startOffset - run.from, run.length - 1);
      return { offset: run.offsets ? run.offsets[delta] : run.offset + delta, pixelY: characterTop(run, delta) };
    }
    const block = Array.from(paper.children).find(el => el.getBoundingClientRect().bottom > 0);
    if (!block) return { offset: model.text.length, pixelY: 0 };
    const span = model.blocks[Number(block.dataset.index)];
    const rect = block.getBoundingClientRect();
    // A tall block can consist entirely of generated content. Keep the visible
    // part addressable even if its opening character slides out of the window.
    if (rect.top < -innerHeight && span.end > span.start) {
      const fraction = -rect.top / rect.height;
      return { offset: span.start + Math.floor((span.end - span.start) * fraction), pixelY: 0 };
    }
    return { offset: span.start, pixelY: rect.top };
  }
  function restore({ offset, pixelY } = {}) {
    if (!Number.isSafeInteger(offset) || !Number.isFinite(pixelY)) { window.scrollTo(0, 0); return; }
    if (offset >= model.text.length && !hasNext) { window.scrollTo(0, root.scrollHeight); return; }
    const run = index().runs.findLast(r => r.offset <= offset);
    if (run && offset < run.end) {
      const index = run.offsets ? lowerBound(run.offsets, offset + 1) - 1 : offset - run.offset;
      window.scrollBy(0, characterTop(run, index) - pixelY);
      return;
    }
    const block = model.blocks.findIndex(b => b.end >= offset);
    const rect = paper.children[block]?.getBoundingClientRect();
    if (rect) {
      const span = model.blocks[block];
      const fraction = Math.max(0, offset - span.start) / Math.max(1, span.end - span.start);
      window.scrollBy(0, rect.top + rect.height * fraction - pixelY);
    }
  }
  function report(direction) {
    if (requested) return;
    const margin = Math.min(320, innerHeight * .45);
    const near = direction < 0 ? hasPrevious && scrollY <= margin
      : direction > 0 && hasNext && root.scrollHeight - innerHeight - scrollY <= margin;
    const move = near ? direction : 0;
    requested = move !== 0;
    send('pageViewport', { taskPage: data.taskPage, direction: move, ...visiblePoint() });
  }
  function scrolled() {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const direction = Math.sign(scrollY - lastY);
      lastY = scrollY;
      if (direction) report(direction);
    });
  }
  function edgeIntent(direction) {
    if (direction < 0 && scrollY <= 1 || direction > 0 && scrollY + innerHeight >= root.scrollHeight - 1)
      report(direction);
  }
  restore(data.anchor ?? {});
  lastY = scrollY;
  window.addEventListener('scroll', scrolled, opts);
  window.addEventListener('wheel', e => { if (!e.ctrlKey) edgeIntent(Math.sign(e.deltaY)); }, opts);
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
    if (['PageDown', 'ArrowDown', 'PageUp', 'ArrowUp'].includes(e.key))
      edgeIntent(e.key.endsWith('Up') ? -1 : 1);
  }, opts);
  return {
    scroll(direction, screen) {
      if (direction !== -1 && direction !== 1) return;
      edgeIntent(direction);
      window.scrollBy(0, direction * (screen ? Math.max(30, innerHeight - 40) : 40));
    },
    dispose() {
      controller.abort();
      cancelAnimationFrame(frame);
      root.classList.remove('paged-preview', 'has-previous', 'has-next');
    },
  };
}
