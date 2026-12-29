import { $, $$, esc, resolveRelPath, toast } from './utils.js';
import { byPath, expandAncestors, resetWorkspaceState, state } from './state.js';
import {
  exportHtml,
  formatError,
  getHighlightCss,
  getPreferences,
  openExternalUrl,
  openWorkspace,
  pickDirectory,
  pickSaveHtmlPath,
  printDoc,
  readAssetDataUrl,
  readDoc,
  removeRecentWorkspace,
  saveDoc,
  savePreferences,
  subscribeFileDrop,
  subscribeWorkspaceEvents,
  takeStartupPath,
} from './ipc.js';
import {
  decorCode,
  parseMarkdown,
  rewriteLocalImages,
  sanitize,
  tagHeadings,
  updateDocHeader,
  wrapTables,
} from './renderer.js';
import { renderMermaidBlocks, rerenderMermaidTheme } from './mermaid-runner.js';
import { buildOutline, clearOutlineLock, scrollToAnchor, updateSpy } from './outline.js';
import {
  renderSidebar,
  updateSidebarDirtyDot,
  updateSidebarFooter,
  updateSidebarSelection,
} from './sidebar.js';
import { closeSearchModal, openSearchModal, runSearch } from './search.js';
import { RichMarkdownController } from './rich-editor.js';
import { initContextMenu } from './context-menu.js';
import { initReviewComments } from './comments.js';

const isMac = navigator.platform.toUpperCase().includes('MAC');
let reviewComments = null;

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

  const [rawFilePart, rawHashPart = ''] = href.split('#');
  if (/\.(md|markdown)$/i.test(rawFilePart)) {
    let filePart = rawFilePart;
    try { filePart = decodeURIComponent(filePart); } catch {}
    let hashPart = rawHashPart;
    try { hashPart = decodeURIComponent(hashPart); } catch {}

    const resolved = resolveRelPath(state.currentPath, filePart);
    let target = resolved ? byPath(resolved) : null;
    if (!target) {
      const base = filePart.split('/').pop();
      target = state.files.find((x) => x.name === base) || null;
    }

    if (target) {
      openFile(target.rel_path, hashPart);
    } else {
      toast('当前工作区未找到该文档：' + filePart);
    }
  }
}

const richCtrl = new RichMarkdownController({
  getWorkspaceContext: () => ({
    rootPath: state.rootPath,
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
    if (entry) updateDocHeader(entry, mdText, art, state.rootName);
    reviewComments?.refreshOverlays();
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
  return clamped;
}

function applyOutlineWidth(px, skipSave = false) {
  const clamped = clampOutlineWidth(px);
  document.documentElement.style.setProperty('--olw', `${clamped}px`);
  state.prefs.outline_width = clamped;
  if (!skipSave) persistPrefs();
  reviewComments?.refreshOverlays();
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

function showWelcome(msg = '') {
  richCtrl.destroy();
  document.body.classList.remove('has-doc');
  resetWorkspaceState();
  reviewComments?.closeAll();
  reviewComments?.loadForWorkspace();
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

  const recents = (state.prefs.recent_workspaces || []).slice(0, 6);
  const recentHtml = recents.length
    ? '<div class="w-section">' +
      '<div class="w-sec-head">最近工作区</div>' +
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
  const kbd = (key) => `<span class="kbd">${mod}${key}</span>`;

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
    '<span>打开文件夹</span>' +
    kbd('O') +
    '</button>' +
    '<div class="w-drop-hint">' +
    '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"><path d="M8 10V3.5M5.5 6L8 3.5 10.5 6"/><path d="M2.5 10.5v2a1 1 0 001 1h9a1 1 0 001-1v-2"/></svg>' +
    '<span>拖拽文件夹或 .md 文件到窗口即可打开</span>' +
    '</div>' +
    '</div>' +
    recentHtml +
    '<div class="w-section">' +
    '<div class="w-sec-head">快捷键</div>' +
    '<div class="w-shortcuts">' +
    `<div class="w-sc"><span>切换预览 / 编辑 / 分屏</span>${kbd('\\')}</div>` +
    `<div class="w-sc"><span>跨文档全文检索</span><span class="w-sc-keys">${kbd('F')}<span class="w-or">/</span><span class="kbd">/</span></span></div>` +
    `<div class="w-sc"><span>保存文档修改</span>${kbd('S')}</div>` +
    `<div class="w-sc"><span>导出独立 HTML</span>${kbd('E')}</div>` +
    `<div class="w-sc"><span>打印 / 存为 PDF</span>${kbd('P')}</div>` +
    `<div class="w-sc"><span>收起 / 展开侧边栏</span>${kbd('B')}</div>` +
    '</div>' +
    '</div>' +
    '</div></div>';
}

async function fetchDoc(entry) {
  const cached = state.docCache.get(entry.rel_path);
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
  state.docCache.set(entry.rel_path, record);
  return record;
}

async function renderArticleInto(container, entry, text, expectedView, anchor = '', restoreScrollTop = null) {
  const html = parseToSafeHtml(text);
  container.innerHTML = `<article class="md">${html}</article>`;
  const art = $('article.md', container);
  sanitize(art);
  rewriteLocalImages(art, entry.rel_path);
  tagHeadings(art);
  wrapTables(art);
  await decorCode(art);

  if (state.currentPath !== entry.rel_path || state.view !== expectedView) return;

  buildOutline();
  updateDocHeader(entry, text, art, state.rootName);
  reviewComments?.refreshOverlays();
  reviewComments?.renderDrawer();

  if (restoreScrollTop != null) {
    container.scrollTop = restoreScrollTop;
  } else {
    container.scrollTop = 0;
  }
  if (anchor) {
    requestAnimationFrame(() => scrollToAnchor(anchor));
  }
  updateSpy();

  await renderMermaidBlocks(art);
  if (state.currentPath === entry.rel_path && state.view === expectedView) {
    if (anchor) {
      scrollToAnchor(anchor, null, { instant: true, noFlash: true });
    } else if (restoreScrollTop != null) {
      container.scrollTop = restoreScrollTop;
    }
    updateDocHeader(entry, text, art, state.rootName);
    updateSpy();
    reviewComments?.refreshOverlays();
  }
}

async function showDoc(entry, anchor = '', restoreScrollTop = null) {
  richCtrl.flushPendingSync();
  clearOutlineLock();
  state.currentPath = entry.rel_path;
  state.view = 'render';
  updateSeg();
  if ($('#fileList .file-item')) {
    updateSidebarSelection(state);
  } else {
    renderSidebar(state);
  }
  document.body.classList.add('has-doc');

  let record;
  try {
    record = await fetchDoc(entry);
  } catch (err) {
    toast('读取文件失败：' + formatError(err));
    return;
  }

  if (state.currentPath !== entry.rel_path || state.view !== 'render') return;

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
      requestAnimationFrame(() => scrollToAnchor(anchor));
    }
    updateSpy();
    reviewComments?.refreshOverlays();
    reviewComments?.renderDrawer();

    await richCtrl.whenMermaidSettled();
    if (state.currentPath === entry.rel_path && state.view === 'render') {
      if (anchor) {
        scrollToAnchor(anchor, null, { instant: true, noFlash: true });
      } else if (restoreScrollTop != null) {
        c.scrollTop = restoreScrollTop;
      }
      updateSpy();
      reviewComments?.refreshOverlays();
    }
  } catch (err) {
    console.warn('rich editor mount fallback', err);
    richCtrl.destroy();
    await renderArticleInto(c, entry, text, 'render', anchor, restoreScrollTop);
  }
}

function buildEditorMarkup(text, isDirty) {
  const lines = text.split('\n').length;
  const saveKey = isMac ? '⌘S' : 'Ctrl+S';
  const badge = isDirty
    ? `<span class="dirty-badge">● 未保存（${saveKey} 保存）</span>`
    : '<span>Markdown 编辑 · 已同步磁盘</span>';
  return (
    `<div class="editor-bar">${badge}<span>${lines} 行</span></div>` +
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
    const isDirty = val !== diskText;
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
      bar.innerHTML = `${badge}<span>${lines} 行</span>`;
    }

    if (onLiveUpdate) {
      clearTimeout(timer);
      timer = setTimeout(() => onLiveUpdate(val), 180);
    } else {
      updateDocHeader(entry, val, null, state.rootName);
    }
  });
}

async function showEdit(entry) {
  clearOutlineLock();
  richCtrl.destroy();
  state.currentPath = entry.rel_path;
  state.view = 'edit';
  updateSeg();
  if ($('#fileList .file-item')) {
    updateSidebarSelection(state);
  } else {
    renderSidebar(state);
  }
  document.body.classList.add('has-doc');

  let record;
  try {
    record = await fetchDoc(entry);
  } catch (err) {
    toast('读取文件失败：' + formatError(err));
    return;
  }

  if (state.currentPath !== entry.rel_path || state.view !== 'edit') return;

  const text = getEffectiveText(entry, record);
  const isDirty = state.drafts.has(entry.rel_path);
  $('#content').innerHTML = `<div class="edit-wrap">${buildEditorMarkup(text, isDirty)}</div>`;
  $('#outlineNav').innerHTML = '<div class="empty" style="padding:6px 8px">编辑视图无大纲</div>';
  updateDocHeader(entry, text, null, state.rootName);
  reviewComments?.renderDrawer();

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
    e.preventDefault();
    resizer.classList.add('dragging');
    const rect = pane.getBoundingClientRect();

    const onMove = (ev) => {
      if (rect.width <= 0) return;
      applyRatio(((ev.clientX - rect.left) / rect.width) * 100);
      reviewComments?.refreshOverlays();
    };
    const onUp = () => {
      resizer.classList.remove('dragging');
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

async function showSplit(entry, anchor = '') {
  clearOutlineLock();
  richCtrl.destroy();
  state.currentPath = entry.rel_path;
  state.view = 'split';
  updateSeg();
  if ($('#fileList .file-item')) {
    updateSidebarSelection(state);
  } else {
    renderSidebar(state);
  }
  document.body.classList.add('has-doc');

  let record;
  try {
    record = await fetchDoc(entry);
  } catch (err) {
    toast('读取文件失败：' + formatError(err));
    return;
  }

  if (state.currentPath !== entry.rel_path || state.view !== 'split') return;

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

  await renderArticleInto(rightPane, entry, text, 'split', anchor, null);

  bindEditorTextarea(leftPane, entry, record.text, async (nextText) => {
    const keepTop = rightPane.scrollTop;
    await renderArticleInto(rightPane, entry, nextText, 'split', '', keepTop);
  });
}

function openFile(relPath, anchor = '') {
  const entry = byPath(relPath);
  if (!entry) return Promise.resolve();
  if (expandAncestors(relPath) || state.workspaceCollapsed) {
    state.workspaceCollapsed = false;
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
  const entry = byPath(state.currentPath);
  if (!entry) return;
  const draft = state.drafts.get(entry.rel_path);
  if (draft == null) {
    toast('当前文档没有未保存的修改');
    return;
  }

  try {
    const saved = await saveDoc(entry.rel_path, draft);
    entry.size = saved.size;
    entry.modified_ms = saved.modified_ms;
    state.docCache.set(entry.rel_path, {
      modified_ms: saved.modified_ms,
      text: saved.text,
      html: null,
      lossy_utf8: false,
    });
    state.drafts.delete(entry.rel_path);
    if (state.view === 'render') {
      richCtrl.markSaved();
    }
    updateSaveButton();
    updateSidebarDirtyDot(state, entry.rel_path);

    const bar = $('.editor-bar');
    if (bar) {
      const lines = saved.text.split('\n').length;
      bar.innerHTML = `<span>Markdown 编辑 · 已同步磁盘</span><span>${lines} 行</span>`;
    }
    const art = $('article.md');
    updateDocHeader(entry, saved.text, art, state.rootName);
    toast('已保存：' + entry.name);
  } catch (err) {
    toast('保存失败：' + formatError(err));
  }
}

function stepFile(delta) {
  if (!state.files.length) return;
  const idx = Math.max(
    0,
    state.files.findIndex((f) => f.rel_path === state.currentPath)
  );
  const next = Math.min(state.files.length - 1, Math.max(0, idx + delta));
  openFile(state.files[next].rel_path);
}

async function loadWorkspacePath(path) {
  if (!path) return;
  try {
    const snap = await openWorkspace(path);
    if (!snap.files.length) {
      showWelcome(`所选目录中没有找到 .md 文件：${path}`);
      return;
    }

    state.rootPath = snap.root_path;
    state.rootName = snap.root_name;
    state.files = snap.files;
    state.currentPath = null;
    state.docCache.clear();
    state.drafts.clear();
    state.collapsedDirs.clear();
    state.workspaceCollapsed = false;
    updateSaveButton();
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
      .then((p) => { state.prefs = p; })
      .catch(() => {});

    const target =
      (snap.initial_file && byPath(snap.initial_file)) || state.files[0];
    await openFile(target.rel_path);
    toast(`已加载 ${snap.files.length} 个 Markdown 文件`);
  } catch (err) {
    toast('打开目录失败：' + formatError(err));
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
        rel = resolveRelPath(state.currentPath, rawRel.split('#')[0].split('?')[0]);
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

  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  try {
    await printDoc();
  } catch (err) {
    toast('调起打印失败：' + formatError(err));
  }
}

function toggleSidebar() {
  const off = document.body.classList.toggle('sb-off');
  $('#toggleSbBtn').classList.toggle('on', !off);
  reviewComments?.refreshOverlays();
}

function wireEvents() {
  wireColumnResizers();
  initContextMenu({
    getState: () => state,
    getRichController: () => richCtrl,
  });
  reviewComments = initReviewComments({
    getState: () => state,
    getRichController: () => richCtrl,
    getMarkdownForCurrentDoc: () => {
      if (state.view === 'render' && richCtrl.editor) {
        return richCtrl.getMarkdown();
      }
      if (state.drafts.has(state.currentPath)) {
        return state.drafts.get(state.currentPath);
      }
      return state.docCache.get(state.currentPath)?.text || '';
    },
    openFileAndScroll: async (commentItem) => {
      if (!commentItem?.relPath) return;
      if (state.currentPath !== commentItem.relPath || state.view === 'edit') {
        if (state.view === 'edit') state.view = 'render';
        await openFile(commentItem.relPath);
      }
    },
  });

  $('#openFolderBtn').addEventListener('click', () => {
    triggerPickDirectory();
  });

  $('#toggleSbBtn').addEventListener('click', toggleSidebar);

  $('#fileFilter').addEventListener('input', () => renderSidebar(state));

  $('#openSearchBtn').addEventListener('click', () => {
    if (!state.rootPath) {
      toast('请先打开一个 Markdown 文件夹');
      return;
    }
    openSearchModal(state);
  });

  $('#searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      runSearch(state, e.target.value);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeSearchModal();
      e.target.blur();
    }
  });

  $('#searchModal').addEventListener('click', (e) => {
    if (e.target === $('#searchModal')) {
      closeSearchModal();
      return;
    }
    const spFile = e.target.closest('.sp-file');
    if (spFile) {
      closeSearchModal();
      openFile(spFile.getAttribute('data-file'));
      return;
    }
    const spItem = e.target.closest('.sp-item');
    if (spItem) {
      closeSearchModal();
      openFile(
        spItem.getAttribute('data-file'),
        spItem.getAttribute('data-heading') || ''
      );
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
    state.view = 'render';
    updateSeg();
    const f = byPath(state.currentPath);
    if (f) showDoc(f);
  });

  $('#viewEdit').addEventListener('click', () => {
    state.view = 'edit';
    updateSeg();
    const f = byPath(state.currentPath);
    if (f) showEdit(f);
  });

  $('#viewSplit').addEventListener('click', () => {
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
  $('#printBtn').addEventListener('click', () => {
    $('#morePop').hidden = true;
    printCurrentDoc();
  });

  $('#backTop').addEventListener('click', () => {
    const scroller = $('.split-right') || $('#content');
    scroller.scrollTo({ top: 0, behavior: 'smooth' });
  });

  $('#fileList').addEventListener('click', async (e) => {
    const rmBtn = e.target.closest('[data-ws-remove]');
    if (rmBtn) {
      e.stopPropagation();
      const rmPath = rmBtn.getAttribute('data-ws-remove');
      if (!rmPath) return;
      try {
        state.prefs = await removeRecentWorkspace(rmPath);
      } catch (err) {
        toast('移除工作区失败：' + formatError(err));
        return;
      }
      if (rmPath === state.rootPath) {
        showWelcome();
      } else {
        renderSidebar(state);
      }
      return;
    }

    const wsRoot = e.target.closest('.ws-root');
    if (wsRoot) {
      const wsPath = wsRoot.getAttribute('data-ws-path');
      if (!wsPath) return;
      if (wsPath === state.rootPath) {
        state.workspaceCollapsed = !state.workspaceCollapsed;
        renderSidebar(state);
      } else {
        loadWorkspacePath(wsPath);
      }
      return;
    }

    const dir = e.target.closest('.tree-dir');
    if (dir) {
      const dirPath = dir.getAttribute('data-dir');
      if (dirPath) {
        if (state.collapsedDirs.has(dirPath)) state.collapsedDirs.delete(dirPath);
        else state.collapsedDirs.add(dirPath);
        renderSidebar(state);
      }
      return;
    }
    const it = e.target.closest('.file-item');
    if (it) openFile(it.getAttribute('data-path'));
  });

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

  $('#content').addEventListener('click', (e) => {
    if (e.target.closest('#wPick')) {
      triggerPickDirectory();
      return;
    }

    const recentBtn = e.target.closest('.recent-item');
    if (recentBtn) {
      loadWorkspacePath(recentBtn.getAttribute('data-recent-path'));
      return;
    }

    const a = e.target.closest('a');
    if (a && state.view !== 'render') {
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
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      triggerPickDirectory();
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
      e.preventDefault();
      if (state.currentPath) exportCurrentDoc();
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

    if (e.key === 'Escape' && $('#searchModal').classList.contains('show')) {
      e.preventDefault();
      closeSearchModal();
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

  subscribeFileDrop({
    onEnter: () => $('#dropOverlay').classList.add('show'),
    onLeave: () => $('#dropOverlay').classList.remove('show'),
    onDrop: (path) => loadWorkspacePath(path),
  }).catch((err) => console.warn('subscribeFileDrop failed', err));

  subscribeWorkspaceEvents({
    onTreeChanged: (payload) => {
      if (!state.rootPath || !payload?.files) return;
      state.files = payload.files;
      const validSet = new Set(state.files.map((f) => f.rel_path));
      for (const k of Array.from(state.docCache.keys())) {
        if (!validSet.has(k)) state.docCache.delete(k);
      }
      updateSidebarFooter(state);
      renderSidebar(state);

      if (state.currentPath && !validSet.has(state.currentPath)) {
        toast('当前文档已被移除');
        if (state.files.length > 0) {
          openFile(state.files[0].rel_path);
        } else {
          showWelcome('当前工作区已无 .md 文件');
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
