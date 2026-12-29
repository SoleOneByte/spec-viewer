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

export function renderSidebar(state) {
  const q = ($('#fileFilter')?.value || '').trim().toLowerCase();
  const list = state.files.filter(
    (f) => !q || f.name.toLowerCase().includes(q) || f.rel_path.toLowerCase().includes(q)
  );
  const el = $('#fileList');
  if (!state.files.length) {
    el.innerHTML = '<div class="empty">尚未打开文件夹</div>';
    updateSidebarFooter(state);
    return;
  }
  if (!list.length) {
    el.innerHTML = '<div class="empty">无匹配文件</div>';
    updateSidebarFooter(state);
    return;
  }

  const tree = buildFileTree(list);
  el.innerHTML = renderTreeNode(tree, 0, state, !!q);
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

  updateSidebarFooter(state);
}

export function updateSidebarFooter(state) {
  const countEl = $('#sbCount');
  const statusEl = $('#sbStatus');
  if (countEl) {
    countEl.textContent = state.rootPath ? `${state.files.length} 篇文档` : '未打开目录';
  }
  if (statusEl) {
    const dirtyCount = state.drafts ? state.drafts.size : 0;
    statusEl.textContent = dirtyCount > 0 ? `${dirtyCount} 篇未保存` : '手动保存生效';
  }
}

export function updateFolderInfo(state) {
  const wsName = $('#wsName');
  const wsBtn = $('#wsBtn');
  if (wsName) {
    wsName.textContent = state.rootName || '选择工作区…';
  }
  if (wsBtn) {
    wsBtn.title = state.rootPath || '切换工作区目录';
  }
  updateSidebarFooter(state);
}

export function renderWorkspacePopover(state, isMac) {
  const pop = $('#wsPop');
  if (!pop) return;
  const kbd = isMac ? '⌘O' : 'Ctrl+O';
  const recents = (state.prefs?.recent_workspaces || []).filter((r) => r.path !== state.rootPath);

  let html =
    `<button class="ws-pop-item" type="button" data-ws-action="pick">` +
    `<span class="ws-p-name">📂 打开文件夹…</span><span class="kbd">${kbd}</span></button>`;

  if (recents.length) {
    html += '<div class="ws-pop-sep"></div><div class="ws-pop-sec">最近打开</div>';
    html += recents
      .slice(0, 6)
      .map(
        (r) =>
          `<button class="ws-pop-item" type="button" data-recent-path="${esc(r.path)}" title="${esc(r.path)}">` +
          `<span class="ws-p-name">📁 ${esc(r.name)}</span></button>`
      )
      .join('');
  }
  pop.innerHTML = html;
}
