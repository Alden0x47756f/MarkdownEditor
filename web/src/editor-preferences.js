export const editorOptions = {
  revealMarkupOnFocus: false,
  indent: 2, alignIndent: false, pairBrackets: true, pairMarkdown: false,
  copyMarkdown: true, copyLine: false, lineEnding: 'CRLF',
};

export function spacedMarker(symbol, options = editorOptions) {
  return symbol + ' '.repeat(options.alignIndent ? options.indent - symbol.length % options.indent : 1);
}

const punctuation = new Map(['()', '[]', '{}', '""', "''", '（）', '【】', '《》', '“”', '‘’', '「」', '『』']
  .map(pair => [pair[0], pair[1]]));
const markdown = new Map(['*', '_', '~', '\x60', '$', '='].map(mark => [mark, mark]));

export function pairedEdit(value, start, end, key, options = editorOptions) {
  const left = value[start - 1], right = value[end];
  const closeFor = ch => (options.pairBrackets && punctuation.get(ch)) || (options.pairMarkdown && markdown.get(ch));
  if (key === 'Backspace') {
    if (start !== end || !right || closeFor(left) !== right) return null;
    return { start: start - 1, end: end + 1, text: '', first: start - 1, last: start - 1 };
  }
  if (key.length !== 1) return null;
  const close = closeFor(key);
  const isQuote = key === '"' || key === "'";
  if (start === end && key === right && (close || (options.pairBrackets && [...punctuation.values()].includes(key))))
    return { first: end + 1, last: end + 1 };
  if (!close || (start === end && isQuote && left && /[\p{L}\p{N}]/u.test(left))) return null;
  if (start === end && right && /[\p{L}\p{N}]/u.test(right)) return null;
  if (left === '\\' && start === end) return null;
  return { start, end, text: key + value.slice(start, end) + close, first: start + 1, last: end + 1 };
}

export function logicalLine(text, offset) {
  let start = offset, end = offset;
  while (start > 0 && text[start - 1] !== '\r' && text[start - 1] !== '\n') start--;
  while (end < text.length && text[end] !== '\r' && text[end] !== '\n') end++;
  if (end < text.length) end += text.startsWith('\r\n', end) ? 2 : 1;
  return [start, end];
}
