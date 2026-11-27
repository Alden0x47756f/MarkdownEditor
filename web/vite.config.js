import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readmeLicense } from '../scripts/readme-license.mjs';

const katexModule = fileURLToPath(new URL('./node_modules/katex/dist/katex.mjs', import.meta.url));

// The Windows rendering engine supports WOFF2. Leave earlier parallel font
// formats out of the package, and share one KaTeX instance with the TeX plugin.
const compactFonts = {
  name: 'webview-fonts',
  enforce: 'pre',
  transform(source, id) {
    if (!id.endsWith('/katex/dist/katex.min.css')) return;
    return source.replace(/src:([^;}]+)/g, (original, sources) => {
      const font = sources.split(',').find(src => src.includes('.woff2'));
      return font ? 'src:' + font : original;
    });
  },
};

function notices() {
  return {
    name: 'bundled-notices',
    generateBundle() {
      const packages = JSON.parse(readFileSync('package-lock.json', 'utf8')).packages;
      const parts = [];
      for (const [directory, data] of Object.entries(packages)) {
        if (!directory || data.dev || !existsSync(directory)) continue;
        const names = readdirSync(directory).filter(name => /^(?:licen[cs]e|copying|notice|third[-_]?party[-_]?notices?)(?:[.-].*)?$/i.test(name));
        if (!names.length) parts.push(directory + ' ' + data.version + '\n\n' + readmeLicense(directory));
        for (const name of names) {
          parts.push(directory.replace(/^node_modules\//, '') + ' ' + data.version + '\n\n' + readFileSync(join(directory, name), 'utf8'));
        }
      }
      this.emitFile({ type: 'asset', fileName: 'THIRD-PARTY.txt', source: parts.join('\n\n────────\n\n') });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [compactFonts, notices()],
  resolve: { alias: [{ find: /^katex$/, replacement: katexModule }] },
  build: { target: 'es2021', assetsInlineLimit: 0 },
});
