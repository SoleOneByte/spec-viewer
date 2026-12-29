import { $, esc, fmtSize } from './utils.js';

const CHEVRON_SVG =
  '<svg class="tree-chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';

const FOLDER_SVG =
  '<svg class="tree-ico" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 4.2A1.2 1.2 0 013 3h3l1.3 1.5H13A1.2 1.2 0 0114.2 5.7v6.1A1.2 1.2 0 0113 13H3a1.2 1.2 0 01-1.2-1.2V4.2z"/></svg>';

const FILE_SVG =
  '<svg class="tree-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 01-1 1h-7.5a1 1 0 01-1-1V3.2a1 1 0 011-1z"/><path d="M9 2.4v3.3h3.3"/></svg>';

function buildFileTree(files) {
  const root = { name: '', path: '', dirs: new Map(), files: [], totalFiles: 0 };

  for (const f of files) {
    const parts = f.dir ? f.dir.split('/').filter(Boolean) : [];
    let cur = root;
    cur.totalFiles++;
    let acc = '';
    for (const seg of parts) {
      acc = acc ? `${acc}/${seg}` : seg;
      if (!cur.dirs.has(seg)) {
        cur.dirs.set(seg, {
          name: seg,
          path: acc,
          dirs: new Map(),
          files: [],
          totalFiles: 0,
        });
      }
      cur = cur.dirs.get(seg);
      cur.totalFiles++;
    }
    cur.files.push(f);
  }
  return root;
}

function renderTreeNode(node, depth, state, forceExpand) {
  let html = '';

  const subDirs = Array.from(node.dirs.values()).sort((a, b) =>
    a.name.localeCompare(b.name, 'zh', { numeric: true })
  );

  for (const dir of subDirs) {
    const isCollapsed = !forceExpand && state.collapsedDirs?.has(dir.path);
    const openCls = isCollapsed ? '' : ' open';
    const hasDirty = state.drafts && Array.from(state.drafts.keys()).some((p) => p.startsWith(dir.path + '/'));
    const dirtyDot = hasDirty ? '<span class="f-dirty" title="包含未保存修改">●</span>' : '';
    const countBadge = isCollapsed ? `<span class="dir-count">${dir.totalFiles}</span>` : '';

    html +=
      `<div class="tree-dir${openCls}" data-dir="${esc(dir.path)}" style="--depth:${depth}" title="${esc(dir.path)}">` +
      CHEVRON_SVG +
      FOLDER_SVG +
      `<span class="dir-name">${dirtyDot}${esc(dir.name)}</span>` +
      countBadge +
      `</div>`;

    if (!isCollapsed) {
      html += renderTreeNode(dir, depth + 1, state, forceExpand);
    }
  }

  for (const f of node.files) {
    const act = f.rel_path === state.currentPath ? ' active' : '';
    const dirtyDot = state.drafts?.has(f.rel_path)
      ? '<span class="f-dirty" title="有未保存修改">●</span>'
      : '';
    html +=
      `<div class="file-item${act}" data-path="${esc(f.rel_path)}" style="--depth:${depth}" title="${esc(f.rel_path)}">` +
      FILE_SVG +
      `<span class="f-name">${dirtyDot}${esc(f.name.replace(/\.(md|markdown)$/i, ''))}</span>` +
      `<span class="f-size">${fmtSize(f.size)}</span></div>`;
  }

  return html;
}

function getWorkspaceEntries(state) {
  const list = Array.isArray(state.prefs?.recent_workspaces)
    ? state.prefs.recent_workspaces.slice()
    : [];
  if (state.rootPath && !list.some((w) => w.path === state.rootPath)) {
    const fallbackName = state.rootPath.split(/[/\\]/).filter(Boolean).pop() || state.rootPath;
    list.unshift({
      path: state.rootPath,
      name: state.rootName || fallbackName,
    });
  }
  return list;
}

export function renderSidebar(state) {
  const q = ($('#fileFilter')?.value || '').trim().toLowerCase();
  const el = $('#fileList');
  const workspaces = getWorkspaceEntries(state);

  if (!workspaces.length) {
    el.innerHTML = '<div class="empty">尚未打开文件夹<br>点击右上角添加工作区</div>';
    updateSidebarFooter(state);
    return;
  }

  let html = '';
  for (const ws of workspaces) {
    const isActive = ws.path === state.rootPath;
    if (isActive) {
      const filteredFiles = state.files.filter(
        (f) => !q || f.name.toLowerCase().includes(q) || f.rel_path.toLowerCase().includes(q)
      );
      const nameMatches = !q || (ws.name || '').toLowerCase().includes(q);
      if (q && !filteredFiles.length && !nameMatches) continue;

      const isExpanded = q ? filteredFiles.length > 0 : !state.workspaceCollapsed;
      const dirtyDot =
        state.drafts && state.drafts.size > 0
          ? '<span class="f-dirty" title="包含未保存修改">●</span>'
          : '';
      const countBadge =
        !isExpanded && state.files.length
          ? `<span class="dir-count">${state.files.length}</span>`
          : '';

      html +=
        `<div class="ws-root active${isExpanded ? ' open' : ''}" data-ws-path="${esc(ws.path)}" title="${esc(ws.path)}">` +
        CHEVRON_SVG +
        FOLDER_SVG +
        `<span class="ws-root-name">${dirtyDot}${esc(ws.name)}</span>` +
        countBadge +
        `<button class="ws-remove" type="button" data-ws-remove="${esc(ws.path)}" title="从工作区列表移除" aria-label="移除工作区">×</button>` +
        `</div>`;

      if (isExpanded) {
        if (filteredFiles.length) {
          const tree = buildFileTree(filteredFiles);
          html += renderTreeNode(tree, 1, state, !!q);
        } else if (!state.files.length) {
          html += '<div class="empty" style="padding:4px 8px 6px 26px">目录内暂无 .md 文件</div>';
        }
      }
    } else {
      const nameMatches = !q || (ws.name || '').toLowerCase().includes(q) || ws.path.toLowerCase().includes(q);
      if (!nameMatches) continue;

      html +=
        `<div class="ws-root" data-ws-path="${esc(ws.path)}" title="${esc(ws.path)}">` +
        CHEVRON_SVG +
        FOLDER_SVG +
        `<span class="ws-root-name">${esc(ws.name)}</span>` +
        `<button class="ws-remove" type="button" data-ws-remove="${esc(ws.path)}" title="从工作区列表移除" aria-label="移除工作区">×</button>` +
        `</div>`;
    }
  }

  el.innerHTML = html || '<div class="empty">无匹配工作区或文件</div>';
  updateSidebarFooter(state);
}

function setDirtyDotOnLabel(labelEl, hasDirty, title) {
  if (!labelEl) return;
  const existing = labelEl.querySelector('.f-dirty');
  if (hasDirty && !existing) {
    const dot = document.createElement('span');
    dot.className = 'f-dirty';
    dot.title = title;
    dot.textContent = '●';
    labelEl.prepend(dot);
  } else if (!hasDirty && existing) {
    existing.remove();
  }
}

export function updateSidebarSelection(state) {
  const listEl = $('#fileList');
  if (!listEl) return;
  const items = listEl.querySelectorAll('.file-item');
  for (const item of items) {
    item.classList.toggle('active', item.dataset.path === state.currentPath);
  }
}

export function updateSidebarDirtyDot(state, relPath) {
  const listEl = $('#fileList');
  if (!listEl) return;

  const isDirty = Boolean(relPath && state.drafts?.has(relPath));
  const items = listEl.querySelectorAll('.file-item');
  for (const item of items) {
    if (!relPath || item.dataset.path === relPath) {
      const itemDirty = relPath ? isDirty : Boolean(state.drafts?.has(item.dataset.path));
      setDirtyDotOnLabel(item.querySelector('.f-name'), itemDirty, '有未保存修改');
    }
  }

  const dirtyPaths = state.drafts ? Array.from(state.drafts.keys()) : [];
  const dirs = listEl.querySelectorAll('.tree-dir');
  for (const dirEl of dirs) {
    const dirPath = dirEl.dataset.dir;
    const dirDirty = Boolean(dirPath && dirtyPaths.some((p) => p.startsWith(dirPath + '/')));
    setDirtyDotOnLabel(dirEl.querySelector('.dir-name'), dirDirty, '包含未保存修改');
  }

  const activeWsLabel = listEl.querySelector('.ws-root.active .ws-root-name');
  setDirtyDotOnLabel(activeWsLabel, dirtyPaths.length > 0, '包含未保存修改');

  updateSidebarFooter(state);
}

export function updateSidebarFooter(state) {
  const countEl = $('#sbCount');
  const statusEl = $('#sbStatus');
  if (countEl) {
    countEl.textContent = state.rootPath ? `${state.files.length} 篇文档` : '点击工作区切换';
  }
  if (statusEl) {
    const dirtyCount = state.drafts ? state.drafts.size : 0;
    statusEl.textContent = dirtyCount > 0 ? `${dirtyCount} 篇未保存` : '手动保存生效';
  }
}
