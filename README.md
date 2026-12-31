# Spec 阅读器（Spec Viewer）

基于 **Rust + Tauri v2** 构建的跨平台 Markdown / Mermaid 研发文档桌面客户端，支持 **macOS、Windows 与 Linux**。集**所见即所得编辑、源码分屏、Mermaid 架构图、行内审阅批注、跨文档全文检索高亮、原生矢量 PDF 导出与 GitHub Releases 自动更新**于一体。

> 前往 [GitHub Releases](https://github.com/SoleOneByte/spec-viewer/releases) 下载对应系统的安装包（macOS `.dmg` / Windows `.exe` / Linux `.AppImage` / `.deb`）。

---

## 界面预览

### 1. 所见即所得预览与编辑（浅色主题）
支持三栏自由拖拽调宽：左侧集「独立文件 / 置顶目录 / 多工作区目录树」于一体，中间为带富文本工具栏的所见即所得编辑区（实时渲染 Mermaid 流程图、表格、代码块与 `<details>` 折叠块），右侧为 H1–H4 大纲与滚动跟随。

![所见即所得预览与编辑](docs/screenshots/preview-light.png)

### 2. 深色主题与源码实时分屏
深浅色主题一键切换（支持跟随系统），Mermaid 图表自动同步明暗配色；分屏视图支持拖动分隔条自由调整左右比例。

![深色主题与源码分屏](docs/screenshots/split-dark.png)

### 3. 行内审阅批注与 AI 结构化导出
在正文或源码中选中任意内容即可快速添加批注，文档页边实时锚定高亮与 `#N` 编号标记；右侧审阅抽屉支持一键**复制批注**或导出结构化 Markdown / JSON 文件，便于直接投喂 AI 或团队评审。

![行内审阅批注](docs/screenshots/review-comments.png)

### 4. 跨文档全文检索与文档内高亮导航
基于 Rust `rayon` 多线程全文检索；检索后当前文档中全部匹配关键字将以明黄高亮与橙色焦点框标记，右上角悬浮计数条支持 `↑` / `↓` 逐处跳转与一键清除。

![全文检索与文档内高亮](docs/screenshots/search-highlight.png)

### 5. 启动首页与快捷入口
整合「打开文件夹 / 文件」统一入口与拖放区，分别记录「最近打开的文件（独立预览）」与「最近工作区」，并支持一键清除历史记录与底部在线检查更新。

![启动首页](docs/screenshots/welcome.png)

---

## 核心特性

### 编辑与阅读体验
- **三视图无缝切换**：支持**预览（所见即所得富文本）**、**编辑（Markdown 源码）**与**分屏（左源码 / 右实时预览）**，切换视图与跨工作区切换均自动保留各自未保存草稿。
- **防截断安全护栏**：富文本解析采用安全 HTML 白名单机制（仅解析 `<br>` 与成对 `<details>`），彻底避免尖括号泛型、未闭合标签或注释吞噬章节；同时保留 YAML Frontmatter、嵌套代码围栏与表格内富文本，并在加载与保存前提供双层内容完整性检测与防截断确认提醒。
- **研发文档增强**：
  - GFM 表格渲染、横向滚动与一键复制 TSV（可直接粘贴至 Excel）
  - Mermaid 流程图自动渲染、原地编辑图表代码与明暗主题自适应重绘
  - `syntect` 多语言代码高亮与一键复制
  - `spec-asset://` 自定义协议安全加载本地相对路径图片，支持直接插入工作区图片
  - H1–H4 右侧大纲、Scroll Spy 滚动跟随与精确跨文档相对链接跳转

### 工作区与独立文件管理
- **统一打开入口**：支持一键打开文件夹或单个 `.md` 文件（macOS 原生单弹窗同时支持文件与目录，Windows / Linux 提供双项下拉菜单），同样支持原生拖拽、命令行传参与系统文件关联双击打开。
- **独立文件预览模式**：单独预览某篇 `.md` 文件时不扫描其父目录；在侧边栏「文件」区独立展示，重名文件自动附加最短唯一父目录区分，支持单条移除且保留首页历史。
- **多工作区与目录治理**：
  - 支持同时展开多个工作区及一键「展开 / 折叠所有工作区」
  - 支持鼠标拖拽自由排序顶层工作区与同级子目录（排序持久化保存）
  - 目录右键支持**「置顶 / 取消置顶」**，置顶目录常驻侧边栏顶部并支持区内拖拽重排
  - 右键菜单按系统自动适配 **「在 Finder 中显示」**（macOS）/ **「在文件资源管理器中显示」**（Windows）/ **「在文件管理器中显示」**（Linux），以及「复制路径 / 复制相对路径」
- **实时热监听**：基于 `notify` 防抖监听工作区及独立文件的外部增删改，外部变更自动无感刷新并保护当前未保存草稿。

### 审阅、检索、导出与更新
- **行内审阅批注**：支持跨段落/行内样式高亮定位、点击 `#N` 标记原地编辑或删除、点击外部区域或按 `Esc` 自动收起抽屉、一键复制全部批注或导出 Markdown / JSON 审阅清单。
- **全文检索与高亮**：`rayon` 并行检索工作区所有 Markdown 文件，按行号与所属标题精准跳转，文档内自动高亮全部匹配项。
- **三种导出与打印方式**：
  - **导出独立 HTML**：内联样式、Mermaid SVG 与本地图片（Base64），生成离线可打开的单文件 HTML
  - **导出为 PDF**：原生静默分页输出矢量 PDF（macOS 基于独立 `NSPrintInfo` + `WKWebView`，Windows 基于 `WebView2 PrintToPdf`），深色主题自动以浅色重绘图表且自动隐藏批注/搜索浮层
  - **打印**：独立调起系统打印面板
- **应用内自动更新**：内置 `tauri-plugin-updater` 与 Minisign 签名验证，启动后静默检查 GitHub Releases `latest.json`，也支持随时手动检查、查看更新日志、跳过版本与一键下载重启升级。

---

## 快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Cmd / Ctrl + O` | 打开文件夹 / 文件（Windows / Linux 下 `Ctrl + Shift + O` 直接选文件） |
| `Cmd / Ctrl + S` | 保存当前文档修改 |
| `Cmd / Ctrl + \` | 循环切换「预览 / 编辑 / 分屏」视图 |
| `Cmd / Ctrl + F` / `/` | 打开跨文档全文搜索 |
| `Cmd / Ctrl + E` | 导出独立单文件 HTML（富文本聚焦时保留为行内代码） |
| `Cmd / Ctrl + Shift + E` | 导出为矢量 PDF |
| `Cmd / Ctrl + P` | 打印当前文档 |
| `Cmd / Ctrl + B` | 收起 / 展开左侧边栏（富文本聚焦时为 `Cmd / Ctrl + Shift + B`） |
| `↑` / `↓` | 切换上一篇 / 下一篇文档（非输入焦点） |
| `Esc` | 关闭搜索弹窗 / 批注抽屉 / 更新弹窗 / 快捷菜单 |

---

## 本地开发与构建

### 前置依赖
- Rust 工具链（stable）与 `cargo-tauri`（`cargo install tauri-cli --version "^2"`）
- Linux 构建需安装：`libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`

### 常用命令

```bash
# 运行 Rust 单元测试
cd src-tauri && cargo test

# 启动开发模式
cd src-tauri && cargo tauri dev

# 构建当前平台发布包（已开启自动更新产物签名，需提供 Minisign 私钥）
cd src-tauri
TAURI_SIGNING_PRIVATE_KEY="$(cat ~/.tauri/spec-viewer.key)" \
TAURI_SIGNING_PRIVATE_KEY_PASSWORD="" \
cargo tauri build
```

### 发布新版本（GitHub Actions 自动构建）
1. 同步更新 [src-tauri/tauri.conf.json](src-tauri/tauri.conf.json) 与 [src-tauri/Cargo.toml](src-tauri/Cargo.toml) 中的版本号。
2. 提交代码并推送 `v*` 标签（如 `git tag -a v0.1.2 -m "Release v0.1.2" && git push origin main v0.1.2`），[.github/workflows/release.yml](.github/workflows/release.yml) 将自动在 macOS（Universal）、Windows 与 Linux 上运行测试、打包签名并生成 `latest.json`。
3. 在 GitHub Releases 页面确认产物后点击 **Publish release**，旧版客户端即可自动检测到更新。

---

## 相关文档
- 工程设计文档：[docs/DESIGN.md](docs/DESIGN.md)
- 原始单文件网页版：[docs/spec-viewer.html](docs/spec-viewer.html)
