export const markdownOptions = {
  strict: true,
  headingStyle: 'atx',
  bulletMarker: '-',
  orderedStyle: 'increment',
  autoLinks: true,
  inlineMath: true,
  subscript: false,
  superscript: false,
  highlight: false,
  alerts: true,
  diagrams: true,
  diagramTheme: 'auto',
  codeNumbers: false,
  codeWrap: false,
  codeOutdent: false,
  codeIndent: 4,
  codeLanguage: '',
  languageWhen: 'typed',
  mathBrackets: true,
  mathFence: true,
  physics: false,
  legacyMath: false,
  mathNumbers: 'none',
  mathClipboard: 'svg',
  firstLineIndent: false,
  showBr: true,
  editWhitespace: 'preserve',
  printWhitespace: 'preserve',
};

export function updateMarkdownOptions(values) {
  if (!values) return false;
  let changed = false;
  for (const key of Object.keys(markdownOptions)) {
    if (Object.hasOwn(values, key) && typeof values[key] === typeof markdownOptions[key]
        && values[key] !== markdownOptions[key]) {
      markdownOptions[key] = values[key];
      changed = true;
    }
  }
  return changed;
}

export function fenceLanguage(origin) {
  const { codeLanguage, languageWhen } = markdownOptions;
  return (languageWhen === 'always' || languageWhen === origin) && /^[\p{L}\p{N}_+#.-]{1,64}$/u.test(codeLanguage) ? codeLanguage : '';
}

export function clipboardHtml(html, svgEngine = null) {
  if (!html.includes('data-tex') && !html.includes('code-gutter')) return html;
  const fragment = document.createElement('template');
  fragment.innerHTML = html;
  for (const gutter of fragment.content.querySelectorAll('.code-gutter')) gutter.remove();
  for (const formula of fragment.content.querySelectorAll('[data-tex]')) {
    const tex = formula.dataset.tex;
    const block = formula.tagName === 'EQN';
    let math = formula.querySelector('math')?.cloneNode(true);
    if (!math && markdownOptions.mathClipboard === 'mathml' && window.MathJax?.tex2mml) {
      const markup = window.MathJax.tex2mml(tex, { display: block });
      math = new DOMParser().parseFromString(markup, 'application/xml').documentElement;
    }
    if (markdownOptions.mathClipboard === 'tex') {
      const delimiter = block ? '$$' : '$';
      formula.replaceWith(document.createTextNode(delimiter + tex + delimiter));
    } else if (markdownOptions.mathClipboard === 'mathml' && math) {
      formula.replaceWith(math);
    } else if (svgEngine || markdownOptions.physics && window.MathJax?.tex2svg) {
      try {
        const svg = (svgEngine || window.MathJax).tex2svg(tex, { display: block }).querySelector('svg');
        svg.setAttribute('aria-label', tex);
        formula.replaceWith(svg);
      } catch { if (math) formula.replaceWith(math); }
    } else if (math) {
      // Copy may occur before the optional SVG typesetter has loaded. Embed
      // native MathML in a standalone SVG, retaining the measured dimensions.
      const measure = math.cloneNode(true);
      measure.style.cssText = 'position:fixed;left:-10000px;top:0';
      document.body.append(measure);
      const rect = measure.getBoundingClientRect();
      measure.remove();
      const ns = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(ns, 'svg'), body = document.createElementNS(ns, 'foreignObject');
      svg.setAttribute('width', String(Math.ceil(rect.width) + 2));
      svg.setAttribute('height', String(Math.ceil(rect.height) + 2));
      body.setAttribute('width', '100%');
      body.setAttribute('height', '100%');
      body.append(math);
      svg.append(body);
      formula.replaceWith(svg);
    }
  }
  return fragment.innerHTML;
}
