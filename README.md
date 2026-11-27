# MarkdownEditor

MarkdownEditor 是一款用于阅读和编辑本地 Markdown 文档的 Windows 64 位桌面编辑器。它支持 UTF-8、带 BOM 的文件、中文路径及混合换行。公式字体、语法高亮和排版组件随程序提供。网页图片需要能访问对应地址。

## 启动

解压整个发布包，双击 **MarkdownEditor.exe**。可以通过「文件 → 打开」选取文档，也可以从资源管理器把 .md、.markdown、.mdown 或 .txt 文件拖到窗口里的正文或侧栏。文件会在当前窗口打开，有未保存的修改时可以保存、放弃或取消切换。

桌面端使用 **.NET 10 Desktop Runtime x64**，富文本排版和打印使用 **Microsoft Edge WebView2 Runtime**。如果 Windows 提示缺少运行库，安装对应的桌面运行时即可。部门电脑运行发布包无需 Go、Node.js 或 .NET SDK。

[.NET 10 官方下载](https://dotnet.microsoft.com/download/dotnet/10.0) · [WebView2 Evergreen Runtime](https://developer.microsoft.com/microsoft-edge/webview2/)

## 阅读和编辑

- 顶部栏集成菜单、文件名和窗口按钮。拖动文件名可移动窗口，双击可最大化或还原。左下角第一枚按钮收起或展开侧栏，第二枚按钮切换源码。
- 单击正文链接可定位文字。按住 Ctrl 并用鼠标左键点击可打开链接，悬停时的手形光标表示可以跳转。
- 在正文中按 Ctrl+A 选中整篇文档。↑、↓ 按屏幕上的文字行移动，在标题、段落和列表之间也可以连续移动。在列表项文字右侧的空白处单击，可从该行末尾继续输入。
- 在排版模式里可直接编辑代码正文。点击代码时保持原有行高和水平滚动布局。Enter 换行，Tab 缩进，Ctrl+Enter 跳出代码块继续写作。编辑围栏代码时，右下方的语言栏可填写语言，如 python。该设置保存在 Markdown 开头的围栏行。
- 通过「段落 → 表格」或 Ctrl+T 打开行列选择框。默认 3 列、4 行，行数包含表头，一次可创建最多 16,384 个单元格。表格内按 ↑、↓ 切换到同列的相邻单元格。←、→ 在文字中移动，到达文字边缘后可切换单元格。Tab 和 Shift+Tab 按顺序切换单元格。将鼠标移到单元格，表格上沿会显示工具栏，可调整行列数、设置当前列的文字对齐，也可插入、移动和删除行列。
- 列表内按 Enter 拆分或续写下一项，空项按 Enter 退一级或结束列表。Tab 和 Shift+Tab 可在三级有序、无序列表中缩进或退级。点击任务框切换完成状态，勾选会随文档保存。
- 支持一至六级标题、粗体、斜体、删除线、引用、列表、任务列表、表格、围栏代码块、行内代码、链接与图片。行内公式使用单美元符号，独立公式使用双美元符号。在单独一段写入 [TOC] 生成目录。文首的 YAML 属性可折叠。
- 顶部菜单提供文件、编辑、段落、格式、视图和主题命令。按 Ctrl+P 搜索最近文件和当前目录的文档，Ctrl+O 从磁盘打开，Ctrl+W 关闭当前窗口。打印用 Alt+Shift+P，导出 PDF 用 Ctrl+Alt+P。
- Ctrl+1～6 设置标题，Ctrl+0 恢复正文。Ctrl+Shift+[ 和 Ctrl+Shift+] 分别创建有序、无序列表。Ctrl+[ 和 Ctrl+] 分别增加、减少缩进。Ctrl+B、Ctrl+I、Ctrl+U 分别设置粗体、斜体和下划线。
- Ctrl+Shift+1 打开大纲，Ctrl+Shift+2 打开文件列表，Ctrl+/ 切换源码。Ctrl+Shift+= 和 Ctrl+Shift+- 调整文档缩放，Ctrl+Shift+0 恢复 100%。在「文件 → 设置 → 快捷键」可查看、改绑和恢复默认值。已有自定义按键优先于更新后的默认值。
- 「主题」菜单提供 meta、apple、claude、cursor、opencode 和 mercury。在分隔线下可以单独勾选夜间模式。首次使用默认为 meta 浅色，之后启动会恢复上次选择。夜间阅读时导出和打印仍使用白底。
- 「导入」将 Markdown 或纯文本作为新文档打开。通过「最近文件」可重新打开之前使用的文档。关闭或换文档前，程序会提示处理未保存的修改。
- 通过「格式」菜单插入本地或网络图片，也可以拖入图片文件或粘贴剪贴板图片。默认将本地图片复制到文档所在目录，网络图片保留原网址。
- PDF 导出和打印使用独立的打印排版，会等待公式字体和图片。图片未能加载时会指出具体资源，并保留已有 PDF。「文件 → 导出无格式 HTML」可生成独立 HTML 文档，使用 Markdown 设置中选定的公式格式。

## 偏好设置

在「文件 → 设置」中调整选项，点击右上角的 × 返回当前文档。

- **外观**可选择主题、夜间模式、主题默认字号或 12–32 px 的自定义字号。文档缩放提供 75%–200% 的档位，默认 100%。
- **图像**可保留原位置，将图片复制到文档目录、assets、以文档名命名的资源目录或指定路径，也可上传。可分别决定规则是否适用于本地和网络图片，并选择相对路径、./ 前缀和 URL 转义。
- 选择「上传图片」后填写部门的上传接口。应用通过 multipart/form-data 的 file 字段发送图片，接口应返回图片网址或带 url 字段的 JSON。勾选 YAML 自动上传后，文首属性 `typora-copy-images-to: upload` 可让插入图片使用已配置的接口。
- **编辑器**可调整列表和引用缩进、成对符号、复制与剪切，以及新文档的 LF 或 CRLF 换行符。
- **Markdown**可调整标题与列表的生成样式，开关链接、上下标、高亮、警报框和图表，并分别设置代码块、公式、编辑及打印时的空格与换行。图表渲染资源随应用分发。

## 低内存和大文件

打开时，只要 UTF-8 正文达到 **8 MiB（8,388,608 字节，不含 BOM）**、行数超过 **40,000**，或某一行超过 **131,072 个 UTF-16 代码单元**，就会进入低内存编辑。CRLF 算一次换行，屏幕自动折行不计入行数。常用汉字和英文字母各占一个 UTF-16 单元，多数 emoji 占两个。「编辑器」设置中也可让小文件使用低内存模式，下一次新建或打开文档时生效。

低内存模式将文件作为一篇文档连续滚动。滚轮、翻页键和右侧全文滚动条都可用于浏览，Ctrl+Home 和 Ctrl+End 可在源码中直接跳到文件头尾。编辑器按需读取视口附近的文字，保留相邻内容来衔接滚动。点击左下角源码按钮可切换到排版预览并勾选任务。极长的 Markdown 结构跨出当前读取范围时，源码模式仍可连续阅读和编辑。

Shift 配合方向键或翻页键可跨越读取范围选择文字。Ctrl+A 全选全文，可复制、替换或删除。在排版预览中全选会切换到源码。跨大范围的替换将原字节暂存在磁盘上，以便保存后仍可撤销。在预览里可以用工具栏调整当前读取范围内的完整 Markdown 表格。

标题在后台扫描，侧栏最多显示前 3,000 个标题。读取和修改以 UTF-8 字节偏移定位，修改的片段写入临时文件。保存会将原文与修改顺序写到目标目录中的临时文件，再替换目标，因此大文件保存需要足够的同盘剩余空间。

大文件另存会保留 Markdown 中的原始路径。另存到其他目录并使用相对图片时，请一并保留图片的相对目录结构。普通模式跨目录另存时会调整副本中的本地图片引用。

大文件打印按段提交，导出 PDF 则按段排版后合并。导出会先扫描全文目录和引用式链接、图片定义。目录会列出各段标题，其他分段的标题以文本显示。极大的单个语法块可能采用源码排版。全文引用定义的导出索引限 4 MiB，启用 [TOC] 时支持最多 16,384 个标题及 4 MiB 标题文字。页数、图片及合并步骤会影响完整 PDF 所需时间和内存。

## 源码和构建

文件引擎在 engine/，Windows 原生窗口和分段编辑器在 desktop/，普通文档排版与编辑在 web/。在 Windows x64 开发机上安装 .NET 10 SDK、Go 1.22 或更高版本，以及 Node.js 22.12 或更高版本和 npm，然后在项目根目录运行以下命令。

~~~powershell
.\build.ps1
~~~

如果 Go 不在 PATH，可以指定编译器路径。

~~~powershell
.\build.ps1 -Go 'C:\Program Files\Go\bin\go.exe'
~~~

本版可执行文件位于 `release/MarkdownEditor-1.0.1/MarkdownEditor.exe`，供分发的完整压缩包位于 `release/MarkdownEditor-Windows-x64.zip`。

如需在本机更新时自动关闭编辑器，可在 `release` 下创建空文件 `.close-editors-on-update`。构建脚本会在新包准备好后关闭从本项目发布目录启动的编辑器，丢弃未保存的更改，并同步更新同版本的发布副本。删除此标记即可恢复并排发布。

## 复跑自检

~~~powershell
go -C engine test -count=1 ./...
go -C engine vet ./...
npm --prefix web test
dotnet build desktop/MarkRead.csproj -c Release
~~~

在 Windows 上可另行运行 1 GiB 完整文件校验与真实窗口基准。后者使用 Python、psutil 和 pywinauto，生成临时样本，运行发布版程序，模拟跳转及编辑，再校验保存后的所有字节。

~~~powershell
$env:MDEDITOR_TEST_GIB = '1'
go -C engine test -count=1 -v -run TestGiBEditSaveDigest .
python checks/large_window.py release/MarkdownEditor-1.0.1/MarkdownEditor.exe --scratch .
python checks/native_roundtrip.py release/MarkdownEditor-1.0.1/MarkdownEditor.exe
~~~

安装 PyMuPDF 后可运行 checks/pdf_window.py，参数同样是 MarkdownEditor.exe 路径。它会通过程序的导出对话框检查网络与本地图片、跨分段引用、目录以及 PDF 超链接。

checks/preferences_window.py 使用同一程序路径，检查窗口内的设置页、快捷键、字号缩放及返回文档时的选区。checks/image_preferences.py 使用本机测试上传服务检查插图规则。checks/html_preferences.py 检查导出的 SVG、MathML 和 LaTeX。checks/menu_dismiss.py 和 checks/appearance_window.py 检查菜单、主题恢复和分页预览。窗口检查使用独立配置目录，并使用 websocket-client 读取编辑界面的状态。

## 许可证

MarkdownEditor 采用 [MIT 许可证](LICENSE)。第三方组件适用各自的许可证，完整声明随发布包附在 `THIRD-PARTY.txt` 中。
