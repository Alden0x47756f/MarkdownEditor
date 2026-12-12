import { contentEnd, DocumentText, normalize, rawIndex, replacement, textareaEdit } from './model.js';
import { withBlankLines } from './blank-lines.js';
import { CaretLines } from './caret-lines.js';
import { setSidebarInset } from './sidebar.js';
import { editorOptions, logicalLine, pairedEdit, spacedMarker } from './editor-preferences.js';
import { markdownOptions, clipboardHtml, updateMarkdownOptions, fenceLanguage } from './markdown-options.js';
import { enhanceMarkdown } from './markdown-graphics.js';
import { numberCode, codeTab } from './code-preferences.js';
import './markdown-preferences.css';
import { CodeFence, fenceWidth } from './code-fence.js';
import { pageViewport } from './page-viewport.js';
import { listRowAt, listEnter, leaveListItem, joinListContinuation, joinListSibling, listIndent, ListRun, formatList } from './lists.js';
import { adjacentGlyph, inlineAt, inlineHit, inlineSpan, resetInlineMap, touchingAtom } from './inline-hit.js';
import { caretFormatEdge, editableMarks, eraseEmphasisContent, expandEmptyMarks, formatSelection, inlineDelimiters, joinInlineEdit, joinInlineRuns, markRanges, splitForBlock, splitMarks } from './inline-edit.js';
import { joinedSelection, RenderedEdit } from './rendered-edit.js';
import './lists.css';
import { exportContext, formulaHtml, htmlOutline, layout } from './markdown.js';
import { plainHtml } from './html-export.js';
import themes from './themes.json';
import { cellRegion, cellSource, editedCellFrame, hitTable, tableCellAt, tableContainers, tableMarkdown, tableSelection, tableCopyEdges, selectedCellText } from './table.js';
import { TableGrid } from './table-grid.js';
import { TableTools } from './table-tools.js';
import './style.css';
import { handleImageAndFileDrops, pastedImageUrl } from './image-transfer.js';
import { imagePlacement } from './image-placement.js';

const bridge = window.chrome?.webview;
handleImageAndFileDrops(bridge);
const send = (type, fields = {}) => bridge?.postMessage({ type, ...fields });
const paper = document.querySelector('#paper');
const source = document.querySelector('#source');
const print = document.querySelector('#print');
const page = document.querySelector('#page');
const doc = new DocumentText();
let savedText = '', saveCandidate = null;
let sourceMode = false;
let readOnly = false;
let taskPage = null;
let windowSyntax = null;
let hasEarlierPage = false, hasLaterPage = false;
let resizeSerial = 0, pendingResize = null;
let viewport = null;
let model;
let context = {};
let active = null;
let composingField = null;
let lastPosition = 0;
let outlineTimer;
let lastOutline = '';
let shortcuts = { 'Ctrl+A': 'selectAll', 'Ctrl+B': 'bold', 'Ctrl+I': 'italic', 'Ctrl+Shift+\x60': 'inlineCode', 'Ctrl+Z': 'undo', 'Ctrl+Y': 'redo' };
const tableTools = new TableTools(paper, canOperateTable, tableAction);

bridge?.addEventListener('message', ({ data }) => {
  if (data.type !== 'preferences') return;
  const size = Number(data.fontSize);
  for (const node of [page, print]) {
    if (Number.isInteger(size) && size >= 12 && size <= 32) node.style.setProperty('--custom-text-size', size + 'px');
    else node.style.removeProperty('--custom-text-size');
  }
  fitInput();
});

function setColors(element, colors) {
  for (const [name, value] of Object.entries(colors)) element.style.setProperty('--' + name, value);
}

function applyTheme(id, nightMode) {
  const name = Object.hasOwn(themes, id) ? id : 'meta';
  const colors = themes[name][nightMode ? 'dark' : 'light'];
  const root = document.documentElement;
  root.dataset.theme = name;
  root.dataset.night = String(nightMode);
  root.style.setProperty('--window-paper', colors.paper);
  setColors(page, colors);
  // Paper stays white, including when editing with the theme's dark palette.
  setColors(print, themes[name].light);
  if (paper.querySelector('[data-chart]')) enhanceMarkdown(paper);
  fitInput();
}

function applyMarkdownSettings(value) {
  if (!updateMarkdownOptions(value)) return;
  const editing = !!area() && !readOnly;
  const start = selectedPosition(), end = selectedPosition(true), scroll = scrollY;
  styleMarkdown();
  if (editing) editAt(start, end); else redraw();
  scrollTo(0, scroll);
}

function styleMarkdown() {
  const p = markdownOptions;
  for (const [root, whitespace] of [[paper, p.editWhitespace], [print, p.printWhitespace]]) {
    root.dataset.whitespace = whitespace;
    root.classList.toggle('first-line-indent', p.firstLineIndent);
    root.classList.toggle('wrap-code', root === print || p.codeWrap);
    root.classList.toggle('number-code', p.codeNumbers);
    root.style.setProperty('--code-tab', [2,4,8].includes(p.codeIndent) ? p.codeIndent : 4);
  }
  paper.classList.toggle('show-explicit-break', p.showBr);
}

function notifyOutline(data) {
  const items = data.outline.map(({ level, line, title }) => ({ level, line, title }));
  const signature = JSON.stringify(items);
  if (signature === lastOutline) return;
  lastOutline = signature;
  send('outline', { items });
}

let caretFrame;
function changed() {
  finishInlineEntry();
  keepExitedEmphasis();
  // The native host needs the dirty flag while typing, and the exact document
  // on save/close. Do not serialize megabytes of Markdown on every keypress.
  send('change', { modified: doc.text !== savedText });
  // Rendered edits prevent the browser's default input, including its scroll
  // to the caret. Measure once after layout, even for a burst of Enter keys.
  if (active?.rich && !caretFrame) caretFrame = requestAnimationFrame(() => {
    caretFrame = null;
    if (active?.rich && !active.rich.composition && document.activeElement === active.rich.root && getSelection().isCollapsed)
      revealCaret();
  });
  clearTimeout(outlineTimer);
  outlineTimer = setTimeout(() => notifyOutline(model.text === doc.text ? model : layout(doc.text, context)), 350);
}

const sectionMarkup = new WeakMap();
function section(block, index, html = block.html(), wrapCode = markdownOptions.codeWrap) {
  const el = document.createElement('section');
  el.className = block.blank ? 'block blank-lines' : 'block';
  if (block.type === 'hr') el.classList.add('rule-block');
  el.dataset.index = index;
  el.dataset.sourceLine = block.line;
  el.innerHTML = html;
  sectionMarkup.set(el, html);
  if (markdownOptions.codeNumbers) for (const body of el.querySelectorAll('.code-body'))
    numberCode(body, body.querySelector('code').textContent, wrapCode);
  return el;
}

// Reparse the document so reference links, numbering, headings and nested
// structure stay accurate. Only replace the changed interval in the DOM.
// Comparing the renderer's output (not the source bytes) accounts for changes
// in other blocks such as a reference definition or a renamed heading.
function updateSections(dirtyIndex) {
  const blocks = model.blocks;
  const html = blocks.map(block => block.html());
  const old = Array.from(paper.children);
  let first = 0, a = old.length, b = blocks.length;
  const matches = (i, j) => {
    const el = old[i], block = blocks[j];
    if (i === dirtyIndex || el.classList.contains('blank-lines') !== !!block.blank) return false;
    const cached = sectionMarkup.get(el);
    if (cached === html[j]) return true;
    // A top-level code block can move down one line while its highlighted
    // contents, scroll position and diagram preview remain unchanged.
    if (block.type === 'fence' && cached?.replace(/<pre data-fence="\d+"/,
        '<pre data-fence="' + block.line + '"') === html[j]) {
      el.querySelector('pre[data-fence]').dataset.fence = block.line;
      sectionMarkup.set(el, html[j]);
      return true;
    }
    return false;
  };
  while (first < a && first < b && matches(first, first)) first++;
  while (a > first && b > first && matches(a - 1, b - 1)) { a--; b--; }
  for (let i = first; i < a; i++) old[i].remove();
  const fragment = document.createDocumentFragment();
  for (let i = first; i < b; i++) fragment.append(section(blocks[i], i, html[i]));
  paper.insertBefore(fragment, old[a] ?? null);
  for (let i = b; i < blocks.length; i++) {
    const el = old[a + i - b];
    if (a !== b) el.dataset.index = i;
    if (Number(el.dataset.sourceLine) !== blocks[i].line) el.dataset.sourceLine = blocks[i].line;
  }
  enhanceMarkdown(paper, false, true);
}

function redraw(typingPosition, localEdit = false) {
  const incremental = localEdit && !readOnly && !sourceMode && !paper.hidden &&
    active?.index >= 0 && paper.children.length === model.blocks.length;
  const dirtyIndex = active?.index;
  if (composingField) {
    doc.endComposition();
    composingField = null;
  }
  tableTools.clear();
  active?.rich?.dispose();
  active = null;
  resetInlineMap(paper);
  const editableGaps = !readOnly && !sourceMode;
  model = layout(doc.text, { ...context, windowSyntax, hasEarlierPage, editableGaps, typingPosition });
  if (editableGaps && doc.text) model.blocks = withBlankLines(model);
  notifyOutline(model);
  source.hidden = !sourceMode;
  paper.hidden = sourceMode;
  document.body.classList.toggle('source-mode', sourceMode);
  if (sourceMode) {
    paper.replaceChildren();
    source.value = doc.text;
    return;
  }
  source.value = '';
  if (incremental) return updateSections(dirtyIndex);
  paper.replaceChildren(...model.blocks.map((block, i) => section(block, i)));
  enhanceMarkdown(paper);
}

function area() { return sourceMode ? source : active?.input; }
function editingRange() {
  return sourceMode ? { start: 0, end: doc.text.length } : active;
}
function selectedPosition(end = false) {
  active?.rich?.capture();
  const range = editingRange();
  const input = area();
  if (!input || !range) return lastPosition;
  const index = end ? input.selectionEnd : input.selectionStart;
  const region = active?.region ?? active?.fence;
  return region ? region.sourcePosition(index) : range.start + rawIndex(doc.text.slice(range.start, range.end), index);
}

function fitInput() {
  if (!active || active.rich) return;
  if (active.fence) return;
  active.input.style.height = '0px';
  active.input.style.height = (active.input.scrollHeight + 2) + 'px';
}

function syncInput(event, retainLineEndings = false) {
  const input = area();
  const range = editingRange();
  if (!input || !range) return;
  const raw = doc.text.slice(range.start, range.end);
  if (active?.rich) {
    const delta = textareaEdit(raw, input.value, doc.eol, retainLineEndings);
    if (delta.start === delta.end && !delta.insert) return;
    const next = raw.slice(0, delta.start) + delta.insert + raw.slice(delta.end);
    replaceRendered(delta.start, delta.end, delta.insert, rawIndex(next, input.selectionStart), rawIndex(next, input.selectionEnd));
    return;
  }
  const region = active?.region ?? active?.fence;
  if (region && region.value === input.value) return;
  if (active?.region && !input.value && raw && (active.region.cell || event?.inputType?.startsWith('delete')) && !event?.isComposing) {
    // The editor inside a styled list or cell run contains no delimiters.
    // Delete both sides along with its last character in a single undo step.
    const [line, after] = activeCellBounds(range.start, range.end) ?? logicalLine(doc.text, range.start);
    const span = expandEmptyMarks(doc.text.slice(line, after), range.start - line, range.end - line);
    if (line + span.first < range.start) {
      const frame = editedCellFrame(model, active.region.cell, line + span.first, line + span.last, active.end - active.originalEnd);
      doc.replace(line + span.first, line + span.last, frame ? frame.prefix + frame.suffix : '');
      editAt(line + span.first + (frame?.prefix.length ?? 0));
      changed();
      return;
    }
  }
  const caret = event?.inputType ? input.selectionEnd : undefined;
  const paddedColumn = region?.needsCellPadding ? region.cell.cellIndex : undefined;
  const delta = region ? replacement(raw, region.rewrite(input.value, doc.eol, caret),
    caret == null ? undefined : region.sourcePosition(caret) - range.start)
    : textareaEdit(raw, input.value, doc.eol, retainLineEndings, caret);
  if (!sourceMode && !region && !active?.formula && !event?.isComposing &&
      !delta.insert && event?.inputType?.startsWith('delete')) {
    const emptied = eraseEmphasisContent(raw, delta.start, delta.end);
    if (emptied) {
      doc.replace(range.start + emptied.first, range.start + emptied.last, emptied.insert,
        emptied.first + emptied.insert.length - emptied.caret);
      editAt(range.start + emptied.caret);
      changed();
      return;
    }
  }
  const gap = delta.insert && !(active?.listPart && /^[ \t]/.test(delta.insert)) ? active?.pendingGap || '' : '';
  delta.insert = gap + delta.insert;
  const previousLength = doc.text.length;
  // A newly materialized cell may include an outer pipe beyond its text.
  // Redo should restore the caret inside this cell, not in the next one.
  const afterCaret = region?.cell
    ? Math.max(0, range.start + delta.start + delta.insert.length - region.sourcePosition(input.value.length)) : 0;
  if (!doc.replace(range.start + delta.start, range.start + delta.end, delta.insert, afterCaret)) return;
  if (paddedColumn != null) {
    const step = composingField ?? doc.undoStack.at(-1);
    step.paddedColumn = paddedColumn;
  }
  if (active) {
    active.pendingGap = '';
    active.start += gap.length;
    active.end += doc.text.length - previousLength;
    if (active.fence) {
      active.sizer.textContent = input.value + '\n';
      numberCode(active.sizer.parentElement, active.sizer.textContent);
    }
    if (active.formula) {
      const { tagName, dataset } = active.formula;
      const template = document.createElement('template');
      template.innerHTML = formulaHtml(input.value, tagName === 'EQN', dataset.equation);
      active.formula.replaceWith(template.content.firstElementChild);
      active.formula = input.previousElementSibling;
    }
  }
  fitInput();
  lastPosition = selectedPosition();
  changed();
  if (!sourceMode && /[ \t]$/.test(event?.data ?? '') && !event.isComposing && !active?.fence && !active?.region?.cell) {
    const typed = input.value.slice(0, input.selectionStart);
    const marker = active?.listPart ? /^\[[ xX]\][ \t]$/ : /(?:^|\n)(?:[ \t]*>[ \t]?)*[ \t]*(?:[-+*]|\d{1,9}[.)])[ \t]$/;
    if (marker.test(typed) && listRowAt(layout(doc.text, context), lastPosition)) editAt(lastPosition);
  }
  if (event?.inputType === 'insertFromPaste') revealPastedCode(input.value);
}
source.addEventListener('input', syncInput);

document.addEventListener('compositionstart', e => {
  if (readOnly || e.target !== area()) return;
  composingField = { input: e.target, start: selectedPosition(), end: selectedPosition(true) };
  doc.beginComposition();
});
document.addEventListener('compositionend', e => {
  if (e.target !== composingField?.input) return;
  const { start, end, paddedColumn } = composingField;
  composingField = null;
  doc.endComposition(e.data !== '', selectedPosition(true), paddedColumn);
  if (e.data !== '') { finishInlineEntry(); keepExitedEmphasis(); }
  if (e.data === '') {
    const scroll = source.scrollTop;
    editAt(start, end);
    if (sourceMode) source.scrollTop = scroll;
    changed();
  }
});

// Native menu actions can arrive while Chromium still owns an IME range.
// Let it finish the candidate against the old DOM before taking offsets,
// changing the selection, or detaching the editable host. Plain snapshots
// must remain observational so that a candidate can still be cancelled.
function finishComposition() {
  const field = active?.rich?.composition ? active.rich.root : composingField?.input;
  if (!field) return;
  field.blur();
  (active?.rich?.root ?? area())?.focus({ preventScroll: true });
}

// A normal, cancelable browser edit can arrive *before* compositionend.
// Letting it mutate only the DOM strands the candidate and the next keys
// outside the document. Leave actual IME updates and cancellation untouched.
document.addEventListener('beforeinput', e => {
  if (e.isComposing || !e.cancelable || e.defaultPrevented || !(active?.rich?.composition || composingField)) return;
  const undo = ['historyUndo', 'deleteContentBackward', 'deleteContentForward'].includes(e.inputType);
  const text = e.inputType === 'insertText' && e.data;
  if (!undo && !text && e.inputType !== 'insertParagraph' && e.inputType !== 'insertLineBreak') return;
  e.preventDefault();
  e.stopPropagation();
  if (undo) return command('undo');
  finishComposition();
  // Space or Return confirms the candidate. A subsequent real character
  // belongs at the resulting caret, even in an inline source fragment.
  if (text && text !== ' ') typeSelection(text);
}, true);

function setCaret(input, raw, rawPos, selectEnd = rawPos) {
  input.focus({ preventScroll: true });
  input.setSelectionRange(normalize(raw.slice(0, rawPos)).length, normalize(raw.slice(0, selectEnd)).length);
}

function addCodeLanguage(pre, fence, body) {
  const field = document.createElement('input');
  field.className = 'code-language';
  field.placeholder = '代码语言';
  field.setAttribute('aria-label', '代码语言');
  field.spellcheck = false;
  const [, leading, value, trailing] = /^([ \t]*)([\s\S]*?)([ \t]*)$/.exec(fence.info);
  field.value = value;
  pre.after(field);
  field.addEventListener('input', () => {
    if (active?.fence !== fence) return;
    // Backticks in the info string terminate a backtick opening fence's validity.
    if (fence.marker === '\x60') field.value = field.value.replaceAll('\x60', '');
    const old = fence.info;
    const info = leading + field.value + trailing;
    if (info === old) return;
    const offset = fence.start + fence.header.text.length - old.length;
    if (doc.replace(offset, offset + old.length, info)) {
      fence.info = info;
      fence.header.text = fence.prefix + fence.marker.repeat(fence.width) + info;
      fence.end += info.length - old.length;
      active.end = fence.end;
      changed();
    }
  });
  field.addEventListener('click', e => e.stopPropagation());
  field.addEventListener('paste', e => e.stopPropagation());
  field.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229) { e.stopPropagation(); return; }
    if (e.key === 'Enter' || e.key === 'Escape') {
      e.preventDefault();
      body.focus({ preventScroll: true });
    } else if ((e.ctrlKey || e.metaKey) && !e.altKey && ['s', 'z', 'y'].includes(e.key.toLowerCase())) {
      return;
    }
    e.stopPropagation();
  });
}

function activate(start, end, el, pos, selectionEnd = pos, index = -1, fence = null, region = null) {
  if (!fence && !region && !el.matches('.list-slot,.cell-edit') && !editorOptions.revealMarkupOnFocus) {
    activateRendered(start, end, el, pos, selectionEnd, index);
    return;
  }
  const raw = doc.text.slice(start, end);
  const input = document.createElement('textarea');
  input.className = 'block-input';
  input.setAttribute('aria-label', region?.cell ? '编辑单元格' : fence ? '编辑代码' : '编辑当前段落');
  input.spellcheck = false;
  input.value = region?.value ?? fence?.value ?? raw;
  const sizer = fence ? el.querySelector('code') : null;
  if (sizer) {
    // Keep the same line boxes and horizontal scroll surface in both modes.
    sizer.setAttribute('aria-hidden', 'true');
    input.wrap = markdownOptions.codeWrap ? 'soft' : 'off';
    sizer.after(input);
  } else el.replaceChildren(input);
  el.classList.add('writing');
  active = { start, end, originalEnd: end, input, index, fence, region, sizer };
  input.addEventListener('input', syncInput);
  input.addEventListener('blur', e => {
    if (e.relatedTarget && !paper.contains(e.relatedTarget) && active?.input === input) {
      lastPosition = selectedPosition();
      redraw();
    }
  });
  fitInput();
  if (fence || region) {
    if (fence && !fence.indented) addCodeLanguage(el, fence, input);
    input.focus({ preventScroll: true });
    input.setSelectionRange((region ?? fence).viewPosition(pos), (region ?? fence).viewPosition(selectionEnd));
  } else setCaret(input, raw, pos - start, selectionEnd - start);
}

function activateRendered(start, end, el, pos, selectionEnd, index, mark = null) {
  const rich = new RenderedEdit(el, doc.text.slice(start, end), (first, last, text, composition) => {
    if (active?.rich !== rich || readOnly) return;
    const raw = rich.raw;
    const a = rawIndex(raw, first), b = rawIndex(raw, last);
    if (composition && text === null) {
      // The browser already removed the temporary composition from the DOM.
      // Restore the original selection without committing a delete operation.
      editAt(start + a, start + b, true);
      if (active?.rich && active.start === start) active.rich.drag = rich.drag;
      return;
    }
    const eol = raw.slice(a, b).match(/\r\n|\r|\n/)?.[0] || raw.slice(b).match(/\r\n|\r|\n/)?.[0] || doc.eol;
    const insert = normalize(text).replace(/\n/g, eol);
    const edit = rich.replacement(a, b, insert);
    replaceRendered(edit.first, edit.last, edit.insert, edit.caret, edit.caret, composition);
  }, el === paper);
  active = { start, end, originalEnd: end, index, input: rich.field, rich };
  rich.mark = mark;
  rich.positions(pos - start, selectionEnd - start);
}

function needsBlankSeparator(block, typingAbove) {
  const firstLine = () => doc.text.slice(block.start, contentEnd(doc.text, block.start, model.offsets[block.line + 1]));
  switch (block.type) {
    // Plain text on the next line can become a table row or lazy continuation.
    case 'table_open': case 'blockquote_open': return !typingAbove;
    case 'bullet_list_open': return !typingAbove || !/^\s*[-+*][ \t]+\S/.test(firstLine());
    case 'ordered_list_open': return !typingAbove || !/^\s*0*1[.)][ \t]+\S/.test(firstLine());
    // Neither indentation nor a Setext underline interrupts a paragraph.
    case 'code_block': return typingAbove;
    case 'heading_open': return typingAbove && block.last > block.line + 1;
    case 'hr': return typingAbove && /^ {0,3}-{3,}[ \t]*$/.test(firstLine());
    case 'paragraph_open': return /^\[toc\]$/i.test(firstLine().trim()) && block.last === block.line + 1;
    case 'html_block': return true;
    default: return false;
  }
}

function inputSeparators(first, last, insert) {
  if (!insert) return { gap: '', suffix: '' };
  const { index, start, end } = active;
  const { blocks, offsets } = model;
  const block = blocks[index];
  if (!block?.blank) return { gap: active.pendingGap || '', suffix: active.ruleEdge?.suffix || '' };
  const previous = blocks[index - 1], next = blocks[index + 1];
  let gap = '', suffix = '';
  // A blank host may span many rows. Only protect an adjacent structure
  // when its last separating row is actually filled, never on Enter alone.
  if (previous?.last === block.line && start + first < (offsets[block.line + 1] ?? Infinity) &&
      !/^[ \t]*(?:[\r\n]|$)/.test(insert) && needsBlankSeparator(previous, false)) {
    gap = doc.text.slice(previous.end, start);
  }
  if (offsets[block.last] != null && start + last >= offsets[block.last - 1]) {
    // Markdown treats full-width spaces as text. A reference definition
    // occupies a source line even though it has no rendered block.
    const tail = insert.slice(Math.max(insert.lastIndexOf('\r'), insert.lastIndexOf('\n')) + 1);
    if (/[^ \t]/.test(tail) && (next?.line !== block.last || needsBlankSeparator(next, true)))
      suffix = doc.text.slice(end, offsets[block.last]);
  }
  return { gap, suffix };
}

function replaceRendered(first, last, insert, caret, selectionEnd = caret, forceRender = false) {
  const { start, end, rich } = active;
  if (active.markCell) {
    const value = doc.text.slice(start, start + first) + insert + doc.text.slice(start + last, end);
    const frame = editedCellFrame(model, active.markCell, start, end, end - active.originalEnd, value);
    if (frame) {
      first = 0;
      last = end - start;
      insert = frame.prefix + value + frame.suffix;
      caret += frame.prefix.length;
      selectionEnd += frame.prefix.length;
      forceRender = true;
    }
  }
  const { gap, suffix } = inputSeparators(first, last, insert);
  // Put separators outside the existing indentation, even when the caret
  // was placed in the middle of a row of spaces.
  let afterCaret = suffix.length;
  if (gap && first && model.blocks[active.index]?.blank) {
    insert = doc.text.slice(start, start + first) + insert;
    first = 0;
  }
  if (suffix && last < end - start) {
    insert += doc.text.slice(start + last, end);
    afterCaret += end - start - last;
    last = end - start;
  }
  const previousLength = doc.text.length;
  const committed = doc.replace(start + first, start + last, gap + insert + suffix, afterCaret);
  const extra = doc.text.length - previousLength - (gap.length + insert.length + suffix.length - (last - first));
  if (extra) {
    // A CR and LF at opposite edges must stay on separate logical lines.
    // Rebuild the host since its raw-to-visible offsets have changed.
    if (caret >= first + insert.length) caret += extra;
    if (selectionEnd >= first + insert.length) selectionEnd += extra;
    forceRender = true;
  }
  lastPosition = start + gap.length + caret;
  if (!committed && !forceRender) {
    rich.positions(caret, selectionEnd);
    return;
  }
  const nextEnd = end + gap.length + insert.length - (last - first);
  if (!forceRender && !active.ruleEdge && !gap && !model.blocks[active.index]?.blank
      && rich.patchText(first, last, insert, doc.text.slice(start, nextEnd))) {
    active.end = nextEnd;
    rich.positions(caret, selectionEnd);
  } else editAt(lastPosition, start + gap.length + selectionEnd, !/[\r\n]/.test(insert));
  if (committed) changed();
}

function fencedRegion(pos) {
  return model.fences.find(t => pos >= model.offsets[t.map[0]] && (
    pos < (model.offsets[t.map[1]] ?? doc.text.length) ||
    (pos === doc.text.length && t.map[1] === model.offsets.length)));
}

// Parse marks in the same cell as the renderer, excluding table padding,
// separators, and unrelated delimiters from the other columns.
function activeCellBounds(first, last = first) {
  const cell = active?.region?.cell ?? active?.markCell;
  if (sourceMode || !cell) return;
  const field = cellSource(model, cell, doc.text);
  if (field && field.start <= first && last <= field.start + field.raw.length)
    return [field.start, field.start + field.raw.length];
}

function activateCell(cell, pos, end = pos) {
  const index = Number(cell.closest('.block').dataset.index);
  const field = cellSource(model, cell);
  const hit = inlineAt(cell, field.raw, pos - field.start);
  if (hit ? pos < field.start + hit.start || end > field.start + hit.end
          : end > pos || (field.raw.length && pos < field.start + field.raw.length)) {
    // An empty <u></u> has no text node. Keep the exact source caret, just
    // as for a position outside the first or last formatted run.
    activateRendered(field.start, field.start + field.raw.length, cell, pos, end, index);
    cell.setAttribute('aria-label', '编辑单元格');
    active.markCell = cell;
    return;
  }
  const region = cellRegion(model, cell, pos);
  activate(region.start, region.end, region.slot, pos, end, index, null, region);
}

// Restore the edited run before moving to another cell. Walking a clean
// table keeps the other cells (and the rest of the document) in place.
function focusTableCell(target, offset = Infinity) {
  const region = active?.region;
  if (region?.cell && model.text === doc.text) {
    if (region.originalText) region.slot.replaceWith(region.originalText);
    else region.slot.remove();
    active = null;
  } else {
    const line = target.parentElement.dataset.tableLine, column = target.cellIndex;
    redraw();
    target = paper.querySelector('tr[data-table-line="' + line + '"]')?.cells[column];
    if (!target) return;
  }
  const field = cellSource(model, target);
  activateCell(target, field.start + Math.min(offset, field.raw.length));
  target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function arrowInTable(event, cell) {
  if (!cell || !event.key.startsWith('Arrow') || event.altKey || event.ctrlKey || event.shiftKey || event.metaKey ||
      !cell.contains(event.target)) return false;
  const vertical = event.key === 'ArrowUp' || event.key === 'ArrowDown';
  const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
  const region = active.region, field = cellSource(model, cell);
  const caret = selectedPosition();
  if (!vertical) {
    const input = active.input;
    if (input.selectionStart !== input.selectionEnd) return false;
    if (region) {
      if (forward ? input.selectionEnd < input.value.length : input.selectionStart > 0) return false;
        const adjacent = adjacentGlyph(cell, field.raw, region.originalText, forward);
      if (adjacent != null) {
        const delta = forward ? active.end - active.originalEnd : 0;
          focusTableCell(cell, adjacent.caret + delta);
        return true;
      }
    } else if (caret !== active.start + active.rich.edge(forward)) return false;
  }
  const table = cell.closest('table');
  const row = cell.parentElement.rowIndex, col = cell.cellIndex, step = forward ? 1 : -1;
  const target = vertical ? table.rows[row + step]?.cells[col] : table.rows[row].cells[col + step];
  if (target) focusTableCell(target, vertical ? Math.max(0, caret - field.start) : forward ? 0 : Infinity);
  else if (vertical || (forward ? row === table.rows.length - 1 : row === 0))
    moveOutsideTable(cell, forward, vertical);
  return true;
}

function tableBounds(table) {
  if (!table.hasAttribute('data-table-end')) {
    const block = table.parentElement;
    if (!block?.matches('section.block') || model.blocks[Number(block.dataset.index)]?.type !== 'html_block' ||
        ![...block.childNodes].every(node => node === table || (node.nodeType === Node.TEXT_NODE && !node.data.trim()))) return null;
    const { start, end } = logicalBlock(block);
    const raw = doc.text.slice(start, end);
    if (!/^\s*<table(?=[\s>])/i.test(raw) || !/<\/table\s*>[ \t]*$/i.test(raw)) return null;
    return { start, end: end + (/^(?:\r\n|\r|\n)/.exec(doc.text.slice(end, end + 2))?.[0].length || 0) };
  }
  const first = Number(table.rows[0]?.dataset.tableLine), last = Number(table.dataset.tableEnd);
  if (!Number.isInteger(first) || !Number.isInteger(last) || first < 0 || last < first + 2 ||
      first >= model.offsets.length || last > model.offsets.length) return null;
  let start = model.offsets[first], end = model.offsets[last] ?? model.text.length;
  if (active) {
    const delta = active.end - active.originalEnd;
    const inside = table.contains(active.rich?.root ?? active.input);
    if (active.originalEnd <= start && !inside) start += delta;
    if (active.originalEnd < end || (active.originalEnd === end && inside)) end += delta;
  }
  return { start, end };
}

function canOperateTable(table) {
  if (!table.hasAttribute('data-table-end')) return false;
  const bounds = tableBounds(table);
  return bounds && (!readOnly || (taskPage !== null &&
    !(hasEarlierPage && bounds.start === 0) && !(hasLaterPage && bounds.end === doc.text.length)));
}

function tableAction(action, cell, dimensions) {
  if (!cell.isConnected) return;
  const table = cell.closest('table');
  if (!canOperateTable(table)) return;
  const { start, end } = tableBounds(table);
  const before = doc.text.slice(start, end);
  const row = cell.parentElement.rowIndex, col = cell.cellIndex, width = table.rows[0].cells.length;
  if (action === 'copy') {
    send('copyTable', { text: before });
    return;
  }
  if (action === 'resize' && !dimensions) {
    pendingResize = { token: ++resizeSerial, cell };
    send('resizeTable', { token: resizeSerial, rows: table.rows.length, columns: width });
    return;
  }
  const change = new TableGrid(before, width, doc.eol, tableContainers(model, table)).apply(action, row, col, dimensions);
  if (!change || before === change.raw) return;
  if (readOnly) {
    send('editPageTable', { taskPage, start, before, after: change.raw });
    return;
  }
  const delta = replacement(before, change.raw);
  doc.replace(start + delta.start, start + delta.end, delta.insert);
  lastPosition = start;
  changed();
  redraw();
  const nextTable = change.raw && [...paper.querySelectorAll('table[data-table-end]')].find(t =>
    model.offsets[Number(t.rows[0].dataset.tableLine)] === start);
  const next = nextTable && nextTable.rows[change.row]?.cells[change.col];
  if (next) activateCell(next, hitTable(model, next, null, 0));
  else paper.focus({ preventScroll: true });
}

function activateListPart(part, pos, end) {
  const body = paper.querySelector('[data-list-part="' + part.id + '"]');
  if (!body) return false;
  const raw = doc.text.slice(part.start, part.end);
  const hit = inlineAt(body, raw, pos - part.start);
  const index = Number(body.closest('.block').dataset.index);
  if (hit && (pos < part.start + hit.start || end > part.start + hit.end)) {
    // A caret before or after a formatted run must type outside its markers.
    // A selection spanning multiple runs cannot fit in a single textarea.
    activateRendered(part.start, part.end, body, pos, end, index);
    body.setAttribute('aria-label', '编辑列表项');
    active.listPart = part;
    return true;
  }
  const slot = document.createElement('span');
  let region = null;
  if (hit) {
    region = new ListRun(hit, part.start, doc.text);
    hit.node.replaceWith(slot);
  } else {
    body.append(slot);
  }
  slot.className = 'list-slot';
  activate(region?.start ?? part.end, region ? region.start + region.raw.length : part.end, slot,
    pos, end, index, null, region);
  active.listPart = part;
  if (!hit && part.start === part.item.afterMarker && part.item.afterMarker === part.item.marker + part.item.symbol.length)
    active.pendingGap = ' ';
  active.input.setAttribute('aria-label', '编辑列表项');
  fitInput();
  return true;
}

function listMarginPosition(item, x, y) {
  // A click past the text hits the <li> or its <p>, including in a loose list
  // with several paragraphs. Use the fragment on the clicked visual line.
  let nearest = null, distance = Infinity;
  const rows = document.createTreeWalker(item, NodeFilter.SHOW_ELEMENT, node => {
    if (node.matches('li,pre,table')) return NodeFilter.FILTER_REJECT;
    return node.hasAttribute('data-list-part') ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
  });
  for (let body = rows.firstChild(); body; body = rows.nextSibling()) {
    const boxes = body.getClientRects();
    for (let line = 0; line < boxes.length; line++) {
      const box = boxes[line];
      const dy = Math.max(0, box.top - y, y - box.bottom);
      if (dy < distance) {
        nearest = { body, box, line, last: boxes.length - 1 };
        distance = dy;
      }
    }
    if (distance === 0) break;
  }
  if (!nearest) return null;
  const { body, box, line, last } = nearest;
  const part = model.lists.parts[Number(body.dataset.listPart)];
  const after = x >= box.right;
  if (!(after && line === last) && !(x <= box.left && line === 0) && box.width > 1) {
    const hit = document.caretRangeFromPoint(Math.max(box.left + .5, Math.min(x, box.right - .5)), (box.top + box.bottom) / 2);
    if (body.contains(hit?.startContainer ?? null)) {
      const point = readPosition(hit.startContainer, hit.startOffset);
      if (point !== null) return point;
    }
  }
  const pos = after ? part.end : part.start;
  return pos + (active && pos >= active.originalEnd && (after || active.listPart !== part)
    ? active.end - active.originalEnd : 0);
}

// A thematic break has no editable glyph. At a document edge, show an empty
// paragraph and defer its separating newlines until the first actual edit.
function focusBesideRule(index, direction) {
  const forward = direction > 0;
  if (active || model.text !== doc.text) {
    const section = paper.querySelector('.rule-block[data-index="' + index + '"]');
    const start = section && logicalBlock(section)?.start;
    redraw();
    index = model.blocks.findIndex(block => block.type === 'hr' && block.start === start);
  }
  if (model.blocks[index]?.type !== 'hr') return false;
  while (model.blocks[index + direction]?.type === 'hr') index += direction;
  const rule = model.blocks[index], neighbor = paper.children[index + direction];
  if (neighbor) {
    const walker = hostWalker(neighbor);
    const host = (forward ? walker.firstChild() : walker.lastChild()) || neighbor;
    return enterCaretHost(host, forward, false);
  }
  return openRuleEdge(index, direction, rule);
}

function openRuleEdge(index, direction, rule) {
  const forward = direction > 0;
  let pos = forward ? rule.end : rule.start;
  const eol = doc.text.slice(rule.end, rule.end + 2).match(/^(?:\r\n|\r|\n)/)?.[0]
    || doc.text.slice(Math.max(0, rule.start - 2), rule.start).match(/(?:\r\n|\r|\n)$/)?.[0] || doc.eol;
  const row = document.createElement('section');
  row.className = 'block';
  paper.children[index].insertAdjacentElement(forward ? 'afterend' : 'beforebegin', row);
  // Reuse the separator before a rule when no editable row is visible.
  let suffix = forward ? '' : eol + eol;
  if (!forward && rule.line > 0) {
    const prior = doc.text.slice(model.offsets[rule.line - 1], rule.start);
    const blank = /^([ \t]*)(\r\n|\r|\n)$/.exec(prior);
    if (blank) { pos -= blank[2].length; suffix = blank[2]; }
  }
  if (forward && model.offsets[rule.last] === doc.text.length) pos = doc.text.length;
  activateRendered(pos, pos, row, pos, pos, -1);
  active.ruleEdge = { side: direction, ruleEnd: rule.end, suffix };
  if (forward && pos === rule.end) active.pendingGap = eol;
  return true;
}

function editAt(position, selectionEnd = position, typing = false, paddedColumn) {
  let pos = Math.max(0, Math.min(position, doc.text.length));
  const priorCell = active?.region?.cell ?? active?.markCell;
  // A click in a freshly rendered document only needs to attach an editing host.
  if (sourceMode || active || model.text !== doc.text || editorOptions.revealMarkupOnFocus)
    redraw(typing ? pos : undefined, model.text !== doc.text);
  if (sourceMode) {
    setCaret(source, doc.text, pos, selectionEnd);
    return;
  }
  const cell = tableCellAt(model, paper, pos, priorCell, paddedColumn);
  if (cell && (pos === selectionEnd || tableCellAt(model, paper, selectionEnd - 1) === cell)) {
    activateCell(cell, pos, selectionEnd);
    return;
  }
  const token = fencedRegion(pos);
  if (token && (selectionEnd === pos || fencedRegion(selectionEnd - 1) === token)) {
    const fence = new CodeFence(doc.text, model.offsets, token);
    const el = paper.querySelector('pre[data-fence="' + token.map[0] + '"]');
    activate(fence.start, fence.end, el, pos, selectionEnd, Number(el.closest('.block').dataset.index), fence);
    return;
  }
  const part = listRowAt(model, pos);
  if (part && selectionEnd <= part.end && activateListPart(part, pos, selectionEnd)) return;
  let index = model.blocks.findIndex(b => b.start <= pos && pos <= b.end);
  if (index >= 0 && selectionEnd <= model.blocks[index].end) {
    const b = model.blocks[index];
    if (b.type === 'hr' && pos === selectionEnd) {
      focusBesideRule(index, pos === b.start ? -1 : 1);
      return;
    }
    let el = paper.children[index];
    let start = b.start;
    let end = b.end;
    // A heading or quotation without a text node has one visible caret
    // position, after the Markdown prefix and before any trailing newline.
    const emptyPrefix = pos === selectionEnd && !typing && (b.type === 'heading_open' || b.type === 'blockquote_open')
      ? /^( {0,3}(?:#{1,6}[ \t]*|(?:>[ \t]*)+))(?:\r\n?|\n)?$/.exec(doc.text.slice(start, end))?.[1] : null;
    if (emptyPrefix) pos = selectionEnd = start + emptyPrefix.length;
    if (b.blank || !editorOptions.revealMarkupOnFocus) {
      // Before typing, Markdown still sees one list around an empty paragraph.
      if (pos === selectionEnd && ['ordered_list_open','bullet_list_open'].includes(b.type)
          && (pos === 0 || /[\r\n]/.test(doc.text[pos - 1])) && /[\r\n]/.test(doc.text[pos] ?? '')) {
        const following = model.lists.items.find(item => !item.parent && model.offsets[item.line] > pos);
        const row = following && el.querySelector('li[data-list-item="' + following.id + '"]');
        if (row) {
          const blank = document.createElement('div');
          blank.className = 'block list-gap';
          row.before(blank);
          activateRendered(pos, pos, blank, pos, pos, index);
          return;
        }
      }
      const formula = el.querySelector(':scope > eqn[data-tex]');
      const body = formula && displayMathBody(doc.text.slice(start, end));
      if (body && (pos === selectionEnd || (pos >= start + body.first && selectionEnd <= start + body.last))) {
        activateFormula(formula, start + body.first, start + body.last, index,
          Math.min(pos, start + body.last), Math.min(selectionEnd, start + body.last));
        return;
      }
      activateRendered(start, end, el, pos, selectionEnd, index);
      if (emptyPrefix?.endsWith('#')) active.pendingGap = ' ';
      return;
    }
    for (const paragraph of el.querySelectorAll('[data-edit-lines]')) {
      const [line, last] = paragraph.dataset.editLines.split(':').map(Number);
      const from = model.offsets[line];
      const to = contentEnd(doc.text, from, model.offsets[last]);
      if (from <= pos && selectionEnd <= to) {
        activate(from, to, paragraph, pos, selectionEnd, index);
        return;
      }
    }
    // Nested lists/quotes can share a top-level block with a fenced code editor.
    // Only expose the contiguous text on this side of the fence.
    const embedded = [...el.querySelectorAll('pre[data-fence]')];
    if (embedded.length) {
      const range = document.createRange();
      range.selectNodeContents(el);
      for (const pre of embedded) {
        const t = model.fences.find(f => f.map[0] === Number(pre.dataset.fence));
        const a = model.offsets[t.map[0]];
        const z = model.offsets[t.map[1]] ?? doc.text.length;
        if (z <= pos) { start = z; range.setStartAfter(pre.closest('.code-frame')); }
        else if (a >= pos) {
          end = a - (doc.text.slice(start, a).match(/(?:\r\n|\r|\n)$/)?.[0].length || 0);
          range.setEndBefore(pre.closest('.code-frame'));
          break;
        }
      }
      if (selectionEnd > end || token) {
        switchSource(true);
        setCaret(source, doc.text, pos, selectionEnd);
        return;
      }
      range.deleteContents();
      el = document.createElement('div');
      range.insertNode(el);
    }
    activate(start, end, el, pos, selectionEnd, index);
  } else if (selectionEnd === pos) {
    // Paragraph separators and reference definitions have no editing host.
    index = model.blocks.findIndex(b => b.start > pos);
    const prev = index < 0 ? model.blocks.at(-1) : model.blocks[index - 1];
    const next = model.blocks[index];
    const el = document.createElement('section');
    el.className = 'block';
    paper.insertBefore(el, index < 0 ? null : paper.children[index]);
    activate(prev?.end ?? 0, next?.start ?? doc.text.length, el, pos);
  } else {
    if (!editorOptions.revealMarkupOnFocus) {
      activateRendered(0, doc.text.length, paper, pos, selectionEnd, -1);
      return;
    }
    switchSource(true);
    setCaret(source, doc.text, pos, selectionEnd);
  }
}

function documentPositions() {
  let pos = selectedPosition(), end = selectedPosition(true);
  const selection = getSelection();
  if (!sourceMode && !selection.isCollapsed && selection.rangeCount && active?.rich?.root !== paper) {
    const range = selection.getRangeAt(0);
    if (paper.contains(range.commonAncestorContainer) && document.activeElement !== area()) {
      pos = documentSelectionEdge(range.startContainer, range.startOffset, false)?.position ?? pos;
      end = documentSelectionEdge(range.endContainer, range.endOffset, true)?.position ?? end;
    }
  }
  return [pos, end];
}

function relocateDocument(snapshot, changes, history = []) {
  // Saving to a new directory is still the same document. Keep the editor,
  // scroll position and undo history when local image URLs are adjusted.
  const refresh = changes.length || paper.querySelector('img');
  if (!refresh && !history.length) return;
  finishComposition();
  const editing = !!area();
  const { saved, positions: [start, end] } = doc.relocateSaved(snapshot, changes, documentPositions(), history);
  savedText = saved;
  if (!refresh) return;
  const top = sourceMode ? source.scrollTop : scrollY;
  redraw();
  lastPosition = start;
  if (editing) editAt(start, end);
  if (sourceMode) source.scrollTop = top;
  else scrollTo(0, top);
}

function switchSource(force) {
  exitedEmphasis = null;
  cancelEmptyPair('mode');
  const [pos, end] = documentPositions();
  sourceMode = force ?? !sourceMode;
  redraw();
  send('mode', { source: sourceMode });
  if (sourceMode) {
    gotoSourcePosition(pos, end);
  } else {
    const blank = pos === end && model.blocks.some(b => b.blank && b.start <= pos && pos <= b.end);
    if (readOnly || (editorOptions.revealMarkupOnFocus && !blank)) paper.focus({ preventScroll: true });
    else if (!pos && end && end === doc.text.length) command('selectAll');
    else editAt(pos, end);
    scrollBlock(pos);
  }
  lastPosition = pos;
}

function scrollBlock(pos) {
  const i = model.blocks.findIndex(b => b.end >= pos);
  if (i >= 0) paper.children[i].scrollIntoView({ block: 'center' });
}

function gotoSourcePosition(pos, end = pos) {
  const caret = normalize(doc.text.slice(0, pos)).length;
  source.setSelectionRange(caret, end === pos ? caret : normalize(doc.text.slice(0, end)).length);
  source.focus({ preventScroll: true });
  if (source.scrollHeight <= source.clientHeight) return;
  // Textareas expose a character selection but no caret geometry. A width-
  // matched mirror accounts for wrapped lines, CJK text and proportional glyphs.
  const mirror = document.createElement('div');
  const style = getComputedStyle(source);
  Object.assign(mirror.style, { position: 'fixed', visibility: 'hidden', left: '-16000px', top: '0',
    width: source.clientWidth + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word',
    font: style.font, tabSize: style.tabSize, padding: style.padding });
  const marker = document.createElement('span');
  marker.textContent = '\u200b';
  mirror.append(source.value.slice(0, caret), marker);
  document.body.append(mirror);
  const y = marker.offsetTop;
  mirror.remove();
  source.scrollTop = Math.max(0, y - source.clientHeight / 2);
}

function navigateLine(line) {
  redraw();
  const pos = model.offsets[line];
  if (pos == null) return;
  lastPosition = pos;
  if (sourceMode) gotoSourcePosition(pos);
  else scrollBlock(pos);
}

function logicalBlock(el) {
  if (active?.rich?.root === el) return { start: active.start, end: active.end };
  const index = Number(el.dataset.index);
  const b = model.blocks[index];
  if (!b) return null;
  if (active?.index === index) return { start: b.start, end: b.end + active.end - active.originalEnd };
  const shift = active && b.start >= active.originalEnd && index !== active.index ? active.end - active.originalEnd : 0;
  return { start: b.start + shift, end: b.end + shift };
}

function codeSelectionEdge(pre, node, offset) {
  const token = model.fences.find(t => t.map[0] === Number(pre.dataset.fence));
  const { text, offsets } = model;
  const makeFence = () => new CodeFence(text, offsets, token);
  const region = makeFence();
  const range = document.createRange();
  range.selectNodeContents(pre);
  range.setEnd(node, offset);
  const index = Math.min(range.toString().length, region.value.length);
  const shift = active && region.start >= active.originalEnd ? active.end - active.originalEnd : 0;
  return { position: region.sourcePosition(index) + shift, base: region.start + shift,
    root: pre, node: null, code: { index, makeFence } };
}

function readPosition(node, offset) {
  if (!node) return null;
  if (active?.rich?.root !== paper && active?.rich?.root.contains(node)) {
    const point = active.rich.offset(node, offset);
    if (point != null) return active.start + point;
  }
  const el = (node.nodeType === 1 ? node : node.parentElement)?.closest('section.block');
  if (!el || !paper.contains(el)) return null;
  const block = logicalBlock(el);
  if (!block) return null;
  if (el.classList.contains('blank-lines'))
    return node.nodeType === Node.TEXT_NODE ? block.start + rawIndex(doc.text.slice(block.start, block.end), offset)
                                           : offset ? block.end : block.start;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const body = element.closest('[data-list-part]');
  if (body) {
    const part = model.lists.parts[Number(body.dataset.listPart)];
    const hit = inlineHit(body, model.text.slice(part.start, part.end), node, offset);
    const point = part.start + (hit?.position || 0);
    return point + (active && point >= active.originalEnd ? active.end - active.originalEnd : 0);
  }
  const cell = (node.nodeType === 1 ? node : node.parentElement)?.closest('tr[data-table-line] > :is(th,td)');
  if (cell) {
    const pos = hitTable(model, cell, node, offset);
    if (pos != null) return pos + (active && pos >= active.originalEnd ? active.end - active.originalEnd : 0);
  }
  const pre = (node.nodeType === 1 ? node : node.parentElement)?.closest('pre[data-fence]');
  if (pre && !pre.contains(active?.input ?? null)) {
    return codeSelectionEdge(pre, node, offset).position;
  }
  const raw = doc.text.slice(block.start, block.end);
  const matched = inlineHit(el, raw, node, offset);
  if (matched) return block.start + matched.position;
  if (node.nodeType === Node.ELEMENT_NODE) {
    const after = !node.childNodes[offset];
    const child = node.childNodes[after ? offset - 1 : offset];
    if (child) {
      const hit = inlineHit(el, raw, child, after ? child.length : 0);
      if (hit) return block.start + hit.position;
      const span = inlineSpan(el, raw, child);
      if (span) return block.start + (after ? span.last : span.first);
    }
  }
  const part = node.textContent || '';
  const found = raw.indexOf(part);
  if (node.nodeType === Node.TEXT_NODE && found >= 0) return block.start + found + offset;
  return block.start;
}

function documentSelectionEdge(node, offset, last) {
  if (node === paper) {
    const block = paper.childNodes[offset - Number(last)];
    const position = block && logicalBlock(block)?.[last ? 'end' : 'start'];
    return { position: position ?? (offset ? doc.text.length : 0), root: paper, node: null };
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    let child = node.childNodes[last ? offset - 1 : offset];
    while (child?.nodeType === Node.ELEMENT_NODE && child.childNodes.length) {
      child = last ? child.lastChild : child.firstChild;
    }
    if (child?.nodeType === Node.TEXT_NODE) { node = child; offset = last ? child.length : 0; }
  }
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const block = element.closest('section.block');
  if (!block || element.closest('input,textarea,.table-tools,.table-actions')) return null;
  const pre = element.closest('pre[data-fence]');
  if (pre && !pre.contains(active?.input ?? null)) return codeSelectionEdge(pre, node, offset);
  const position = readPosition(node, offset);
  if (position == null) return null;
  const list = element.closest('[data-list-part]');
  const cell = element.closest('tr[data-table-line] > :is(th,td)');
  const root = list || cell || block;
  let raw;
  if (root === active?.rich?.root) raw = active.rich.raw;
  else if (list) {
    const part = model.lists.parts[Number(list.dataset.listPart)];
    raw = model.text.slice(part.start, part.end);
  } else if (cell) raw = cellSource(model, cell).raw;
  else {
    const bounds = logicalBlock(block);
    raw = doc.text.slice(bounds.start, bounds.end);
  }
  const hit = inlineHit(root, raw, node, offset);
  return { position, node: hit ? node : null, root, raw, base: position - (hit?.position ?? 0) };
}

function tableSelectionPlan() {
  const selection = window.getSelection();
  if (sourceMode || readOnly || selection.isCollapsed || !selection.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!paper.contains(range.commonAncestorContainer)) return null;
  if (active?.rich?.root === paper && range.startContainer === paper && range.startOffset === 0 &&
      range.endContainer === paper && range.endOffset === paper.childNodes.length) return null;
  const edges = tableSelection(range);
  if (!edges || edges.blocked) return edges;
  const edge = (table, last) => {
    if (!table) return last ? documentSelectionEdge(range.endContainer, range.endOffset, true)
                            : documentSelectionEdge(range.startContainer, range.startOffset, false);
    const bounds = tableBounds(table);
    return bounds && { position: last ? bounds.end : bounds.start, node: null };
  };
  const left = edge(edges.start, false), right = edge(edges.end, true);
  return !left || !right || left.position >= right.position ? { blocked: true } : { left, right };
}

// Block and formatting commands also bypass beforeinput. Never wrap the
// grid separators or alignment row inside paired delimiters.
function selectionSpansTable() {
  const selection = getSelection();
  if (sourceMode || !selection.rangeCount || selection.isCollapsed) return false;
  const range = selection.getRangeAt(0);
  const root = range.commonAncestorContainer;
  if (!paper.contains(root)) return false;
  const el = root.nodeType === Node.ELEMENT_NODE ? root : root.parentElement;
  if (el.closest('td,th')) return false;
  return !!el.closest('table') || [...el.querySelectorAll('table')].some(table => range.intersectsNode(table));
}

function replaceTableSelection(plan, text) {
  if (plan.blocked) return;
  const { left, right } = plan;
  if (/[\r\n]/.test(text)) {
    const eol = doc.text.slice(left.position, right.position).match(/\r\n|\r|\n/)?.[0] || doc.eol;
    text = normalize(text).replace(/\n/g, eol);
  }
  const edit = joinedSelection(left, right, text, doc.text);
  if (doc.replace(edit.first, edit.last, edit.insert)) {
    editAt(edit.caret);
    changed();
  }
}

function eraseDocumentSelection() {
  const selection = window.getSelection();
  if (sourceMode || readOnly || !selection.rangeCount) return false;
  const range = selection.getRangeAt(0);
  if (range.collapsed || !paper.contains(range.commonAncestorContainer)) return false;
  const plan = tableSelectionPlan();
  if (plan) {
    replaceTableSelection(plan, '');
    return true;
  }
  // A browser selection can span several hosts while focus remains in an
  // unrelated list item. Read both ends before changing focus or redrawing.
  if (active?.rich?.root.contains(range.commonAncestorContainer)) {
    active.rich.capture();
    const field = active.input;
    if (field.selectionStart < field.selectionEnd) {
      active.rich.onEdit(field.selectionStart, field.selectionEnd, '', false);
      return true;
    }
  }
  const left = documentSelectionEdge(range.startContainer, range.startOffset, false);
  const right = documentSelectionEdge(range.endContainer, range.endOffset, true);
  if (!left || !right || left.position >= right.position) return false;
  const edit = joinedSelection(left, right, '', doc.text);
  if (doc.replace(edit.first, edit.last, edit.insert)) {
    editAt(edit.caret);
    changed();
  }
  return true;
}

function openLink(url) {
  if (url.startsWith('#')) {
    let id = url.slice(1);
    try { id = decodeURIComponent(id); } catch { /* Keep literal anchor. */ }
    const heading = model.outline.find(h => h.id === id || h.title === id);
    if (heading) navigateLine(heading.line);
    return;
  }
  send('link', { url });
}

function syncLinkCursor(event) {
  paper.classList.toggle('ctrl-links', event.ctrlKey);
}
window.addEventListener('keydown', syncLinkCursor, true);
window.addEventListener('keyup', syncLinkCursor, true);
paper.addEventListener('pointerover', syncLinkCursor);
window.addEventListener('blur', () => paper.classList.remove('ctrl-links'));

let linkPress, handedOffSelection, localDrag, compositionPress;
paper.addEventListener('mousedown', e => {
  handedOffSelection = false;
  compositionPress = e.button === 0 && active?.rich?.composition && !e.ctrlKey && !e.shiftKey
    ? { target: e.target, x: e.clientX, y: e.clientY } : null;
  const link = e.button === 0 && e.target.closest('a[href]');
  linkPress = link ? { x: e.clientX, y: e.clientY } : null;
  if (linkPress && e.ctrlKey) e.preventDefault(); // Preserve the selection when following a link.
  if (link && !e.ctrlKey && !e.shiftKey && e.detail === 1) {
    const point = document.caretRangeFromPoint(e.clientX, e.clientY);
    if (point?.startOffset === 0 && link.contains(point.startContainer))
      linkPress.anchor = [point.startContainer, 0];
  }
  const host = active?.rich?.root ?? active?.input;
  localDrag = e.button === 0 && !e.ctrlKey && !e.shiftKey && !e.defaultPrevented &&
    !editorOptions.revealMarkupOnFocus && !active?.rich?.composition && !composingField &&
    host && host !== paper && host.contains(e.target)
    ? { host, x: e.pageX, y: e.pageY } : null;
});
paper.addEventListener('dragstart', event => {
  if (linkPress?.anchor) event.preventDefault();
});

// Chromium confines a drag to the focused textarea/contenteditable. Once
// the pointer crosses into a different run, restore the rendered text and
// continue the same gesture as a document range (including reverse drags).
function restoredTextPoint(position) {
  const block = model.blocks.findIndex(b => b.start <= position && position <= b.end);
  if (block < 0) return null;
  const cell = tableCellAt(model, paper, position);
  const field = cell && cellSource(model, cell);
  const part = !cell && listRowAt(model, position);
  const body = part && paper.children[block].querySelector('[data-list-part="' + part.id + '"]');
  const root = cell || body || paper.children[block];
  const start = field?.start ?? part?.start ?? model.blocks[block].start;
  const raw = field?.raw ?? model.text.slice(start, part?.end ?? model.blocks[block].end);
  const hit = inlineAt(root, raw, position - start);
  if (!hit) return null;
  const index = hit.boundaries.findIndex(value => value >= position - start);
  return [hit.node, index < 0 ? hit.node.length : index];
}

function extendLocalDrag(event) {
  // At the leading edge of an anchor Chromium can pin the selection to the
  // preceding text node. Resume from the actual hit once a drag is evident.
  if (linkPress?.anchor && !localDrag?.anchor && getSelection().isCollapsed &&
      Math.hypot(event.clientX - linkPress.x, event.clientY - linkPress.y) > 4)
    localDrag = { anchor: linkPress.anchor };
  if (!localDrag) return;
  const selection = getSelection();
  if (!localDrag.anchor) {
    if (!localDrag.host.isConnected || localDrag.host.contains(event.target) ||
        !paper.contains(event.target) || event.target === paper) return;
    const { anchorNode, anchorOffset } = selection;
    const useAnchor = active?.rich && localDrag.host.contains(anchorNode);
    const origin = useAnchor ? readPosition(anchorNode, anchorOffset)
      : active?.region ? selectedPosition(active.input.selectionDirection === 'backward') : null;
    restoreForClick();
    if (useAnchor && anchorNode.isConnected) localDrag.anchor = [anchorNode, anchorOffset];
    else if (origin != null) localDrag.anchor = restoredTextPoint(origin);
    if (!localDrag.anchor) {
      const start = document.caretRangeFromPoint(localDrag.x - scrollX, localDrag.y - scrollY);
      if (!start || !paper.contains(start.startContainer)) { localDrag = null; return; }
      localDrag.anchor = [start.startContainer, start.startOffset];
    }
    paper.focus({ preventScroll: true });
  }
  const end = document.caretRangeFromPoint(event.clientX, event.clientY);
  if (!end || !paper.contains(end.startContainer) || !paper.contains(localDrag.anchor[0])) return;
  event.preventDefault();
  selection.setBaseAndExtent(...localDrag.anchor, end.startContainer, end.startOffset);
}
document.addEventListener('mousemove', e => {
  if (e.buttons & 1) extendLocalDrag(e);
  else localDrag = null;
});
window.addEventListener('blur', () => { localDrag = linkPress = null; });
// A drag can start in a rendered paragraph while an unrelated textarea or
// paragraph is still the editing host. Give the new selection an input target
// before Chromium dispatches typing, paste or the first IME composition.
document.addEventListener('mouseup', e => {
  if (e.button === 0) {
    if (localDrag?.anchor) extendLocalDrag(e);
    localDrag = null;
    if (linkPress) linkPress.anchor = null;
  }
  if (e.button !== 0 || sourceMode || readOnly || editorOptions.revealMarkupOnFocus ||
      composingField || active?.rich?.composition || document.activeElement === area()) return;
  const selection = getSelection();
  if (selection.isCollapsed || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const mark = active?.rich?.mark;
  const leavingMark = mark && mark.contains(range.startContainer) !== mark.contains(range.endContainer);
  if (!paper.contains(range.commonAncestorContainer) || (!leavingMark && active?.rich?.root.contains(range.commonAncestorContainer)) ||
      tableSelectionPlan()) return;
  const left = documentSelectionEdge(range.startContainer, range.startOffset, false);
  const right = documentSelectionEdge(range.endContainer, range.endOffset, true);
  if (!left || !right || right.position <= left.position) return;
  const backwards = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  editAt(left.position, right.position);
  // In Chromium, selecting inside a new textarea collapses the document
  // range. The click following this mouseup must not place a second caret.
  handedOffSelection = true;
  if (backwards && active && !active.rich) active.input.selectionDirection = 'backward';
  if (active?.rich && left.root !== right.root) {
    // A list prefix belongs to its item, not to the first inline mark.
    // Keep the original per-item maps for both ends, even for IME commits.
    const relative = (edge, last) => {
      if (mark && mark.contains(edge.node)) {
        const point = restoredTextPoint(edge.position);
        if (point) edge = documentSelectionEdge(...point, last) ?? edge;
      }
      return { ...edge, position: edge.position - active.start, base: edge.base - active.start };
    };
    active.rich.drag = { left: relative(left, false), right: relative(right, true) };
  }
  if (backwards && active?.rich && !selection.isCollapsed) {
    const next = selection.getRangeAt(0);
    selection.setBaseAndExtent(next.endContainer, next.endOffset, next.startContainer, next.startOffset);
  }
});
paper.addEventListener('auxclick', e => {
  if (e.button === 1 && e.target.closest('a[href]')) e.preventDefault();
});

function toggleTask(check) {
  if (readOnly && taskPage === null) return;
  const item = model.lists.items[Number(check.closest('li').dataset.listItem)];
  if (!item || item.task === null) return;
  const mark = item.afterMarker + 1;
  const pos = mark + (active && mark >= active.originalEnd ? active.end - active.originalEnd : 0);
  const expected = doc.text[pos];
  if (!/^[ xX]$/.test(expected)) return;
  if (!doc.replace(pos, pos + 1, expected === ' ' ? 'x' : ' ')) return;
  lastPosition = pos;
  redraw();
  paper.querySelector('li[data-list-item="' + item.id + '"] .check')?.focus({ preventScroll: true });
  if (readOnly) send('togglePageTask', { taskPage, offset: pos, expected });
  else changed();
}

// Keep the containing heading, quote, list or cell rendered while exposing
// only the author's original delimiters at the point they clicked.
function revealInlineMark(target, point) {
  let mark = target.closest(editableMarks);
  if (!mark || editorOptions.revealMarkupOnFocus || mark.closest('pre,.toc,.metadata,.graphic-preview,eq,eqn')) return false;
  let block = mark.closest('section.block');
  if (!block) return false;
  let cell = mark.closest('tr[data-table-line] > :is(td,th)');
  let item = mark.closest('[data-list-part]');
  let part = item && model.lists.parts[Number(item.dataset.listPart)];
  const text = mark.contains(point?.startContainer) && point.startContainer.nodeType === Node.TEXT_NODE
    ? point.startContainer : document.createTreeWalker(mark, NodeFilter.SHOW_TEXT).nextNode();
  const position = text && readPosition(text, text === point?.startContainer ? point.startOffset : 0);
  if (position == null) return false;
  const refresh = !!active;
  if (refresh) {
    // Revealing a mark replaces its rendered element. After restoring that
    // element, only the source offset still identifies the clicked glyph.
    restoreForClick();
    const index = model.blocks.findIndex(b => b.start <= position && position <= b.end);
    block = paper.children[index];
    if (!block) { editAt(position); return true; }
    if (cell) cell = tableCellAt(model, paper, position);
    if (item) {
      part = listRowAt(model, position);
      item = part && block.querySelector('[data-list-part="' + part.id + '"]');
    }
  }
  const index = Number(block.dataset.index);
  const field = cell && cellSource(model, cell);
  const root = cell || item || block;
  const start = field?.start ?? part?.start ?? model.blocks[index].start;
  const end = field ? start + field.raw.length : part?.end ?? model.blocks[index].end;
  const raw = doc.text.slice(start, end);
  if (refresh) {
    mark = inlineAt(root, raw, position - start)?.node.parentElement.closest(editableMarks);
  }
  while (mark?.parentElement.matches(editableMarks)) mark = mark.parentElement;
  const span = mark && root.contains(mark) && inlineSpan(root, raw, mark);
  if (!span || span.last <= span.first || span.first === span.inner) {
    editAt(position);
    return true;
  }
  const source = document.createElement('span');
  source.className = 'inline-mark-source';
  source.dataset.sourceStart = span.first;
  source.textContent = normalize(raw.slice(span.first, span.last));
  mark.replaceWith(source);
  resetInlineMap(root);
  const pos = Math.max(start + span.first, Math.min(position, start + span.last));
  activateRendered(start, end, root, pos, pos, index, source);
  active.listPart = part;
  active.markCell = cell;
  return true;
}

// Exclude delimiter lines from the editable body. An empty block still has a
// real, zero-length insertion range between its opening and closing lines.
function displayMathBody(raw) {
  const open = /^[ \t]*(\$\$|\\\[)/.exec(raw);
  if (!open) return null;
  const closer = open[1] === '$$' ? '$$' : '\\]';
  const close = raw.lastIndexOf(closer);
  if (close < open[0].length) return null;
  const inside = raw.slice(open[0].length, close);
  const first = open[0].length + (/^(?:\r\n|\r|\n)/.exec(inside)?.[0].length || 0);
  const last = close - (/(?:\r\n|\r|\n)$/.exec(inside)?.[0].length || 0);
  return { first, last: Math.max(first, last) };
}

function activateFormula(formula, start, end, index, caret = end, selected = caret) {
  const input = document.createElement('textarea');
  input.className = 'formula-input';
  input.setAttribute('aria-label', '编辑公式');
  const raw = doc.text.slice(start, end);
  input.value = normalize(raw);
  input.spellcheck = false;
  formula.after(input);
  active = { start, end, originalEnd: end, index, input, formula };
  input.addEventListener('input', syncInput);
  setCaret(input, raw, Math.max(0, caret - start), Math.max(0, selected - start));
  fitInput();
}

function editInlineObject(object) {
  if (editorOptions.revealMarkupOnFocus || object.closest('.metadata,.code-frame')) return false;
  const image = object.matches('img');
  if (object.closest('li,table') && (!image || !object.closest('[data-list-part],tr[data-table-line]'))) return false;
  if (active?.formula === object) { active.input.focus(); return true; }
  if (image && (active || model.text !== doc.text)) {
    // Restore any live textarea before locating the image in its source.
    const src = object.getAttribute('src');
    const matches = () => [...paper.querySelectorAll('img')].filter(img => img.getAttribute('src') === src);
    const index = matches().indexOf(object);
    restoreForClick();
    object = matches()[index];
    if (!object) return true;
  }
  const el = object.closest('section.block');
  const block = el && logicalBlock(el);
  if (!block) return false;
  const cell = object.closest('tr[data-table-line] > :is(td,th)');
  const body = object.closest('[data-list-part]');
  const part = body && model.lists.parts[Number(body.dataset.listPart)];
  const field = cell && cellSource(model, cell);
  const host = cell || body || el;
  const base = field?.start ?? part?.start ?? block.start;
  const raw = field?.raw ?? doc.text.slice(base, part?.end ?? block.end);
  if (object.tagName === 'EQN' && object.parentElement === el) {
    const body = displayMathBody(raw);
    if (body) {
      const index = Number(el.dataset.index);
      redraw();
      activateFormula(paper.children[index].querySelector('eqn'), block.start + body.first, block.start + body.last, index);
      return true;
    }
  }
  const span = inlineSpan(host, raw, object);
  if (!span?.atom || span.last <= span.first) return false;
  const start = base + span.first, end = base + span.last;
  const index = Number(el.dataset.index);
  if (image) {
    // Even an image-only item needs a real selection. An empty textarea
    // would direct Delete to the next list item or an unrelated text run.
    activateRendered(base, base + raw.length, host, start, end, index);
    active.listPart = part;
    active.markCell = cell;
    if (cell || part) host.setAttribute('aria-label', cell ? '编辑单元格' : '编辑列表项');
    const range = document.createRange();
    range.selectNode(object);
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    active.rich.remember(range);
    return true;
  }
  const ordinal = [...el.querySelectorAll(object.tagName)].indexOf(object);
  const tex = object.dataset.tex;
  const original = doc.text.slice(start, end);
  const offset = tex && normalize(original).indexOf(tex);
  if (typeof offset !== 'number' || offset < 0) return false;
  const first = start + rawIndex(original, offset), last = start + rawIndex(original, offset + tex.length);
  redraw();
  const formula = paper.children[index].querySelectorAll(object.tagName)[ordinal];
  activateFormula(formula, first, last, index);
  return true;
}

function restoreForClick() {
  if (!active?.rich?.composition && !composingField && !active?.ruleEdge &&
      model.blocks[active?.index]?.type !== 'typing_prefix') releaseCaretHost();
  if (active || model.text !== doc.text) redraw(undefined, true);
}

// Both the minimum-height article and the page padding can receive a click
// below the last row. Keep a real caret there, even after leaving a textarea.
function focusDocumentTail(e) {
  if (readOnly || sourceMode || e.shiftKey || !getSelection().isCollapsed) return false;
  const last = paper.lastElementChild;
  const bottom = last ? last.getBoundingClientRect().bottom : paper.getBoundingClientRect().top;
  if (e.clientY < bottom) return false;
  if (active?.pendingGap && active.index < 0 && active.end === doc.text.length) {
    (active.rich?.root ?? active.input).focus({ preventScroll: true });
    return true;
  }
  if (doc.text && !/[\r\n][ \t]*$/.test(doc.text)) return jumpToDocumentEdge(true);
  editAt(doc.text.length);
  revealCaret();
  return true;
}

// Committing a candidate on blur can replace the entire list/table between
// mousedown and mouseup. Chromium then drops click along with the old cell.
// Use the live target under the pointer for this one undelivered click.
paper.addEventListener('mouseup', e => {
  const press = compositionPress;
  compositionPress = null;
  if (press && !press.target.isConnected && e.button === 0 &&
      Math.hypot(press.x - e.clientX, press.y - e.clientY) <= 4) paperClick(e);
});
paper.addEventListener('click', paperClick);
function paperClick(e) {
  if (handedOffSelection && e.detail) {
    e.preventDefault();
    return;
  }
  const target = e.target;
  const nestedRule = target.closest('hr[data-rule-line]');
  if (nestedRule && !readOnly && getSelection().isCollapsed) {
    const rect = nestedRule.getBoundingClientRect();
    const forward = e.clientY >= (rect.top + rect.bottom) / 2;
    enterCaretHost(nestedRule, forward, false);
    return;
  }
  const link = target.closest('a[href]');
  if (link) {
    e.preventDefault();
    const keyboard = e.detail === 0 && document.activeElement === link && !link.isContentEditable;
    if (e.button === 0 && (e.ctrlKey || keyboard || link.closest('nav.toc'))) {
      const dragged = linkPress && Math.hypot(e.clientX - linkPress.x, e.clientY - linkPress.y) > 4;
      if (keyboard || !dragged) openLink(link.getAttribute('href'));
      return;
    }
  }
  if (target === active?.input) return;
  const check = target.closest('.check[role="checkbox"]');
  if (check) { toggleTask(check); return; }
  if (readOnly) return;
  // Chromium can select the image node on mouse-up before click is delivered.
  const object = target.closest('eq[data-tex],eqn[data-tex],img');
  if (object && editInlineObject(object)) return;
  if (target.closest('summary') || !window.getSelection().isCollapsed) return;
  if (target === paper && focusDocumentTail(e)) return;
  const rule = target.closest('.rule-block');
  if (rule) {
    const line = rule.querySelector('hr').getBoundingClientRect();
    focusBesideRule(Number(rule.dataset.index), e.clientY < (line.top + line.bottom) / 2 ? -1 : 1);
    return;
  }
  if (target.closest('.inline-mark-source') && active?.rich?.mark) { active.rich.capture(); return; }
  const hit = document.caretRangeFromPoint(e.clientX, e.clientY);
  if (revealInlineMark(target, hit)) return;
  // A click in the empty right margin may resolve to the last text node
  // inside a mark. A subsequent Enter must not move its closing syntax.
  if (target.matches('section.block > :is(p,h1,h2,h3,h4,h5,h6)') && target.lastChild) {
    const last = document.createRange();
    last.selectNodeContents(target);
    const rects = last.getClientRects();
    const rect = rects[rects.length - 1];
    if (rect && e.clientX > rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom) {
      const block = logicalBlock(target.parentElement);
      if (block) {
        restoreForClick();
        editAt(block.end);
        return;
      }
    }
  }
  // Raw HTML lists do not have Markdown marker positions to edit.
  if (target.closest('li:not([data-list-item])')) return;
  const cell = target.closest('tr[data-table-line] > :is(th,td)');
  if (cell) {
    const point = document.caretRangeFromPoint(e.clientX, e.clientY);
    const pos = hitTable(model, cell, point?.startContainer, point?.startOffset);
    const tableIndex = [...paper.querySelectorAll('table')].indexOf(cell.closest('table'));
    const rowIndex = cell.parentElement.rowIndex, column = cell.cellIndex;
    const shift = active && pos >= active.originalEnd ? active.end - active.originalEnd : 0;
    restoreForClick();
    const next = paper.querySelectorAll('table')[tableIndex]?.rows[rowIndex]?.cells[column];
    if (next) activateCell(next, pos + shift);
    return;
  }
  // HTML-authored tables have no GFM source map. Keep their rendered layout on click.
  if (target.closest('table')) return;
  if (active?.rich?.root !== paper && active?.rich?.root.contains(target) && !target.closest('pre[data-fence],li[data-list-item],.graphic-preview')) {
    if (active.rich.mark) {
      const pos = readPosition(hit?.startContainer, hit?.startOffset) ?? selectedPosition();
      editAt(pos);
      return;
    }
    active.rich.capture();
    return;
  }
  const blockEl = target.closest('section.block');
  const block = blockEl && logicalBlock(blockEl);
  if (block) {
    const graphic = target.closest('.graphic-preview');
    if (graphic) {
      const pre = graphic.parentElement.querySelector('pre[data-fence]');
      const token = model.fences.find(f => f.map[0] === Number(pre.dataset.fence));
      const pos = model.offsets[token.map[0] + 1] ?? block.start;
      editAt(pos + (active && pos >= active.originalEnd ? active.end - active.originalEnd : 0));
      return;
    }
    const caret = document.caretRangeFromPoint(e.clientX, e.clientY);
    const pre = target.closest('pre[data-fence]');
    if (pre) {
      const left = pre.scrollLeft;
      const token = model.fences.find(t => t.map[0] === Number(pre.dataset.fence));
      const from = model.offsets[token.map[0]];
      const shift = active && from >= active.originalEnd ? active.end - active.originalEnd : 0;
      const pos = pre.contains(caret?.startContainer) ? readPosition(caret.startContainer, caret.startOffset) : null;
      editAt(pos ?? from + shift);
      if (active?.fence) active.input.closest('pre').scrollLeft = left;
      return;
    }
    const listItem = target.closest('li[data-list-item]');
    if (listItem && !target.closest('[data-list-part],pre[data-fence]')) {
      const point = listMarginPosition(listItem, e.clientX, e.clientY);
      if (point !== null) editAt(point);
    } else {
      const pos = readPosition(caret?.startContainer, caret?.startOffset) ?? block.start;
      if (!editorOptions.revealMarkupOnFocus) restoreForClick();
      editAt(pos);
    }
  } else if (active) {
    lastPosition = selectedPosition();
    redraw();
  } else editAt(doc.text.length);
}
document.querySelector('#page').addEventListener('click', e => {
  if (e.target.id !== 'page' || focusDocumentTail(e)) return;
  const right = paper.getBoundingClientRect().right;
  if (!readOnly && !sourceMode && e.clientX >= right && window.getSelection().isCollapsed) {
    const edge = document.elementFromPoint(right - 1, e.clientY);
    const item = edge?.closest('li[data-list-item]');
    if (item && !edge.closest('table,pre')) {
      const point = listMarginPosition(item, e.clientX, e.clientY);
      if (point !== null) { editAt(point); return; }
    }
  }
  if (active) {
    lastPosition = selectedPosition();
    redraw();
  }
});

document.addEventListener('keyup', event => {
  const rich = active?.rich;
  if (!rich?.mark || event.isComposing || !['Home','End','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key)) return;
  const selection = window.getSelection();
  if (selection.isCollapsed && rich.root.contains(selection.anchorNode) && !rich.mark.contains(selection.anchorNode))
    editAt(selectedPosition());
});

function ensureInput() {
  if (active?.rich) {
    const selection = window.getSelection();
    if (selection.isCollapsed || active.rich.root.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      active.rich.capture();
      return active.input;
    }
  }
  if (area() === document.activeElement) return area();
  const selection = window.getSelection();
  if (!sourceMode && !selection.isCollapsed && selection.rangeCount) {
    const range = selection.getRangeAt(0);
    const start = readPosition(range.startContainer, range.startOffset);
    const end = readPosition(range.endContainer, range.endOffset);
    if (start != null && end != null) editAt(start, end);
  }
  if (!area()) editAt(lastPosition);
  (active?.rich?.root ?? area()).focus({ preventScroll: true });
  return area();
}

function insertText(value, selectFrom, selectTo) {
  if (readOnly) return;
  const input = ensureInput();
  const start = input.selectionStart;
  const text = normalize(value);
  input.setRangeText(text, start, input.selectionEnd, 'end');
  if (selectFrom != null) input.setSelectionRange(start + selectFrom, start + (selectTo ?? selectFrom));
  syncInput();
  revealPastedCode(text);
}

function typeSelection(text) {
  const plan = tableSelectionPlan();
  if (plan) { replaceTableSelection(plan, text); return; }
  const field = ensureInput();
  if (active?.rich) active.rich.onEdit(field.selectionStart, field.selectionEnd, text, false);
  else insertText(text);
}

let nextContextSession = 0, contextSession = 0;
function dismissDocumentMenu() {
  if (contextSession) {
    send('dismissContext', { session: contextSession });
    contextSession = 0;
  }
}
window.addEventListener('pointerdown', dismissDocumentMenu, true);
window.addEventListener('wheel', dismissDocumentMenu, { capture: true, passive: true });
document.addEventListener('contextmenu', event => {
  if (!event.target.closest('#page') || event.target.closest('.table-tools,.table-actions')) return;
  event.preventDefault();
  const input = event.target.closest('textarea,input');
  const selection = window.getSelection();
  const keyboard = !event.button && !event.clientX && !event.clientY;
  let x = event.clientX, y = event.clientY;
  if (keyboard) {
    const rect = selection.rangeCount && !input ? selection.getRangeAt(0).getBoundingClientRect()
      : event.target.getBoundingClientRect();
    x = rect.left + 4;
    y = rect.bottom;
  }
  if (!keyboard && !input && !readOnly) {
    const insideSelection = selection.rangeCount && !selection.isCollapsed &&
      [...selection.getRangeAt(0).getClientRects()].some(r => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
    if (!insideSelection) {
      const caret = document.caretRangeFromPoint(x, y);
      const position = caret && readPosition(caret.startContainer, caret.startOffset);
      if (position != null) editAt(position);
    }
  }
  const field = input || area();
  const selected = !window.getSelection().isCollapsed || !!(field && field.selectionEnd > field.selectionStart);
  contextSession = ++nextContextSession;
  send('contextMenu', { x, y, selection: selected, session: contextSession });
});

function revealPastedCode(text) {
  if (!sourceMode && !active?.fence && !active?.region?.cell && text.includes('\n') && /(?:^|\n)[^\n]*?(?:\x60{3,}|~{3,})/.test(text))
    editAt(selectedPosition(), selectedPosition(true));
}

function enterTypedFence() {
  const input = active?.input;
  if (!input || active.fence || active.formula || active.markCell || active.region?.cell) return false;
  const pos = selectedPosition();
  if (input.selectionStart !== input.selectionEnd) return false;
  if (pos !== doc.text.length && !/[\r\n]/.test(doc.text[pos])) return false;
  const line = input.value.slice(0, input.selectionStart).split('\n').at(-1);
  if (/^ {0,3}\$\$$/.test(line) && !active.listPart) {
    const eol = doc.text.slice(pos, pos + 2).match(/^(?:\r\n|\r|\n)/)?.[0] || doc.eol;
    doc.replace(pos, pos, eol + eol + '$$');
    editAt(pos + eol.length);
    changed();
    return true;
  }
  if (!/(?:\x60{3,}|~{3,})/.test(line)) return false;
  const parsed = layout(doc.text, context);
  const token = parsed.fences.find(t => t.type === 'fence' && parsed.offsets[t.map[0]] <= pos &&
    pos < (parsed.offsets[t.map[0] + 1] ?? doc.text.length + 1));
  if (!token) return false;
  const fence = new CodeFence(doc.text, parsed.offsets, token);
  const eol = fence.header.eol || doc.eol;
  const firstLine = (token.info.trim() ? '' : fenceLanguage('typed')) + eol + fence.continuation;
  const close = fence.footer && (!active.rich || !fence.rows.length) ? '' : eol + fence.continuation + token.markup;
  doc.replace(pos, pos, firstLine + close);
  editAt(pos + firstLine.length);
  changed();
  return true;
}

function applyIndent(input, outdent, wholeLines = false, width) {
  const edit = codeTab(input, outdent, wholeLines, width);
  input.setRangeText(edit.text, edit.start, edit.end);
  input.setSelectionRange(edit.caret, edit.selection);
  syncInput(undefined, true);
}

function sourceCodeKey(e, wholeLines = false) {
  if (!sourceMode || e.ctrlKey || e.altKey || e.metaKey ||
      (e.key !== 'Tab' && e.key !== 'Enter') || (e.shiftKey && (e.key !== 'Tab' || (!wholeLines && !markdownOptions.codeOutdent)))) return false;
  const language = fenceLanguage('typed');
  const start = selectedPosition(), end = selectedPosition(true);
  if (e.key === 'Enter' && (!language || start !== end || !/(?:\x60{3,}|~{3,})[ \t]*$/.test(source.value.slice(
    source.value.lastIndexOf('\n', Math.max(0, source.selectionStart - 1)) + 1, source.selectionStart)))) return false;
  const parsed = layout(doc.text, context);
  const token = parsed.fences.find(t => start >= parsed.offsets[t.map[0]] && end <= (parsed.offsets[t.map[1]] ?? doc.text.length));
  if (!token) return false;
  const fence = new CodeFence(doc.text, parsed.offsets, token);
  if (e.key === 'Enter') {
    if (fence.indented || token.info.trim() || start !== fence.start + fence.header.text.length) return false;
    insertText(language + '\n');
    return true;
  }
  if (start < fence.sourcePosition(0) || end > fence.sourcePosition(fence.value.length)) return false;
  applyIndent(source, e.shiftKey, wholeLines);
  return true;
}

let emptyPair;
// History records outlive their DOM hosts and may move during Save As. Store
// only relative offsets and the delimiter state needed to reopen a blank pair.
const pendingStyles = new WeakMap();
function rememberEmptyPair(styles, anchor, caret, left, right, spaces = '') {
  const step = doc.undoStack.at(-1);
  if (!step) return;
  const state = { styles, left, right, spaces };
  pendingStyles.set(step, { ...state, anchor: anchor - step.start, caret: caret - step.start });
  emptyPair = { ...state, step, field: area(), anchor, caret };
}

function finishInlineEntry() {
  if (!emptyPair || doc.beforeComposition !== null) return;
  const { step, styles, spaces, anchor, caret, left, right } = emptyPair;
  const edit = doc.undoStack.at(-1);
  if (edit === step) return;
  emptyPair = null;
  if (doc.undoStack.at(-2) !== step) return;
  doc.finishPlaceholder(step);
  if (edit.start < caret - spaces.length || edit.start + edit.removed.length !== caret) return;
  const body = spaces.slice(0, spaces.length - edit.removed.length) + edit.insert;
  const cursor = caret + body.length - spaces.length;
  // At the start of a paragraph "* " creates a list, even when the star
  // was generated by Ctrl+I. Use the alternate spelling only for that pair.
  if (styles.length === 1 && styles[0] === 'italic' && /^[ \t]/.test(body) &&
      doc.text[caret - left] === '*' && doc.text[cursor] === '*') {
    const combined = doc.undoStack.at(-1);
    doc.replace(caret - left, cursor + 1, '_' + body + '_', 1);
    doc.finishPlaceholder(combined);
    editAt(cursor, cursor, true);
  }
  if (!/[^ \t\u3000]/.test(body))
    rememberEmptyPair(styles, anchor, cursor, left + body.length - spaces.length, right, body);
}

function pendingPair(checkCaret = true) {
  return emptyPair?.step && emptyPair.field === area() && emptyPair.step === doc.undoStack.at(-1) &&
    doc.beforeComposition === null && !active?.rich?.composition &&
    (!checkCaret || (selectedPosition() === emptyPair.caret && selectedPosition(true) === emptyPair.caret)) &&
    doc.text.startsWith(emptyPair.step.insert, emptyPair.step.start);
}

function cancelEmptyPair(key) {
  if (!pendingPair(key !== 'click')) return false;
  const { step, anchor, spaces, caret } = emptyPair;
  if (key === 'Backspace' && spaces) {
    doc.replace(caret - 1, caret, '');
    editAt(caret - 1, caret - 1, true);
    changed();
    return true;
  }
  // Leave Enter in a list or table to its structural handler, after clearing
  // only the pair just created by a shortcut. Never consume authored asterisks.
  const structural = key === 'Enter' && (active?.listPart || active?.markCell || active?.region?.cell);
  const insert = spaces + (key === 'Enter' && !structural ? doc.eol : '');
  const at = Math.min(step.removed.length, Math.max(0, anchor - step.start));
  doc.replace(step.start, step.start + step.insert.length, step.removed.slice(0, at) + insert + step.removed.slice(at));
  editAt(anchor + insert.length);
  changed();
  return !structural;
}

document.addEventListener('pointerdown', event => {
  if (sourceMode || event.button !== 0 || !emptyPair) return;
  // Removing the last placeholder can expand one temporary paragraph back
  // into several blank rows. Let the browser finish this click before reflow.
  if (active?.rich?.root.contains(event.target) || event.target === active?.input ||
      event.target === paper || event.target.id === 'page') return;
  cancelEmptyPair('click');
}, true);

document.addEventListener('click', event => {
  if (sourceMode || event.button !== 0 || !pendingPair(false)) return;
  if (event.target === paper || event.target.id === 'page') {
    const below = event.clientY >= paper.lastElementChild.getBoundingClientRect().bottom;
    cancelEmptyPair('click');
    if (below) { event.stopPropagation(); jumpToDocumentEdge(true); }
  } else if (active?.rich?.root.contains(event.target) || event.target === active?.input) {
    const point = selectedPosition();
    if (point !== selectedPosition(true)) return;
    const { step, anchor, spaces } = emptyPair;
    const end = step.start + step.insert.length;
    event.stopPropagation();
    cancelEmptyPair('click');
    const target = point < step.start ? point : point > end
      ? point - step.insert.length + step.removed.length + spaces.length : anchor + spaces.length;
    if (target !== anchor + spaces.length) editAt(target);
  }
}, true);

// A word character typed directly after _word_ or __word__ can invalidate
// the closing delimiter. Only repair a style the user explicitly exited.
// Handwritten underscores in filenames and in source mode stay literal.
let exitedEmphasis;
function keepExitedEmphasis() {
  if (!exitedEmphasis || doc.beforeComposition !== null) return;
  const { span, prior } = exitedEmphasis;
  exitedEmphasis = null;
  const step = doc.undoStack.at(-1);
  if (step?.start !== span.last || step.removed || doc.undoStack.at(-2) !== prior ||
      !/^[\p{L}\p{M}\p{N}]/u.test(step.insert)) return;
  const [from, to] = activeCellBounds(span.last) ?? logicalLine(doc.text, span.last);
  const matches = text => markRanges(text, from).some(mark =>
    mark.first === span.first && mark.last === span.last && mark.tag === span.tag);
  if (matches(doc.text.slice(from, to))) return;
  const stars = span.tag === 'STRONG' ? '**' : '*';
  const replacement = stars + doc.text.slice(span.inner, span.insideEnd) + stars;
  if (!matches(doc.text.slice(from, span.first) + replacement + doc.text.slice(span.last, to))) return;
  // Fold both delimiter changes into the same undo step as the new text.
  doc.history(false);
  doc.replace(span.first, span.last, replacement + step.insert, step.afterCaret);
  editAt(span.last + step.insert.length - (step.afterCaret || 0));
}

function formatInline(id) {
  exitedEmphasis = null;
  const selection = window.getSelection();
  const range = !sourceMode && selection.rangeCount ? selection.getRangeAt(0) : null;
  const field = area();
  const native = field && document.activeElement === field && field.selectionEnd > field.selectionStart;
  let first, last, input;
  if (!native && range && !range.collapsed && paper.contains(range.commonAncestorContainer)) {
    first = documentSelectionEdge(range.startContainer, range.startOffset, false)?.position;
    last = documentSelectionEdge(range.endContainer, range.endOffset, true)?.position;
    if (first == null || last == null || first >= last) return;
  } else {
    const editor = ensureInput();
    // Missing cells at the end of a short row share a single source offset.
    // Only the selected cell's editor knows which separators to materialize.
    if (sourceMode || (!active?.rich && !active?.region) || active?.region?.needsCellPadding) {
      input = editor;
      first = input.selectionStart;
      last = input.selectionEnd;
    } else {
      first = selectedPosition();
      last = selectedPosition(true);
    }
  }
  const raw = input ? input.value : doc.text;
  const pending = first === last && pendingPair() ? emptyPair : null;
  const bounds = input ? undefined : activeCellBounds(first, last);
  if (!pending && first === last && !active?.fence && !active?.formula) {
    const edge = caretFormatEdge(raw, first, id, bounds);
    if (edge != null) {
      if (input) input.setSelectionRange(edge, edge);
      else editAt(edge);
      if (!sourceMode && edge > first && raw[edge - 1] === '_' && (id === 'bold' || id === 'italic')) {
        const pos = selectedPosition(), [from, to] = activeCellBounds(pos) ?? logicalLine(doc.text, pos);
        const span = markRanges(doc.text.slice(from, to), from).find(m =>
          m.last === pos && m.tag === (id === 'bold' ? 'STRONG' : 'EM'));
        if (span) exitedEmphasis = { span, prior: doc.undoStack.at(-1) };
      }
      return;
    }
  }
  const anchor = pending?.anchor ?? (first === last ? selectedPosition() : null);
  const styles = pending?.styles.slice() ?? [];
  if (styles.includes(id)) styles.splice(styles.indexOf(id), 1);
  else styles.push(id);
  if (!styles.length) { cancelEmptyPair('toggle'); return; }
  let edit;
  if (pending) {
    const open = styles.map(s => inlineDelimiters[s][0]).join('') + pending.spaces;
    const close = styles.map(s => inlineDelimiters[s][1]).reverse().join('');
    edit = { first: first - pending.left, last: last + pending.right, insert: open + close,
      left: open.length, right: close.length };
  } else edit = formatSelection(raw, first, last, id, bounds);
  if (!edit) return;
  const caret = edit.first + edit.left, selectionEnd = edit.first + edit.insert.length - edit.right;
  if (input) {
    input.setRangeText(edit.insert, edit.first, edit.last, 'end');
    input.setSelectionRange(caret, selectionEnd);
    syncInput(null, true);
  } else if (active?.rich && (model.blocks[active.index]?.blank || active.ruleEdge) &&
             edit.first >= active.start && edit.last <= active.end) {
    const base = active.start;
    replaceRendered(edit.first - base, edit.last - base, edit.insert, caret - base, selectionEnd - base, true);
  } else {
    const gap = active?.pendingGap || '';
    doc.replace(edit.first, edit.last, gap + edit.insert);
    editAt(gap.length + caret, gap.length + selectionEnd, first === last);
    changed();
  }
  if (first === last && edit.insert && !active?.fence && !active?.formula) {
    const position = selectedPosition();
    const step = doc.undoStack.at(-1);
    if (step && step.insert.includes(edit.insert) && doc.text.startsWith(edit.insert, position - edit.left))
      rememberEmptyPair(styles, anchor, position, edit.left, edit.right, pending?.spaces);
  }
}

function applyListEdit(edit) {
  if (!edit) return;
  const committed = doc.replace(edit.start, edit.end, edit.insert);
  editAt(edit.caret, edit.selectionEnd ?? edit.caret);
  if (committed) changed();
}

// A drag ending just before a row's first glyph may still include invisible
// heading, quote or list markers. Only line commands exclude that last row.
function lineCommandInput() {
  const input = ensureInput();
  const rich = active?.rich;
  if (rich && input.selectionStart < input.selectionEnd) {
    const row = input.value.lastIndexOf('\n', input.selectionEnd - 1) + 1;
    if (row > input.selectionStart && row < input.selectionEnd) {
      const a = rawIndex(rich.raw, row), b = rawIndex(rich.raw, input.selectionEnd);
      if (rich.offset(...rich.point(a)) === b) input.setSelectionRange(input.selectionStart, row);
    }
  }
  return input;
}

function setListKind(id) {
  const reading = !sourceMode;
  lineCommandInput();
  const options = { ...editorOptions, bulletMarker: markdownOptions.bulletMarker, ones: markdownOptions.orderedStyle === 'one' };
  const marker = i => spacedMarker(id === 'orderedList' ? (options.ones ? 1 : i + 1) + '.' : options.bulletMarker)
    + (id === 'taskList' ? '[ ] ' : '');
  if (active?.fence || active?.region?.cell) {
    prefixLines(marker);
    return;
  }
  if (active?.pendingGap || active?.ruleEdge) {
    insertText(marker(0));
    editAt(selectedPosition());
    return;
  }
  const parsed = layout(doc.text, context);
  const result = formatList(parsed, id, selectedPosition(), selectedPosition(true), options);
  if (reading && result) result.caret = result.selectionEnd;
  if (reading && sourceMode) { sourceMode = false; send('mode', { source: false }); }
  applyListEdit(result);
}

function deleteAcrossRun(event) {
  if (!active || event.shiftKey || event.altKey || event.metaKey || event.ctrlKey) return false;
  const { input, listPart, region, rich } = active;
  const forward = event.key === 'Delete';
  if (rich) {
    if (!getSelection().isCollapsed || !rich.root.contains(event.target) ||
        !rich.root.querySelector('br,img,eq')) return false;
    const atom = touchingAtom(rich.root, rich.raw, selectedPosition() - active.start, forward);
    if (!atom) return false;
    const { first, last } = expandEmptyMarks(rich.raw, atom.first, atom.last);
    replaceRendered(first, last, '', first);
    return true;
  }
  if (!region?.originalText || event.target !== input) return false;
  if (input.selectionStart !== input.selectionEnd ||
      input.selectionStart !== (forward ? input.value.length : 0)) return false;
  const root = region.cell ?? input.closest('[data-list-part]');
  const field = region.cell ? cellSource(model, root)
    : { start: listPart.start, raw: model.text.slice(listPart.start, listPart.end) };
  const edge = (forward ? active.originalEnd : active.start) - field.start;
  const glyph = touchingAtom(root, field.raw, edge, forward) ?? adjacentGlyph(root, field.raw, region.originalText, forward);
  if (!glyph) return false;
  const { first, last } = expandEmptyMarks(field.raw, glyph.first, glyph.last);
  // Only following runs shift as the active textarea grows or shrinks.
  const origin = field.start + (forward ? active.end - active.originalEnd : 0);
  const caret = forward ? active.end : active.start - (last - first);
  if (doc.replace(origin + first, origin + last, '')) {
    editAt(caret);
    changed();
  }
  return true;
}

function handleListKey(event) {
  const key = event.key;
  if (!['Enter','Backspace','Delete','Tab'].includes(key) ||
      event.altKey || ((event.ctrlKey || event.metaKey) && (key !== 'Enter' || event.shiftKey))) return false;
  const input = area();
  if (!input || (input !== document.activeElement && !(active?.listPart && active.rich?.root.contains(document.activeElement)))
      || active?.fence || active?.region?.cell || active?.markCell) return false;
  const start = selectedPosition(), end = selectedPosition(true);
  if (key === 'Delete' && !active?.listPart) return false;
  if (key === 'Backspace' || key === 'Delete') {
    if (start !== end || event.shiftKey) return false;
    const i = input.selectionStart;
    if (active?.listPart && (key === 'Delete' ? i < input.value.length && input.value[i] !== '\n'
                                             : i > 0 && input.value[i - 1] !== '\n')) return false;
  }
  if (!active?.listPart) {
    const beginning = input.selectionStart ? input.value.lastIndexOf('\n', input.selectionStart - 1) + 1 : 0;
    if (!/^(?:[ \t>]|[-+*]|\d)/.test(input.value.slice(beginning))) return false;
  }
  const parsed = layout(doc.text, context);
  const part = listRowAt(parsed, start);
  if (!part || end > part.end || (sourceMode && start < part.item.bodyStart)) return false;
  if (active?.listPart && (key === 'Backspace' || key === 'Delete')) {
    const join = joinListContinuation(parsed, part.item, start, key === 'Delete', joinInlineRuns) ??
      (key === 'Delete' ? joinListSibling(parsed, part.item, start, joinInlineRuns) : null);
    if (join) { applyListEdit(join); return true; }
    if (key === 'Delete') return false;
  }
  const ones = markdownOptions.orderedStyle === 'one';
  if (key === 'Backspace') {
    const body = input.closest('[data-list-part]');
    let atMarker = start === part.item.bodyStart;
    if (!atMarker && body && start <= part.item.lineEnd && part.start === part.item.bodyStart && input.selectionStart === 0) {
      const prior = document.createRange();
      prior.selectNodeContents(body);
      prior.setEndBefore(input);
      atMarker = prior.toString().length === 0;
    }
    if (!atMarker) return false;
    const eol = parsed.text.slice(part.item.lineEnd).match(/^(?:\r\n|\r|\n)/)?.[0] || doc.eol;
    applyListEdit(leaveListItem(parsed, part.item, start, eol, { ...editorOptions, ones }));
    return true;
  }
  const mode = event.ctrlKey || event.metaKey ? 'paragraph' : event.shiftKey ? 'line' : 'item';
  const split = key === 'Enter' && active?.listPart
    ? splitMarks(doc.text, start, end, markRanges(doc.text.slice(part.start, part.end), part.start))
    : { start, end };
  const edit = key === 'Tab' ? listIndent(parsed, part.item, event.shiftKey, start, end, editorOptions.indent, ones)
    : listEnter(parsed, part, split.start, split.end, doc.eol, mode, split, { ...editorOptions, ones });
  applyListEdit(edit);
  return true;
}

function indentSelection(outdent) {
  const input = lineCommandInput();
  if (active?.region?.cell) return;
  const tab = { key: 'Tab', shiftKey: outdent };
  if (active?.fence) applyIndent(input, outdent, true);
  else if (!sourceCodeKey(tab, true) && !handleListKey(tab)) {
    applyIndent(input, outdent, true, [2,3,4].includes(editorOptions.indent) ? editorOptions.indent : 2);
  }
}

function prefixLines(prefix, strip = /^$/) {
  const input = lineCommandInput();
  const start = input.selectionStart ? input.value.lastIndexOf('\n', input.selectionStart - 1) + 1 : 0;
  let end = input.value.indexOf('\n', Math.max(input.selectionStart, input.selectionEnd - 1));
  if (end < 0) end = input.value.length;
  const old = input.value.slice(start, end);
  const styled = old.split('\n').map((line, i) =>
    (typeof prefix === 'function' ? prefix(i) : prefix) + line.replace(strip, '')).join('\n');
  input.setRangeText(styled, start, end, 'end');
  syncInput(undefined, true);
}

function formatHeading(level, direction = 0) {
  lineCommandInput();
  const text = doc.text;
  function step(current) {
    if (!direction) return level;
    if (direction < 0) return Math.max(1, current - 1);
    return current > 0 && current < 6 ? current + 1 : 0;
  }
  const useSetext = value => value > 0 && value <= 2 && markdownOptions.headingStyle === 'setext';
  const prefix = value => value ? '#'.repeat(value) + ' ' : '';
  if (active?.pendingGap || active?.ruleEdge) {
    const next = step(0);
    insertText(useSetext(next) ? '\n' + (next === 1 ? '===' : '---') : prefix(next), useSetext(next) ? 0 : prefix(next).length);
    return;
  }
  if (active?.fence || active?.region?.cell) {
    if (!direction) prefixLines(prefix(level), /^ {0,3}#{1,6}(?:[ \t]+|$)/);
    return;
  }
  let [start] = logicalLine(text, selectedPosition());
  const selectedEnd = selectedPosition(true);
  let [, end] = logicalLine(text, selectedEnd > selectedPosition() ? selectedEnd - 1 : selectedEnd);
  const parsed = layout(text, context);
  const skip = new Set();
  for (const h of parsed.outline) {
    if (h.underline == null) continue;
    const first = parsed.offsets[h.line], last = parsed.offsets[h.underline + 1] ?? text.length;
    if (first >= end || last <= start) continue;
    start = Math.min(start, first);
    end = Math.max(end, last);
    skip.add(h.underline);
  }
  end -= text.slice(start, end).match(/(?:\r\n|\r|\n)$/)?.[0].length ?? 0;
  const old = text.slice(start, end);
  const endings = old.match(/\r\n|\r|\n/g) ?? [];
  const trailing = text.slice(end).match(/^(?:\r\n|\r|\n)/)?.[0] || doc.eol;
  const firstLine = parsed.offsets.indexOf(start);
  const headings = new Map(parsed.outline.map(h => [h.line, h]));
  let underlineSize = 0;
  const lines = [];
  const original = old.split(/\r\n|\r|\n/);
  for (let i = 0; i < original.length; i++) {
    const heading = headings.get(firstLine + i);
    const lastLevel = step(heading?.level ?? 0);
    let eol = endings[i] ?? trailing;
    let line = original[i];
    if (direction && heading && heading.underline > heading.line + 1) {
      const underline = heading.underline - firstLine;
      eol = endings[underline - 1];
      line = useSetext(lastLevel)
        ? text.slice(parsed.offsets[heading.line], parsed.offsets[heading.underline] - eol.length)
        : original.slice(i, underline).join(' ');
      i = underline;
    } else if (skip.has(firstLine + i + 1)) {
      // The line after the underline keeps its original separator.
      i++;
    }
    const body = line.replace(/^ {0,3}#{1,6}(?:[ \t]+|$)/, '');
    const underline = useSetext(lastLevel) ? eol + (lastLevel === 1 ? '===' : '---') : '';
    underlineSize = underline.length;
    lines.push((underline ? body + underline : prefix(lastLevel) + body) + (endings[i] ?? ''));
  }
  const result = lines.join('');
  if (doc.replace(start, end, result)) changed();
  editAt(start + result.length - underlineSize);
}

function leaveTable(table) {
  const end = model.offsets[Number(table.rows[table.rows.length - 1].dataset.tableLine) + 1] ?? model.text.length;
  leaveAfterBlock(end + (active ? active.end - active.originalEnd : 0));
}
function leaveAfterBlock(pos) {
  const next = doc.text.slice(pos).search(/\S/);
  if (next >= 0) { editAt(pos + next); return; }
  redraw();
  const el = document.createElement('section');
  el.className = 'block';
  paper.append(el);
  activate(doc.text.length, doc.text.length, el, doc.text.length);
  if (!/\n[ \t]*\n$/.test(normalize(doc.text)))
    active.pendingGap = /[\r\n]$/.test(doc.text) ? doc.eol : doc.eol + doc.eol;
}

function insertBlock(id, dimensions) {
  if (selectionSpansTable()) return;
  const reading = !sourceMode;
  const input = ensureInput();
  if (id === 'codeBlock' && active?.fence) return;
  const cell = active?.region?.cell ?? active?.markCell;
  const selected = cell ? '' : input.value.slice(input.selectionStart, input.selectionEnd);
  let body, caret, selectionLength = 0;
  if (id === 'codeBlock' || id === 'mathBlock') {
    const marker = id === 'mathBlock' ? '$$' : '\x60'.repeat(fenceWidth(selected));
    const language = id === 'codeBlock' ? fenceLanguage('command') : '';
    body = marker + language + '\n' + selected + '\n' + marker;
    caret = marker.length + language.length + 1;
    selectionLength = selected.length;
  } else {
    // A rule, table or TOC is inserted after any selected prose.
    input.setSelectionRange(input.selectionEnd, input.selectionEnd);
    body = id === 'table' ? tableMarkdown(dimensions.columns, dimensions.rows) : { hr: '---', toc: '[TOC]' }[id];
    caret = id === 'table' ? 2 : body.length;
  }
  let start = selectedPosition(), end = selectedPosition(true);
  let rawSelection = selectionLength ? doc.text.slice(start, end) : '';
  let closing = '', opening = '';
  if (cell) {
    // Markdown tables have no block-level children. Leave the entire
    // current row untouched even when text is selected inside the cell.
    const bounds = tableBounds(cell.closest('table'));
    if (!bounds) return;
    start = end = bounds.end;
  } else if (id === 'table' && active?.fence) start = end = active.fence.end;
  else if (reading && !active?.fence && !active?.formula && !editorOptions.revealMarkupOnFocus) {
    ({ start, end, closing, opening, body: rawSelection } = splitForBlock(doc.text, start, end));
  }
  const before = doc.text.slice(0, start);
  const after = doc.text.slice(end);
  const left = !before || /\n[ \t]*\n$/.test(normalize(before)) ? '' : /[\r\n]$/.test(before) ? '\n' : '\n\n';
  const right = !after || /^\n[ \t]*\n/.test(normalize(after)) ? '' : /^[\r\n]/.test(after) ? '\n' : '\n\n';
  if (active?.fence && id !== 'table') {
    insertText(left + body + right, left.length + caret, left.length + caret + selectionLength);
    return;
  }
  const newline = (doc.text.slice(start, end).match(/\r\n|\r|\n/) || after.match(/\r\n|\r|\n/))?.[0] || doc.eol;
  const gaps = closing + (active?.pendingGap || left.replace(/\n/g, newline));
  const prefix = body.slice(0, caret).replace(/\n/g, newline);
  const suffix = body.slice(caret + selectionLength).replace(/\n/g, newline);
  doc.replace(start, end, gaps + prefix + rawSelection + suffix + right.replace(/\n/g, newline) + opening);
  const point = start + gaps.length + prefix.length;
  if (reading && sourceMode) { sourceMode = false; send('mode', { source: false }); }
  editAt(point, point + rawSelection.length);
  changed();
}

function insertImage(url) {
  if (readOnly || selectionSpansTable()) return;
  const input = ensureInput();
  const alt = input.value.slice(input.selectionStart, input.selectionEnd).replace(/\n/g, ' ').replace(/[\\[\]]/g, '\\$&');
  const image = '![' + alt + '](' + url + ')';
  const afterRule = active?.ruleEdge?.side === 1 && active.start === active.ruleEdge.ruleEnd;
  if (!alt && (afterRule || (!active?.pendingGap && !active?.ruleEdge))) {
    const at = selectedPosition();
    const parsed = model.text === doc.text ? model : layout(doc.text, context);
    const eol = doc.text.slice(at).match(/\r\n|\r|\n/)?.[0] || doc.eol;
    const place = imagePlacement(doc.text, at, parsed, eol);
    if (place) {
      doc.replace(place.at, place.at, place.left + image + place.right);
      editAt(place.at + place.left.length + image.length);
      changed();
      return;
    }
  }
  typeSelection(image);
}

function leaveCode() {
  const code = active.fence;
  const remaining = doc.text.slice(code.end);
  const next = remaining.search(/\S/);
  if (next >= 0) { editAt(code.end + next); area().scrollIntoView({ block: 'nearest' }); return; }
  redraw();
  const el = document.createElement('section');
  el.className = 'block';
  paper.append(el);
  activate(doc.text.length, doc.text.length, el, doc.text.length);
  let gap = '';
  if (!code.indented && !code.footer) {
    if (!/[\r\n]$/.test(doc.text)) gap += doc.eol;
    gap += code.continuation + code.marker.repeat(code.width) + doc.eol + doc.eol;
  } else if (!/\n[ \t]*\n$/.test(normalize(doc.text))) {
    gap = /[\r\n]$/.test(doc.text) ? doc.eol : doc.eol + doc.eol;
  }
  // Merely moving the caret out of a block must leave the file unchanged.
  active.pendingGap = gap;
}

let copyingMarkdown = false;

function command(id) {
  const undoingDraft = id === 'undo' && (active?.rich?.composition || composingField);
  const previousEdit = doc.undoStack.at(-1);
  finishComposition();
  if (undoingDraft && doc.undoStack.at(-1) === previousEdit) return;
  if (id === 'tableDeleteRow') {
    const cell = tableTools.focusedCell(active?.region?.cell ?? active?.markCell);
    if (cell) tableAction('deleteRow', cell);
    return;
  }
  if (id === 'selectAll') {
    if (sourceMode) {
      source.focus({ preventScroll: true });
      source.select();
    } else if (readOnly) {
      paper.focus({ preventScroll: true });
      const range = document.createRange();
      range.selectNodeContents(paper);
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    } else if (doc.text.length) {
      if (active || model.text !== doc.text) redraw();
      activateRendered(0, doc.text.length, paper, 0, doc.text.length, -1);
    } else editAt(0);
    return;
  }
  if (readOnly && id !== 'copy' && id !== 'copyMarkdown') return;
  if (Object.hasOwn(inlineDelimiters, id)) {
    if (!selectionSpansTable()) formatInline(id);
    return;
  }
  if (/^(?:h[1-6]|headingUp|headingDown|paragraph|quote|bulletList|orderedList|taskList|indent|outdent)$/.test(id)
      && (selectionSpansTable() || active?.region?.cell || active?.markCell)) return;
  switch (id) {
    case 'deleteSelection': {
      if (eraseDocumentSelection()) break;
      const input = ensureInput();
      if (input.selectionStart !== input.selectionEnd) typeSelection('');
      break;
    }
    case 'source': switchSource(); break;
    case 'undo': case 'redo': {
      exitedEmphasis = null;
      const point = doc.history(id === 'redo');
      if (point == null) break;
      emptyPair = null;
      const step = doc.undoStack.at(-1);
      const state = pendingStyles.get(step);
      const caret = state ? step.start + state.caret : point;
      editAt(caret, caret, !!state, id === 'undo' ? doc.redoStack.at(-1)?.paddedColumn : undefined);
      changed();
      if (state) rememberEmptyPair(state.styles, step.start + state.anchor, caret, state.left, state.right, state.spaces);
      break;
    }
    case 'cut': case 'copy': case 'copyMarkdown':
      if (area() && window.getSelection().isCollapsed) area().focus({ preventScroll: true });
      copyingMarkdown = id === 'copyMarkdown';
      try { document.execCommand(id === 'cut' ? 'cut' : 'copy'); }
      finally { copyingMarkdown = false; }
      break;
    case 'paste': {
      const target = area(), before = model;
      const start = selectedPosition(), end = selectedPosition(true);
      navigator.clipboard.readText().then(text => {
        if (text && !readOnly && target === area() && before === model &&
            start === selectedPosition() && end === selectedPosition(true)) typeSelection(text);
      }).catch(() => send('status', { message: '请按 Ctrl+V 从剪贴板粘贴。' }));
      break;
    }
    case 'image': send('requestCommand', { id: 'image' }); break;
    case 'table': send('requestCommand', { id: 'table' }); break;
    case 'indent': case 'outdent': indentSelection(id === 'outdent'); break;
    case 'hr': case 'toc': case 'codeBlock': case 'mathBlock': insertBlock(id); break;
    case 'quote': prefixLines(spacedMarker('>')); break;
    case 'bulletList': case 'orderedList': case 'taskList': setListKind(id); break;
    case 'paragraph': formatHeading(0); break;
    case 'headingUp': formatHeading(0, -1); break;
    case 'headingDown': formatHeading(0, 1); break;
    default:
      if (/^h[1-6]$/.test(id)) formatHeading(Number(id[1]));
  }
}

function insertLineBeforeHeading(start) {
  const newline = doc.text.slice(start).match(/\r\n|\r|\n/)?.[0] || doc.eol;
  doc.replace(start, start, newline);
  editAt(start);
  changed();
  return true;
}

function enterBeforeSourceHeading(event) {
  if (event.key !== 'Enter' || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey ||
      !(sourceMode || editorOptions.revealMarkupOnFocus) || active?.region || active?.fence || active?.listPart) return false;
  const input = area();
  if (!input || input !== document.activeElement ||
      input.selectionStart !== input.selectionEnd || !input.selectionStart) return false;
  const caret = input.selectionStart;
  const from = input.value.lastIndexOf('\n', caret - 1) + 1;
  if (!/^ {0,3}#{1,6}[ \t]+$/.test(input.value.slice(from, caret))) return false;
  const first = selectedPosition() - (caret - from);
  if (!layout(doc.text, context).blocks.some(b => b.start === first && b.type === 'heading_open')) return false;
  return insertLineBeforeHeading(first);
}

// Delete the physical Markdown line as one undoable edit. Keeping the other
// line endings matters for both blank paragraphs and files with mixed EOLs.
function removeSourceLine(start, end, caret) {
  const next = end + (/^(?:\r\n|[\r\n])/.exec(doc.text.slice(end, end + 2))?.[0].length ?? 0);
  doc.replace(start, next, '');
  lastPosition = Math.max(start, caret - (next - start));
  editAt(lastPosition);
  changed();
  return true;
}

function backspaceRule() {
  if (sourceMode || readOnly || !active) return false;
  const editor = active.rich?.root ?? active.input;
  if (!editor.contains(document.activeElement)) return false;
  const section = editor.closest('section.block');
  if (!section) return false;
  const selection = getSelection();
  if (active.rich) {
    if (!selection.isCollapsed || !editor.contains(selection.focusNode)) return false;
  } else {
    if (editor.selectionStart !== editor.selectionEnd) return false;
    if (editor.selectionStart && (!editor.parentElement.hasAttribute('data-edit-lines') ||
        !/^(?:[ \t]*>[ \t]?)+$/.test(editor.value.slice(0, editor.selectionStart)))) return false;
  }
  const node = active.rich ? selection.focusNode : editor;
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const host = active.formula?.matches('eqn') ? active.formula : element.closest(hostSelector) ?? section;
  const previous = siblingHost(host, false);
  const blank = previous?.closest('section.blank-lines');
  const separator = blank ? siblingHost(blank, false) : previous;
  if (!separator?.matches('.rule-block,hr[data-rule-line]')) return false;

  // A table or list part can have several editing fields. An offset of zero
  // inside a later cell or formatting run is still in the middle of the row.
  const cell = active.region?.cell ?? active.markCell;
  if (cell && cell !== host.rows?.[0]?.cells[0]) return false;
  if (!active.fence && host !== active.formula) {
    const before = document.createRange();
    before.selectNodeContents(cell ?? host);
    if (active.rich) before.setEnd(node, selection.focusOffset);
    else before.setEndBefore(active.formula ?? editor);
    if (before.toString() || before.cloneContents().querySelector('img,br,eq,eqn')) return false;
  }

  const following = logicalBlock(section)?.start ?? active.start;
  if (blank) {
    // One compact host may represent several visible blank rows. Delete the
    // nearest row first, so Backspace cannot jump over it to the separator.
    const { start, end } = logicalBlock(blank);
    if (/\S/.test(doc.text.slice(end, following))) return false;
    const line = doc.text.slice(start, end);
    const last = start + Math.max(line.lastIndexOf('\n'), line.lastIndexOf('\r')) + 1;
    return removeSourceLine(last, end, selectedPosition());
  }
  const rule = separator.closest('.rule-block');
  const parsed = rule || model.text === doc.text ? model : layout(doc.text, context);
  const bounds = rule ? logicalBlock(rule) : parsed.nestedRules.get(Number(separator.dataset.ruleLine));
  if (!bounds || /\S/.test(doc.text.slice(bounds.end, following))) return false;
  return removeSourceLine(bounds.start, bounds.end, selectedPosition());
}

function backspaceToList(event) {
  if (event.key !== 'Backspace' || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey ||
      sourceMode || !active || active.listPart || active.region || active.fence || active.formula) return false;
  const caret = selectedPosition();
  if (!caret || caret !== selectedPosition(true) || !/[\r\n\t ]/.test(doc.text[caret - 1]) ||
      !/^[ \t]*(?:[\r\n]|$)/.test(doc.text.slice(caret))) return false;
  // A rendered paragraph boundary normally occupies two Markdown newlines.
  // Use the editable item's end: the parser can include those blank lines
  // in the enclosing list token even though the caret is outside the list.
  const parsed = model.text === doc.text ? model : layout(doc.text, context);
  const last = parsed.lists.orderedParts.findLast(part => part.end < caret);
  if (!last || !/^(?:(?:\r\n|[\r\n])[ \t]*){1,2}$/.test(doc.text.slice(last.end, caret))) return false;
  doc.replace(last.end, caret, '');
  editAt(last.end);
  changed();
  return true;
}

// A single blank-lines section can hold many editable rows. Consume only the
// one touching the caret, preserving the other lines and their original EOLs.
function deleteAdjacentBlank(section, forward, caret) {
  const { start, end } = logicalBlock(section);
  const raw = doc.text.slice(start, end);
  const row = forward ? start : start + Math.max(raw.lastIndexOf('\r'), raw.lastIndexOf('\n')) + 1;
  const [, next] = logicalLine(doc.text, row);
  const from = next === doc.text.length && !/[\r\n]$/.test(doc.text.slice(row, next))
    ? contentEnd(doc.text, 0, row) : row;
  if (doc.replace(from, next, '')) {
    editAt(forward ? caret : caret - (next - from));
    changed();
  }
  return true;
}

function moveRenderedEdge(event) {
  const rich = active?.rich;
  if (!rich || active.listPart || active.markCell || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return false;
  const key = event.key;
  if (key === 'Enter' && enterTypedFence()) return true;
  if (key === 'Enter' && rich.root.matches('.block:has(> :is(h1,h2,h3,h4,h5,h6))') && window.getSelection().isCollapsed) {
    const start = active.start;
    if (selectedPosition() <= start + rich.edge(false)) return insertLineBeforeHeading(start);
  }
  if (key === 'Enter' && active.index >= 0 && !model.blocks[active.index].blank &&
      rich.root.matches('section.block') && window.getSelection().isCollapsed &&
      selectedPosition() >= active.start + rich.edge(true)) {
    // Between rendered blocks one empty source row separates paragraphs. Put
    // a newly requested editable row after it, where it survives a reparse.
    const gap = /^(\r\n|\n|\r)(?:[ \t]*(\r\n|\n|\r))?/.exec(doc.text.slice(active.end));
    if (gap && model.blocks[active.index + 1]) {
      const at = active.end + gap[0].length;
      const newline = gap[2] || gap[1];
      doc.replace(at, at, gap[2] ? newline : newline + newline);
      editAt(gap[2] ? at : at + newline.length);
      changed();
      return true;
    }
    // End may land just inside a closing emphasis marker, a link label or
    // above a Setext underline. Put the break outside the complete syntax.
    if (selectedPosition() < active.end) {
      const at = active.end, eol = gap?.[1] || doc.eol;
      doc.replace(at, at, eol);
      editAt(at + eol.length);
      changed();
      return true;
    }
  }
  if (key === 'Enter' && rich.root.matches('section.block') && rich.root.querySelector(editableMarks + ',a,.inline-mark-source')) {
    const first = selectedPosition(), last = selectedPosition(true);
    const split = splitMarks(doc.text, first, last, markRanges(rich.raw, active.start));
    if (split.start !== first || split.end !== last || split.closing || split.opening) {
      if (split.start === split.end && rich.root.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6)') &&
          split.start <= active.start + rich.edge(false)) return insertLineBeforeHeading(active.start);
      const [from, to] = logicalLine(doc.text, first);
      const line = doc.text.slice(from, to);
      const eol = line.match(/\r\n|\r|\n/)?.[0] || doc.eol;
      const quote = split.end < to && /^(?:[ \t]*>[ \t]?)+/.exec(line)?.[0] || '';
      const insert = split.closing + eol + quote + split.opening;
      doc.replace(split.start, split.end, insert);
      editAt(split.start + insert.length);
      changed();
      return true;
    }
  }
  if (!['Backspace','Delete'].includes(key)) return false;
  if (!window.getSelection().isCollapsed) return false;
  rich.capture();
  const next = key === 'Delete';
  const point = selectedPosition();
  const edge = active.start + rich.edge(next);
  if (next ? point < edge : point > edge) return false;
  const start = active.start, end = active.end;
  const current = rich.root.closest('section.block');
  const adjacent = next ? current?.nextElementSibling : current?.previousElementSibling;
  const sibling = adjacent && logicalBlock(adjacent);
  if (!sibling || active.index < 0) {
    if (!next && edge > start && /^ {0,3}#{1,6}[ \t]/.test(rich.raw)) formatHeading(0);
    // Keep Backspace/Delete away from invisible delimiters at document edges.
    return true;
  }
  // Never join visible text to the literal rule markers when deleting a
  // paragraph boundary. Backspace from the other side handles the whole row.
  if (adjacent.classList.contains('rule-block')) return true;
  if (adjacent.classList.contains('blank-lines')) return deleteAdjacentBlank(adjacent, next, point);
  const from = next ? end : sibling.end;
  const to = next ? sibling.start : start;
  // An invisible reference definition can share the gap between blocks.
  if (from > to || /\S/.test(doc.text.slice(from, to))) return true;
  // Only concatenate plain paragraphs, or a paragraph following an ATX
  // heading. Removing the newline beside a fence, table, list, etc. turns
  // delimiters into text or silently changes which block owns the next line.
  const left = next ? current : adjacent, right = next ? adjacent : current;
  const type = el => model.blocks[Number(el.dataset.index)]?.type;
  const ordinary = el => el.matches('.blank-lines') ||
    (type(el) === 'paragraph_open' && !!el.querySelector(':scope > p'));
  const heading = type(left) === 'heading_open' ? doc.text.slice(logicalBlock(left).start, from) : '';
  const atx = /^ {0,3}#{1,6}[ \t]/.test(heading) && !/[ \t]#+[ \t]*$/.test(heading);
  if (!ordinary(right) || !(ordinary(left) || atx)) {
    if (!next && current.querySelector(':scope > :is(h1,h2,h3,h4,h5,h6)')) formatHeading(0);
    else {
      const walker = hostWalker(adjacent);
      const host = next ? walker.firstChild() : walker.lastChild();
      if (host) enterCaretHost(host, next, false);
    }
    return true;
  }
  const join = joinInlineEdit(doc.text, from, to) ?? { first: from, last: to, insert: '', caret: from };
  if (doc.replace(join.first, join.last, join.insert)) {
    editAt(join.caret);
    changed();
  }
  return true;
}

// A single section can contain a quotation, several nested list items and a
// code fence. Follow their rendered order; Markdown marker offsets aren't rows.
const hostSelector = '[data-list-part],pre[data-fence],table[data-table-end],.blank-line-text,.list-gap,h1,h2,h3,h4,h5,h6,p,eqn[data-tex],hr[data-rule-line]';
function focusNestedRuleEdge(hr, forward) {
  let section = hr.closest('section.block');
  if (active || model.text !== doc.text) {
    const start = logicalBlock(section).start;
    const ordinal = [...section.querySelectorAll('hr[data-rule-line]')].indexOf(hr);
    redraw();
    section = paper.children[model.blocks.findIndex(block => block.start === start)];
    hr = section?.querySelectorAll('hr[data-rule-line]')[ordinal];
    if (!hr) return false;
  }
  const line = Number(hr.dataset.ruleLine);
  const rule = model.nestedRules.get(line);
  return !!rule && openRuleEdge(Number(section.dataset.index), forward ? 1 : -1, { ...rule, line, last: line + 1 });
}

function hostWalker(section) {
  return document.createTreeWalker(section, NodeFilter.SHOW_ELEMENT, el => {
    if (el.matches('table:not([data-table-end]),.toc,.katex,.graphic-preview,.metadata')) return NodeFilter.FILTER_REJECT;
    if (el.matches(hostSelector) && !(el.matches('p') && el.querySelector('[data-list-part]')))
      return NodeFilter.FILTER_ACCEPT;
    return NodeFilter.FILTER_SKIP;
  });
}

function siblingHost(host, forward) {
  const section = host.closest('section.block');
  if (host !== section) {
    const walker = hostWalker(section);
    walker.currentNode = host;
    const sibling = forward ? walker.nextSibling() : walker.previousSibling();
    if (sibling) return sibling;
  }
  const next = forward ? section.nextElementSibling : section.previousElementSibling;
  if (!next) return null;
  const walker = hostWalker(next);
  return (forward ? walker.firstChild() : walker.lastChild()) ?? next;
}

let verticalColumn = null;
paper.addEventListener('pointerdown', () => { verticalColumn = null; });
paper.addEventListener('beforeinput', event => {
  verticalColumn = null;
  if (!event.inputType.startsWith('delete') && !event.inputType.startsWith('insert')) return;
  const plan = tableSelectionPlan();
  if (!plan && event.inputType === 'deleteContentBackward' && !event.isComposing &&
      window.getSelection().isCollapsed && backspaceRule()) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (!plan) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.inputType.startsWith('delete')) replaceTableSelection(plan, '');
  else if (event.inputType === 'insertParagraph' || event.inputType === 'insertLineBreak') replaceTableSelection(plan, '\n');
  else if (event.data != null) replaceTableSelection(plan, event.data);
}, true);

function releaseCaretHost() {
  // Navigating through an unchanged document should never recreate every block.
  if (!active || model.text !== doc.text || active.index < 0 || editorOptions.revealMarkupOnFocus) return;
  const { index, listPart, rich, input } = active;
  if (rich && !rich.mark && !active.pendingGap) {
    rich.dispose();
  } else if (listPart && !rich) {
    const slot = input.closest('.list-slot');
    const body = slot.parentElement.closest('[data-list-part]');
    slot.replaceWith(document.createTextNode(input.value));
    resetInlineMap(body);
  } else {
    rich?.dispose();
    const restored = section(model.blocks[index], index);
    paper.children[index].replaceWith(restored);
    if (restored.querySelector('[data-chart],[data-tex]')) enhanceMarkdown(paper, false, true);
  }
  active = null;
}

function putCaret(host, point) {
  const { node, offset } = point;
  if (node === active?.input) {
    node.setSelectionRange(offset, offset);
  } else if (active?.rich?.root.contains(node)) {
    getSelection().collapse(node, offset);
    active.rich.capture();
  } else {
    let pos = readPosition(node, offset);
    if (host.matches('eqn[data-tex]')) {
      const block = logicalBlock(host.closest('section.block'));
      pos = block.start + (displayMathBody(doc.text.slice(block.start, block.end))?.first ?? 0);
    }
    if (pos == null) return false;
    releaseCaretHost();
    editAt(pos);
  }
  revealCaret();
  return true;
}

function revealCaret() {
  if (active?.rich) {
    const sel = getSelection();
    const range = sel.rangeCount && sel.getRangeAt(0).cloneRange();
    if (range && active.rich.root.classList.contains('blank-lines')) {
      // Newlines have line boxes, but Blink reports no rect for the
      // collapsed position beside one. The trailing <br> owns the last row.
      const text = range.startContainer, at = range.startOffset;
      if (text.nodeType === Node.TEXT_NODE && at < text.length) range.setEnd(text, at + 1);
      else range.selectNode(active.rich.root.querySelector('.blank-line-text > br'));
    }
    const box = range && range.getBoundingClientRect();
    if (box?.height && (box.bottom > innerHeight || box.top < 0))
      window.scrollBy(0, box.top < 0 ? box.top - 12 : box.bottom - innerHeight + 12);
  } else active?.input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function enterCaretHost(host, forward, vertical) {
  // A thematic break has a box, but no text caret. Skip the whole run in
  // one keystroke and keep the desired column when entering the next row.
  while (host?.matches('.rule-block,hr[data-rule-line]')) {
    const rule = host;
    host = siblingHost(host, forward);
    if (!host) {
      const section = rule.closest('.rule-block');
      if (section) focusBesideRule(Number(section.dataset.index), forward ? 1 : -1);
      else focusNestedRuleEdge(rule, forward);
      return true;
    }
  }
  if (!host) return false;
  if (host.matches('.blank-line-text')) {
    const text = host.firstChild;
    const offset = text.nodeType === Node.TEXT_NODE && !forward ? text.data.lastIndexOf('\n') + 1 : 0;
    return putCaret(host, { node: text.nodeType === Node.TEXT_NODE ? text : host, offset });
  }
  if (host.matches('table[data-table-end]')) {
    const cells = [...host.rows[forward ? 0 : host.rows.length - 1].cells];
    host = vertical ? cells.reduce((a,b) => {
      const distance = cell => {
        const bounds = cell.getBoundingClientRect();
        return Math.max(0, bounds.left - verticalColumn, verticalColumn - bounds.right);
      };
      return distance(a) <= distance(b) ? a : b;
    }) : cells.at(forward ? 0 : -1);
    // Going through a source position would lose the column for padded cells.
    if (!host.hasChildNodes() && cellSource(model, host)?.prefix) {
      focusTableCell(host);
      return true;
    }
  }
  const layout = new CaretLines(host);
  try {
    const point = vertical ? layout.point(forward ? 0 : layout.rows.length - 1, verticalColumn) : layout.edge(!forward);
    return putCaret(host, point);
  } finally { layout.dispose(); }
}

function moveOutsideTable(cell, forward, vertical) {
  if (vertical && verticalColumn == null) {
    const box = cell.getBoundingClientRect();
    verticalColumn = (box.left + box.right) / 2;
  }
  return enterCaretHost(siblingHost(cell.closest('table'), forward), forward, vertical);
}

// Every editable block is a separate browser editing host. Native Ctrl+End
// would stop in the current paragraph even if empty rows follow it.
function jumpToDocumentEdge(end) {
  cancelEmptyPair('move');
  restoreForClick();
  let edge = end ? paper.lastElementChild : paper.firstElementChild;
  // Front matter must stay at byte zero. Skip it to reach the first body
  // paragraph, even when the page begins with a hidden reference definition.
  if (!end && edge?.querySelector(':scope > .metadata')) edge = edge.nextElementSibling ?? edge;
  const block = edge && model.blocks[Number(edge.dataset.index)];
  if (block?.type === 'metadata' || (end && edge?.querySelector(':scope > .toc'))) {
    leaveAfterBlock(doc.text.length);
  } else if (edge?.querySelector(':scope > .toc')) {
    openRuleEdge(Number(edge.dataset.index), -1, block);
  } else if (block?.type === 'paragraph_open' || block?.type === 'heading_open') {
    // The last glyph may be inside a link or bold span, or before the
    // underline of a Setext heading. Keep closing delimiters on this line.
    const prefix = block.type === 'heading_open' && !end
      ? /^ {0,3}#{1,6}[ \t]/.exec(doc.text.slice(block.start, block.end))?.[0] ?? '' : '';
    editAt(end ? block.end : block.start + prefix.length);
  } else {
    if (edge && !edge.matches('.rule-block,.blank-lines')) {
      const walker = hostWalker(edge);
      const host = end ? walker.lastChild() : walker.firstChild();
      if (host && enterCaretHost(host, !end, false)) return true;
    }
    editAt((end ? block?.end : block?.start) ?? (end ? doc.text.length : 0));
  }
  revealCaret();
  return true;
}

function moveVisualCaret(event) {
  if (!sourceMode && !active?.region?.cell && !active?.markCell && (event.ctrlKey || event.metaKey) &&
      !event.shiftKey && !event.altKey &&
      (event.key === 'Home' || event.key === 'End') &&
      (paper.contains(event.target) || event.target === document.body) &&
      (!event.target.matches('input,button,textarea') || event.target === active?.input))
    return jumpToDocumentEdge(event.key === 'End');
  if (active?.listPart && !active.rich && ['Home', 'End'].includes(event.key) &&
      !event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey && event.target === active.input) {
    const field = active.input, body = field.closest('[data-list-part]');
    const lines = new CaretLines(body, field);
    try {
      const { row } = lines.caret(field, field.selectionStart);
      const target = lines.point(row, event.key === 'End' ? 1e6 : -1e6);
      return target.node !== field && target.node !== body && putCaret(body, target);
    } finally { lines.dispose(); }
  }
  if (!active || sourceMode || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key) ||
      event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || active.region?.cell || active.markCell) return false;
  const field = active.rich ? null : active.input;
  const selection = getSelection();
  const forward = ['ArrowRight','ArrowDown'].includes(event.key);
  if (active.rich?.root === paper) {
    const collapsed = selection.isCollapsed;
    editAt(selectedPosition(forward));
    return collapsed && active?.rich?.root !== paper ? moveVisualCaret(event) : true;
  }
  if (field ? (document.activeElement !== field || field.selectionStart !== field.selectionEnd)
            : (!selection.isCollapsed || !active.rich.root.contains(selection.focusNode))) return false;
  const node = field ?? selection.focusNode, offset = field ? field.selectionStart : selection.focusOffset;
  const section = (field ?? active.rich.root).closest('section.block');
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  const host = active.formula ?? element.closest(hostSelector) ?? section;
  const vertical = ['ArrowDown','ArrowUp'].includes(event.key);
  if (vertical && section?.classList.contains('blank-lines') && active.rich) {
    // A collapsed DOM range on a newline has no reliable line box in Blink.
    // Keep the compact text node and walk its logical rows by source position.
    const { rich } = active;
    rich.capture();
    const view = rich.field, caret = view.selectionStart;
    const start = caret ? view.value.lastIndexOf('\n', caret - 1) + 1 : 0;
    const end = view.value.indexOf('\n', caret);
    verticalColumn ??= section.getBoundingClientRect().left;
    if (forward ? end >= 0 : start > 0) {
      const previous = start > 1 ? view.value.lastIndexOf('\n', start - 2) + 1 : 0;
      const next = forward ? end + 1 : previous;
      return putCaret(section, { node: section.querySelector('.blank-line-text').firstChild, offset: next });
    }
    enterCaretHost(siblingHost(section, forward), forward, true);
    return true;
  }
  if (!vertical && field && (forward ? offset < field.value.length : offset > 0)) return false;
  if (!vertical && node.nodeType === Node.TEXT_NODE && (forward ? offset < node.length : offset > 0)) return false;
  const lines = new CaretLines(active.formula ? field : host, field);
  try {
    if (vertical) {
      const here = lines.caret(node, offset);
      verticalColumn ??= here.x;
      const next = here.row + (forward ? 1 : -1);
      if (lines.rows[next]) return putCaret(host, lines.point(next, verticalColumn));
    } else {
      const edge = lines.edge(forward);
      if (edge.node !== node || edge.offset !== offset) {
        if (!field || !active.listPart) return false;
        // At the end of a list run, the next visible run may still be in this item.
        const runs = [...new Set(lines.rows.flatMap(row => row.parts.map(p => p.node)))];
        const adjacent = runs[runs.indexOf(field) + (forward ? 1 : -1)];
        if (adjacent) return putCaret(host, { node: adjacent, offset: forward ? 0 : adjacent.length });
        return false;
      }
    }
    const next = siblingHost(host, forward);
    if (!next && forward && vertical && active.fence) { leaveCode(); return true; }
    return next ? enterCaretHost(next, forward, vertical) : true;
  } finally { lines.dispose(); }
}

function shortcutKey(event) {
  const symbols = { Backquote: '\x60', Comma: ',', Period: '.', Minus: '-', Slash: '/', Equal: '=', Semicolon: ';',
    BracketLeft: '[', BracketRight: ']', Backslash: '\\', Quote: "'" };
  const key = /^Digit\d$/.test(event.code) ? event.code.slice(-1) : symbols[event.code]
    ?? (event.key.length === 1 ? event.key.toUpperCase() : event.key);
  const keyNames = { ' ': 'Space', Escape: 'Esc', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right' };
  return [...(event.ctrlKey || event.metaKey ? ['Ctrl'] : []), ...(event.altKey ? ['Alt'] : []),
    ...(event.shiftKey ? ['Shift'] : []), keyNames[key] ?? key].join('+');
}
document.addEventListener('keydown', e => {
  if (!['ArrowUp','ArrowDown'].includes(e.key) || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) verticalColumn = null;
  if (e.keyCode === 229) return;
  if (e.isComposing) {
    if (active?.rich?.composition || composingField) {
      const bind = shortcuts[shortcutKey(e).toLowerCase()];
      if (e.key === 'Tab') {
        e.preventDefault();
        finishComposition();
      } else if ((e.ctrlKey || e.metaKey) && bind && Object.hasOwn(inlineDelimiters, bind)) {
        e.preventDefault();
        command(bind);
      }
    }
    return;
  }
  const check = e.target.closest?.('.check[role="checkbox"]');
  if (check && (e.key === ' ' || e.key === 'Enter') && !e.altKey && !e.ctrlKey && !e.metaKey) {
    e.preventDefault();
    toggleTask(check);
    return;
  }
  const deleting = e.key === 'Backspace' || e.key === 'Delete';
  const leavePair = !sourceMode && (e.key === 'Escape' || e.key.startsWith('Arrow') ||
    e.key === 'Tab' || e.key === 'Home' || e.key === 'End');
  if (!readOnly && (deleting || e.key === 'Enter' || leavePair) &&
      !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey &&
      cancelEmptyPair(e.key) && (!leavePair || e.key === 'Escape')) {
    e.preventDefault();
    return;
  }
  const cell = active?.region?.cell ?? active?.markCell;
  const typing = !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || e.key === 'Enter');
  if (deleting || typing) {
    const plan = tableSelectionPlan();
    if (plan) {
      e.preventDefault();
      replaceTableSelection(plan, deleting ? '' : e.key === 'Enter' ? '\n' : e.key);
      return;
    }
  }
  if (tableTools.shortcut(e, cell)) { e.preventDefault(); return; }
  if (cell && (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey))) {
    e.preventDefault();
    const table = cell.closest('table');
    const row = cell.parentElement.rowIndex, col = cell.cellIndex, width = table.rows[0].cells.length;
    const index = e.key === 'Tab' ? row * width + col + (e.shiftKey ? -1 : 1) : (row + 1) * width + col;
    const target = table.rows[Math.floor(index / width)]?.cells[index % width];
    if (target && !e.ctrlKey && !e.metaKey) {
      focusTableCell(target);
    } else if (index < 0) moveOutsideTable(cell, false, false);
    else leaveTable(table);
    return;
  }
  const bind = shortcuts[shortcutKey(e).toLowerCase()];
  if (bind && (bind !== 'tableDeleteRow' || tableTools.focusedCell(cell))) {
    e.preventDefault();
    // Commit the selection before the next keystroke. A paged preview needs
    // the host to select bytes outside the rendered window.
    if (!readOnly && (bind === 'selectAll' || Object.hasOwn(inlineDelimiters, bind))) command(bind);
    else send('requestCommand', { id: bind });
    return;
  }
  if (readOnly) return;
  if (arrowInTable(e, cell)) { e.preventDefault(); return; }
  if (deleting && deleteAcrossRun(e)) { e.preventDefault(); return; }
  if (!e.altKey && !e.metaKey && !e.ctrlKey && (e.key === 'Backspace' || e.key === 'Delete') && eraseDocumentSelection()) {
    e.preventDefault();
    return;
  }
  if (e.key === 'Backspace' && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey && backspaceRule()) {
    e.preventDefault();
    return;
  }
  if (active?.formula?.tagName === 'EQN' && e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
    e.preventDefault();
    leaveAfterBlock(logicalBlock(active.formula.closest('section.block')).end);
    return;
  }
  if (moveVisualCaret(e) || backspaceToList(e) || moveRenderedEdge(e) || enterBeforeSourceHeading(e)) { e.preventDefault(); return; }
  if (!sourceMode && !editorOptions.revealMarkupOnFocus && !active && !window.getSelection().isCollapsed &&
      !e.ctrlKey && !e.metaKey && !e.altKey && (e.key.length === 1 || ['Enter','Backspace','Delete'].includes(e.key))) {
    e.preventDefault();
    typeSelection(e.key === 'Enter' ? '\n' : e.key.length === 1 ? e.key : '');
    return;
  }
  if (!e.altKey && !e.ctrlKey && !e.metaKey && (e.key.length === 1 || e.key === 'Backspace') &&
      (e.target === area() || active?.rich?.root.contains(e.target) || e.target === paper || e.target === document.body)) {
    active?.rich?.capture();
    const input = area();
    const edit = pairedEdit(input?.value ?? '', input?.selectionStart ?? 0, input?.selectionEnd ?? 0, e.key, editorOptions);
    if (edit) {
      e.preventDefault();
      const field = input ?? ensureInput();
      if (!input) {
        const actual = pairedEdit(field.value, field.selectionStart, field.selectionEnd, e.key, editorOptions);
        if (actual) Object.assign(edit, actual);
        else { insertText(e.key); return; }
      }
      if ('text' in edit) field.setRangeText(edit.text, edit.start, edit.end);
      field.setSelectionRange(edit.first, edit.last);
      if ('text' in edit) syncInput();
      else if (active?.rich) active.rich.positions(rawIndex(active.rich.raw, edit.first), rawIndex(active.rich.raw, edit.last));
      return;
    }
  }
  if (sourceCodeKey(e)) { e.preventDefault(); return; }
  if (handleListKey(e)) { e.preventDefault(); return; }
  if (e.key === 'Enter' && !active?.rich && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && enterTypedFence()) {
    e.preventDefault();
    return;
  }
  if (active?.fence && (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey)))) {
    e.preventDefault();
    leaveCode();
    return;
  }
  if (active?.fence && e.key === 'Tab' && (!e.shiftKey || markdownOptions.codeOutdent)) {
    e.preventDefault();
    applyIndent(active.input, e.shiftKey);
    return;
  }
  if (active && e.key === 'Escape') {
    e.preventDefault();
    lastPosition = selectedPosition();
    if (model.blocks[active.index]?.blank) { editAt(lastPosition); return; }
    redraw();
    paper.focus({ preventScroll: true });
  } else if (!sourceMode && !active && !e.altKey && !e.metaKey && !e.ctrlKey &&
    (e.key.length === 1 || e.key === 'Enter') && !(e.target instanceof HTMLAnchorElement)) {
    e.preventDefault();
    editAt(lastPosition);
    insertText(e.key === 'Enter' ? '\n' : e.key);
  }
});

function copySelection(event) {
  if (!event.clipboardData || (readOnly && event.type === 'cut')) return;
  const cut = event.type === 'cut';
  const plan = cut && tableSelectionPlan();
  if (plan?.blocked) { event.preventDefault(); return; }
  const selection = window.getSelection();
  const input = area();
  let start, end, html, tableText, partialTable = false;
  let prefix = '', suffix = '';
  if (selection.rangeCount && !selection.isCollapsed && paper.contains(selection.anchorNode) &&
      paper.contains(selection.focusNode) && document.activeElement !== input) {
    const range = selection.getRangeAt(0);
    const container = document.createElement('div');
    container.append(range.cloneContents());
    html = container.innerHTML;
    function boundary(node, offset, last) {
      const el = (node.nodeType === 1 ? node : node.parentElement)?.closest('section.block');
      if (!el) return node === paper ? (last ? doc.text.length : 0) : null;
      const span = document.createRange();
      span.selectNodeContents(el);
      if (last) span.setStart(node, offset); else span.setEnd(node, offset);
      let atEdge = !span.toString();
      const blockEdge = logicalBlock(el)[last ? 'end' : 'start'];
      if (node.nodeType !== Node.TEXT_NODE) {
        if (atEdge && node === el) return blockEdge;
        let child = node.childNodes[last ? offset - 1 : offset];
        if (child?.nodeType === Node.ELEMENT_NODE) {
          const block = logicalBlock(el);
          const atom = inlineSpan(el, doc.text.slice(block.start, block.end), child);
          if (atom?.atom) return block.start + (last ? atom.last : atom.first);
        }
        while (child && child.nodeType !== Node.TEXT_NODE) child = last ? child.lastChild : child.firstChild;
        if (child) { node = child; offset = last ? child.length : 0; }
      }
      const edge = documentSelectionEdge(node, offset, last);
      if (!edge?.node || edge.root.matches('td,th')) return atEdge ? blockEdge : edge?.position;
      let pos = edge.position;
      const other = last ? range.startContainer : range.endContainer;
      // Reuse the parser's actual markers, including nested HTML, link
      // destinations and arbitrary backtick lengths with their padding.
      for (let inline = node.parentElement; inline && inline !== edge.root; inline = inline.parentElement) {
        if (!inline.matches(editableMarks + ',a')) continue;
        const mark = inlineSpan(edge.root, edge.raw, inline);
        if (!mark || mark.first >= mark.inner || mark.last <= mark.insideEnd) continue;
        if (inline.contains(other)) {
          const rest = document.createRange();
          rest.selectNodeContents(inline);
          if (last) rest.setEnd(other, range.startOffset); else rest.setStart(other, range.endOffset);
          if (rest.toString() || rest.cloneContents().querySelector('img,br,eq')) {
            atEdge = false;
            break; // A substring of a single run should have no unmatched marker.
          }
        }
        if (pos === edge.base + (last ? mark.insideEnd : mark.inner))
          pos = edge.base + (last ? mark.last : mark.first);
        else if (!inline.contains(other)) {
          // The selection crosses a style boundary. Balance only the copy,
          // without extending the deletion range of a cut operation.
          if (last) suffix += edge.raw.slice(mark.insideEnd, mark.last);
          else prefix = edge.raw.slice(mark.first, mark.inner) + prefix;
        }
      }
      return atEdge ? blockEdge : pos;
    }
    start = boundary(range.startContainer, range.startOffset, false);
    end = boundary(range.endContainer, range.endOffset, true);
    const [left, right] = tableCopyEdges(range);
    const tables = [...new Set([left?.table, right?.table].filter(Boolean))];
    if (tables.length && start != null && end != null) {
      const chunks = [];
      let cursor = start, stop = end;
      for (const table of tables) {
        const bounds = tableBounds(table);
        if (!bounds) continue;
        const rowEnd = contentEnd(doc.text, bounds.start, bounds.end);
        if (left?.table === table) cursor = bounds.start;
        if (right?.table === table) stop = rowEnd;
        chunks.push(doc.text.slice(cursor, bounds.start));
        const partial = (left?.table === table && !left.complete) || (right?.table === table && !right.complete);
        partialTable ||= partial;
        chunks.push(partial ? selectedCellText(table, range) : doc.text.slice(bounds.start, rowEnd));
        cursor = rowEnd;
      }
      if (chunks.length) tableText = chunks.join('') + doc.text.slice(cursor, stop);
    }
  } else {
    if (event.target instanceof HTMLInputElement && event.target !== input) return;
    start = selectedPosition(); end = selectedPosition(true);
    if (!sourceMode && active?.region?.cell && input?.selectionStart < input?.selectionEnd) {
      partialTable = true;
      tableText = input.value.slice(input.selectionStart, input.selectionEnd);
    }
  }
  if (plan) { start = plan.left.position; end = plan.right.position; }
  if (start == null || end == null || end < start) return;
  if (start === end) {
    if (readOnly || !editorOptions.copyLine) return;
    if (cut && !sourceMode && (active?.region?.cell || active?.markCell || tableCellAt(model, paper, start))) {
      event.preventDefault();
      return;
    }
    [start, end] = logicalLine(doc.text, start);
    if (start === end) return;
  }
  const raw = prefix + doc.text.slice(start, end) + suffix;
  let plain = raw;
  if (!sourceMode && !copyingMarkdown && !(active?.fence && !html)) {
    const rendered = document.createElement('div');
    rendered.innerHTML = html ?? layout(raw, context).blocks.map(block => block.html()).join('\n');
    if (!editorOptions.copyMarkdown) {
      plain = html ? selection.toString() : [...rendered.children].map(el => el.textContent).join('\n');
      if (/(?:\r\n|\r|\n)$/.test(raw) && !plain.endsWith('\n')) plain += '\n';
    }
    if (!partialTable) event.clipboardData.setData('text/html', clipboardHtml(rendered.innerHTML));
  }
  event.clipboardData.setData('text/plain', tableText != null && (copyingMarkdown || editorOptions.copyMarkdown || active?.region?.cell && !html)
    ? prefix + tableText + suffix : plain);
  event.preventDefault();
  if (event.type === 'cut' && !readOnly) {
    if (plan) { replaceTableSelection(plan, ''); return; }
    if (eraseDocumentSelection()) return;
    if (active?.region?.cell && input?.selectionStart < input?.selectionEnd) { typeSelection(''); return; }
    if (!sourceMode && !editorOptions.revealMarkupOnFocus && !active?.fence && !active?.region && !active?.listPart) {
      editAt(start, end);
      if (active?.rich) { typeSelection(''); return; }
    }
    if (doc.replace(start, end, '')) { editAt(start); changed(); }
  }
}
document.addEventListener('copy', copySelection);
document.addEventListener('cut', copySelection);

document.addEventListener('paste', e => {
  if (readOnly) { e.preventDefault(); return; }
  const remote = pastedImageUrl(e.clipboardData);
  if (remote) {
    e.preventDefault(); send('pasteImageUrl', { url: remote }); return;
  }
  const items = [...(e.clipboardData?.items || [])];
  const item = items.find(i => i.kind === 'file' && /^image\//.test(i.type));
  if (!item) {
    // Empty or non-text clipboard formats are not deletion commands.
    const text = e.clipboardData?.getData('text/plain');
    if (!text) { e.preventDefault(); return; }
    if (!area() || active?.rich) { e.preventDefault(); typeSelection(text); }
    return;
  }
  e.preventDefault();
  const file = item.getAsFile();
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => send('pasteImage', { name: file.name || 'image.png', data: reader.result.split(',')[1] });
  reader.readAsDataURL(file);
});

// KaTeX can break after operators, but a fraction or a matrix is indivisible.
// Fit only an oversized group, leaving other equations and body type unchanged.
function fitPrintMath() {
  const sizes = [];
  for (const formula of print.querySelectorAll('.katex-display,eq')) {
    const width = formula.clientWidth;
    if (!width || formula.scrollWidth <= width) continue;
    for (const group of formula.querySelectorAll('.katex-html > .katex-base')) {
      const natural = group.getBoundingClientRect().width;
      if (natural > width) sizes.push([group, Math.max(1, width - 3) / natural]);
    }
  }
  for (const [group, size] of sizes) group.style.fontSize = size + 'em';
}

let htmlSections;
async function prepareExport(token, baseUrl, htmlDestination) {
  finishComposition();
  cancelEmptyPair('export');
  const outline = htmlDestination && (context.segmented ? (htmlSections ??= htmlOutline(context)) : htmlOutline(context));
  const printed = layout(doc.text, outline ? { ...context, htmlOutline: outline } : context);
  print.replaceChildren(...printed.blocks.map((block, i) => section(block, i, block.html(), true)));
  if (htmlDestination) {
    document.body.classList.add('preparing-print');
    await enhanceMarkdown(print, true);
    send('htmlReady', { token, html: await plainHtml(print, baseUrl, htmlDestination) });
    return;
  }
  // A segment made up only of references, comments or hidden document
  // properties must not add a blank sheet between two visible chapters.
  if (context.segmented && ![...print.children].some(section =>
      !section.querySelector(':scope > .metadata:not([open])') &&
      (section.childElementCount || section.textContent.trim()))) {
    send('exportReady', { token, missing: [], empty: true });
    return;
  }
  for (const heading of print.querySelectorAll('[id]')) heading.id = 'print-' + heading.id;
  for (const link of print.querySelectorAll('a[href]')) {
    const href = link.getAttribute('href');
    if (href.startsWith('#')) link.setAttribute('href', '#print-' + href.slice(1));
    else if (baseUrl) {
      try { link.href = new URL(href.replace(/\\/g, '/'), baseUrl).href; } catch { /* Keep the original link. */ }
    }
  }
  document.body.classList.add('preparing-print');
  await enhanceMarkdown(print, true);
  // Force offscreen print layout before fonts.ready so math fonts start loading.
  void print.offsetHeight;
  const images = [...print.querySelectorAll('img')];
  let timer;
  await Promise.race([Promise.all([document.fonts.ready, ...images.map(img => img.decode().catch(() => {}))]),
    new Promise(resolve => { timer = setTimeout(resolve, 12000); })]);
  clearTimeout(timer);
  fitPrintMath();
  const missing = images.filter(img => !img.complete || !img.naturalWidth).map(img => img.dataset.originalSrc || img.alt || img.src);
  send('exportReady', { token, missing: [...new Set(missing)] });
}

function settings(data) {
  if (data.shortcuts) {
    const entries = Object.entries(data.shortcuts);
    shortcuts = Object.fromEntries(entries.map(([k, v]) => [k.toLowerCase(), v]));
    tableTools.setDeleteKey(entries.find(([, id]) => id === 'tableDeleteRow')?.[0]);
  }
}
settings({ shortcuts });
bridge?.addEventListener('message', ({ data }) => {
  if (['goto', 'preferences', 'insert', 'insertImage', 'insertTable', 'tableDimensions', 'moveSnapshot'].includes(data.type))
    finishComposition();
  switch (data.type) {
    case 'exportContext': htmlSections = null; context = { ...exportContext(data), segmented: data.segmented === true, equationOffset: 0 }; break;
    case 'saved': {
      if (saveCandidate === null) break;
      const snapshot = saveCandidate;
      savedText = snapshot.text;
      saveCandidate = null;
      if (data.changes) relocateDocument(snapshot, data.changes, data.history);
      send('change', { modified: doc.text !== savedText });
      break;
    }
    case 'load':
      emptyPair = null;
      exitedEmphasis = null;
      viewport?.dispose();
      viewport = null;
      clearTimeout(outlineTimer);
      doc.load(data.text ?? '', data.defaultEol ?? '\n');
      savedText = doc.text;
      saveCandidate = null;
      lastOutline = '';
      lastPosition = 0;
      readOnly = Boolean(data.readOnly);
      taskPage = readOnly && Number.isSafeInteger(data.taskPage) ? data.taskPage : null;
      windowSyntax = taskPage !== null ? data.syntax : null;
      pendingResize = null;
      hasEarlierPage = !!data.pageStart && data.pageStart !== '0';
      hasLaterPage = data.pageEnd != null && data.pageEnd !== data.documentSize;
      source.readOnly = readOnly;
      sourceMode = Boolean(data.source);
      redraw();
      if (!readOnly && !doc.text) editAt(0);
      window.scrollTo(0, 0);
      viewport = pageViewport(paper, model, data, send);
      if (sourceMode) source.scrollTop = 0;
      send('mode', { source: sourceMode });
      break;
    case 'pageScroll': viewport?.scroll(data.direction, data.page === true); break;
    case 'moveSnapshot':
    case 'saveSnapshot':
    case 'snapshot': {
      syncInput();
      if (data.type !== 'snapshot') cancelEmptyPair('save');
      let text = doc.text;
      if (active?.rich?.composition) {
        const { rich, start, end } = active;
        const { start: first, end: last, text: draft } = rich.composition;
        const { gap, suffix } = inputSeparators(rawIndex(rich.raw, first), rawIndex(rich.raw, last), draft);
        text = text.slice(0, start) + gap + rich.snapshot(draft) + suffix + text.slice(end);
      }
      if (data.type !== 'snapshot') {
        saveCandidate = { text, undo: doc.undoStack.at(-1), redo: doc.redoStack.at(-1) };
      }
      const history = data.type === 'moveSnapshot' && text === doc.text && doc.beforeComposition === null
        ? doc.relocationHistory() : undefined;
      send('snapshot', { token: data.token, text, history });
      break;
    }
    case 'settings': settings(data); break;
    case 'preferences': {
      const previous = editorOptions.revealMarkupOnFocus;
      const start = selectedPosition(), end = selectedPosition(true);
      if (data.editor) Object.assign(editorOptions, data.editor);
      if (previous !== editorOptions.revealMarkupOnFocus && active && !active.region && !active.fence && !active.listPart) editAt(start, end);
      applyMarkdownSettings(data.markdown);
      break;
    }
    case 'theme': applyTheme(data.theme, data.nightMode === true); break;
    case 'sidebarInset': setSidebarInset(data.pixels, data.duration); break;
    case 'command': command(data.id); break;
    case 'goto': navigateLine(data.line); break;
    case 'contextClosed': if (data.session === contextSession) contextSession = 0; break;
    case 'insert': if (!readOnly) typeSelection(data.text); break;
    case 'insertImage': insertImage(data.url); break;
    case 'insertTable':
      if (!readOnly && Number.isInteger(data.columns) && Number.isInteger(data.rows) &&
          data.columns > 0 && data.rows > 0 && data.columns * data.rows <= 16384)
        insertBlock('table', data);
      break;
    case 'tableDimensions': {
      if (pendingResize?.token !== data.token) break;
      const { cell } = pendingResize;
      pendingResize = null;
      if (Number.isInteger(data.columns) && Number.isInteger(data.rows) && data.columns > 0 &&
          data.rows > 0 && data.columns * data.rows <= 16384) tableAction('resize', cell, data);
      break;
    }
    case 'export': prepareExport(data.token, data.baseUrl)
      .catch(error => send('exportReady', { token: data.token, error: String(error.message || error) })); break;
    case 'exportHtml': prepareExport(data.token, data.baseUrl, data.outputUrl)
      .catch(error => send('htmlReady', { token: data.token, error: String(error.message || error) })); break;
    case 'exportEnd':
      if (context.segmented) context.equationOffset += print.querySelectorAll('eqn[data-equation]').length;
      document.body.classList.remove('preparing-print');
      print.replaceChildren();
      break;
  }
});
styleMarkdown();
applyTheme(window.__editorAppearance?.theme, window.__editorAppearance?.nightMode === true);
redraw();
send('ready');
