import mermaidScript from 'mermaid/dist/mermaid.min.js?url';
import mathScript from 'mathjax/es5/tex-svg-full.js?url';
import { markdownOptions } from './markdown-options.js';

const scripts = new Map();
function loadScript(src) {
  if (!scripts.has(src)) scripts.set(src, new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.onload = resolve;
    script.onerror = () => { scripts.delete(src); reject(new Error('无法加载本地图形组件')); };
    script.src = src;
    document.head.append(script);
  }));
  return scripts.get(src);
}

let mathReady;
export function getMathEngine() {
  if (!mathReady) {
    window.MathJax = { startup: { typeset: false }, options: { enableMenu: false },
      tex: { packages: ['base', 'ams', 'newcommand', 'physics'], maxBuffer: 32 * 1024 },
      svg: { fontCache: 'none' } };
    mathReady = loadScript(mathScript).then(() => window.MathJax.startup.promise).catch(error => {
      mathReady = null;
      throw error;
    });
  }
  return mathReady;
}

function chartText(language, raw) {
  if (language === 'mermaid') return raw;
  if (language === 'sequence') {
    const rows = raw.split('\n').map(line => line.replace(/^\s*Title:\s*(.*)/i, (_, s) => 'title ' + s)
      .replace(/(\S)\s*(--?>)\s*(?=[^:]+:)/, (_, a, arrow) => a + (arrow === '-->' ? '-->>' : '->>')));
    return 'sequenceDiagram\n' + rows.join('\n');
  }
  if (/^\s*(?:flowchart|graph)\s/.test(raw)) return raw;
  // Translate flowchart.js node declarations and chains into Mermaid edges.
  const result = ['flowchart TD'];
  const shapes = { start: ['([', '])'], end: ['([', '])'], operation: ['[', ']'], condition: ['{', '}'],
    inputoutput: ['[/', '/]'], subroutine: ['[[', ']]'], parallel: ['{','}'] };
  for (const row of raw.split('\n').map(s => s.trim()).filter(Boolean)) {
    const node = /^([\w-]+)\s*=>\s*(\w+)\s*:\s*(.*)$/.exec(row);
    if (node) {
      const shape = shapes[node[2]] || shapes.operation;
      const label = node[3].split(/:\s*>|\|/)[0].replaceAll('"', '#quot;');
      result.push(node[1] + shape[0] + '"' + label + '"' + shape[1]);
      continue;
    }
    const chain = row.split(/\s*->\s*/).map(part => /^([\w-]+)(?:\(([^)]*)\))?$/.exec(part));
    if (chain.length < 2 || chain.some(part => !part)) throw new Error('无法解析流程图连线');
    for (let i = 1; i < chain.length; i++) {
      const label = (chain[i - 1][2] || '').split(',')[0].trim();
      result.push(chain[i - 1][1] + (/^(?:yes|no|true|false)$/i.test(label) ? ' -->|' + label + '| ' : ' --> ') + chain[i][1]);
    }
  }
  return result.join('\n');
}

let serial = 0;
let pendingChart = Promise.resolve();
function drawChart(node, night) {
  const theme = markdownOptions.diagramTheme === 'auto' ? night ? 'dark' : 'neutral' : markdownOptions.diagramTheme;
  pendingChart = pendingChart.then(async () => {
    if (!node.isConnected) return;
    try {
      await loadScript(mermaidScript);
      if (!node.isConnected) return;
      const api = window.mermaid;
      api.initialize({ startOnLoad: false, securityLevel: 'strict', suppressErrorRendering: true, theme,
        htmlLabels: false, flowchart: { htmlLabels: false }, maxTextSize: 50000 });
      const raw = node.parentElement.querySelector('.code-body code').textContent;
      const chart = chartText(node.dataset.chart, raw);
      const output = await api.render('md-chart-' + (++serial), chart);
      if (!node.isConnected) return;
      node.innerHTML = output.svg;
      node.classList.add('complete');
    } catch (error) {
      // Preserve the original editable fence when the author is midway through
      // an expression or the diagram exceeds the renderer's supported syntax.
      node.title = String(error.message || error).split('\n')[0];
    }
  });
  return pendingChart;
}

let observer;
export async function enhanceMarkdown(root, forPrint = false, incremental = false) {
  const diagrams = [...root.querySelectorAll(incremental ? '[data-chart]:not(.complete)' : '[data-chart]')];
  if (!forPrint) {
    observer?.disconnect();
    if (diagrams.length) {
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) {
          observer.unobserve(entry.target);
          drawChart(entry.target.querySelector('[data-chart]'), document.documentElement.dataset.night === 'true');
        }
      }, { rootMargin: '200px' });
      diagrams.forEach(node => observer.observe(node.parentElement));
    }
  }
  const chartsDone = forPrint ? Promise.all(diagrams.map(node => drawChart(node, false))) : null;
  const formulas = [...root.querySelectorAll('[data-tex]')];
  if (formulas.length && markdownOptions.physics) {
    // Ordinary formulas use the existing KaTeX engine. Load the separate
    // physics typesetter only for a document that actually requests it.
    await getMathEngine().then(() => {
      for (const node of formulas) {
        if (!node.isConnected || !markdownOptions.physics || (incremental && node.querySelector('mjx-container'))) continue;
        const result = window.MathJax.tex2svg(node.dataset.tex, { display: node.tagName === 'EQN' });
        node.replaceChildren(result);
      }
    }).catch(() => {});
  }
  await chartsDone;
}
