function getTauri() {
  return window.__TAURI__ || null;
}

export async function invokeCmd(cmd, args = {}) {
  const tauri = getTauri();
  if (!tauri?.core?.invoke) {
    throw new Error('Tauri IPC 不可用');
  }
  return tauri.core.invoke(cmd, args);
}

export async function pickOpenTarget() {
  return invokeCmd('pick_open_target');
}

export async function pickDirectory() {
  const tauri = getTauri();
  if (!tauri?.dialog?.open) {
    throw new Error('系统文件夹选择插件未就绪');
  }
  const selected = await tauri.dialog.open({
    directory: true,
    multiple: false,
    title: '选择 Markdown 文档目录',
  });
  return Array.isArray(selected) ? selected[0] || null : selected;
}

export async function pickMarkdownFile() {
  const tauri = getTauri();
  if (!tauri?.dialog?.open) {
    throw new Error('系统文件选择插件未就绪');
  }
  const selected = await tauri.dialog.open({
    directory: false,
    multiple: false,
    title: '选择 Markdown 文件（独立预览）',
    filters: [
      {
        name: 'Markdown 文档',
        extensions: ['md', 'markdown'],
      },
    ],
  });
  return Array.isArray(selected) ? selected[0] || null : selected;
}

export async function pickImageFile(defaultPath = null) {
  const tauri = getTauri();
  if (!tauri?.dialog?.open) {
    throw new Error('系统文件选择插件未就绪');
  }
  const selected = await tauri.dialog.open({
    directory: false,
    multiple: false,
    defaultPath: defaultPath || undefined,
    title: '选择图片文件（建议位于当前工作区内）',
    filters: [
      {
        name: '图片',
        extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'ico'],
      },
    ],
  });
  return Array.isArray(selected) ? selected[0] || null : selected;
}

export async function pickSaveHtmlPath(defaultPath) {
  const tauri = getTauri();
  if (!tauri?.dialog?.save) {
    throw new Error('系统保存弹窗插件未就绪');
  }
  return tauri.dialog.save({
    defaultPath,
    title: '导出为独立 HTML 文档',
    filters: [{ name: 'HTML 文件', extensions: ['html', 'htm'] }],
  });
}

export async function pickSavePdfPath(defaultPath) {
  const tauri = getTauri();
  if (!tauri?.dialog?.save) {
    throw new Error('系统保存弹窗插件未就绪');
  }
  return tauri.dialog.save({
    defaultPath,
    title: '导出为PDF',
    filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
  });
}

export async function pickSaveReviewPath(defaultPath) {
  const tauri = getTauri();
  if (!tauri?.dialog?.save) {
    throw new Error('系统保存弹窗插件未就绪');
  }
  return tauri.dialog.save({
    defaultPath,
    title: '导出 AI 审阅批注',
    filters: [
      { name: 'AI 审阅 Markdown (.md)', extensions: ['md'] },
      { name: '结构化 JSON (.json)', extensions: ['json'] },
    ],
  });
}

export async function confirmAction(message, title = 'Spec 阅读器') {
  const tauri = getTauri();
  if (tauri?.dialog?.confirm) {
    return !!(await tauri.dialog.confirm(message, {
      title,
      kind: 'warning',
      okLabel: '仍要保存',
      cancelLabel: '取消保存',
    }));
  }
  return typeof window.confirm === 'function' ? window.confirm(message) : false;
}

export async function openExternalUrl(url) {
  const tauri = getTauri();
  if (tauri?.opener?.openUrl) {
    await tauri.opener.openUrl(url);
    return;
  }
  window.open(url, '_blank', 'noopener,noreferrer');
}

export async function revealInFileManager(path) {
  const tauri = getTauri();
  if (!tauri?.opener?.revealItemInDir) {
    throw new Error('系统文件管理器插件未就绪');
  }
  await tauri.opener.revealItemInDir(path);
}

export async function writeClipboard(text) {
  const tauri = getTauri();
  if (tauri?.clipboardManager?.writeText) {
    try {
      await tauri.clipboardManager.writeText(text);
      return true;
    } catch (err) {
      console.warn('tauri clipboard writeText failed, trying web fallback', err);
    }
  }
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
  }
  return false;
}

export async function readClipboard() {
  const tauri = getTauri();
  if (tauri?.clipboardManager?.readText) {
    try {
      return (await tauri.clipboardManager.readText()) || '';
    } catch (err) {
      console.warn('tauri clipboard readText failed, trying web fallback', err);
    }
  }
  if (navigator.clipboard?.readText) {
    try {
      return (await navigator.clipboard.readText()) || '';
    } catch {}
  }
  return '';
}

export async function scanWorkspace(path) {
  return invokeCmd('scan_workspace', { path });
}

export async function openWorkspace(path) {
  return invokeCmd('open_workspace', { path });
}

export async function closeWorkspace() {
  return invokeCmd('close_workspace');
}

export async function readDoc(relPath) {
  return invokeCmd('read_doc', { relPath });
}

export async function saveDoc(relPath, text) {
  return invokeCmd('save_doc', { relPath, text });
}

export async function searchDocs(query) {
  return invokeCmd('search_docs', { query });
}

export async function getHighlightCss() {
  return invokeCmd('get_highlight_css_cmd');
}

export async function highlightCodeBlocks(blocks) {
  return invokeCmd('highlight_code_blocks', { blocks });
}

export async function getPreferences() {
  return invokeCmd('get_preferences');
}

export async function savePreferences(prefs) {
  return invokeCmd('save_preferences', { prefs });
}

export async function removeRecentWorkspace(path) {
  return invokeCmd('remove_recent_workspace', { path });
}

export async function removeRecentFile(path) {
  return invokeCmd('remove_recent_file', { path });
}

export async function clearRecentFiles() {
  return invokeCmd('clear_recent_files');
}

export async function clearRecentWorkspaces() {
  return invokeCmd('clear_recent_workspaces');
}

export async function reorderRecentWorkspaces(orderedPaths) {
  return invokeCmd('reorder_recent_workspaces', { orderedPaths });
}

export async function saveFolderOrder(key, orderedDirs) {
  return invokeCmd('save_folder_order', { key, orderedDirs });
}

export async function togglePinnedDir(entry) {
  return invokeCmd('toggle_pinned_dir', { entry });
}

export async function reorderPinnedDirs(ordered) {
  return invokeCmd('reorder_pinned_dirs', { ordered });
}

export async function takeStartupPath() {
  return invokeCmd('take_startup_path');
}

export async function openNewWindow(path = null) {
  return invokeCmd('new_window', { path });
}

export async function readAssetDataUrl(relPath) {
  return invokeCmd('read_asset_data_url', { relPath });
}

export async function exportHtml(targetPath, htmlContent) {
  return invokeCmd('export_html', { targetPath, htmlContent });
}

export async function exportPdf(targetPath) {
  return invokeCmd('export_pdf', { targetPath });
}

export async function printDoc() {
  return invokeCmd('print_doc');
}

export async function getAppVersion() {
  return invokeCmd('get_app_version');
}

export async function checkUpdate() {
  return invokeCmd('check_update');
}

export async function installUpdate() {
  return invokeCmd('install_update');
}

export async function subscribeUpdaterProgress(onProgress) {
  const tauri = getTauri();
  const listen = tauri?.event?.listen;
  if (!listen) return null;
  return listen('updater://progress', (event) => {
    onProgress?.(event.payload);
  });
}

export function getWindowLabel() {
  const tauri = getTauri();
  return tauri?.webviewWindow?.getCurrentWebviewWindow?.()?.label || 'main';
}

export function toSpecAssetUrl(relPath) {
  const label = encodeURIComponent(getWindowLabel());
  const encodedPath = relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');

  const isWin = navigator.platform.toUpperCase().includes('WIN');
  return isWin
    ? `http://spec-asset.localhost/${label}/${encodedPath}`
    : `spec-asset://localhost/${label}/${encodedPath}`;
}

export async function subscribeWorkspaceEvents({ onTreeChanged, onFileModified, onOpenRequested }) {
  const tauri = getTauri();
  const listen = tauri?.event?.listen;
  if (!listen) return [];

  const unlistenTree = await listen('workspace://tree-changed', (event) => {
    onTreeChanged?.(event.payload);
  });
  const unlistenMod = await listen('workspace://file-modified', (event) => {
    onFileModified?.(event.payload);
  });
  const unlistenOpen = await listen('workspace://open-requested', (event) => {
    onOpenRequested?.(event.payload);
  });
  return [unlistenTree, unlistenMod, unlistenOpen];
}

export async function subscribeFileDrop({ onEnter, onLeave, onDrop }) {
  const tauri = getTauri();
  const webview = tauri?.webview?.getCurrentWebview?.();
  if (!webview?.onDragDropEvent) return null;

  return webview.onDragDropEvent((event) => {
    const type = event?.payload?.type;
    if (type === 'enter' || type === 'over') {
      onEnter?.();
    } else if (type === 'leave' || type === 'cancel') {
      onLeave?.();
    } else if (type === 'drop') {
      onLeave?.();
      const paths = event?.payload?.paths || [];
      if (paths.length > 0) {
        onDrop?.(paths[0]);
      }
    }
  });
}

export function formatError(err) {
  if (!err) return '未知错误';
  if (typeof err === 'string') return err;
  if (err.message) return err.message;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}
