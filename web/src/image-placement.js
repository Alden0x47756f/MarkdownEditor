// A delimiter has no editable inline text. Put the image beside its block
// and keep the original source intact.
export function imagePlacement(text, at, parsed, eol) {
  const start = at === 0 ? 0 : Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1;
  const line = /^[^\n\r]*/.exec(text.slice(start))[0];
  const block = parsed.blocks.find(b => b.start <= at && at <= b.end);
  let boundary;
  if (block) {
    const raw = text.slice(block.start, block.end);
    const syntax = block.type === 'hr' || block.type === 'metadata' || block.type?.startsWith('math_block') ||
      /^\[toc\]$/i.test(raw.trim()) || (block.type === 'heading_open' && /^\s*(?:=+|-+)\s*$/.test(line)) ||
      (block.type === 'table_open' && /^[\s|:-]+$/.test(line) && line.includes('-'));
    if (syntax) boundary = block.end;
    else if (block.type === 'heading_open' && start === block.start &&
        at < start + (/^ {0,3}#{1,6}[ \t]+/.exec(line)?.[0].length || 0)) boundary = block.start;
    else if (block.type === 'fence') {
      const marker = /^ {0,3}(`{3,}|~{3,})/.exec(raw)?.[1];
      if (marker && (start === block.start || /^ {0,3}(?:`{3,}|~{3,})[ \t]*$/.test(line))) {
        const lines = raw.split(/\r\n?|\n/), footer = lines.at(-1).trim();
        boundary = lines.length > 1 && footer.startsWith(marker) && [...footer].every(c => c === marker[0])
          ? block.end : block.start;
      }
    }
  }
  if (boundary != null) {
    const before = text.slice(0, boundary).replace(/\r\n?/g, '\n'), after = text.slice(boundary).replace(/\r\n?/g, '\n');
    const left = !before || /\n[ \t]*\n$/.test(before) ? '' : before.endsWith('\n') ? eol : eol + eol;
    const right = !after || /^\n[ \t]*\n/.test(after) ? '' : after.startsWith('\n') ? eol : eol + eol;
    return { at: boundary, left, right };
  }
  // An image directly above --- would turn into a Setext heading.
  if (!line.trim() && /^(?:\r\n|[\r\n]) {0,3}-{3,}[ \t]*(?:\r\n|[\r\n]|$)/.test(text.slice(start + line.length)))
    return { at, left: '', right: eol };
  return null;
}
