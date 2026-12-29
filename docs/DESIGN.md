# Spec Viewer 跨平台 Rust 客户端工程设计文档

> 版本：v0.1  
> 基线输入：[spec-viewer.html](file:///Users/bei.wu/Project/MyProjects/spec-viewer/spec-viewer.html)（3243 行，内嵌 `marked v12.0.2` 与 `mermaid`）  
> 目标平台：macOS（Apple Silicon / Intel）、Windows（x64 / ARM64）、Linux（x64）

---

## 1. 背景与目标

### 1.1 背景
当前项目只有一个单文件网页应用 [spec-viewer.html](file:///Users/bei.wu/Project/MyProjects/spec-viewer/spec-viewer.html)，用于只读浏览 Markdown 研发规格文档。受限于浏览器安全沙箱，现有方案存在以下核心痛点：
- 无法直接通过命令行或双击 `.md` 文件打开，每次需要手动选目录、拖拽或启动本地 HTTP 服务。
- 文档内容修改后无法自动热更新刷新，写文档/评审时体验割裂。
- 无法安全加载文档中引用的本地相对路径图片（如 `./assets/arch.png`）。
- 大目录场景下需一次性将所有 `.md` 读入浏览器内存，搜索和切换效率受限。

### 1.2 设计目标
1. **跨平台桌面客户端**：支持 macOS、Windows、Linux 原生安装包分发与统一体验。
2. **完全只读、极简轻量**：保持「只读浏览、不改动原文件」定位，安装包体积极小（目标 ~10–15 MB）。
3. **100% 继承现有阅读体验并补齐原生能力**：完整保留 GFM 渲染、Mermaid 流程图、大纲 Scroll Spy、正文宽度调节、TSV 表格复制、源码切换等能力，并新增目录直开、文件热更新、本地图片渲染、多线程全文检索与系统文件关联。
4. **安全隔离**：严格限制 WebView 对本地文件系统的访问边界，防止任意文件读取与 XSS/路径穿越。

### 1.3 非目标（Out of Scope）
- 不内置 Markdown 编辑器或所见即所得写作功能。
- 不做云端同步、账号体系或协作评论后端。

---

## 2. 技术选型

### 2.1 总体架构：Tauri v2（Rust 后端 + 系统 WebView 前端）

| 层级 | 选型 | 说明 |
| :--- | :--- | :--- |
| **桌面应用框架** | **Tauri v2** | Rust 负责系统交互与文件 I/O，复用 OS 自带 WebView（macOS `WKWebView` / Windows `WebView2` / Linux `WebKitGTK`），体积极小且原生支持多端打包。 |
| **前端 UI 技术栈** | **原生 HTML / CSS / ES Module（零框架）** | 直接拆分复用 `spec-viewer.html` 的样式与交互逻辑，避免引入重型前端框架带来的维护与打包负担。 |
| **Markdown 解析** | **`marked v12.0.2`**（离线静态资源） | 保持与原版一致的 GFM 解析语义；`DOMPurify` 或升级现有 `sanitize()` 进行 DOM 净化。 |
| **图表渲染** | **`mermaid`**（离线静态资源） | 直接复用现有 Mermaid 渲染、明暗主题同步与失败降级机制。 |
| **Rust 核心依赖** | `ignore` / `notify-debouncer-mini` / `rayon` / `syntect` / `natord` / `thiserror` / `serde` | 分别承担忽略规则目录遍历、防抖文件监听、并行全文检索、多语言代码高亮、自然排序与错误处理。 |
| **Tauri 插件** | `tauri-plugin-dialog`, `tauri-plugin-opener`, `tauri-plugin-clipboard-manager`, `tauri-plugin-window-state`, `tauri-plugin-single-instance` | 原生文件选择器、外部链接浏览器打开、跨平台剪贴板、窗口状态记忆与参数转发。 |

### 2.2 为什么不选纯 Rust 原生 GUI（egui / iced / gpui）
- **Mermaid 生态缺失**：目前没有完整支持 Flowchart / Sequence / Class / ER / State 等全量语法的纯 Rust Mermaid 排版引擎，绕过方案要么内嵌 JS 引擎要么外调 CLI，复杂度远高于 Tauri。
- **富文本排版与复制成本**：文档内复杂表格横向滚动、单元格文本选择复制、Excel TSV 粘贴、打印导出等能力在 WebView 中是原生能力，在原生 GUI 中重做成本极高。

---

## 3. 系统架构与工程结构

### 3.1 模块划分

```text
┌────────────────────────────────────────────────────────────────────┐
│                          WebView Frontend                          │
│  Sidebar (目录树/筛选) │ Doc View (marked/mermaid/highlight) │ TOC   │
│  Search UI            │ Width/Theme/View/Print Controls            │
└───────────────────────────────┬────────────────────────────────────┘
                                │ Tauri IPC (invoke / emit)
                                │ + Custom Protocol (spec-asset://)
┌───────────────────────────────▼────────────────────────────────────┐
│                           Rust Core (src-tauri)                    │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐  │
│  │ WorkspaceMgr │  │ FileWatcher  │  │ SearchEngine (rayon)     │  │
│  │ (沙箱/遍历/排序) │  │ (notify防抖) │  │ (并发全文检索+标题上下文) │  │
│  └──────────────┘  └──────────────┘  └──────────────────────────┘  │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────────┐  │
│  │ DocReader    │  │ Highlighter  │  │ ConfigStore & CLI/Open   │  │
│  │ (懒加载/图片) │  │ (syntect)    │  │ (应用配置/文件关联/多窗口) │  │
│  └──────────────┘  └──────────────┘  └──────────────────────────┘  │
└────────────────────────────────────────────────────────────────────┘
```

### 3.2 建议目录结构

```text
spec-viewer/
├── frontend/
│   ├── index.html              # 页面骨架（从 spec-viewer.html 拆分）
│   ├── styles/
│   │   ├── tokens.css          # 明暗主题 CSS 变量
│   │   ├── layout.css          # 顶栏 / 侧栏 / 主区 / 大纲 / 弹窗
│   │   ├── markdown.css        # 正文排版、表格、代码块、Mermaid、打印样式
│   ├── js/
│   │   ├── main.js             # 初始化、IPC 绑定、事件监听
│   │   ├── state.js            # 前端视图状态与滚动恢复
│   │   ├── sidebar.js          # 目录树渲染、文件名筛选、快捷键切换
│   │   ├── renderer.js         # Markdown 渲染、锚点、表格 TSV、代码块增强
│   │   ├── mermaid-runner.js   # Mermaid 初始化、队列渲染、主题局部重绘
│   │   ├── outline.js          # H1-H4 大纲构建与 Scroll Spy
│   │   ├── search.js           # 搜索交互与结果跳转
│   │   └── ipc.js              # Tauri invoke / event / asset URL 适配层
│   └── vendor/
│       ├── marked.min.js       # 剥离自 spec-viewer.html
│       └── mermaid.min.js      # 剥离自 spec-viewer.html
└── src-tauri/
    ├── Cargo.toml
    ├── tauri.conf.json
    ├── capabilities/           # Tauri v2 最小权限声明
    ├── icons/                  # .icns / .ico / .png 跨平台图标
    └── src/
        ├── main.rs
        ├── lib.rs              # Tauri builder、插件注册、自定义协议、窗口管理
        ├── workspace.rs        # 工作区状态管理、路径沙箱校验、目录扫描
        ├── search.rs           # 并行全文检索实现
        ├── watcher.rs          # 文件监听与防抖事件推送
        ├── highlight.rs        # 基于 syntect 的代码语法高亮（可选后端预渲染）
        ├── config.rs           # 持久化配置（主题/宽度/大纲/最近工作区）
        └── error.rs            # 统一错误类型（Serialize 到前端）
```

---

## 4. 核心功能设计与改造点

### 4.1 工作区打开与懒加载机制
原版将所有 `.md` 一次性读取进内存；客户端版改为**元数据与正文分离**：
1. **打开入口**：
   - 启动时无参：读取最近打开工作区或展示欢迎页；
   - CLI 传参（如 `spec-viewer ./docs` 或 `spec-viewer ./README.md`）：
     - 若传入目录：直接设为工作区并扫描；
     - 若传入单个 `.md` 文件：以其父目录作为工作区（或单文件视图模式），自动打开该文件。
   - 拖拽：监听 Tauri 原生 `onDragDropEvent`，获取系统真实路径（关闭 WebView 默认 HTML5 拖拽以统一行为）。
   - 系统文件关联：支持从 Finder / 资源管理器双击 `.md` 启动或唤起应用。
2. **目录扫描（`scan_workspace`）**：
   - 使用 `ignore::WalkBuilder` 遍历目录，默认跳过 `.git`、`node_modules`、`target` 等常见忽略项（可提供「显示隐藏/忽略目录」开关）。
   - 只返回轻量元数据列表 `DocEntry`（相对路径、文件名、目录分组、字节大小、修改时间）。
   - 排序：后端使用 `natord::compare` 对目录和文件名做数字自然排序，确保全平台顺序一致。
3. **正文按需读取（`read_doc`）**：
   - 点击或快捷键切换文档时再异步读取单个 `.md` 内容（UTF-8 容错，支持有损解码并提示非 UTF-8 编码文件）。

### 4.2 路径沙箱与本地图片安全加载
1. **Workspace Jail（工作区隔离）**：
   - 每个窗口绑定一个规范化后的 `workspace_root: PathBuf`。
   - 所有来自前端的相对路径请求必须经过统一校验函数 `resolve_safe_path(root, rel_path)`：
     - 拒绝绝对路径与包含 `..` 的非法穿越段；
     - 拼接后执行 `canonicalize()`，验证 `target.starts_with(&canonical_root)`；
     - 默认拒绝指向工作区之外的符号链接。
2. **本地相对路径图片支持**：
   - 注册 Tauri 自定义协议 `spec-asset://localhost/<workspace_id>/<rel_path>`（Windows WebView2 下由 Tauri 自动映射为 `http://spec-asset.localhost/...`）。
   - Markdown 渲染阶段，在 `marked` 渲染后或自定义 `renderer.image` 钩子中，将非 `http(s)://` / `data:` 的相对图片路径解析为基于当前文档目录的规范相对路径，并转换为 `spec-asset://` URL。
   - 后端协议处理器仅允许读取图片白名单扩展名（`png, jpg, jpeg, gif, webp, svg, bmp, ico`），并设置 `X-Content-Type-Options: nosniff`。
3. **跨 `.md` 文件相对链接精确解析**：
   - 修正原版按文件名 `x.name === base` 匹配导致的同名文件歧义。
   - 当点击 `../api/auth.md#token` 时，前端结合当前文档的 `rel_path` 计算标准 POSIX 相对路径，精准定位工作区内的目标文档并滚动到对应锚点。
   - 若点击 `http(s)://` 外部链接，拦截导航并调用 `tauri-plugin-opener` 使用系统默认浏览器打开，避免当前阅读窗口被跳走。

### 4.3 文件监听与热更新（File Watcher）
1. 每个打开的工作区启动一个独立的 `notify-debouncer-mini` 监听任务（防抖窗口 250ms）。
2. 事件分类与处理：
   - **仅关注 `.md` / `.markdown` 变更**及目录增删；忽略 `.git/` 等内部高频写入目录。
   - **目录结构变化（新增/删除/重命名）**：重新扫描差异后向对应窗口发送 `workspace://tree-changed`，前端无感刷新侧边栏，保持筛选词与展开状态。
   - **文件内容修改**：发送 `workspace://file-modified { path }`；若该文件正是当前阅读文档，前端记录当前 `scrollTop`，重新拉取正文并渲染（Mermaid 完成渲染后恢复滚动位置）。
3. 暂停/销毁：切换工作区或关闭窗口时，立即停止旧 Watcher 释放系统句柄（避免 Windows 上目录被占用无法删除/重命名）。

### 4.4 高性能全文搜索
1. 替换原版前端单线程遍历：前端输入搜索关键字并回车，调用 `search_docs(window_label, query)`。
2. 后端使用 `rayon` 并行遍历工作区下所有 `.md` 文件：
   - 流式逐行读取（只处理合理大小内的文本文件，例如 `< 20 MB`，跳过二进制）；
   - 跟踪最近的 Markdown 标题（`^\s{0,3}(#{1,6})\s+(.+)`），记录行号、标题上下文、截断行摘要及匹配字符区间；
   - 结果总上限默认 `800` 条（保留原版截断提示逻辑，避免前端 DOM 卡顿），按文件分组返回。

### 4.5 代码语法高亮与 Mermaid 优化
1. **代码高亮**：
   - **方案推荐**：在 Rust 侧暴露 `highlight_code(code, lang)`（或批量高亮文档内代码块），基于 `syntect` 支持主流语言（Rust, Go, Python, Java, JS/TS, SQL, JSON, YAML, Bash, Dockerfile 等），输出结构化 `<span class="tk-*">` 映射或样式，彻底替代原版仅 5 种语言的简易分词器，同时不增加前端 JS 体积。
2. **Mermaid 主题切换优化**：
   - 原版切主题会整篇 `showDoc()` 重建 DOM。客户端版在保留原始 Mermaid 源码文本（存放在 `.mermaid-box` 的 `data-src` 属性）后，切换明暗主题时**只需重新初始化 Mermaid 主题并局部重绘图表容器**，消除大文档切主题时的闪烁与滚动漂移。

### 4.6 导出与打印
- 保留原版 `@media print` 样式与「打印」按钮。
- 鉴于部分 Linux `WebKitGTK` 或 `WKWebView` 环境下 `window.print()` 能力表现不一，额外提供**「导出为独立 HTML」**（由 Rust + 前端序列化当前已渲染正文和 Mermaid SVG 为单文件只读报告），作为跨平台 PDF/归档打印的可靠补充。

---

## 5. 跨平台兼容性专项设计

| 维度 | macOS (WKWebView) | Windows (WebView2) | Linux (WebKitGTK) | 统一应对策略 |
| :--- | :--- | :--- | :--- | :--- |
| **路径与大小写** | APFS 默认不区分大小写但保留大小写 | NTFS 不区分大小写，`\` 分隔，`\\?\` 前缀 | ext4 严格区分大小写，`/` 分隔 | 前后端通信**统一采用 POSIX `/` 相对路径**；比较路径时按当前 OS 规则或精确匹配，Windows 上清理 `\\?\` 扩展前缀。 |
| **自定义协议 URL** | `spec-asset://localhost/...` | `http://spec-asset.localhost/...` | `spec-asset://localhost/...` | 统一通过前端封装的 `toAssetUrl()` + Tauri 环境适配处理，不硬编码协议前缀。 |
| **中文字体栈** | PingFang SC, SF Mono | Microsoft YaHei, Consolas | Noto Sans CJK SC, DejaVu Sans Mono | 保留多平台 CJK 回退字体栈；检测字体缺失时在文档说明推荐安装 `noto-fonts-cjk`。 |
| **快捷键体系** | `Cmd + O / F / P / \` | `Ctrl + O / F / P / \` | `Ctrl + O / F / P / \` | 前端统一判断 `navigator.platform` / Tauri OS 类型，支持 `Mod` 抽象键；保留 `↑ / ↓` 切文件与 `/` 快速搜索。 |
| **文件打开与单实例** | Finder 双击触发 `RunEvent::Opened` | 资源管理器双击走 CLI 参数 | 桌面环境 `.desktop` 走 CLI 参数 | 使用 `tauri-plugin-single-instance` 捕获二次 CLI 启动，并处理 macOS `Opened` 事件；支持按「新建窗口」打开不同项目目录。 |
| **文件句柄锁定** | 删除打开的文件无阻塞 | **文件/目录被打开句柄占用时无法重命名或删除** | 无阻塞 | 读文件瞬间读完即释放句柄，**绝不长时间持有 `File` 句柄**；Watcher 在切目录/关窗时立即 drop。 |
| **剪贴板兼容性** | 原生支持良好 | 偶发剪贴板被其他软件短暂锁定 | Wayland / X11 剪贴板表现差异 | 使用 `tauri-plugin-clipboard-manager` 替代脆弱的 `document.execCommand('copy')` 回退方案，保证复制代码与 TSV 表格三端稳定。 |
| **缩放与高分屏** | Retina 2x | 125% / 150% / 200% DPI 缩放 | Wayland/X11 Fractional Scaling | CSS 全部使用相对单位与响应式布局，支持 `Cmd/Ctrl + +/-/0` 页面缩放。 |

---

## 6. 前后端 IPC 接口契约

### 6.1 Commands（前端调用 Rust）

```rust
// 1. 打开工作区（选目录 / 拖拽 / CLI 初始化）
#[tauri::command]
async fn open_workspace(
    window: tauri::WebviewWindow,
    path: String,
) -> Result<WorkspaceSnapshot, AppError>;

// 返回结构
struct WorkspaceSnapshot {
    workspace_id: String,
    root_name: String,
    root_path: String,       // 仅用于 UI 标题/tooltip 展示
    files: Vec<DocEntry>,    // 已排序的 .md 清单
    initial_file: Option<String>, // 若用户直接双击某 .md 打开，指示默认选中它
}

struct DocEntry {
    rel_path: String,        // POSIX 格式，如 "01-arch/overview.md"
    name: String,            // "overview.md"
    dir: String,             // "01-arch"（根目录为 ""）
    size: u64,
    modified_ms: u64,
}

// 2. 按需读取文档正文
#[tauri::command]
async fn read_doc(
    window: tauri::WebviewWindow,
    rel_path: String,
) -> Result<DocContent, AppError>;

struct DocContent {
    rel_path: String,
    text: String,
    size: u64,
    modified_ms: u64,
    lossy_utf8: bool,        // 非标准 UTF-8 时给前端提示
}

// 3. 全文搜索
#[tauri::command]
async fn search_docs(
    window: tauri::WebviewWindow,
    query: String,
    case_sensitive: bool,
) -> Result<SearchResponse, AppError>;

struct SearchResponse {
    total_matches: usize,
    truncated: bool,
    groups: Vec<FileMatchGroup>,
}

// 4. 语法高亮（可选批量）
#[tauri::command]
fn highlight_blocks(blocks: Vec<CodeBlockInput>) -> Vec<String>;

// 5. 导出自包含 HTML
#[tauri::command]
async fn export_html(target_path: String, html_content: String) -> Result<(), AppError>;

// 6. 读取 / 保存用户偏好与最近工作区
#[tauri::command]
fn get_preferences() -> Result<UserPreferences, AppError>;
#[tauri::command]
fn save_preferences(prefs: UserPreferences) -> Result<(), AppError>;
```

### 6.2 Events（Rust 推送前端）

| 事件名 | Payload | 触发时机 |
| :--- | :--- | :--- |
| `workspace://tree-changed` | `{ files: Vec<DocEntry> }` | 工作区内有 `.md` 文件新增、删除或重命名 |
| `workspace://file-modified` | `{ rel_path: String, modified_ms: u64, size: u64 }` | 某个 `.md` 文件内容被外部修改 |
| `workspace://open-requested` | `{ path: String }` | 通过系统文件关联或单实例 CLI 传入新路径 |

---

## 7. 持久化与多窗口模型

1. **多窗口管理**：
   - 每个窗口以 `window.label()` 作为 key 在 Rust 全局 `WorkspaceRegistry: RwLock<HashMap<String, WorkspaceState>>` 中维护独立的工作区状态和 Watcher 句柄。
   - 用户可以同时打开多个窗口分别阅读不同仓库的 Spec，互不干扰。
2. **配置文件存储**：
   - 使用系统标准应用配置目录（macOS `~/Library/Application Support/...`、Windows `%APPDATA%\...`、Linux `~/.config/...`）存放 `config.json`：
     - `theme`: `"light" | "dark" | "system"`
     - `doc_width`: `"980" | "fill" | ...`
     - `outline_visible`: `bool`
     - `show_ignored`: `bool`
     - `recent_workspaces`: 最近打开的 10 个路径及各路径上次阅读的 `last_file`（比原版全局 `localStorage` 只记一个文件名更合理）。

---

## 8. 打包分发与 CI/CD（GitHub Actions）

采用 `tauri-apps/tauri-action` 实现三端自动化构建：

| 目标平台 | Runner | 产物格式 | 构建与分发注意事项 |
| :--- | :--- | :--- | :--- |
| **macOS** | `macos-latest` | `.dmg`, `.app` | 目标 `universal-apple-darwin`（同时兼容 M 系列与 Intel）；正式分发建议配置 Developer ID 签名与公证（`notarytool`），避免 Gatekeeper 拦截。 |
| **Windows** | `windows-latest` | `.msi`, `-setup.exe` | 使用 NSIS 安装包，默认配置 WebView2 引导下载模式（Win10/11 大多已内置）；注意 `.md` 文件关联注册表项。 |
| **Linux** | `ubuntu-22.04` | `.deb`, `.AppImage`, `.rpm` | 构建环境需安装 `libwebkit2gtk-4.1-dev`、`libayatana-appindicator3-dev`、`librsvg2-dev` 等系统依赖。 |

---

## 9. 分期实施计划

### Phase 1：工程骨架与基础功能迁移（MVP）
- 初始化 Tauri v2 项目结构，将 [spec-viewer.html](file:///Users/bei.wu/Project/MyProjects/spec-viewer/spec-viewer.html) 拆分为 `frontend/` 静态模块（`marked` 与 `mermaid` 独立引入）。
- 实现 Rust `open_workspace`、`read_doc`、路径沙箱校验与跨平台自然排序。
- 接入原生目录选择弹窗、偏好持久化与窗口关闭清理。
- **验收标准**：三端可运行，可打开目录浏览全部 `.md`，现有样式、大纲、表格复制、Mermaid 与主题切换完全可用。

### Phase 2：桌面原生增强
- 实现基于 `notify-debouncer-mini` 的文件监听与防抖热更新（保持滚动位置）。
- 实现自定义协议 `spec-asset://`，打通文档内本地相对路径图片显示，并修复跨 `.md` 相对路径链接跳转。
- 实现 Rust `rayon` 并行全文检索，替代前端扫描。
- 接入 `syntect` 多语言语法高亮与 `tauri-plugin-clipboard-manager`。
- **验收标准**：边改 `.md` 边实时刷新；含本地图片、多级子目录、20+ 语言代码块的研发文档项目流畅阅读与检索。

### Phase 3：跨平台细节打磨与发布流水线
- 接入原生拖拽（目录/文件）、CLI 参数启动、系统 `.md` 文件关联与多窗口支持。
- 统一三端快捷键（`Cmd`/`Ctrl`），验证高 DPI 缩放、打印及「导出单文件 HTML」功能。
- 配置 GitHub Actions 三端构建脚本并在 macOS / Windows / Linux 实机或虚拟机完成回归验证。
