import { $, $$, esc, resolveRelPath, toast } from './utils.js';
import {
  bindWorkspaceMaps,
  byPath,
  dirCollapseKey,
  expandAncestors,
  folderOrderKey,
  getWorkspaceBaseDir,
  isDirectoryPinned,
  pinEntryKey,
  removeWorkspaceCache,
  resetWorkspaceState,
  state,
} from './state.js';
import {
  clearRecentFiles,
  clearRecentWorkspaces,
  closeWorkspace,
  confirmAction,
  exportHtml,
  exportPdf,
  formatError,
  getHighlightCss,
  getPreferences,
  openExternalUrl,
  openWorkspace,
  pickDirectory,
  pickMarkdownFile,
  pickOpenTarget,
  pickSaveHtmlPath,
  pickSavePdfPath,
  printDoc,
  readAssetDataUrl,
  readDoc,
  removeRecentFile,
  removeRecentWorkspace,
  reorderPinnedDirs,
  reorderRecentWorkspaces,
  saveDoc,
  saveFolderOrder,
  savePreferences,
  scanWorkspace,
  subscribeFileDrop,
  subscribeWorkspaceEvents,
  takeStartupPath,
  togglePinnedDir,
} from './ipc.js';
import {
  createSanitizedArticle,
  decorCode,
  parseMarkdown,
  rewriteLocalImages,
  tagHeadings,
  updateDocHeader,
  wrapTables,
} from './renderer.js';
import { renderMermaidBlocks, rerenderMermaidTheme } from './mermaid-runner.js';
import { buildOutline, clearOutlineLock, scrollToAnchor, updateSpy } from './outline.js';
import {
  getSiblingDirPaths,
  getWorkspaceEntries,
  initSidebarDragReorder,
  renderSidebar,
  reorderRelative,
  updateSidebarDirtyDot,
  updateSidebarFooter,
  updateSidebarSelection,
} from './sidebar.js';
import { closeSearchModal, initDocSearchHighlighter, openSearchModal, runSearch } from './search.js';
import { analyzeMarkdownLoss, RichMarkdownController } from './rich-editor.js';
import { initContextMenu } from './context-menu.js';
import { initReviewComments } from './comments.js';
import { initUpdater } from './updater.js';

const isMac = navigator.platform.toUpperCase().includes('MAC');
let reviewComments = null;
let docSearch = null;
let updater = null;
let workspaceLoadSeq = 0;
let docRenderSeq = 0;
let splitPreviewSeq = 0;
const inflightScans = new Map();
const failedScanWorkspaces = new Set();

function handleLinkNavigation(href) {
  if (!href) return;
  if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
    openExternalUrl(href).catch((err) => toast('打开链接失败：' + formatError(err)));
    return;
  }

  if (/^#[^#]/.test(href)) {
    let targetId = href.slice(1);
    try { targetId = decodeURIComponent(targetId); } catch {}
    scrollToAnchor(targetId);
    return;
  }

  const [rawBeforeHash, rawHashPart = ''] = href.split('#');
  const rawFilePart = rawBeforeHash.split('?')[0];
  if (/\.(md|markdown)$/i.test(rawFilePart)) {
    let filePart = rawFilePart;
    try { filePart = decodeURIComponent(filePart); } catch {}
    let hashPart = rawHashPart;
    try { hashPart = decodeURIComponent(hashPart); } catch {}

    const resolved = resolveRelPath(state.currentPath, filePart);
    let target = resolved ? byPath(resolved) : null;
    if (!target) {
      const base = filePart.split(/[/\\]/).pop();
      target = state.files.find((x) => x.name === base) || null;
    }

    if (target) {
      openFile(target.rel_path, hashPart);
    } else if (state.isSingleFile) {
      toast('独立文件模式下未加载所在目录，无法跳转关联文档：' + filePart);
    } else {
      toast('当前工作区未找到该文档：' + filePart);
    }
  }
}

const richCtrl = new RichMarkdownController({
  getWorkspaceContext: () => ({
    rootPath: getWorkspaceBaseDir(state),
    currentPath: state.currentPath,
  }),
  onDirtyChange: (nextMd, isDirty, relPath = state.currentPath) => {
    const targetPath = relPath || state.currentPath;
    if (!targetPath) return;
    const wasDirty = state.drafts.has(targetPath);
    if (isDirty) state.drafts.set(targetPath, nextMd);
    else state.drafts.delete(targetPath);
    if (wasDirty !== isDirty) {
      updateSaveButton();
      updateSidebarDirtyDot(state, targetPath);
    }
  },
  onHeadingsChange: (art, mdText, relPath = state.currentPath) => {
    if (relPath && relPath !== state.currentPath) return;
    buildOutline();
    updateSpy();
    const entry = byPath(state.currentPath);
    if (entry) updateDocHeader(entry, mdText, art, state.rootName, state.isSingleFile);
    reviewComments?.refreshOverlays();
    docSearch?.refresh();
  },
  onRoundTripLoss: (loss, relPath) => {
    if (relPath && relPath !== state.currentPath) return;
    toast(
      `⚠ 检测到富文本解析可能丢内容（${loss.before.totalLines} 行 → ${loss.after.totalLines} 行），建议切到「分屏 / 编辑」源码模式编辑`
    );
  },
  onNavigateLink: handleLinkNavigation,
});

function effectiveTheme(prefTheme) {
  if (prefTheme === 'dark' || prefTheme === 'light') return prefTheme;
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches
    ? 'dark'
    : 'light';
}

function applyTheme(theme) {
  const resolved = effectiveTheme(theme);
  document.documentElement.setAttribute('data-theme', resolved);
  $('#themeBtn').textContent = resolved === 'dark' ? '☀️' : '🌙';
}

function persistPrefs() {
  savePreferences(state.prefs).catch((err) => {
    console.warn('savePreferences failed', err);
  });
}

function applyDocWidth(v, skipSave = false) {
  const s = String(v);
  const isFill = s === 'fill';
  const n = parseInt(v, 10);
  const val = isFill ? '100%' : (n >= 720 ? n : 980) + 'px';
  document.documentElement.style.setProperty('--docw', val);

  if (!skipSave) {
    state.prefs.doc_width = s;
    persistPrefs();
  }

  $$('#morePop .w-presets button').forEach((b) => {
    b.classList.toggle('on', b.getAttribute('data-w') === s);
  });

  const r = $('#widthRange');
  r.value = isFill ? r.max : String(n || 980);
  r.disabled = isFill;
  r.style.opacity = isFill ? '0.4' : '1';
  $('#widthVal').textContent = isFill ? '全宽' : val;
  updateSpy();
  reviewComments?.refreshOverlays();
  docSearch?.refresh();
}

const DEFAULT_SIDEBAR_WIDTH = 250;
const DEFAULT_OUTLINE_WIDTH = 218;

function clampSidebarWidth(w) {
  const n = Math.round(Number(w) || DEFAULT_SIDEBAR_WIDTH);
  const olVisible =
    document.body.classList.contains('has-doc') &&
    !document.body.classList.contains('outline-off') &&
    window.innerWidth > 920;
  const olW = olVisible ? parseInt(getComputedStyle(document.documentElement).getPropertyValue('--olw'), 10) || DEFAULT_OUTLINE_WIDTH : 0;
  const maxW = Math.max(220, Math.min(520, window.innerWidth - olW - 260));
  return Math.max(180, Math.min(maxW, n));
}

function clampOutlineWidth(w) {
  const n = Math.round(Number(w) || DEFAULT_OUTLINE_WIDTH);
  const sbVisible = !document.body.classList.contains('sb-off');
  const sbW = sbVisible ? parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sbw'), 10) || DEFAULT_SIDEBAR_WIDTH : 0;
  const maxW = Math.max(200, Math.min(480, window.innerWidth - sbW - 260));
  return Math.max(160, Math.min(maxW, n));
}

function applySidebarWidth(px, skipSave = false) {
  const clamped = clampSidebarWidth(px);
  document.documentElement.style.setProperty('--sbw', `${clamped}px`);
  state.prefs.sidebar_width = clamped;
  if (!skipSave) persistPrefs();
  reviewComments?.refreshOverlays();
  docSearch?.refresh();
  return clamped;
}

function applyOutlineWidth(px, skipSave = false) {
  const clamped = clampOutlineWidth(px);
  document.documentElement.style.setProperty('--olw', `${clamped}px`);
  state.prefs.outline_width = clamped;
  if (!skipSave) persistPrefs();
  reviewComments?.refreshOverlays();
  docSearch?.refresh();
  return clamped;
}

function wirePaneResizer(handle, { onStart, onMove, onReset, onEnd }) {
  if (!handle) return;
  handle.addEventListener('dblclick', (e) => {
    e.preventDefault();
    onReset();
  });
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    handle.classList.add('dragging');
    document.body.classList.add('is-col-resizing');
    const startState = onStart(e);

    const handleMove = (ev) => onMove(ev, startState);
    const handleUp = () => {
      handle.classList.remove('dragging');
      document.body.classList.remove('is-col-resizing');
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      window.removeEventListener('blur', handleUp);
      onEnd();
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('blur', handleUp);
  });
}

function wireColumnResizers() {
  wirePaneResizer($('#sbResizer'), {
    onStart: (e) => ({
      startX: e.clientX,
      startW: $('#sidebar')?.getBoundingClientRect().width || DEFAULT_SIDEBAR_WIDTH,
    }),
    onMove: (ev, s) => {
      applySidebarWidth(s.startW + (ev.clientX - s.startX), true);
    },
    onReset: () => applySidebarWidth(DEFAULT_SIDEBAR_WIDTH),
    onEnd: () => persistPrefs(),
  });

  wirePaneResizer($('#olResizer'), {
    onStart: (e) => ({
      startX: e.clientX,
      startW: $('#outline')?.getBoundingClientRect().width || DEFAULT_OUTLINE_WIDTH,
    }),
    onMove: (ev, s) => {
      applyOutlineWidth(s.startW + (s.startX - ev.clientX), true);
    },
    onReset: () => applyOutlineWidth(DEFAULT_OUTLINE_WIDTH),
    onEnd: () => persistPrefs(),
  });
}

function updateSaveButton() {
  const btn = $('#saveBtn');
  if (!btn) return;
  const isDirty = !!state.currentPath && state.drafts.has(state.currentPath);
  btn.hidden = !isDirty;
  btn.textContent = isDirty ? '● 未保存 · 点击保存' : '已保存';
}

function updateSeg() {
  $('#viewRender').classList.toggle('on', state.view === 'render');
  $('#viewEdit').classList.toggle('on', state.view === 'edit');
  $('#viewSplit').classList.toggle('on', state.view === 'split');
  $('#content').classList.toggle('is-editor-mode', state.view === 'edit' || state.view === 'split');
  if (state.view === 'edit') {
    $('#backTop').classList.remove('show');
  }
  updateSaveButton();
}

function getEffectiveText(entry, diskRecord) {
  if (state.drafts.has(entry.rel_path)) {
    return state.drafts.get(entry.rel_path);
  }
  return diskRecord.text;
}

function parseToSafeHtml(text) {
  try {
    return parseMarkdown(text);
  } catch (e) {
    return `<p><em>Markdown 解析失败：${esc(e.message)}</em></p><pre>${esc(text)}</pre>`;
  }
}

function closeCurrentDocToHome() {
  if (state.view === 'render') {
    richCtrl.flushPendingSync();
  }
  closeWorkspace().catch(() => {});
  showWelcome();
}

function showWelcome(msg = '') {
  richCtrl.destroy();
  document.body.classList.remove('has-doc');
  resetWorkspaceState();
  reviewComments?.closeAll();
  reviewComments?.loadForWorkspace();
  docSearch?.clear();
  updateSidebarFooter(state);
  renderSidebar(state);
  $('#outlineNav').innerHTML = '';
  $('#crumbDir').hidden = true;
  $('#crumbSep').hidden = true;
  $('#docTitle').textContent = 'Spec 阅读器';
  $('#morePop').hidden = true;
  $('#content').classList.remove('is-editor-mode');
  $('#backTop').classList.remove('show');
  updateSaveButton();

  const recentFiles = (state.prefs.recent_files || [])
    .slice()
    .sort((a, b) => (b.last_opened_ms || 0) - (a.last_opened_ms || 0))
    .slice(0, 6);
  const recentFilesHtml =
    '<div class="w-section">' +
    '<div class="w-sec-head"><span>最近打开的文件</span>' +
    (recentFiles.length
      ? '<button class="w-sec-clear" id="clearRecentFilesBtn" type="button">清除</button>'
      : '') +
    '</div>' +
    (recentFiles.length
      ? '<div class="recent-list">' +
        recentFiles
          .map(
            (f) =>
              `<button class="recent-item" type="button" data-recent-path="${esc(f.path)}" title="${esc(f.path)}">` +
              '<span class="recent-ico" aria-hidden="true">' +
              '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 01-1 1h-7.5a1 1 0 01-1-1V3.2a1 1 0 011-1z"/><path d="M9 2.4v3.3h3.3"/></svg>' +
              '</span>' +
              `<span class="recent-name">${esc(f.name || f.path.split(/[/\\]/).pop() || f.path)}</span>` +
              `<span class="recent-path">${esc(f.path)}</span>` +
              '<span class="recent-arrow" aria-hidden="true">→</span>' +
              '</button>'
          )
          .join('') +
        '</div>'
      : '<div class="recent-empty">暂无最近打开的独立文件，点击「打开文件夹 / 文件」或拖入 .md 文件后将显示在此处</div>') +
    '</div>';

  const recents = (state.prefs.recent_workspaces || []).slice(0, 6);
  const recentHtml = recents.length
    ? '<div class="w-section">' +
      '<div class="w-sec-head"><span>最近工作区</span>' +
      '<button class="w-sec-clear" id="clearRecentWsBtn" type="button">清除</button>' +
      '</div>' +
      '<div class="recent-list">' +
      recents
        .map(
          (r) =>
            `<button class="recent-item" type="button" data-recent-path="${esc(r.path)}" title="${esc(r.path)}">` +
            '<span class="recent-ico" aria-hidden="true">' +
            '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 4.2A1.2 1.2 0 013 3h3l1.3 1.5H13A1.2 1.2 0 0114.2 5.7v6.1A1.2 1.2 0 0113 13H3a1.2 1.2 0 01-1.2-1.2V4.2z"/></svg>' +
            '</span>' +
            `<span class="recent-name">${esc(r.name)}</span>` +
            `<span class="recent-path">${esc(r.path)}</span>` +
            '<span class="recent-arrow" aria-hidden="true">→</span>' +
            '</button>'
        )
        .join('') +
      '</div></div>'
    : '';

  const mod = isMac ? '⌘' : 'Ctrl+';
  const shiftMod = isMac ? '⇧⌘' : 'Ctrl+Shift+';
  const kbd = (key) => `<span class="kbd">${mod}${key}</span>`;
  const shiftKbd = (key) => `<span class="kbd">${shiftMod}${key}</span>`;

  $('#content').innerHTML =
    '<div class="welcome-wrap"><div class="welcome">' +
    (msg
      ? `<div class="w-warn"><svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><circle cx="8" cy="8" r="6.2"/><path d="M8 5v3.4M8 11.1h.01"/></svg><span>${esc(msg)}</span></div>`
      : '') +
    '<div class="w-hero">' +
    '<div class="w-logo" aria-hidden="true">' +
    '<svg viewBox="0 0 28 28" width="26" height="26" fill="none">' +
    '<rect x="4" y="3" width="20" height="22" rx="4" stroke="currentColor" stroke-width="1.7"/>' +
    '<path d="M9 9.5h10M9 14h10M9 18.5h6" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>' +
    '</svg>' +
    '</div>' +
    '<div class="w-hero-text">' +
    '<h1>Spec 阅读器</h1>' +
    '<p class="w-sub">本地 Markdown 与 Mermaid 研发文档工作区 · 支持所见即所得编辑、源码分屏与独立导出</p>' +
    '</div>' +
    '</div>' +
    '<div class="w-actions">' +
    '<button class="w-action-primary" id="wPick" type="button">' +
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 4.2A1.2 1.2 0 013 3h2.8l1.2 1.4H13a1.2 1.2 0 011.2 1.2v6.2A1.2 1.2 0 0113 13H3a1.2 1.2 0 01-1.2-1.2V4.2z"/><path d="M8 6.8v3.6M6.2 8.6h3.6"/></svg>' +
    '<span>打开文件夹 / 文件</span>' +
    kbd('O') +
    '</button>' +
    '<div class="w-drop-hint">' +
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V3.5M5.5 6L8 3.5 10.5 6"/><path d="M2.5 10.5v2a1 1 0 001 1h9a1 1 0 001-1v-2"/></svg>' +
    '<span>拖拽文件夹或独立 .md 文件到窗口即可打开</span>' +
    '</div>' +
    '</div>' +
    recentFilesHtml +
    recentHtml +
    '<div class="w-section">' +
    '<div class="w-sec-head">快捷键</div>' +
    '<div class="w-shortcuts">' +
    `<div class="w-sc"><span>打开文件夹 / 文件</span>${kbd('O')}</div>` +
    `<div class="w-sc"><span>切换预览 / 编辑 / 分屏</span>${kbd('\\')}</div>` +
    `<div class="w-sc"><span>跨文档全文检索</span><span class="w-sc-keys">${kbd('F')}<span class="w-or">/</span><span class="kbd">/</span></span></div>` +
    `<div class="w-sc"><span>保存文档修改</span>${kbd('S')}</div>` +
    `<div class="w-sc"><span>导出独立 HTML</span>${kbd('E')}</div>` +
    `<div class="w-sc"><span>导出为PDF</span>${shiftKbd('E')}</div>` +
    `<div class="w-sc"><span>打印</span>${kbd('P')}</div>` +
    `<div class="w-sc"><span>收起 / 展开侧边栏</span>${kbd('B')}</div>` +
    '</div>' +
    '</div>' +
    '<div class="w-foot">' +
    `<button id="wCheckUpdate" class="w-ver-btn" type="button" title="检查 GitHub 最新版本">Spec 阅读器 <span id="wAppVer">v${esc(updater?.getVersion?.() || '0.1.1')}</span> · 检查更新</button>` +
    '</div>' +
    '</div></div>';
}

async function fetchDoc(entry, expectedRoot = state.rootPath) {
  const targetCache = expectedRoot
    ? state.workspaceDocCaches.get(expectedRoot) || state.docCache
    : state.docCache;
  const cached = targetCache.get(entry.rel_path);
  if (cached && cached.modified_ms === entry.modified_ms) {
    return cached;
  }

  const doc = await readDoc(entry.rel_path);
  const record = {
    modified_ms: doc.modified_ms,
    text: doc.text,
    html: null,
    lossy_utf8: doc.lossy_utf8,
  };
  if (expectedRoot && state.workspaceDocCaches.has(expectedRoot)) {
    state.workspaceDocCaches.get(expectedRoot).set(entry.rel_path, record);
  } else if (state.rootPath === expectedRoot) {
    state.docCache.set(entry.rel_path, record);
  }
  return record;
}

async function renderArticleInto(
  container,
  entry,
  text,
  expectedView,
  anchor = '',
  restoreScrollTop = null,
  expectedRoot = state.rootPath,
  renderToken = null
) {
  const html = parseToSafeHtml(text);
  const art = createSanitizedArticle(html);
  rewriteLocalImages(art, entry.rel_path);
  tagHeadings(art);
  wrapTables(art);
  container.replaceChildren(art);

  const isStillValid = () =>
    art.isConnected &&
    state.rootPath === expectedRoot &&
    state.currentPath === entry.rel_path &&
    state.view === expectedView &&
    (renderToken == null ||
      (expectedView === 'split' ? renderToken === splitPreviewSeq : renderToken === docRenderSeq));

  await decorCode(art);
  if (!isStillValid()) return;

  buildOutline();
  updateDocHeader(entry, text, art, state.rootName, state.isSingleFile);
  reviewComments?.refreshOverlays();
  reviewComments?.renderDrawer();
  docSearch?.refresh();

  if (restoreScrollTop != null) {
    container.scrollTop = restoreScrollTop;
  } else {
    container.scrollTop = 0;
  }
  if (anchor) {
    requestAnimationFrame(() => {
      if (isStillValid()) scrollToAnchor(anchor);
    });
  }
  updateSpy();

  await renderMermaidBlocks(art);
  if (isStillValid()) {
    if (anchor) {
      scrollToAnchor(anchor, null, { instant: true, noFlash: true });
    } else if (restoreScrollTop != null) {
      container.scrollTop = restoreScrollTop;
    }
    updateDocHeader(entry, text, art, state.rootName, state.isSingleFile);
    updateSpy();
    reviewComments?.refreshOverlays();
    docSearch?.refresh();
  }
}

async function showDoc(entry, anchor = '', restoreScrollTop = null) {
  const seq = ++docRenderSeq;
  const expectedRoot = state.rootPath;
  richCtrl.flushPendingSync();
  clearOutlineLock();
  reviewComments?.closeAll();
  state.currentPath = entry.rel_path;
  state.view = 'render';
  updateSeg();
  if ($('#sidebar .file-item')) {
    updateSidebarSelection(state);
  } else {
    renderSidebar(state);
  }
  document.body.classList.add('has-doc');

  let record;
  try {
    record = await fetchDoc(entry, expectedRoot);
  } catch (err) {
    if (seq === docRenderSeq && state.rootPath === expectedRoot) {
      toast('读取文件失败：' + formatError(err));
    }
    return;
  }

  if (
    seq !== docRenderSeq ||
    state.rootPath !== expectedRoot ||
    state.currentPath !== entry.rel_path ||
    state.view !== 'render'
  ) {
    return;
  }

  if (record.lossy_utf8) {
    toast('提示：文件包含非 UTF-8 字节，已按容错模式解码');
  }

  const text = getEffectiveText(entry, record);
  const isDirty = state.drafts.has(entry.rel_path);
  const c = $('#content');

  try {
    richCtrl.mount(c, entry.rel_path, text, isDirty);
    if (restoreScrollTop != null) {
      c.scrollTop = restoreScrollTop;
    } else {
      c.scrollTop = 0;
    }
    if (anchor) {
      requestAnimationFrame(() => {
        if (seq === docRenderSeq && state.rootPath === expectedRoot) {
          scrollToAnchor(anchor);
        }
      });
    }
    updateSpy();
    reviewComments?.refreshOverlays();
    reviewComments?.renderDrawer();
    docSearch?.refresh();

    await richCtrl.whenMermaidSettled();
    if (
      seq === docRenderSeq &&
      state.rootPath === expectedRoot &&
      state.currentPath === entry.rel_path &&
      state.view === 'render'
    ) {
      if (anchor) {
        scrollToAnchor(anchor, null, { instant: true, noFlash: true });
      } else if (restoreScrollTop != null) {
        c.scrollTop = restoreScrollTop;
      }
      updateSpy();
      reviewComments?.refreshOverlays();
      docSearch?.refresh();
    }
  } catch (err) {
    console.warn('rich editor mount fallback', err);
    richCtrl.destroy();
    await renderArticleInto(c, entry, text, 'render', anchor, restoreScrollTop, expectedRoot, seq);
  }
}

function buildEditorMarkup(text, isDirty) {
  const lines = text.split('\n').length;
  const saveKey = isMac ? '⌘S' : 'Ctrl+S';
  const badge = isDirty
    ? `<span class="dirty-badge">● 未保存（${saveKey} 保存）</span>`
    : '<span>Markdown 编辑 · 已同步磁盘</span>';
  return (
    `<div class="editor-bar">${badge}<span class="editor-bar-right"><span>${lines} 行</span><button class="rt-close-btn editor-close-btn" type="button" data-close-doc="1" title="关闭当前文档并返回首页">✕ 关闭</button></span></div>` +
    `<textarea class="md-editor" spellcheck="false" placeholder="在此输入 Markdown 内容...">${esc(text)}</textarea>`
  );
}

function bindEditorTextarea(container, entry, diskText, onLiveUpdate) {
  const ta = $('.md-editor', container);
  if (!ta) return;

  let timer = null;

  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Tab') {
      e.preventDefault();
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      ta.value = ta.value.slice(0, start) + '  ' + ta.value.slice(end);
      ta.selectionStart = ta.selectionEnd = start + 2;
      ta.dispatchEvent(new Event('input'));
    }
  });

  ta.addEventListener('input', () => {
    const val = ta.value;
    const wasDirty = state.drafts.has(entry.rel_path);
    // Compare against the latest on-disk text (updated after each save), not the text at mount time
    const baseline = state.docCache.get(entry.rel_path)?.text ?? diskText;
    const isDirty = val !== baseline;
    if (isDirty) state.drafts.set(entry.rel_path, val);
    else state.drafts.delete(entry.rel_path);

    if (wasDirty !== isDirty) {
      updateSaveButton();
      updateSidebarDirtyDot(state, entry.rel_path);
    }

    const bar = $('.editor-bar', container);
    if (bar) {
      const lines = val.split('\n').length;
      const saveKey = isMac ? '⌘S' : 'Ctrl+S';
      const badge = isDirty
        ? `<span class="dirty-badge">● 未保存（${saveKey} 保存）</span>`
        : '<span>Markdown 编辑 · 已同步磁盘</span>';
      bar.innerHTML = `${badge}<span class="editor-bar-right"><span>${lines} 行</span><button class="rt-close-btn editor-close-btn" type="button" data-close-doc="1" title="关闭当前文档并返回首页">✕ 关闭</button></span>`;
    }

    if (onLiveUpdate) {
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (!ta.isConnected) return;
        onLiveUpdate(val);
      }, 180);
    } else {
      updateDocHeader(entry, val, null, state.rootName, state.isSingleFile);
      docSearch?.refresh();
    }
  });
}

async function showEdit(entry) {
  const seq = ++docRenderSeq;
  const expectedRoot = state.rootPath;
  clearOutlineLock();
  richCtrl.destroy();
  reviewComments?.closeAll();
  state.currentPath = entry.rel_path;
  state.view = 'edit';
  updateSeg();
  if ($('#sidebar .file-item')) {
    updateSidebarSelection(state);
  } else {
    renderSidebar(state);
  }
  document.body.classList.add('has-doc');

  let record;
  try {
    record = await fetchDoc(entry, expectedRoot);
  } catch (err) {
    if (seq === docRenderSeq && state.rootPath === expectedRoot) {
      toast('读取文件失败：' + formatError(err));
    }
    return;
  }

  if (
    seq !== docRenderSeq ||
    state.rootPath !== expectedRoot ||
    state.currentPath !== entry.rel_path ||
    state.view !== 'edit'
  ) {
    return;
  }

  const text = getEffectiveText(entry, record);
  const isDirty = state.drafts.has(entry.rel_path);
  $('#content').innerHTML = `<div class="edit-wrap">${buildEditorMarkup(text, isDirty)}</div>`;
  $('#outlineNav').innerHTML = '<div class="empty" style="padding:6px 8px">编辑视图无大纲</div>';
  updateDocHeader(entry, text, null, state.rootName, state.isSingleFile);
  reviewComments?.renderDrawer();
  docSearch?.refresh();

  bindEditorTextarea($('#content'), entry, record.text, null);
}

function wireSplitResizer(pane, leftPane) {
  const resizer = $('.split-resizer', pane);
  if (!resizer || !leftPane) return;

  const applyRatio = (pct) => {
    const clamped = Math.min(78, Math.max(22, pct));
    state.splitRatio = clamped;
    leftPane.style.flexBasis = clamped + '%';
  };
  applyRatio(state.splitRatio);

  resizer.addEventListener('dblclick', () => applyRatio(50));

  resizer.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    resizer.classList.add('dragging');
    const rect = pane.getBoundingClientRect();

    const onUp = () => {
      resizer.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('blur', onUp);
    };
    const onMove = (ev) => {
      if (!pane.isConnected) {
        onUp();
        return;
      }
      if (rect.width <= 0) return;
      applyRatio(((ev.clientX - rect.left) / rect.width) * 100);
      reviewComments?.refreshOverlays();
      docSearch?.refresh();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    window.addEventListener('blur', onUp);
  });
}

async function showSplit(entry, anchor = '') {
  const seq = ++docRenderSeq;
  const expectedRoot = state.rootPath;
  clearOutlineLock();
  richCtrl.destroy();
  reviewComments?.closeAll();
  state.currentPath = entry.rel_path;
  state.view = 'split';
  updateSeg();
  if ($('#sidebar .file-item')) {
    updateSidebarSelection(state);
  } else {
    renderSidebar(state);
  }
  document.body.classList.add('has-doc');

  let record;
  try {
    record = await fetchDoc(entry, expectedRoot);
  } catch (err) {
    if (seq === docRenderSeq && state.rootPath === expectedRoot) {
      toast('读取文件失败：' + formatError(err));
    }
    return;
  }

  if (
    seq !== docRenderSeq ||
    state.rootPath !== expectedRoot ||
    state.currentPath !== entry.rel_path ||
    state.view !== 'split'
  ) {
    return;
  }

  const text = getEffectiveText(entry, record);
  const isDirty = state.drafts.has(entry.rel_path);

  $('#content').innerHTML =
    '<div class="split-pane">' +
    `<div class="split-left">${buildEditorMarkup(text, isDirty)}</div>` +
    '<div class="split-resizer" title="拖动调整分屏宽度（双击重置）"></div>' +
    '<div class="split-right"></div>' +
    '</div>';

  const pane = $('.split-pane');
  const leftPane = $('.split-left');
  const rightPane = $('.split-right');
  wireSplitResizer(pane, leftPane);

  let spyTick = false;
  rightPane.addEventListener(
    'scroll',
    () => {
      $('#backTop').classList.toggle('show', rightPane.scrollTop > 500);
      if (!spyTick) {
        spyTick = true;
        requestAnimationFrame(() => {
          spyTick = false;
          updateSpy();
        });
      }
    },
    { passive: true }
  );

  // Bind textarea listeners BEFORE awaiting initial preview render so early keystrokes are tracked
  bindEditorTextarea(leftPane, entry, record.text, async (nextText) => {
    if (!rightPane.isConnected || state.rootPath !== expectedRoot) return;
    const token = ++splitPreviewSeq;
    const keepTop = rightPane.scrollTop;
    await renderArticleInto(rightPane, entry, nextText, 'split', '', keepTop, expectedRoot, token);
  });

  const initialToken = ++splitPreviewSeq;
  await renderArticleInto(rightPane, entry, text, 'split', anchor, null, expectedRoot, initialToken);
}

function openFile(relPath, anchor = '') {
  const entry = byPath(relPath);
  if (!entry) return Promise.resolve();
  if (!state.isSingleFile && expandAncestors(relPath, state.rootPath)) {
    renderSidebar(state);
  }
  if (anchor) {
    return state.view === 'split' ? showSplit(entry, anchor) : showDoc(entry, anchor);
  }
  if (state.view === 'edit') return showEdit(entry);
  if (state.view === 'split') return showSplit(entry);
  return showDoc(entry);
}

async function saveCurrentDoc() {
  if (state.view === 'render') {
    richCtrl.flushPendingSync();
  }
  const wsPath = state.rootPath;
  const entry = byPath(state.currentPath);
  if (!wsPath || !entry) return;
  const relPath = entry.rel_path;
  const draft = state.drafts.get(relPath);
  if (draft == null) {
    toast('当前文档没有未保存的修改');
    return;
  }

  if (state.view === 'render') {
    const diskText = state.workspaceDocCaches.get(wsPath)?.get(relPath)?.text ?? '';
    const loss = diskText ? analyzeMarkdownLoss(diskText, draft, { strict: false }) : null;
    if (richCtrl.loadLossInfo || loss) {
      const report = loss || richCtrl.loadLossInfo;
      const msg =
        `检测到保存后文档内容将大幅减少：\n` +
        `原文档 ${report.before.totalLines} 行（${report.before.headings} 个标题） → 保存后 ${report.after.totalLines} 行（${report.after.headings} 个标题）。\n\n` +
        `如果这不是你主动大段删除的内容，建议取消保存并切换到「分屏 / 编辑」源码模式查看，避免误截断文档。\n\n` +
        `是否仍要覆盖保存？`;
      const proceed = await confirmAction(msg, '防截断保护提醒');
      if (!proceed) {
        toast('已取消保存，请切换到「分屏 / 编辑」模式核对原文');
        return;
      }
    }
  }

  try {
    const saved = await saveDoc(relPath, draft);
    entry.size = saved.size;
    entry.modified_ms = saved.modified_ms;

    const wsCache = state.workspaceDocCaches.get(wsPath);
    if (wsCache) {
      wsCache.set(relPath, {
        modified_ms: saved.modified_ms,
        text: saved.text,
        html: null,
        lossy_utf8: false,
      });
    }

    const wsDrafts = state.workspaceDrafts.get(wsPath);
    const sameDocActive = state.rootPath === wsPath && state.currentPath === relPath;
    if (sameDocActive && state.view === 'render') {
      richCtrl.flushPendingSync();
    }

    const stillMatchesSaved = wsDrafts?.get(relPath) === draft;
    if (stillMatchesSaved) {
      wsDrafts.delete(relPath);
      if (sameDocActive && state.view === 'render') {
        richCtrl.markSaved(saved.text);
      }
    } else if (sameDocActive && state.view === 'render') {
      // User continued editing while save was in-flight: keep dirty with updated baseline
      richCtrl.baselineMd = saved.text;
    }

    updateSaveButton();
    updateSidebarDirtyDot(state, relPath, wsPath);

    if (sameDocActive && stillMatchesSaved) {
      const bar = $('.editor-bar');
      if (bar) {
        const lines = saved.text.split('\n').length;
        bar.innerHTML = `<span>Markdown 编辑 · 已同步磁盘</span><span class="editor-bar-right"><span>${lines} 行</span><button class="rt-close-btn editor-close-btn" type="button" data-close-doc="1" title="关闭当前文档并返回首页">✕ 关闭</button></span>`;
      }
      const art = $('article.md');
      updateDocHeader(entry, saved.text, art, state.rootName, state.isSingleFile);
    }
    toast('已保存：' + entry.name);
  } catch (err) {
    toast('保存失败：' + formatError(err));
  }
}

function stepFile(delta) {
  if (state.files.length <= 1) return;
  const visibleItems = $$('#fileList .file-item').filter(
    (el) => el.dataset.ws === state.rootPath && el.dataset.path
  );
  const fallbackItems = !visibleItems.length
    ? $$('#pinnedList .file-item').filter(
        (el) => el.dataset.ws === state.rootPath && el.dataset.path
      )
    : [];
  const visiblePaths = Array.from(
    new Set((visibleItems.length ? visibleItems : fallbackItems).map((el) => el.dataset.path))
  );
  const pool = visiblePaths.length >= 2 ? visiblePaths : state.files.map((f) => f.rel_path);
  const curIdx = pool.indexOf(state.currentPath);
  const idx = curIdx >= 0 ? curIdx : 0;
  const next = Math.min(pool.length - 1, Math.max(0, idx + delta));
  if (pool[next] && pool[next] !== state.currentPath) {
    openFile(pool[next]);
  }
}

async function ensureWorkspaceScanned(wsPath, { silent = false } = {}) {
  if (!wsPath) return false;
  if (wsPath === state.rootPath) {
    state.workspaceFiles.set(wsPath, state.files);
    failedScanWorkspaces.delete(wsPath);
    return true;
  }
  if (state.workspaceFiles.has(wsPath)) {
    return true;
  }
  if (silent && failedScanWorkspaces.has(wsPath)) {
    return false;
  }
  if (inflightScans.has(wsPath)) {
    return inflightScans.get(wsPath);
  }
  const job = (async () => {
    try {
      const snap = await scanWorkspace(wsPath);
      failedScanWorkspaces.delete(wsPath);
      state.workspaceFiles.set(wsPath, snap.files);
      if (snap.root_path && snap.root_path !== wsPath) {
        state.workspaceFiles.set(snap.root_path, snap.files);
      }
      return true;
    } catch (err) {
      failedScanWorkspaces.add(wsPath);
      if (!silent) {
        toast('读取工作区目录失败：' + formatError(err));
      }
      return false;
    } finally {
      inflightScans.delete(wsPath);
    }
  })();
  inflightScans.set(wsPath, job);
  return job;
}

async function toggleWorkspaceExpand(wsPath) {
  if (!wsPath) return;
  if (state.expandedWorkspaces.has(wsPath)) {
    state.expandedWorkspaces.delete(wsPath);
    renderSidebar(state);
    return;
  }
  const ok = await ensureWorkspaceScanned(wsPath);
  if (!ok) return;
  state.expandedWorkspaces.add(wsPath);
  renderSidebar(state);
}

async function togglePinnedDirExpand(wsPath, dirPath, pinKey) {
  if (!wsPath || !dirPath || !pinKey) return;
  if (state.expandedPinnedDirs.has(pinKey)) {
    state.expandedPinnedDirs.delete(pinKey);
    renderSidebar(state);
    return;
  }
  const ok = await ensureWorkspaceScanned(wsPath);
  if (!ok) return;
  state.expandedPinnedDirs.add(pinKey);
  renderSidebar(state);
}

async function handleTogglePinDirectory({ kind, wsPath, dirPath = '', label = '' }) {
  if (!kind || !wsPath) return;
  const normDir = kind === 'ws' ? '' : dirPath;
  const wasPinned = isDirectoryPinned(state, kind, wsPath, normDir);
  const entry = { kind, ws_path: wsPath, dir_path: normDir };

  const prevPinned = Array.isArray(state.prefs.pinned_dirs)
    ? state.prefs.pinned_dirs.slice()
    : [];
  const pinDirKey = pinEntryKey('dir', wsPath, normDir);
  const wasExpandedPinDir = state.expandedPinnedDirs.has(pinDirKey);

  if (wasPinned) {
    state.prefs.pinned_dirs = prevPinned.filter(
      (p) => !(p.kind === kind && p.ws_path === wsPath && (p.dir_path || '') === normDir)
    );
    if (kind === 'dir') {
      state.expandedPinnedDirs.delete(pinDirKey);
    }
  } else {
    state.prefs.pinned_dirs = [...prevPinned, entry];
    if (kind === 'dir') {
      ensureWorkspaceScanned(wsPath, { silent: true }).then(() => renderSidebar(state));
    }
  }
  renderSidebar(state);

  try {
    const updated = await togglePinnedDir(entry);
    state.prefs.pinned_dirs = updated.pinned_dirs || [];
    renderSidebar(state);
    const displayName = label || normDir.split('/').pop() || wsPath.split(/[/\\]/).pop() || '';
    toast(wasPinned ? `已取消置顶：${displayName}` : `已置顶：${displayName}`);
  } catch (err) {
    state.prefs.pinned_dirs = prevPinned;
    if (kind === 'dir') {
      if (wasExpandedPinDir) state.expandedPinnedDirs.add(pinDirKey);
      else state.expandedPinnedDirs.delete(pinDirKey);
    }
    renderSidebar(state);
    toast('更新置顶状态失败：' + formatError(err));
  }
}

async function toggleAllWorkspaces() {
  const workspaces = getWorkspaceEntries(state);
  const pinnedDirs = (state.prefs?.pinned_dirs || []).filter((p) => p.kind === 'dir' && p.ws_path);
  if (!workspaces.length && !pinnedDirs.length) return;

  const allWsExpanded = workspaces.every((w) => state.expandedWorkspaces.has(w.path));
  const allPinDirsExpanded = pinnedDirs.every((p) =>
    state.expandedPinnedDirs.has(pinEntryKey('dir', p.ws_path, p.dir_path))
  );
  if (allWsExpanded && allPinDirsExpanded) {
    state.expandedWorkspaces.clear();
    state.expandedPinnedDirs.clear();
    renderSidebar(state);
    return;
  }

  const wsPathsToScan = Array.from(
    new Set([...workspaces.map((w) => w.path), ...pinnedDirs.map((p) => p.ws_path)])
  );
  const results = await Promise.all(
    wsPathsToScan.map(async (p) => ({ path: p, ok: await ensureWorkspaceScanned(p) }))
  );
  const okSet = new Set(results.filter((r) => r.ok).map((r) => r.path));
  for (const w of workspaces) {
    if (okSet.has(w.path)) state.expandedWorkspaces.add(w.path);
  }
  for (const p of pinnedDirs) {
    if (okSet.has(p.ws_path)) {
      state.expandedPinnedDirs.add(pinEntryKey('dir', p.ws_path, p.dir_path));
    }
  }
  renderSidebar(state);
}

async function loadWorkspacePath(path, preferredRelPath = null) {
  if (!path) return;
  const loadSeq = ++workspaceLoadSeq;
  if (state.view === 'render') {
    richCtrl.flushPendingSync();
  }
  try {
    const snap = await openWorkspace(path);
    if (loadSeq !== workspaceLoadSeq) return;
    failedScanWorkspaces.delete(path);
    failedScanWorkspaces.delete(snap.root_path);

    if (snap.is_single_file) {
      state.isSingleFile = true;
      state.rootPath = snap.root_path;
      state.rootName = snap.root_name;
      state.files = snap.files;
      state.currentPath = null;
      bindWorkspaceMaps(snap.root_path);
      updateSaveButton();
      docSearch?.clear();
      reviewComments?.closeAll();
      reviewComments?.loadForWorkspace();

      const now = Date.now();
      const openFiles = Array.isArray(state.prefs.open_files)
        ? state.prefs.open_files
        : (state.prefs.open_files = []);
      const existingOpen = openFiles.find((f) => f.path === snap.root_path);
      if (existingOpen) {
        existingOpen.name = snap.root_name;
        existingOpen.last_opened_ms = now;
      } else {
        openFiles.unshift({ path: snap.root_path, name: snap.root_name, last_opened_ms: now });
      }

      const recentFiles = Array.isArray(state.prefs.recent_files)
        ? state.prefs.recent_files.filter((f) => f.path !== snap.root_path)
        : [];
      recentFiles.unshift({ path: snap.root_path, name: snap.root_name, last_opened_ms: now });
      state.prefs.recent_files = recentFiles.slice(0, 30);

      updateSidebarFooter(state);
      renderSidebar(state);

      getPreferences()
        .then((p) => {
          if (loadSeq !== workspaceLoadSeq || !p) return;
          if (Array.isArray(p.open_files)) state.prefs.open_files = p.open_files;
          if (Array.isArray(p.recent_files)) state.prefs.recent_files = p.recent_files;
        })
        .catch(() => {});

      const target =
        (snap.initial_file && byPath(snap.initial_file)) ||
        state.files[0];
      if (target) {
        await openFile(target.rel_path);
      }
      if (loadSeq === workspaceLoadSeq) {
        toast(`已打开文件：${snap.root_name}`);
      }
      return;
    }

    if (!snap.files.length) {
      state.workspaceFiles.set(snap.root_path, []);
      state.expandedWorkspaces.add(snap.root_path);
      closeWorkspace().catch(() => {});
      showWelcome(`所选目录中没有找到 .md 文件：${path}`);
      return;
    }

    state.isSingleFile = false;
    state.rootPath = snap.root_path;
    state.rootName = snap.root_name;
    state.files = snap.files;
    state.currentPath = null;
    bindWorkspaceMaps(snap.root_path);
    state.workspaceFiles.set(snap.root_path, snap.files);
    if (path !== snap.root_path) {
      state.workspaceFiles.set(path, snap.files);
      if (state.expandedWorkspaces.delete(path)) {
        state.expandedWorkspaces.add(snap.root_path);
      }
    }
    state.expandedWorkspaces.add(snap.root_path);
    updateSaveButton();
    docSearch?.clear();
    reviewComments?.closeAll();
    reviewComments?.loadForWorkspace();

    const recents = Array.isArray(state.prefs.recent_workspaces)
      ? state.prefs.recent_workspaces
      : (state.prefs.recent_workspaces = []);
    if (!recents.some((w) => w.path === snap.root_path)) {
      recents.unshift({ path: snap.root_path, name: snap.root_name });
    }

    updateSidebarFooter(state);
    renderSidebar(state);

    getPreferences()
      .then((p) => {
        if (loadSeq === workspaceLoadSeq && Array.isArray(p?.recent_workspaces)) {
          state.prefs.recent_workspaces = p.recent_workspaces;
        }
      })
      .catch(() => {});

    const target =
      (preferredRelPath && byPath(preferredRelPath)) ||
      (snap.initial_file && byPath(snap.initial_file)) ||
      state.files[0];
    await openFile(target.rel_path);
    if (loadSeq === workspaceLoadSeq && !preferredRelPath) {
      toast(`已加载 ${snap.files.length} 个 Markdown 文件`);
    }
  } catch (err) {
    if (loadSeq === workspaceLoadSeq) {
      toast('打开失败：' + formatError(err));
    }
  }
}

async function triggerPickDirectory() {
  try {
    const selected = await pickDirectory();
    if (selected) await loadWorkspacePath(selected);
  } catch (err) {
    toast('选择文件夹失败：' + formatError(err));
  }
}

async function triggerPickMarkdownFile() {
  try {
    const selected = await pickMarkdownFile();
    if (selected) await loadWorkspacePath(selected);
  } catch (err) {
    toast('选择文件失败：' + formatError(err));
  }
}

function hideOpenChoiceMenu() {
  const menu = $('#openChoiceMenu');
  if (menu) menu.hidden = true;
}

function showOpenChoiceMenu(anchorEl = null) {
  const menu = $('#openChoiceMenu');
  if (!menu) return;
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.hidden = false;
  const menuRect = menu.getBoundingClientRect();
  const pad = 8;
  let x = 16;
  let y = 52;
  if (anchorEl) {
    const r = anchorEl.getBoundingClientRect();
    x = r.left;
    y = r.bottom + 6;
  }
  const left = Math.max(pad, Math.min(x, window.innerWidth - menuRect.width - pad));
  const top = Math.max(pad, Math.min(y, window.innerHeight - menuRect.height - pad));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
}

async function triggerOpenTarget(anchorEl = null) {
  hideOpenChoiceMenu();
  if (isMac) {
    try {
      const selected = await pickOpenTarget();
      if (selected) await loadWorkspacePath(selected);
    } catch (err) {
      toast('打开失败：' + formatError(err));
    }
    return;
  }
  showOpenChoiceMenu(anchorEl);
}

function collectExportCss() {
  const parts = [];
  for (const sheet of Array.from(document.styleSheets)) {
    const href = sheet.href || '';
    const id = sheet.ownerNode?.id || '';
    const shouldInclude =
      id === 'syntect-css' ||
      href.endsWith('/tokens.css') ||
      href.endsWith('/markdown.css');
    if (!shouldInclude) continue;
    try {
      for (const rule of Array.from(sheet.cssRules)) {
        parts.push(rule.cssText);
      }
    } catch {}
  }
  parts.push(
    'body{margin:0;padding:0 16px;font-size:15px;line-height:1.75;color:var(--text);background:var(--canvas);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif;}'
  );
  return parts.join('\n');
}

async function exportCurrentDoc() {
  if (state.view === 'render') {
    richCtrl.flushPendingSync();
  }
  const entry = byPath(state.currentPath);
  if (!entry) {
    toast('请先打开一篇文档');
    return;
  }

  if (state.view === 'edit') {
    await showDoc(entry);
  }
  if (state.view === 'render') {
    await richCtrl.exitMermaidEditing();
  }

  const art = $('article.md');
  if (!art) {
    toast('当前没有可导出的渲染内容');
    return;
  }

  const baseName = entry.name.replace(/\.(md|markdown)$/i, '') + '.html';
  let targetPath;
  try {
    targetPath = await pickSaveHtmlPath(baseName);
  } catch (err) {
    toast('打开保存弹窗失败：' + formatError(err));
    return;
  }
  if (!targetPath) return;

  const cloned = art.cloneNode(true);
  $$('.code-copy, .tbl-copy, .h-anchor, .code-node-bar, .mermaid-src-editor', cloned).forEach((el) => el.remove());
  $$('[contenteditable]', cloned).forEach((el) => el.removeAttribute('contenteditable'));
  if (cloned.firstElementChild?.classList.contains('ProseMirror')) {
    cloned.innerHTML = cloned.firstElementChild.innerHTML;
  }

  const localImgs = $$('img[data-rel-path], img[data-rel-src]', cloned);
  for (const img of localImgs) {
    let rel = img.getAttribute('data-rel-path');
    if (!rel) {
      const rawRel = img.getAttribute('data-rel-src') || '';
      if (!/^(https?:|data:|spec-asset:|\/\/)/i.test(rawRel)) {
        let decoded = rawRel.split('#')[0].split('?')[0];
        try {
          decoded = decodeURIComponent(decoded);
        } catch {}
        rel = resolveRelPath(state.currentPath, decoded);
      }
    }
    img.removeAttribute('data-rel-path');
    img.removeAttribute('data-rel-src');
    if (!rel) continue;
    try {
      const dataUrl = await readAssetDataUrl(rel);
      img.setAttribute('src', dataUrl);
    } catch (err) {
      console.warn('inline image failed', rel, err);
    }
  }

  const theme = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  const docWidth = getComputedStyle(document.documentElement).getPropertyValue('--docw').trim() || '980px';
  const title = entry.name.replace(/\.(md|markdown)$/i, '');
  const css = collectExportCss();

  const html =
    '<!DOCTYPE html>\n' +
    `<html lang="zh-CN" data-theme="${theme}" style="--docw:${esc(docWidth)}">\n` +
    '<head>\n' +
    '<meta charset="UTF-8">\n' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">\n' +
    `<title>${esc(title)}</title>\n` +
    `<style>\n${css}\n</style>\n` +
    '</head>\n' +
    '<body>\n' +
    cloned.outerHTML +
    '\n</body>\n</html>\n';

  try {
    await exportHtml(targetPath, html);
    toast('已导出独立 HTML 文档');
  } catch (err) {
    toast('导出失败：' + formatError(err));
  }
}

async function withLightMermaidForPrint(runAction) {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const art = $('article.md');
  if (state.view === 'render') {
    await richCtrl.exitMermaidEditing(isDark ? 'light' : null);
    if (isDark) await richCtrl.rerenderMermaid('light');
  } else if (isDark && art) {
    await rerenderMermaidTheme(art, 'light');
  }
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  try {
    return await runAction();
  } finally {
    if (isDark) {
      if (state.view === 'render') {
        await richCtrl.rerenderMermaid();
      } else if (art && art.isConnected) {
        await rerenderMermaidTheme(art);
      }
    }
  }
}

async function exportCurrentPdf() {
  if (state.view === 'render') {
    richCtrl.flushPendingSync();
  }
  const entry = byPath(state.currentPath);
  if (!entry) {
    toast('请先打开一篇文档');
    return;
  }

  if (state.view === 'edit') {
    await showDoc(entry);
  }

  const art = $('article.md');
  if (!art) {
    toast('当前没有可导出的渲染内容');
    return;
  }

  const baseName = entry.name.replace(/\.(md|markdown)$/i, '') + '.pdf';
  let targetPath;
  try {
    targetPath = await pickSavePdfPath(baseName);
  } catch (err) {
    toast('打开保存弹窗失败：' + formatError(err));
    return;
  }
  if (!targetPath) return;
  if (!/\.pdf$/i.test(targetPath)) {
    targetPath += '.pdf';
  }

  $('#morePop').hidden = true;

  try {
    await withLightMermaidForPrint(() => exportPdf(targetPath));
    toast('已导出 PDF 文档');
  } catch (err) {
    toast('导出 PDF 失败：' + formatError(err));
  }
}

async function printCurrentDoc() {
  if (state.view === 'render') {
    richCtrl.flushPendingSync();
  }
  const entry = byPath(state.currentPath);
  if (!entry) {
    toast('请先打开一篇文档');
    return;
  }

  if (state.view === 'edit') {
    await showDoc(entry);
  }

  $('#morePop').hidden = true;

  try {
    await withLightMermaidForPrint(() => printDoc());
  } catch (err) {
    toast('调起打印失败：' + formatError(err));
  }
}

function toggleSidebar() {
  const off = document.body.classList.toggle('sb-off');
  $('#toggleSbBtn').classList.toggle('on', !off);
  reviewComments?.refreshOverlays();
  docSearch?.refresh();
}

function getCurrentMarkdownSnapshot() {
  if (state.view === 'render' && richCtrl.editor) {
    return richCtrl.getMarkdown();
  }
  if (state.drafts.has(state.currentPath)) {
    return state.drafts.get(state.currentPath);
  }
  return state.docCache.get(state.currentPath)?.text || '';
}

function wireEvents() {
  wireColumnResizers();
  updater = initUpdater();
  initContextMenu({
    getState: () => state,
    getRichController: () => richCtrl,
    onTogglePinDirectory: handleTogglePinDirectory,
  });
  docSearch = initDocSearchHighlighter({
    getState: () => state,
    getMarkdownForCurrentDoc: getCurrentMarkdownSnapshot,
  });
  reviewComments = initReviewComments({
    getState: () => state,
    getRichController: () => richCtrl,
    getMarkdownForCurrentDoc: getCurrentMarkdownSnapshot,
    openFileAndScroll: async (commentItem) => {
      if (!commentItem?.relPath) return false;
      if (!byPath(commentItem.relPath)) {
        toast('该批注对应的文档已不存在');
        return false;
      }
      if (state.currentPath !== commentItem.relPath || state.view === 'edit') {
        if (state.view === 'edit') state.view = 'render';
        await openFile(commentItem.relPath);
      }
      return state.currentPath === commentItem.relPath;
    },
  });

  $('#toggleAllWsBtn')?.addEventListener('click', () => {
    toggleAllWorkspaces();
  });

  initSidebarDragReorder({
    onReorderPinned: async (draggedKey, targetKey, position) => {
      const list = Array.isArray(state.prefs.pinned_dirs) ? state.prefs.pinned_dirs : [];
      const nextList = reorderRelative(
        list,
        draggedKey,
        targetKey,
        position,
        (p) => pinEntryKey(p.kind, p.ws_path, p.dir_path)
      );
      if (!nextList) return;
      state.prefs.pinned_dirs = nextList;
      renderSidebar(state);
      try {
        const updated = await reorderPinnedDirs(nextList);
        state.prefs.pinned_dirs = updated.pinned_dirs || nextList;
      } catch (err) {
        console.warn('reorderPinnedDirs failed', err);
      }
    },
    onReorderWorkspaces: async (draggedPath, targetPath, position) => {
      const entries = getWorkspaceEntries(state);
      const nextEntries = reorderRelative(
        entries,
        draggedPath,
        targetPath,
        position,
        (w) => w.path
      );
      if (!nextEntries) return;
      state.prefs.recent_workspaces = nextEntries;
      if (!state.rootPath && $('#content .welcome')) {
        showWelcome();
      } else {
        renderSidebar(state);
      }
      try {
        const updated = await reorderRecentWorkspaces(nextEntries.map((w) => w.path));
        state.prefs.recent_workspaces = updated.recent_workspaces || nextEntries;
      } catch (err) {
        console.warn('reorderRecentWorkspaces failed', err);
      }
    },
    onReorderSubfolders: async ({ wsPath, parentPath, draggedDir, targetDir, position }) => {
      const siblings = getSiblingDirPaths(state, wsPath, parentPath);
      const nextDirs = reorderRelative(siblings, draggedDir, targetDir, position);
      if (!nextDirs) return;
      const key = folderOrderKey(wsPath, parentPath);
      if (!state.prefs.folder_orders) {
        state.prefs.folder_orders = {};
      }
      state.prefs.folder_orders[key] = nextDirs;
      renderSidebar(state);
      try {
        const updated = await saveFolderOrder(key, nextDirs);
        if (updated?.folder_orders) {
          state.prefs.folder_orders = updated.folder_orders;
        }
      } catch (err) {
        console.warn('saveFolderOrder failed', err);
      }
    },
  });

  $('#closeDocBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closeCurrentDocToHome();
  });

  $('#openFolderBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    triggerOpenTarget(e.currentTarget);
  });

  $('#openChoiceMenu')?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-open-choice]');
    if (!btn) return;
    e.stopPropagation();
    const choice = btn.getAttribute('data-open-choice');
    hideOpenChoiceMenu();
    if (choice === 'folder') triggerPickDirectory();
    else if (choice === 'file') triggerPickMarkdownFile();
  });

  document.addEventListener('mousedown', (e) => {
    const menu = $('#openChoiceMenu');
    if (menu && !menu.hidden && !e.target.closest('#openChoiceMenu') && !e.target.closest('#openFolderBtn, #wPick')) {
      hideOpenChoiceMenu();
    }
  });

  $('#singleFileList')?.addEventListener('click', async (e) => {
    const rmBtn = e.target.closest('[data-single-remove]');
    if (rmBtn) {
      e.stopPropagation();
      const rmPath = rmBtn.getAttribute('data-single-remove');
      if (!rmPath) return;
      try {
        const updated = await removeRecentFile(rmPath);
        state.prefs.open_files = updated.open_files || [];
        if (Array.isArray(updated.recent_files)) {
          state.prefs.recent_files = updated.recent_files;
        }
      } catch (err) {
        toast('移除文件失败：' + formatError(err));
        return;
      }
      removeWorkspaceCache(rmPath);
      if (state.isSingleFile && rmPath === state.rootPath) {
        closeWorkspace().catch(() => {});
        showWelcome();
      } else {
        renderSidebar(state);
      }
      return;
    }

    const row = e.target.closest('.single-file-row');
    if (row) {
      const absPath = row.getAttribute('data-abs-path');
      if (!absPath) return;
      if (!state.isSingleFile || absPath !== state.rootPath) {
        await loadWorkspacePath(absPath);
      }
    }
  });

  $('#toggleSbBtn').addEventListener('click', toggleSidebar);

  $('#fileFilter').addEventListener('input', (e) => {
    renderSidebar(state);
    const q = e.target.value.trim();
    if (!q) return;
    const candidatePaths = new Set([
      ...getWorkspaceEntries(state).map((w) => w.path),
      ...(state.prefs?.pinned_dirs || []).map((p) => p.ws_path).filter(Boolean),
    ]);
    const unscanned = Array.from(candidatePaths).filter(
      (p) => p !== state.rootPath && !state.workspaceFiles.has(p) && !failedScanWorkspaces.has(p)
    );
    if (unscanned.length) {
      Promise.all(unscanned.map((p) => ensureWorkspaceScanned(p, { silent: true })))
        .then((results) => {
          if (results.some(Boolean)) renderSidebar(state);
        })
        .catch(() => {});
    }
  });

  $('#openSearchBtn').addEventListener('click', () => {
    if (!state.rootPath) {
      toast('请先打开一个 Markdown 文件夹');
      return;
    }
    openSearchModal(state);
  });

  $('#searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      runSearch(state, e.target.value, () => docSearch?.refreshSync());
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSearchModal();
      e.target.blur();
    }
  });

  $('#searchInput').addEventListener('input', (e) => {
    if (!e.target.value.trim() && state.searchQuery) {
      docSearch?.clear();
    }
  });

  $('#searchModal').addEventListener('click', async (e) => {
    if (e.target === $('#searchModal')) {
      closeSearchModal();
      return;
    }
    const spFile = e.target.closest('.sp-file');
    if (spFile) {
      closeSearchModal();
      await openFile(spFile.getAttribute('data-file'));
      docSearch?.refreshSync({ scrollToActive: true, resetIndex: true });
      return;
    }
    const spItem = e.target.closest('.sp-item');
    if (spItem) {
      closeSearchModal();
      const lineNo = Number(spItem.getAttribute('data-line')) || null;
      const heading = spItem.getAttribute('data-heading') || '';
      await openFile(
        spItem.getAttribute('data-file'),
        lineNo ? '' : heading
      );
      docSearch?.refreshSync({ scrollToActive: true, targetLine: lineNo });
    }
  });

  $('#themeBtn').addEventListener('click', async () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const next = isDark ? 'light' : 'dark';
    applyTheme(next);
    state.prefs.theme = next;
    persistPrefs();

    const art = $('article.md');
    if (state.view === 'render') {
      richCtrl.rerenderMermaid();
    } else if (art && state.view === 'split') {
      await rerenderMermaidTheme(art);
    }
  });

  $('#viewRender').addEventListener('click', () => {
    if (state.view === 'render') return;
    state.view = 'render';
    updateSeg();
    const f = byPath(state.currentPath);
    if (f) showDoc(f);
  });

  $('#viewEdit').addEventListener('click', () => {
    if (state.view === 'edit') return;
    state.view = 'edit';
    updateSeg();
    const f = byPath(state.currentPath);
    if (f) showEdit(f);
  });

  $('#viewSplit').addEventListener('click', () => {
    if (state.view === 'split') return;
    state.view = 'split';
    updateSeg();
    const f = byPath(state.currentPath);
    if (f) showSplit(f);
  });

  $('#saveBtn').addEventListener('click', saveCurrentDoc);

  $('#outlineBtn').addEventListener('click', () => {
    const off = document.body.classList.toggle('outline-off');
    $('#outlineBtn').classList.toggle('on', !off);
    state.prefs.outline_visible = !off;
    persistPrefs();
    reviewComments?.refreshOverlays();
    docSearch?.refresh();
  });

  $('#moreBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const p = $('#morePop');
    p.hidden = !p.hidden;
  });
  $('#morePop').addEventListener('click', (e) => e.stopPropagation());
  $$('#morePop .w-presets button').forEach((b) => {
    b.addEventListener('click', () => applyDocWidth(b.getAttribute('data-w')));
  });
  $('#widthRange').addEventListener('input', (e) => applyDocWidth(e.target.value));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#morePop') && !e.target.closest('#moreBtn')) {
      $('#morePop').hidden = true;
    }
  });

  $('#exportBtn').addEventListener('click', () => {
    $('#morePop').hidden = true;
    exportCurrentDoc();
  });
  $('#exportPdfBtn').addEventListener('click', () => {
    $('#morePop').hidden = true;
    exportCurrentPdf();
  });
  $('#printBtn').addEventListener('click', () => {
    $('#morePop').hidden = true;
    printCurrentDoc();
  });

  $('#backTop').addEventListener('click', () => {
    const scroller = $('.split-right') || $('#content');
    scroller.scrollTo({ top: 0, behavior: 'smooth' });
  });

  const handleSidebarListClick = async (e) => {
    const unpinBtn = e.target.closest('[data-unpin-kind]');
    if (unpinBtn) {
      e.stopPropagation();
      await handleTogglePinDirectory({
        kind: unpinBtn.getAttribute('data-unpin-kind') || '',
        wsPath: unpinBtn.getAttribute('data-unpin-ws') || '',
        dirPath: unpinBtn.getAttribute('data-unpin-dir') || '',
        label: unpinBtn.getAttribute('data-unpin-label') || '',
      });
      return;
    }

    const rmBtn = e.target.closest('[data-ws-remove]');
    if (rmBtn) {
      e.stopPropagation();
      const rmPath = rmBtn.getAttribute('data-ws-remove');
      if (!rmPath) return;
      try {
        const updated = await removeRecentWorkspace(rmPath);
        state.prefs.recent_workspaces = updated.recent_workspaces || [];
        state.prefs.folder_orders = updated.folder_orders || {};
        state.prefs.pinned_dirs = updated.pinned_dirs || [];
      } catch (err) {
        toast('移除工作区失败：' + formatError(err));
        return;
      }
      failedScanWorkspaces.delete(rmPath);
      removeWorkspaceCache(rmPath);
      if (rmPath === state.rootPath) {
        closeWorkspace().catch(() => {});
        showWelcome();
      } else if (!state.rootPath && $('#content .welcome')) {
        showWelcome();
      } else {
        renderSidebar(state);
      }
      return;
    }

    const pinnedDirRoot = e.target.closest('.pinned-dir-root');
    if (pinnedDirRoot) {
      const wsPath = pinnedDirRoot.getAttribute('data-ws');
      const dirPath = pinnedDirRoot.getAttribute('data-dir');
      const pinKey = pinnedDirRoot.getAttribute('data-pin-dir-key');
      await togglePinnedDirExpand(wsPath, dirPath, pinKey);
      return;
    }

    const wsRoot = e.target.closest('.ws-root');
    if (wsRoot) {
      const wsPath = wsRoot.getAttribute('data-ws-path');
      if (!wsPath) return;
      await toggleWorkspaceExpand(wsPath);
      return;
    }

    const dir = e.target.closest('.tree-dir');
    if (dir) {
      const dirPath = dir.getAttribute('data-dir');
      const wsPath = dir.getAttribute('data-ws') || state.rootPath;
      if (dirPath && wsPath) {
        const scope = dir.closest('#pinnedList') ? 'pinned' : '';
        const key = dirCollapseKey(wsPath, dirPath, scope);
        if (state.collapsedDirs.has(key)) state.collapsedDirs.delete(key);
        else state.collapsedDirs.add(key);
        renderSidebar(state);
      }
      return;
    }
    const it = e.target.closest('.file-item');
    if (it) {
      const relPath = it.getAttribute('data-path');
      const wsPath = it.getAttribute('data-ws') || state.rootPath;
      if (!relPath) return;
      if (wsPath && wsPath !== state.rootPath) {
        await loadWorkspacePath(wsPath, relPath);
      } else {
        openFile(relPath);
      }
    }
  };

  $('#pinnedList')?.addEventListener('click', handleSidebarListClick);
  $('#fileList').addEventListener('click', handleSidebarListClick);

  $('#outlineNav').addEventListener('mousedown', (e) => {
    if (e.target.closest('.oc')) {
      e.preventDefault();
    }
  });

  $('#outlineNav').addEventListener('click', (e) => {
    const it = e.target.closest('.oc');
    if (!it) return;
    const rawIdx = it.getAttribute('data-all-idx');
    const allIdx = rawIdx != null ? Number(rawIdx) : null;
    const anchor = it.getAttribute('data-slug') || it.getAttribute('data-text') || '';
    scrollToAnchor(anchor, Number.isFinite(allIdx) ? allIdx : null);
  });

  $('#content').addEventListener('click', async (e) => {
    if (e.target.closest('#wCheckUpdate')) {
      e.stopPropagation();
      updater?.check({ manual: true });
      return;
    }
    if (e.target.closest('[data-close-doc]')) {
      e.stopPropagation();
      closeCurrentDocToHome();
      return;
    }
    if (e.target.closest('#clearRecentFilesBtn')) {
      e.stopPropagation();
      try {
        const updated = await clearRecentFiles();
        state.prefs.recent_files = updated.recent_files || [];
        showWelcome();
        toast('已清除最近打开的文件记录');
      } catch (err) {
        toast('清除失败：' + formatError(err));
      }
      return;
    }
    if (e.target.closest('#clearRecentWsBtn')) {
      e.stopPropagation();
      const wsPaths = (state.prefs.recent_workspaces || []).map((w) => w.path);
      try {
        const updated = await clearRecentWorkspaces();
        state.prefs.recent_workspaces = updated.recent_workspaces || [];
        state.prefs.folder_orders = updated.folder_orders || {};
        state.prefs.pinned_dirs = updated.pinned_dirs || [];
        for (const p of wsPaths) {
          failedScanWorkspaces.delete(p);
          removeWorkspaceCache(p);
        }
        showWelcome();
        toast('已清除最近工作区');
      } catch (err) {
        toast('清除失败：' + formatError(err));
      }
      return;
    }
    const pickBtn = e.target.closest('#wPick');
    if (pickBtn) {
      e.stopPropagation();
      triggerOpenTarget(pickBtn);
      return;
    }

    const recentBtn = e.target.closest('.recent-item');
    if (recentBtn) {
      loadWorkspacePath(recentBtn.getAttribute('data-recent-path'));
      return;
    }

    const a = e.target.closest('a');
    if (a && !richCtrl.editor) {
      e.preventDefault();
      handleLinkNavigation(a.getAttribute('href') || '');
    }
  });

  const content = $('#content');
  let spyTick = false;
  content.addEventListener(
    'scroll',
    () => {
      $('#backTop').classList.toggle('show', content.scrollTop > 500);
      if (!spyTick) {
        spyTick = true;
        requestAnimationFrame(() => {
          spyTick = false;
          updateSpy();
        });
      }
    },
    { passive: true }
  );

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      const openMenu = $('#openChoiceMenu');
      if (openMenu && !openMenu.hidden) {
        e.preventDefault();
        hideOpenChoiceMenu();
        return;
      }
    }
    const mod = isMac
      ? e.metaKey && !e.ctrlKey && !e.altKey
      : e.ctrlKey && !e.metaKey && !e.altKey;
    if (mod && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      if (!isMac && e.shiftKey) triggerPickMarkdownFile();
      else triggerOpenTarget($('#openFolderBtn'));
      return;
    }
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      if (state.rootPath) openSearchModal(state);
      return;
    }
    if (mod && e.key.toLowerCase() === 'b' && (e.shiftKey || !e.target.isContentEditable)) {
      e.preventDefault();
      toggleSidebar();
      return;
    }
    if (mod && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (state.currentPath) saveCurrentDoc();
      return;
    }
    if (mod && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      if (state.currentPath) printCurrentDoc();
      return;
    }
    if (mod && e.key.toLowerCase() === 'e') {
      if (!e.shiftKey && e.target.isContentEditable) {
        // Reserve Mod+E inside WYSIWYG editor for TipTap inline code toggle
        return;
      }
      e.preventDefault();
      if (state.currentPath) {
        if (e.shiftKey) exportCurrentPdf();
        else exportCurrentDoc();
      }
      return;
    }
    if (mod && e.key === '\\') {
      e.preventDefault();
      const f = byPath(state.currentPath);
      if (!f) return;
      if (state.view === 'render') showEdit(f);
      else if (state.view === 'edit') showSplit(f);
      else showDoc(f);
      return;
    }

    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) {
      if (e.key === 'Escape') {
        if ($('#searchModal').classList.contains('show')) {
          closeSearchModal();
        }
        e.target.blur();
      }
      return;
    }

    if ($('#updateModal')?.classList.contains('show')) {
      return;
    }

    if ($('#searchModal').classList.contains('show')) {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeSearchModal();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      stepFile(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      stepFile(-1);
    } else if (e.key === '/') {
      e.preventDefault();
      if (state.rootPath) openSearchModal(state);
    }
  });

  window.addEventListener('resize', () => {
    applySidebarWidth(state.prefs.sidebar_width || DEFAULT_SIDEBAR_WIDTH, true);
    applyOutlineWidth(state.prefs.outline_width || DEFAULT_OUTLINE_WIDTH, true);
  });

  subscribeFileDrop({
    onEnter: () => $('#dropOverlay').classList.add('show'),
    onLeave: () => $('#dropOverlay').classList.remove('show'),
    onDrop: (path) => loadWorkspacePath(path),
  }).catch((err) => console.warn('subscribeFileDrop failed', err));

  subscribeWorkspaceEvents({
    onTreeChanged: (payload) => {
      if (!state.rootPath || !payload?.files) return;
      state.files = payload.files;
      if (!state.isSingleFile) {
        state.workspaceFiles.set(state.rootPath, state.files);
      }
      const validSet = new Set(state.files.map((f) => f.rel_path));
      const curRemoved = Boolean(state.currentPath && !validSet.has(state.currentPath));
      if (curRemoved) {
        richCtrl.discardPendingSync();
      }
      for (const k of Array.from(state.docCache.keys())) {
        if (!validSet.has(k)) state.docCache.delete(k);
      }
      for (const k of Array.from(state.drafts.keys())) {
        if (!validSet.has(k)) state.drafts.delete(k);
      }
      updateSaveButton();
      updateSidebarFooter(state);
      renderSidebar(state);

      if (curRemoved) {
        const wasSingle = state.isSingleFile;
        toast(wasSingle ? '当前文件已被移除' : '当前文档已被移除');
        if (state.files.length > 0) {
          openFile(state.files[0].rel_path);
        } else {
          closeWorkspace().catch(() => {});
          showWelcome(wasSingle ? '当前文件已被移除' : '当前工作区已无 .md 文件');
        }
      }
    },
    onFileModified: (payload) => {
      const rel = payload?.rel_path;
      if (!rel || !state.rootPath) return;

      const entry = byPath(rel);
      if (!entry) return;

      const cached = state.docCache.get(rel);
      if (
        cached &&
        typeof payload.modified_ms === 'number' &&
        cached.modified_ms === payload.modified_ms &&
        entry.size === payload.size
      ) {
        return;
      }

      state.docCache.delete(rel);
      if (typeof payload.modified_ms === 'number') entry.modified_ms = payload.modified_ms;
      if (typeof payload.size === 'number') entry.size = payload.size;
      renderSidebar(state);

      if (state.drafts.has(rel)) {
        if (state.currentPath === rel) {
          toast('磁盘文件已被外部修改，已保留当前未保存内容');
        }
        return;
      }

      if (state.currentPath === rel) {
        if (state.view === 'edit') {
          showEdit(entry);
        } else if (state.view === 'split') {
          showSplit(entry);
        } else {
          const scrollTop = $('#content').scrollTop;
          showDoc(entry, '', scrollTop);
        }
      }
    },
    onOpenRequested: (payload) => {
      if (payload?.path) {
        loadWorkspacePath(payload.path);
      }
    },
  }).catch((err) => console.warn('subscribeWorkspaceEvents failed', err));
}

async function init() {
  if (isMac) {
    document.body.classList.add('os-macos');
  } else {
    $('#searchKbd').textContent = 'Ctrl+F';
    $('#exportKbd').textContent = 'Ctrl+E';
    $('#exportPdfKbd').textContent = 'Ctrl+Shift+E';
    $('#printKbd').textContent = 'Ctrl+P';
  }

  try {
    const css = await getHighlightCss();
    if (css) {
      const style = document.createElement('style');
      style.id = 'syntect-css';
      style.textContent = css;
      document.head.appendChild(style);
    }
  } catch (err) {
    console.warn('getHighlightCss failed', err);
  }

  try {
    state.prefs = await getPreferences();
  } catch (err) {
    console.warn('getPreferences failed', err);
  }

  applyTheme(state.prefs.theme || 'system');
  const outlineOff = state.prefs.outline_visible === false;
  document.body.classList.toggle('outline-off', outlineOff);
  $('#outlineBtn').classList.toggle('on', !outlineOff);
  applySidebarWidth(state.prefs.sidebar_width || DEFAULT_SIDEBAR_WIDTH, true);
  applyOutlineWidth(state.prefs.outline_width || DEFAULT_OUTLINE_WIDTH, true);
  applyDocWidth(state.prefs.doc_width || '980', true);

  if (typeof window.marked === 'undefined') {
    showWelcome('内置 Markdown 解析库加载失败');
    return;
  }
  window.marked.setOptions({ gfm: true, breaks: false });

  wireEvents();
  showWelcome();

  const pinnedWsPaths = Array.from(
    new Set((state.prefs?.pinned_dirs || []).map((p) => p.ws_path).filter(Boolean))
  );
  if (pinnedWsPaths.length) {
    Promise.all(pinnedWsPaths.map((p) => ensureWorkspaceScanned(p, { silent: true })))
      .then(() => renderSidebar(state))
      .catch(() => {});
  }

  try {
    const startupPath = await takeStartupPath();
    if (startupPath) {
      await loadWorkspacePath(startupPath);
    }
  } catch (err) {
    console.warn('takeStartupPath failed', err);
  }
}

init();
