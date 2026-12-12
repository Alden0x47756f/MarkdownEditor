# MarkdownEditor

MarkdownEditor 是一款相对轻量化的用于阅读和编辑本地 Markdown 文档的 Windows 64 位桌面编辑器。它支持 UTF-8、带 BOM 的文件、中文路径及混合换行。公式字体、语法高亮和排版组件随程序提供。网页图片需要能访问对应地址。

[下载 MarkdownEditor 1.1.0 离线安装包（Windows x64）](https://github.com/Alden0x47756f/MarkdownEditor/releases/download/v1.1.0/MarkdownEditor-1.1.0-Offline-Setup-x64.exe)

## 启动

**离线安装**　只需将上方的 EXE 文件复制到目标电脑。双击运行，选择安装位置，按需勾选桌面和开始菜单快捷方式，然后点击「安装」。

安装包已包含 .NET 10 桌面运行时和 WebView2 运行时。向导会检查并安装缺少的组件，全程无需联网。

可以通过「文件 → 打开」选取文档，也可以从资源管理器把 .md、.markdown、.mdown 或 .txt 文件拖到窗口里的正文或侧栏。文件会在当前窗口打开，有未保存的修改时可以保存、放弃或取消切换。

运行 MarkdownEditor 无需安装 Go、Node.js 或 .NET SDK。如需单独修复运行环境，可使用以下微软官方下载链接。

[.NET 10 官方下载](https://dotnet.microsoft.com/download/dotnet/10.0) · [WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

## 阅读和编辑

- 顶部栏集成菜单、文件名和窗口按钮。拖动文件名可移动窗口，双击可最大化或还原。左下角第一枚按钮收起或展开侧栏，第二枚按钮切换源码。
- 在排版模式里可直接编辑代码正文。点击代码时保持原有行高和水平滚动布局。Enter 换行，Tab 缩进，Ctrl+Enter 跳出代码块继续写作。编辑围栏代码时，右下方的语言栏可填写语言，如 python。该设置保存在 Markdown 开头的围栏行。
- 「主题」菜单提供多种不同风格的主题。在分隔线下可以单独勾选夜间模式。每次启动后仍保留上次选择。夜间模式时导出和打印仍使用白底。
- 「导入」将 Markdown 或纯文本作为新文档打开。通过「最近文件」可重新打开之前使用的文档。关闭或换文档前，程序会提示处理未保存的修改。
- 通过「格式」菜单插入本地或网络图片，也可以拖入图片文件或粘贴剪贴板图片。默认将本地图片复制到文档所在目录，网络图片保留原网址。
- PDF 导出和打印使用独立的打印排版，会等待公式字体和图片。图片未能加载时会指出具体资源，并保留已有 PDF。「文件 → 导出无格式 HTML」可生成独立 HTML 文档，使用 Markdown 设置中选定的公式格式。

## 偏好设置

在「文件 → 设置」中调整选项，点击右上角的 × 返回当前文档。

- **外观**可选择主题、夜间模式、主题默认字号或 12–32 px 的自定义字号。文档缩放提供 75%–200% 的档位，默认 100%。
- **图像**可保留原位置，将图片复制到文档目录、assets、以文档名命名的资源目录或指定路径，也可上传。可分别决定规则是否适用于本地和网络图片，并选择相对路径、./ 前缀和 URL 转义。
- 选择「上传图片」后填写部门的上传接口。应用通过 multipart/form-data 的 file 字段发送图片，接口应返回图片网址或带 url 字段的 JSON。勾选 YAML 自动上传后，文首属性 `markdowneditor-image-action: upload` 可让插入图片使用已配置的接口。
- **编辑器**可调整列表和引用缩进、成对符号、复制与剪切，以及新文档的 LF 或 CRLF 换行符。
- **Markdown**可调整标题与列表的生成样式，开关链接、上下标、高亮、警报框和图表，并分别设置代码块、公式、编辑及打印时的空格与换行。图表渲染资源随应用分发。

## 源码和构建

文件引擎在 engine/，Windows 原生窗口和分段编辑器在 desktop/，普通文档排版与编辑在 web/。在 Windows x64 开发机上安装 .NET 10 SDK、Go 1.22 或更高版本，以及 Node.js 22.12 或更高版本和 npm，然后在项目根目录运行以下命令。

~~~powershell
.\build.ps1
~~~

如果 Go 不在 PATH，可以指定编译器路径。

~~~powershell
.\build.ps1 -Go 'C:\Program Files\Go\bin\go.exe'
~~~

构建后的可执行文件位于 `release/MarkdownEditor-1.1.0/MarkdownEditor.exe`。生成离线安装包时，构建脚本使用 `release/MarkdownEditor-Windows-x64.zip` 作为中间文件。

## 许可证

MarkdownEditor 采用 [MIT 许可证](LICENSE)。第三方组件适用各自的许可证，完整声明随发布包附在 `THIRD-PARTY.txt` 中。
