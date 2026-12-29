# Spec 阅读器（Spec Viewer）

基于 **Rust + Tauri v2** 的跨平台只读 Markdown / Mermaid 研发文档客户端，支持 macOS、Windows 与 Linux。

## 核心特性

- **完全只读**：安全沙箱隔离工作区路径，绝不修改原 `.md` 文件。
- **开箱即用**：支持选择文件夹、原生拖拽、命令行传入目录/文件、系统文件关联双击打开及多窗口浏览。
- **实时热更新**：基于 `notify` 防抖监听文件增删改，编辑文档时自动无感刷新并保持当前滚动位置。
- **研发文档增强**：
  - GFM 渲染 + `mermaid` 流程图自动成图（明暗主题自适应局部重绘）
  - `syntect` 多语言代码高亮 + 一键复制
  - 自定义 `spec-asset://` 协议安全加载本地相对路径图片
  - 表格横向滚动与一键复制 TSV（可直接粘贴至 Excel）
  - H1–H4 右侧大纲 + Scroll Spy 滚动跟随 + 精确跨文档相对链接跳转
  - `rayon` 多线程跨文档全文检索（按行号与所属标题定位）
  - 导出自包含单文件 HTML（内联样式、Mermaid SVG 与本地图片）与打印友好视图

## 快捷键

| 快捷键 | 功能 |
| :--- | :--- |
| `Cmd / Ctrl + O` | 选择文件夹 |
| `Cmd / Ctrl + N` | 打开新窗口 |
| `Cmd / Ctrl + F` / `/` | 聚焦全文搜索 |
| `Cmd / Ctrl + \` | 切换渲染 / 源码视图 |
| `Cmd / Ctrl + E` | 导出独立单文件 HTML |
| `Cmd / Ctrl + P` | 打印 |
| `↑` / `↓` | 切换上 / 下一篇文档 |
| `Esc` | 退出搜索输入并返回当前文档 |

## 本地开发与构建

### 前置依赖
- Rust 工具链与 `cargo-tauri`（`cargo install tauri-cli --version "^2"`）
- Linux 构建需安装：`libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf`

### 常用命令

```bash
# 运行 Rust 单元测试
cd src-tauri && cargo test

# 启动开发模式
cd src-tauri && cargo tauri dev

# 构建当前平台发布包
cd src-tauri && cargo tauri build
```

## 相关文档
- 工程设计文档：[docs/DESIGN.md](docs/DESIGN.md)
- 原始单文件网页版：[docs/spec-viewer.html](docs/spec-viewer.html)
