# MarkdownEditor 与 Typora 1.x 的 Markdown 兼容性

对照版本为 Windows 版 MarkdownEditor 1.0.1。Typora 一侧以 1.x 官方文档为准。MarkdownEditor 一侧用实际发行包的排版页面检查了下列示例，并核对了桌面端的文件跳转逻辑。可将示例粘入源码模式，再切回排版模式查看。[Typora Markdown 语法参考](https://support.typoraio.cn/Markdown-Reference/)

## 尚未支持

| 格式 | 复现示例 | 在 MarkdownEditor 中看到的结果 |
| --- | --- | --- |
| 脚注 | 正文写 `说明[^n]`，空一行写 `[^n]: 补充说明` | 不会生成脚注编号、注释区或返回正文的链接。[脚注语法](https://support.typoraio.cn/Markdown-Reference/#footnotes) |
| Emoji 短名称 | `:smile:` | 保留冒号和名称。直接输入的 🙂 可以显示。[Emoji 语法](https://support.typoraio.cn/Markdown-Reference/#emoji-happy) |
| HTML 媒体和网页嵌入 | `<audio controls src="a.mp3"></audio>`、`<video controls src="a.mp4"></video>`、`<iframe src="https://example.org"></iframe>` | 没有相应的播放器或嵌入网页。[HTML 媒体与嵌入](https://support.typora.io/HTML/#media-and-embedded-contents) |
| 注音、行内颜色 | `<ruby>字<rt>zì</rt></ruby>`、`<span style="color:red">红字</span>` | 注音未排在字上方，文字颜色跟随主题。[行内 HTML](https://support.typora.io/HTML/#inline-html) |
| 化学式扩展 | `$\ce{H2O}$` | 默认设置和开启 physics 后都无法按 mhchem 化学式排版。[化学表达式](https://support.typora.io/Math/#chemistry-expressions) |
| ZenUML 图 | 创建 `mermaid` 代码块，第一行写 `zenuml`，第二行写 `Alice->Bob: hello` | 渲染器无法识别此图类型。[ZenUML](https://support.typora.io/Draw-Diagrams-With-Markdown/#zenuml) |

## 部分支持

| 格式 | 目前可用 | 兼容边界与复现方式 |
| --- | --- | --- |
| 代码语法高亮 | JavaScript、Python、C#、Go、Bash、JSON、SQL 及其已注册的别名 | 指定 `cpp`、`ruby`、`java`、`rust`、`xml` 或 `css` 的代码块可读写，但没有对应语言的语法着色。[Typora 代码高亮](https://support.typora.io/Code-Fences/#supported-code-languages) |
| 流程图、时序图 | 常规 Mermaid 流程图，以及基本的 `flow`、`sequence` 围栏 | 旧式图表会先转为 Mermaid。Typora 流程图示例中省略节点标签的 `e=>end` 不能解析，写成 `e=>end: 结束` 可显示。[旧式流程图示例](https://support.typora.io/Draw-Diagrams-With-Markdown/#flowcharts) |
| 公式编号与引用 | 行内、块级公式，手动标签和为全部块级公式自动编号 | 设置没有 AMS 选择性编号。给一个公式加 `\label{eq1}`，再在另一公式里写 `\ref{eq1}`，默认引擎无法解析这组引用。开启 physics 后可生成引用锚点，跨公式跳转尚未验证。[公式引用与编号](https://support.typora.io/Math/#cross-reference) |
| 图片尺寸与路径 | 常规本地图片、网络图片，以及 `![图](<a b.png>)` 或 `![图](a%20b.png)` | `<img src="图.png" width="120">` 的宽度会被移除。裸空格写法 `![图](a b.png)` 会显示为文本。文首 YAML 中的 `typora-root-url` 不会改变根相对图片的解析目录。[图片路径](https://support.typora.io/Images/#display-images-in-relative-path) · [调整图片尺寸](https://support.typora.io/Images/#resize-images) |
| 标题与自定义锚点 | 普通文档中指向本篇标题的链接，以及指向其他 Markdown 文件的链接 | `[安装](guide.md#安装)` 可打开目标文件，但不会定位到对应标题。手写的 `<a name="part"></a>` 或 `<a id="part"></a>` 会丢失锚点属性。[跨文件与自定义锚点](https://support.typora.io/Links/#link-to-local-files) |

## 已支持的常用格式

- 一级至六级标题、粗体、斜体、删除线、引用、分隔线、有序和无序列表、任务列表，以及带列对齐的 Markdown 表格。
- 行内代码、围栏代码块、普通和引用式链接、图片、YAML 文首信息和 `[TOC]` 目录。
- 行内和块级公式、上下标、高亮、GitHub 风格警报框，以及 `<u>` 下划线、`<kbd>` 键帽和 `<details>` 折叠块。部分扩展需要在「偏好设置 → Markdown」中开启。

**超大文件预览**按当前读取范围排版。若单个公式长到超出预览窗口，可见部分会显示公式源码。上表的普通文档结果不代表跨分段预览和导出时的每种组合都已验证。
