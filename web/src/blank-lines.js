// Keep editable whitespace that the Markdown parser deliberately drops. One
// text node represents an entire run, including files with many blank lines.
export function withBlankLines(model) {
  const { text, offsets, blocks } = model;
  const output = [];
  let nextLine = 0;
  const lineEnd = line => {
    const next = offsets[line + 1];
    if (next === undefined) return text.length;
    return next - (text.slice(next - 2, next) === '\r\n' ? 2 : 1);
  };
  const gap = (stop, separator) => {
    let run = -1;
    for (let line = nextLine; line <= stop; line++) {
      if (line < stop && !text.slice(offsets[line], lineEnd(line)).trim()) {
        if (separator) { separator = false; continue; }
        if (run < 0) run = line;
      } else if (run >= 0) {
        const start = offsets[run], end = lineEnd(line - 1);
        output.push({ start, end, line: run, last: line, blank: true,
          html: () => '<div class="blank-line-text">' + text.slice(start, end) + '<br></div>' });
        run = -1;
      }
    }
  };
  for (const block of blocks) {
    gap(block.line, nextLine > 0);
    output.push(block);
    nextLine = block.last;
  }
  gap(offsets.length, false);
  return output;
}
