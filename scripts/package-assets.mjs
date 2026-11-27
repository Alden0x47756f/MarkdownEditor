import {
  copyFileSync, cpSync, existsSync, readdirSync, readFileSync,
  statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readmeLicense } from './readme-license.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const [stageArg, goRoot, dotnetRoot] = process.argv.slice(2);
const stage = resolve(stageArg);
const web = join(root, 'web');
const noticeSource = join(root, 'scripts', 'notices');
const notices = [];
copyFileSync(join(root, 'LICENSE'), join(stage, 'LICENSE'));
const readJson = path => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const noticeFile = /^(?:licen[cs]e|copying|notice|third[-_]?party[-_]?notices?)(?:[.-].*)?$/i;

function notice(label, path) {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').trim();
  notices.push(label + '\n\n' + text);
}

function noticesIn(label, dir) {
  const names = readdirSync(dir).filter(name => noticeFile.test(name) && statSync(join(dir, name)).isFile()).sort();
  if (names.length === 0) notices.push(label + '\n\n' + readmeLicense(dir));
  for (const name of names) notice(label + ' — ' + name, join(dir, name));
}

// Package the local renderer including its WOFF2 fonts. The Vite notice
// generated for standalone web builds is superseded by the combined notice.
cpSync(join(web, 'dist'), join(stage, 'web'), {
  recursive: true,
  filter: path => !path.endsWith('THIRD-PARTY.txt'),
});
const packages = readJson(join(web, 'package-lock.json')).packages;
for (const [dir, pkg] of Object.entries(packages)) {
  if (!dir || pkg.dev || !existsSync(join(web, dir))) continue;
  const name = dir.replace(/^node_modules\//, '');
  noticesIn(name + ' ' + pkg.version, join(web, dir));
}
notice('KaTeX bundled fonts (SIL Open Font License 1.1)', join(noticeSource, 'KaTeX-fonts-LICENSE.txt'));

// PDFsharp ships tools for authoring charts, signing documents, QA and examples.
// Our PDF page importer uses PdfSharp.dll and its System and Shared assemblies.
const depsFile = join(stage, 'MarkdownEditor.deps.json');
const deps = readJson(depsFile);
const pdfKey = 'PDFsharp/6.2.4';
const target = deps.targets[deps.runtimeTarget.name];
if (!target[pdfKey]) throw new Error('Verify PDFsharp licenses and optional assemblies for this version.');
const optional = new Set([
  'PdfSharp.BarCodes.dll', 'PdfSharp.Charting.dll', 'PdfSharp.Cryptography.dll',
  'PdfSharp.Quality.dll', 'PdfSharp.Snippets.dll', 'PdfSharp.WPFonts.dll',
]);
for (const asset of Object.keys(target[pdfKey].runtime)) {
  const name = asset.split('/').at(-1);
  if (optional.has(name)) {
    unlinkSync(join(stage, name));
    delete target[pdfKey].runtime[asset];
  }
}
writeFileSync(depsFile, JSON.stringify(deps, null, 2) + '\n');

const restore = readJson(join(root, 'desktop', 'obj', 'project.assets.json'));
for (const [key, lib] of Object.entries(restore.libraries).sort()) {
  if (lib.type !== 'package') continue;
  if (key === pdfKey) {
    notice(pdfKey + ' — https://github.com/empira/PDFsharp/tree/v6.2.4', join(noticeSource, 'PDFsharp-6.2.4-LICENSE.txt'));
    notice('BigGustave (embedded in PDFsharp 6.2.4)', join(noticeSource, 'BigGustave-LICENSE.txt'));
    continue;
  }
  if (key === 'Markdig/0.41.3') {
    notice(key + ' — https://github.com/xoofx/markdig/tree/0.41.3', join(noticeSource, 'Markdig-0.41.3-LICENSE.txt'));
    continue;
  }
  const dir = Object.keys(restore.packageFolders).map(folder => join(folder, lib.path)).find(existsSync);
  if (!dir) throw new Error('Restored package missing: ' + key);
  noticesIn(key, dir);
}
notice('Go standard library and runtime', join(goRoot, 'LICENSE'));
if (existsSync(join(goRoot, 'PATENTS'))) notice('Go patent grant', join(goRoot, 'PATENTS'));
noticesIn('.NET SDK application host', dotnetRoot);
writeFileSync(join(stage, 'THIRD-PARTY.txt'), notices.join('\n\n========================================\n\n') + '\n');

if (existsSync(join(root, 'README.md'))) copyFileSync(join(root, 'README.md'), join(stage, 'README.md'));
writeFileSync(join(stage, '使用说明.txt'), '\uFEFF' + [
  'MarkdownEditor · Windows 64 位',
  '',
  '把压缩包解压到本地，保留同目录全部文件，双击 MarkdownEditor.exe 启动。',
  '也可以把 .md 文档拖到 MarkdownEditor.exe，或在命令行运行 MarkdownEditor.exe "文档路径"。',
  '需要 Microsoft .NET 10 桌面运行时 (x64) 和 Microsoft Edge WebView2 Evergreen 运行时。',
  '桌面运行时：https://dotnet.microsoft.com/download/dotnet/10.0',
  'WebView2：https://developer.microsoft.com/microsoft-edge/webview2/',
  '',
  '通过「文件」新建、打开或保存文档。左下角按钮切换侧边栏和源码视图。',
  '使用「文件」菜单导出 PDF 或打印。详细说明请查阅 README.md。',
  '项目采用 MIT 许可证，见 LICENSE。第三方组件的许可证和版权声明见 THIRD-PARTY.txt。',
].join('\r\n') + '\r\n');
