import { markdownOptions as prefs } from './markdown-options.js';

export function numberCode(body, text, wrap = prefs.codeWrap) {
  let gutter = body.querySelector('.code-gutter');
  if (!prefs.codeNumbers) { gutter?.remove(); return; }
  if (!gutter) {
    gutter = document.createElement('span');
    gutter.className = 'code-gutter';
    gutter.setAttribute('aria-hidden', 'true');
    body.prepend(gutter);
  }
  const rows = text.replace(/\n$/, '').split('\n');
  gutter.replaceChildren(...rows.map((row, i) => {
    const line = document.createElement('span');
    line.dataset.line = i + 1;
    // Mirror logical row height only when wrapping; labels remain outside
    // selectable code and follow the same breaks in preview and edit mode.
    // Generated content mirrors wrapping without adding text to DOM ranges.
    if (wrap) line.dataset.mirror = row || '\u200b';
    return line;
  }));
  body.style.setProperty('--gutter-digits', String(rows.length).length);
}

export function codeTab(input, outdent, wholeLines = false, width = [0, 2, 4, 8].includes(prefs.codeIndent) ? prefs.codeIndent : 4) {
  const indent = width === 0 ? '\t' : ' '.repeat(width);
  const { value, selectionStart: a, selectionEnd: z } = input;
  if (!wholeLines && !outdent && (a === z || !value.slice(a, z).includes('\n'))) {
    return { start: a, end: z, text: indent, caret: a + indent.length, selection: a + indent.length };
  }
  const start = a ? value.lastIndexOf('\n', a - 1) + 1 : 0;
  let end = value.indexOf('\n', z > a && value[z - 1] === '\n' ? z - 1 : z);
  if (end < 0) end = value.length;
  const changes = [];
  let pos = start;
  const rows = value.slice(start, end).split('\n').map(line => {
    const remove = outdent ? (line[0] === '\t' ? 1 : Math.min(/^ */.exec(line)[0].length, indent === '\t' ? 4 : indent.length)) : 0;
    changes.push({ pos, remove });
    pos += line.length + 1;
    return outdent ? line.slice(remove) : indent + line;
  });
  const map = index => index + changes.reduce((delta, edit) => index < edit.pos ? delta
    : delta + (outdent ? -Math.min(index - edit.pos, edit.remove) : indent.length), 0);
  return { start, end, text: rows.join('\n'), caret: map(a), selection: map(z) };
}
