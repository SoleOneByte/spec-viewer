import { $, $$, esc, resolveRelPath, toast } from './utils.js';
import { byPath, resetWorkspaceState, state } from './state.js';
import {
  exportHtml,
  formatError,
  getHighlightCss,
  getPreferences,
  openExternalUrl,
  openNewWindow,
  openWorkspace,
  pickDirectory,
  pickSaveHtmlPath,
  readAssetDataUrl,
  readDoc,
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
import { buildOutline, scrollToAnchor, updateSpy } from './outline.js';
import { renderSidebar, updateFolderInfo } from './sidebar.js';
import { runSearch } from './search.js';

const isMac = navigator.platform.toUpperCase().includes('MAC');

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

  $$('#widthPop .w-presets button').forEach((b) => {
    b.classList.toggle('on', b.getAttribute('data-w') === s);
  });

  const r = $('#widthRange');
  r.value = isFill ? r.max : String(n || 980);
  r.disabled = isFill;
  r.style.opacity = isFill ? '0.4' : '1';
  $('#widthVal').textContent = isFill ? '全宽' : val;
  updateSpy(state.headings);
}

function updateSeg() {
  $('#viewRender').classList.toggle('on', state.view === 'render');
  $('#viewSource').classList.toggle('on', state.view === 'source');
}

function showWelcome(msg = '') {
  document.body.classList.remove('has-doc');
  resetWorkspaceState();
  updateFolderInfo(state);
  renderSidebar(state);
  $('#outlineNav').innerHTML = '';

  const recents = state.prefs.recent_workspaces || [];
  const recentHtml = recents.length
    ? `<div class="w-sec">最近打开</div><div class="recent-list">` +
      recents
        .map(
          (r) =>
            `<button class="recent-item" type="button" data-recent-path="${esc(r.path)}">` +
            `<span class="recent-name">📁 ${esc(r.name)}</span>` +
            `<span class="recent-path">${esc(r.path)}</span>` +
            `</button>`
        )
        .join('') +
      '</div>'
    : '';

  $('#content').innerHTML =
    '<div class="welcome"><div class="w-card">' +
    (msg ? `<div class="w-warn">${esc(msg)}</div>` : '') +
    '<h1>📄 Spec 阅读器</h1>' +
    '<p>加载本地目录的 Markdown 研发文档，左侧为文件目录，点击即在右侧渲染阅读。<b>完全只读，不会修改任何 .md 原文件。</b></p>' +
    '<div class="w-sec">方式一 · 选择文件夹</div>' +
    `<p><button class="btn primary" id="wPick" type="button">选择文件夹…</button>　快捷键 <code>${isMac ? 'Cmd' : 'Ctrl'} + O</code></p>` +
    '<div class="w-sec">方式二 · 拖拽</div>' +
    '<p>把文件夹或 .md 文件直接拖到窗口任意位置。</p>' +
    recentHtml +
    '<div class="w-sec">功能</div>' +
    '<p class="muted">左侧文件目录 · 右侧大纲导航 · Mermaid 流程图自动渲染成图 · 正文宽度可调（「↔ 宽度」，宽表不挤压）· 顶部全文搜索（回车，跨所有文档）· 渲染/源码视图切换 · 表格一键复制（可直接粘贴到 Excel）· 代码复制 · ↑/↓ 切换文件 · 打印友好。</p>' +
    '</div></div>';
}

async function fetchDoc(entry) {
  const cached = state.docCache.get(entry.rel_path);
  if (cached && cached.modified_ms === entry.modified_ms) {
    return cached;
  }

  const doc = await readDoc(entry.rel_path);
  let html = '';
  try {
    html = parseMarkdown(doc.text);
  } catch (e) {
    html = `<p><em>Markdown 解析失败：${esc(e.message)}</em></p><pre>${esc(doc.text)}</pre>`;
  }

  const record = {
    modified_ms: doc.modified_ms,
    text: doc.text,
    html,
    lossy_utf8: doc.lossy_utf8,
  };
  state.docCache.set(entry.rel_path, record);
  return record;
}

async function showDoc(entry, anchor = '', restoreScrollTop = null) {
  state.currentPath = entry.rel_path;
  state.view = 'render';
  updateSeg();
  renderSidebar(state);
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

  const c = $('#content');
  c.innerHTML = `<article class="md">${record.html}</article>`;
  const art = $('article.md', c);
  sanitize(art);
  rewriteLocalImages(art, entry.rel_path);
  tagHeadings(art);
  wrapTables(art);
  await decorCode(art);

  if (state.currentPath !== entry.rel_path || state.view !== 'render') return;

  state.headings = $$('h1,h2,h3,h4,h5,h6', art);
  buildOutline(state.headings);
  updateDocHeader(entry, record.text, art);

  if (restoreScrollTop != null) {
    c.scrollTop = restoreScrollTop;
  } else {
    c.scrollTop = 0;
  }
  if (anchor) {
    requestAnimationFrame(() => scrollToAnchor(state.headings, anchor));
  }
  updateSpy(state.headings);

  await renderMermaidBlocks(art);
  if (state.currentPath === entry.rel_path && state.view === 'render') {
    if (restoreScrollTop != null) {
      c.scrollTop = restoreScrollTop;
    }
    updateDocHeader(entry, record.text, art);
    updateSpy(state.headings);
  }
}

async function showSource(entry, restoreScrollTop = null) {
  state.currentPath = entry.rel_path;
  state.view = 'source';
  updateSeg();
  renderSidebar(state);
  document.body.classList.add('has-doc');

  let record;
  try {
    record = await fetchDoc(entry);
  } catch (err) {
    toast('读取文件失败：' + formatError(err));
    return;
  }

  if (state.currentPath !== entry.rel_path || state.view !== 'source') return;

  const lines = record.text.split('\n');
  const body = lines
    .map(
      (l, i) =>
        `<div class="src-line"><span class="ln">${i + 1}</span><span class="lc">${esc(l) || '&nbsp;'}</span></div>`
    )
    .join('');

  $('#content').innerHTML = `<div class="source">${body}</div>`;
  state.headings = [];
  $('#outlineNav').innerHTML = '<div class="empty" style="padding:6px 8px">源码视图无大纲</div>';
  updateDocHeader(entry, record.text, null);
  $('#content').scrollTop = restoreScrollTop != null ? restoreScrollTop : 0;
}

function openFile(relPath, anchor = '') {
  const entry = byPath(relPath);
  if (!entry) return;
  if (anchor) showDoc(entry, anchor);
  else if (state.view === 'source') showSource(entry);
  else showDoc(entry);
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

    updateFolderInfo(state);
    renderSidebar(state);

    // Refresh recent list in prefs in background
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
    'body{margin:0;padding:0 16px;font-size:15px;line-height:1.75;color:var(--text);background:var(--bg);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif;}'
  );
  return parts.join('\n');
}

async function exportCurrentDoc() {
  const entry = byPath(state.currentPath);
  if (!entry) {
    toast('请先打开一篇文档');
    return;
  }

  if (state.view !== 'render') {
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
  $$('.code-copy, .tbl-copy, .h-anchor', cloned).forEach((el) => el.remove());

  const localImgs = $$('img[data-rel-path]', cloned);
  for (const img of localImgs) {
    const rel = img.getAttribute('data-rel-path');
    img.removeAttribute('data-rel-path');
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

function wireEvents() {
  $('#pickBtn').addEventListener('click', triggerPickDirectory);
  $('#newWinBtn').addEventListener('click', () => {
    openNewWindow().catch((err) => toast('打开新窗口失败：' + formatError(err)));
  });
  $('#fileFilter').addEventListener('input', () => renderSidebar(state));

  $('#searchInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      runSearch(state, e.target.value);
      e.target.blur();
    } else if (e.key === 'Escape') {
      e.target.value = '';
      const f = byPath(state.currentPath);
      if (f) openFile(f.rel_path);
    }
  });

  $('#themeBtn').addEventListener('click', async () => {
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const next = isDark ? 'light' : 'dark';
    applyTheme(next);
    state.prefs.theme = next;
    persistPrefs();

    const art = $('article.md');
    if (art && state.view === 'render') {
      await rerenderMermaidTheme(art);
    }
  });

  $('#viewRender').addEventListener('click', () => {
    state.view = 'render';
    updateSeg();
    const f = byPath(state.currentPath);
    if (f) showDoc(f);
  });

  $('#viewSource').addEventListener('click', () => {
    state.view = 'source';
    updateSeg();
    const f = byPath(state.currentPath);
    if (f) showSource(f);
  });

  $('#outlineBtn').addEventListener('click', () => {
    const off = document.body.classList.toggle('outline-off');
    state.prefs.outline_visible = !off;
    persistPrefs();
  });

  $('#exportBtn').addEventListener('click', exportCurrentDoc);
  $('#printBtn').addEventListener('click', () => window.print());

  $('#widthBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    const p = $('#widthPop');
    p.hidden = !p.hidden;
  });
  $('#widthPop').addEventListener('click', (e) => e.stopPropagation());
  $$('#widthPop .w-presets button').forEach((b) => {
    b.addEventListener('click', () => applyDocWidth(b.getAttribute('data-w')));
  });
  $('#widthRange').addEventListener('input', (e) => applyDocWidth(e.target.value));
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.widthctl')) $('#widthPop').hidden = true;
  });

  $('#backTop').addEventListener('click', () => {
    $('#content').scrollTo({ top: 0, behavior: 'smooth' });
  });

  $('#fileList').addEventListener('click', (e) => {
    const it = e.target.closest('.file-item');
    if (it) openFile(it.getAttribute('data-path'));
  });

  $('#outlineNav').addEventListener('click', (e) => {
    const it = e.target.closest('.oc');
    if (it) scrollToAnchor(state.headings, it.getAttribute('data-id'));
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

    if (e.target.closest('#spClose')) {
      const f = byPath(state.currentPath);
      if (f) openFile(f.rel_path);
      else showWelcome();
      return;
    }

    const spFile = e.target.closest('.sp-file');
    if (spFile) {
      openFile(spFile.getAttribute('data-file'));
      return;
    }

    const spItem = e.target.closest('.sp-item');
    if (spItem) {
      openFile(
        spItem.getAttribute('data-file'),
        spItem.getAttribute('data-heading') || ''
      );
      return;
    }

    const a = e.target.closest('a');
    if (a) {
      const href = a.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        e.preventDefault();
        openExternalUrl(href).catch((err) => toast('打开链接失败：' + formatError(err)));
        return;
      }

      if (/^#[^#]/.test(href)) {
        e.preventDefault();
        scrollToAnchor(state.headings, decodeURIComponent(href.slice(1)));
        return;
      }

      const [rawFilePart, rawHashPart = ''] = href.split('#');
      if (/\.(md|markdown)$/i.test(rawFilePart)) {
        e.preventDefault();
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
          updateSpy(state.headings);
        });
      }
    },
    { passive: true }
  );

  document.addEventListener('keydown', (e) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod && e.key.toLowerCase() === 'n') {
      e.preventDefault();
      openNewWindow().catch((err) => toast('打开新窗口失败：' + formatError(err)));
      return;
    }
    if (mod && e.key.toLowerCase() === 'o') {
      e.preventDefault();
      triggerPickDirectory();
      return;
    }
    if (mod && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      $('#searchInput').focus();
      $('#searchInput').select();
      return;
    }
    if (mod && e.key.toLowerCase() === 'p') {
      e.preventDefault();
      if (state.currentPath) window.print();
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
      if (state.view === 'render') showSource(f);
      else showDoc(f);
      return;
    }

    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || e.target.isContentEditable) {
      if (e.key === 'Escape') e.target.blur();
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
      $('#searchInput').focus();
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
      updateFolderInfo(state);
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
      state.docCache.delete(rel);
      const entry = byPath(rel);
      if (!entry) return;
      if (typeof payload.modified_ms === 'number') entry.modified_ms = payload.modified_ms;
      if (typeof payload.size === 'number') entry.size = payload.size;
      renderSidebar(state);

      if (state.currentPath === rel) {
        const scrollTop = $('#content').scrollTop;
        if (state.view === 'source') {
          showSource(entry, scrollTop);
        } else {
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
  document.body.classList.toggle('outline-off', state.prefs.outline_visible === false);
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
