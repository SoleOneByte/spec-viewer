import { $, esc, fmtSize } from './utils.js';
import { dirCollapseKey, folderOrderKey, isDirectoryPinned, pinEntryKey } from './state.js';

const CHEVRON_SVG =
  '<svg class="tree-chev" viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M6 4l4 4-4 4"/></svg>';

const FOLDER_SVG =
  '<svg class="tree-ico" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"><path d="M1.8 4.2A1.2 1.2 0 013 3h3l1.3 1.5H13A1.2 1.2 0 0114.2 5.7v6.1A1.2 1.2 0 0113 13H3a1.2 1.2 0 01-1.2-1.2V4.2z"/></svg>';

const FILE_SVG =
  '<svg class="tree-ico" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"><path d="M4 2.2h5.2L12.5 5.5v8.3a1 1 0 01-1 1h-7.5a1 1 0 01-1-1V3.2a1 1 0 011-1z"/><path d="M9 2.4v3.3h3.3"/></svg>';

const PIN_FILLED_SVG =
  '<svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="currentColor" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5l4 4-1.6 1.6-2.2-.6-2.1 2.1.7 2.6-1.2 1.2-4.5-4.5 1.2-1.2 2.6.7 2.1-2.1-.6-2.2 1.6-1.6z"/><path d="M4.85 11.15L2.2 13.8" fill="none" stroke-width="1.4"/></svg>';

const PIN_MINI_SVG =
  '<svg viewBox="0 0 16 16" width="11" height="11" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linecap="round" stroke-linejoin="round"><path d="M9.5 2.5l4 4-1.6 1.6-2.2-.6-2.1 2.1.7 2.6-1.2 1.2-4.5-4.5 1.2-1.2 2.6.7 2.1-2.1-.6-2.2 1.6-1.6z"/><path d="M4.85 11.15L2.2 13.8" fill="none" stroke-width="1.35"/></svg>';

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

function findTreeDirNode(root, dirPath) {
  const parts = dirPath ? dirPath.split('/').filter(Boolean) : [];
  let cur = root;
  for (const seg of parts) {
    cur = cur.dirs.get(seg);
    if (!cur) return null;
  }
  return cur;
}

function sortSubDirs(dirsIterable, state, wsPath, parentPath) {
  const key = folderOrderKey(wsPath, parentPath);
  const saved = state.prefs?.folder_orders?.[key];
  const orderMap =
    Array.isArray(saved) && saved.length
      ? new Map(saved.map((p, idx) => [p, idx]))
      : null;

  return Array.from(dirsIterable).sort((a, b) => {
    if (orderMap) {
      const ia = orderMap.has(a.path) ? orderMap.get(a.path) : Number.MAX_SAFE_INTEGER;
      const ib = orderMap.has(b.path) ? orderMap.get(b.path) : Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
    }
    return a.name.localeCompare(b.name, 'zh', { numeric: true });
  });
}

export function getSiblingDirPaths(state, wsPath, parentPath = '') {
  const wsFiles =
    wsPath === state.rootPath ? state.files : (state.workspaceFiles?.get(wsPath) || []);
  const tree = buildFileTree(wsFiles);
  const node = findTreeDirNode(tree, parentPath);
  if (!node) return [];
  return sortSubDirs(node.dirs.values(), state, wsPath, parentPath).map((d) => d.path);
}

export function reorderRelative(fullList, draggedId, targetId, position, getKey = (x) => x) {
  if (!draggedId || !targetId || draggedId === targetId) return null;
  const srcIdx = fullList.findIndex((item) => getKey(item) === draggedId);
  const tgtOrigIdx = fullList.findIndex((item) => getKey(item) === targetId);
  if (srcIdx === -1 || tgtOrigIdx === -1) return null;

  const next = fullList.slice();
  const [moved] = next.splice(srcIdx, 1);
  const tgtIdx = next.findIndex((item) => getKey(item) === targetId);
  if (tgtIdx === -1) return null;
  const insertAt = position === 'before' ? tgtIdx : tgtIdx + 1;
  next.splice(insertAt, 0, moved);

  const unchanged = next.every((item, i) => getKey(item) === getKey(fullList[i]));
  return unchanged ? null : next;
}

function renderTreeNode(node, depth, state, forceExpand, wsPath, wsDrafts, scope = '') {
  let html = '';
  const isActiveWs = wsPath === state.rootPath;

  const subDirs = sortSubDirs(node.dirs.values(), state, wsPath, node.path);

  for (const dir of subDirs) {
    const collapseKey = dirCollapseKey(wsPath, dir.path, scope);
    const isCollapsed = !forceExpand && state.collapsedDirs?.has(collapseKey);
    const openCls = isCollapsed ? '' : ' open';
    const hasDirty =
      wsDrafts && Array.from(wsDrafts.keys()).some((p) => p.startsWith(dir.path + '/'));
    const dirtyDot = hasDirty ? '<span class="f-dirty" title="包含未保存修改">●</span>' : '';
    const isPinnedSub =
      !scope && isDirectoryPinned(state, 'dir', wsPath, dir.path);
    const pinMark = isPinnedSub
      ? `<span class="tree-pin-mark" title="已置顶">${PIN_MINI_SVG}</span>`
      : '';
    const countBadge = isCollapsed ? `<span class="dir-count">${dir.totalFiles}</span>` : '';

    html +=
      `<div class="tree-dir-group" data-ws="${esc(wsPath)}" data-dir="${esc(dir.path)}" data-parent="${esc(node.path)}" data-depth="${depth}">` +
      `<div class="tree-dir${openCls}" data-ws="${esc(wsPath)}" data-dir="${esc(dir.path)}" style="--depth:${depth}" title="${esc(dir.path)}">` +
      CHEVRON_SVG +
      FOLDER_SVG +
      `<span class="dir-name">${dirtyDot}${esc(dir.name)}</span>` +
      pinMark +
      countBadge +
      `</div>`;

    if (!isCollapsed) {
      html += renderTreeNode(dir, depth + 1, state, forceExpand, wsPath, wsDrafts, scope);
    }
    html += `</div>`;
  }

  for (const f of node.files) {
    const act = isActiveWs && f.rel_path === state.currentPath ? ' active' : '';
    const dirtyDot = wsDrafts?.has(f.rel_path)
      ? '<span class="f-dirty" title="有未保存修改">●</span>'
      : '';
    html +=
      `<div class="file-item${act}" data-ws="${esc(wsPath)}" data-path="${esc(f.rel_path)}" style="--depth:${depth}" title="${esc(f.rel_path)}">` +
      FILE_SVG +
      `<span class="f-name">${dirtyDot}${esc(f.name.replace(/\.(md|markdown)$/i, ''))}</span>` +
      `<span class="f-size">${fmtSize(f.size)}</span></div>`;
  }

  return html;
}

export function getWorkspaceEntries(state) {
  const list = Array.isArray(state.prefs?.recent_workspaces)
    ? state.prefs.recent_workspaces.slice()
    : [];
  if (state.rootPath && !state.isSingleFile && !list.some((w) => w.path === state.rootPath)) {
    const fallbackName = state.rootPath.split(/[/\\]/).filter(Boolean).pop() || state.rootPath;
    list.unshift({
      path: state.rootPath,
      name: state.rootName || fallbackName,
    });
  }
  return list;
}

function renderPinnedItems(state, workspaces, q) {
  const pinnedEntries = Array.isArray(state.prefs?.pinned_dirs) ? state.prefs.pinned_dirs : [];
  if (!pinnedEntries.length) return { html: '', count: 0 };

  const wsMap = new Map(workspaces.map((w) => [w.path, w]));
  let html = '';
  let count = 0;

  for (const p of pinnedEntries) {
    if (!p?.ws_path) continue;
    const wsPath = p.ws_path;
    const isActiveWs = wsPath === state.rootPath;
    const hasLoaded = isActiveWs || state.workspaceFiles?.has(wsPath);
    const wsFiles = isActiveWs ? state.files : (state.workspaceFiles?.get(wsPath) || []);
    const wsDrafts = isActiveWs ? state.drafts : state.workspaceDrafts?.get(wsPath);
    const wsName =
      wsMap.get(wsPath)?.name || wsPath.split(/[/\\]/).filter(Boolean).pop() || wsPath;

    if (p.kind === 'ws') {
      const filteredFiles = wsFiles.filter(
        (f) => !q || f.name.toLowerCase().includes(q) || f.rel_path.toLowerCase().includes(q)
      );
      const nameMatches =
        !q || wsName.toLowerCase().includes(q) || wsPath.toLowerCase().includes(q);
      if (q && !filteredFiles.length && !nameMatches) continue;

      const isExpanded = q
        ? hasLoaded && filteredFiles.length > 0
        : Boolean(state.expandedWorkspaces?.has(wsPath));
      const dirtyDot =
        wsDrafts && wsDrafts.size > 0
          ? '<span class="f-dirty" title="包含未保存修改">●</span>'
          : '';
      const countBadge =
        !isExpanded && hasLoaded && wsFiles.length
          ? `<span class="dir-count">${wsFiles.length}</span>`
          : '';
      const pinKey = pinEntryKey('ws', wsPath);

      html +=
        `<div class="pinned-group" data-pin-key="${esc(pinKey)}" data-pin-kind="ws" data-ws="${esc(wsPath)}" data-dir="">` +
        `<div class="ws-root pinned-row${isActiveWs ? ' active' : ''}${isExpanded ? ' open' : ''}" data-ws-path="${esc(wsPath)}" data-in-pinned="1" title="${esc(wsPath)}">` +
        CHEVRON_SVG +
        FOLDER_SVG +
        `<span class="ws-root-name">${dirtyDot}${esc(wsName)}</span>` +
        countBadge +
        `<button class="pin-unpin-btn" type="button" data-unpin-kind="ws" data-unpin-ws="${esc(wsPath)}" data-unpin-dir="" data-unpin-label="${esc(wsName)}" title="取消置顶" aria-label="取消置顶">${PIN_FILLED_SVG}</button>` +
        `</div>`;

      if (isExpanded) {
        if (filteredFiles.length) {
          const tree = buildFileTree(filteredFiles);
          html += renderTreeNode(tree, 1, state, !!q, wsPath, wsDrafts, 'pinned');
        } else if (hasLoaded && !wsFiles.length) {
          html += '<div class="empty" style="padding:4px 8px 6px 26px">目录内暂无 .md 文件</div>';
        }
      }
      html += `</div>`;
      count++;
    } else if (p.kind === 'dir' && p.dir_path) {
      const dirPath = p.dir_path;
      const dirName = dirPath.split('/').filter(Boolean).pop() || dirPath;
      const parentRel = dirPath.includes('/') ? dirPath.slice(0, dirPath.lastIndexOf('/')) : '';
      const originLabel = parentRel ? `${wsName}/${parentRel}` : wsName;

      const subFiles = wsFiles.filter(
        (f) => f.dir === dirPath || (f.dir && f.dir.startsWith(dirPath + '/'))
      );
      const filteredSub = subFiles.filter(
        (f) => !q || f.name.toLowerCase().includes(q) || f.rel_path.toLowerCase().includes(q)
      );
      const dirMatches =
        !q ||
        dirName.toLowerCase().includes(q) ||
        dirPath.toLowerCase().includes(q) ||
        wsName.toLowerCase().includes(q);
      if (q && !filteredSub.length && !dirMatches) continue;

      const pinKey = pinEntryKey('dir', wsPath, dirPath);
      const isExpanded = q
        ? hasLoaded && filteredSub.length > 0
        : Boolean(state.expandedPinnedDirs?.has(pinKey));
      const isActiveDir =
        isActiveWs && Boolean(state.currentPath && state.currentPath.startsWith(dirPath + '/'));
      const hasDirty =
        wsDrafts && Array.from(wsDrafts.keys()).some((rel) => rel.startsWith(dirPath + '/'));
      const dirtyDot = hasDirty ? '<span class="f-dirty" title="包含未保存修改">●</span>' : '';
      const countBadge =
        !isExpanded && hasLoaded && subFiles.length
          ? `<span class="dir-count">${subFiles.length}</span>`
          : '';

      html +=
        `<div class="pinned-group" data-pin-key="${esc(pinKey)}" data-pin-kind="dir" data-ws="${esc(wsPath)}" data-dir="${esc(dirPath)}">` +
        `<div class="pinned-dir-root pinned-row${isActiveDir ? ' active' : ''}${isExpanded ? ' open' : ''}" data-pin-dir-key="${esc(pinKey)}" data-ws="${esc(wsPath)}" data-dir="${esc(dirPath)}" data-in-pinned="1" title="${esc(wsName + ' / ' + dirPath)}">` +
        CHEVRON_SVG +
        FOLDER_SVG +
        `<span class="pinned-dir-main"><span class="pinned-dir-name">${dirtyDot}${esc(dirName)}</span><span class="pinned-origin">${esc(originLabel)}</span></span>` +
        countBadge +
        `<button class="pin-unpin-btn" type="button" data-unpin-kind="dir" data-unpin-ws="${esc(wsPath)}" data-unpin-dir="${esc(dirPath)}" data-unpin-label="${esc(dirName)}" title="取消置顶" aria-label="取消置顶">${PIN_FILLED_SVG}</button>` +
        `</div>`;

      if (isExpanded) {
        if (filteredSub.length) {
          const fullTree = buildFileTree(filteredSub);
          const dirNode = findTreeDirNode(fullTree, dirPath);
          if (dirNode) {
            html += renderTreeNode(dirNode, 1, state, !!q, wsPath, wsDrafts, 'pinned');
          }
        } else if (hasLoaded && !subFiles.length) {
          html += '<div class="empty" style="padding:4px 8px 6px 26px">目录内暂无 .md 文件</div>';
        }
      }
      html += `</div>`;
      count++;
    }
  }

  return { html, count };
}

const activeDragCancelers = new Set();

function cancelActiveSidebarDrag() {
  for (const fn of Array.from(activeDragCancelers)) {
    fn();
  }
}

export function getSingleFileEntries(state) {
  const list = Array.isArray(state.prefs?.open_files)
    ? state.prefs.open_files.slice()
    : [];
  if (state.isSingleFile && state.rootPath && !list.some((f) => f.path === state.rootPath)) {
    const fallbackName = state.rootPath.split(/[/\\]/).filter(Boolean).pop() || state.rootPath;
    list.unshift({
      path: state.rootPath,
      name: state.rootName || fallbackName,
    });
  }
  return list;
}

function computeFileOriginLabels(files) {
  const labels = new Map();
  const byDisplayName = new Map();

  for (const f of files) {
    const displayName = (f.name || f.path.split(/[/\\]/).pop() || '')
      .replace(/\.(md|markdown)$/i, '')
      .toLowerCase();
    if (!byDisplayName.has(displayName)) byDisplayName.set(displayName, []);
    byDisplayName.get(displayName).push(f);
  }

  for (const group of byDisplayName.values()) {
    if (group.length < 2) continue;
    const dirPartsList = group.map((f) => {
      const parts = String(f.path || '').split(/[/\\]/).filter(Boolean);
      parts.pop(); // remove filename
      return parts;
    });
    const maxLen = Math.max(1, ...dirPartsList.map((p) => p.length));
    let depth = 1;
    while (depth < maxLen) {
      const seen = new Set(dirPartsList.map((p) => p.slice(-depth).join('/')));
      if (seen.size === group.length) break;
      depth++;
    }
    group.forEach((f, idx) => {
      const parts = dirPartsList[idx];
      const suffix = parts.slice(-depth).join('/');
      if (suffix) labels.set(f.path, suffix);
    });
  }

  return labels;
}

export function renderSidebar(state) {
  cancelActiveSidebarDrag();
  const q = ($('#fileFilter')?.value || '').trim().toLowerCase();
  const el = $('#fileList');
  const singleSec = $('#singleFileSection');
  const singleListEl = $('#singleFileList');
  const singleDiv = $('#singleFileDivider');
  const pinnedSec = $('#pinnedSection');
  const pinnedListEl = $('#pinnedList');
  const pinnedCountEl = $('#pinnedCount');
  const sidebarEl = $('#sidebar');

  const workspaces = getWorkspaceEntries(state);
  const pinnedEntries = Array.isArray(state.prefs?.pinned_dirs) ? state.prefs.pinned_dirs : [];
  const allSingleFiles = getSingleFileEntries(state);
  const originLabels = computeFileOriginLabels(allSingleFiles);
  const visibleSingleFiles = allSingleFiles.filter(
    (f) =>
      !q ||
      (f.name || '').toLowerCase().includes(q) ||
      (f.path || '').toLowerCase().includes(q)
  );
  const hasSingleFiles = visibleSingleFiles.length > 0;

  if (singleSec && singleListEl) {
    if (hasSingleFiles) {
      singleListEl.innerHTML = visibleSingleFiles
        .map((f) => {
          const name = f.name || f.path.split(/[/\\]/).pop() || f.path;
          const isActive = state.isSingleFile && f.path === state.rootPath;
          const fileDrafts = isActive ? state.drafts : state.workspaceDrafts?.get(f.path);
          const hasDirty = Boolean(fileDrafts && fileDrafts.size > 0);
          const dirtyDot = hasDirty ? '<span class="f-dirty" title="有未保存修改">●</span>' : '';
          const origin = originLabels.get(f.path) || '';
          const originHtml = origin
            ? `<span class="single-file-origin">${esc(origin)}</span>`
            : '';
          return (
            `<div class="file-item single-file-row${isActive ? ' active' : ''}" data-single-file="1" data-abs-path="${esc(f.path)}" data-ws="${esc(f.path)}" data-path="${esc(name)}" title="${esc(f.path)}">` +
            FILE_SVG +
            `<span class="single-file-main"><span class="f-name">${dirtyDot}${esc(name.replace(/\.(md|markdown)$/i, ''))}</span>${originHtml}</span>` +
            `<button class="single-file-remove" type="button" data-single-remove="${esc(f.path)}" title="移除文件" aria-label="移除文件">×</button>` +
            `</div>`
          );
        })
        .join('');
      singleSec.hidden = false;
    } else {
      singleListEl.innerHTML = '';
      singleSec.hidden = true;
    }
  }

  if (!workspaces.length && !pinnedEntries.length) {
    if (pinnedSec) pinnedSec.hidden = true;
    if (pinnedListEl) pinnedListEl.innerHTML = '';
    if (singleDiv) singleDiv.hidden = true;
    singleSec?.classList.remove('has-pinned-below');
    sidebarEl?.classList.remove('all-ws-pinned');
    el.innerHTML = allSingleFiles.length
      ? (q && !hasSingleFiles
          ? '<div class="empty">无匹配工作区或文件</div>'
          : '<div class="sb-rest-hint">独立文件预览 · 未加载所在目录</div>')
      : '<div class="empty">尚未打开文件夹<br>点击右上角添加工作区</div>';
    updateSidebarFooter(state);
    return;
  }

  const pinnedRes = renderPinnedItems(state, workspaces, q);
  if (singleDiv) {
    singleDiv.hidden = pinnedRes.count > 0;
  }
  singleSec?.classList.toggle('has-pinned-below', pinnedRes.count > 0);
  if (pinnedSec && pinnedListEl) {
    if (pinnedRes.count > 0) {
      pinnedListEl.innerHTML = pinnedRes.html;
      if (pinnedCountEl) pinnedCountEl.textContent = String(pinnedRes.count);
      pinnedSec.hidden = false;
    } else {
      pinnedListEl.innerHTML = '';
      pinnedSec.hidden = true;
    }
  }

  const pinnedWsSet = new Set(
    pinnedEntries.filter((p) => p.kind === 'ws' && p.ws_path).map((p) => p.ws_path)
  );
  const unpinnedWorkspaces = workspaces.filter((ws) => !pinnedWsSet.has(ws.path));

  sidebarEl?.classList.toggle(
    'all-ws-pinned',
    !q && unpinnedWorkspaces.length === 0 && pinnedRes.count > 0
  );

  let html = '';
  for (const ws of unpinnedWorkspaces) {
    const isActive = ws.path === state.rootPath;
    const hasLoaded = isActive || state.workspaceFiles?.has(ws.path);
    const wsFiles = isActive ? state.files : (state.workspaceFiles?.get(ws.path) || []);
    const wsDrafts = isActive ? state.drafts : state.workspaceDrafts?.get(ws.path);

    const filteredFiles = wsFiles.filter(
      (f) => !q || f.name.toLowerCase().includes(q) || f.rel_path.toLowerCase().includes(q)
    );
    const nameMatches =
      !q || (ws.name || '').toLowerCase().includes(q) || ws.path.toLowerCase().includes(q);

    if (q && !filteredFiles.length && !nameMatches) continue;

    const isExpanded = q
      ? hasLoaded && filteredFiles.length > 0
      : Boolean(state.expandedWorkspaces?.has(ws.path));

    const dirtyDot =
      wsDrafts && wsDrafts.size > 0
        ? '<span class="f-dirty" title="包含未保存修改">●</span>'
        : '';
    const countBadge =
      !isExpanded && hasLoaded && wsFiles.length
        ? `<span class="dir-count">${wsFiles.length}</span>`
        : '';

    html +=
      `<div class="ws-group" data-ws-group="${esc(ws.path)}">` +
      `<div class="ws-root${isActive ? ' active' : ''}${isExpanded ? ' open' : ''}" data-ws-path="${esc(ws.path)}" title="${esc(ws.path)}">` +
      CHEVRON_SVG +
      FOLDER_SVG +
      `<span class="ws-root-name">${dirtyDot}${esc(ws.name)}</span>` +
      countBadge +
      `<button class="ws-remove" type="button" data-ws-remove="${esc(ws.path)}" title="从工作区列表移除" aria-label="移除工作区">×</button>` +
      `</div>`;

    if (isExpanded) {
      if (filteredFiles.length) {
        const tree = buildFileTree(filteredFiles);
        html += renderTreeNode(tree, 1, state, !!q, ws.path, wsDrafts, '');
      } else if (hasLoaded && !wsFiles.length) {
        html += '<div class="empty" style="padding:4px 8px 6px 26px">目录内暂无 .md 文件</div>';
      }
    }
    html += `</div>`;
  }

  if (html) {
    el.innerHTML = html;
  } else if (!q && unpinnedWorkspaces.length === 0 && pinnedRes.count > 0) {
    el.innerHTML = '<div class="sb-rest-hint">未置顶的工作区将显示在此处</div>';
  } else if (q && (pinnedRes.count > 0 || hasSingleFiles)) {
    el.innerHTML = '';
  } else {
    el.innerHTML = '<div class="empty">无匹配工作区或文件</div>';
  }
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
  const sbEl = $('#sidebar');
  if (!sbEl) return;
  const items = sbEl.querySelectorAll('.file-item');
  for (const item of items) {
    const isSingle = item.dataset.singleFile === '1';
    const match = isSingle
      ? state.isSingleFile && item.dataset.absPath === state.rootPath
      : !state.isSingleFile &&
        item.dataset.ws === state.rootPath &&
        item.dataset.path === state.currentPath;
    item.classList.toggle('active', match);
  }
  const wsRoots = sbEl.querySelectorAll('.ws-root');
  for (const wsEl of wsRoots) {
    wsEl.classList.toggle('active', !state.isSingleFile && wsEl.dataset.wsPath === state.rootPath);
  }
  const pinnedDirs = sbEl.querySelectorAll('.pinned-dir-root');
  for (const dirEl of pinnedDirs) {
    const dirPath = dirEl.dataset.dir || '';
    const match =
      !state.isSingleFile &&
      dirEl.dataset.ws === state.rootPath &&
      Boolean(dirPath && state.currentPath && state.currentPath.startsWith(dirPath + '/'));
    dirEl.classList.toggle('active', match);
  }
}

export function updateSidebarDirtyDot(state, relPath, wsPath = state.rootPath) {
  const sbEl = $('#sidebar');
  if (!sbEl) return;

  const wsDrafts = wsPath === state.rootPath ? state.drafts : state.workspaceDrafts?.get(wsPath);
  const isDirty = Boolean(relPath && wsDrafts?.has(relPath));

  const items = sbEl.querySelectorAll('.file-item');
  for (const item of items) {
    if (item.dataset.ws !== wsPath) continue;
    if (!relPath || item.dataset.path === relPath) {
      const itemDirty = relPath ? isDirty : Boolean(wsDrafts?.has(item.dataset.path));
      setDirtyDotOnLabel(item.querySelector('.f-name'), itemDirty, '有未保存修改');
    }
  }

  const dirtyPaths = wsDrafts ? Array.from(wsDrafts.keys()) : [];
  const dirs = sbEl.querySelectorAll('.tree-dir');
  for (const dirEl of dirs) {
    if (dirEl.dataset.ws !== wsPath) continue;
    const dirPath = dirEl.dataset.dir;
    const dirDirty = Boolean(dirPath && dirtyPaths.some((p) => p.startsWith(dirPath + '/')));
    setDirtyDotOnLabel(dirEl.querySelector('.dir-name'), dirDirty, '包含未保存修改');
  }

  const pinnedDirs = sbEl.querySelectorAll('.pinned-dir-root');
  for (const pDirEl of pinnedDirs) {
    if (pDirEl.dataset.ws !== wsPath) continue;
    const dirPath = pDirEl.dataset.dir;
    const dirDirty = Boolean(dirPath && dirtyPaths.some((p) => p.startsWith(dirPath + '/')));
    setDirtyDotOnLabel(pDirEl.querySelector('.pinned-dir-name'), dirDirty, '包含未保存修改');
  }

  const wsRoots = sbEl.querySelectorAll('.ws-root');
  for (const wsEl of wsRoots) {
    if (wsEl.dataset.wsPath === wsPath) {
      setDirtyDotOnLabel(wsEl.querySelector('.ws-root-name'), dirtyPaths.length > 0, '包含未保存修改');
    }
  }

  updateSidebarFooter(state);
}

export function updateSidebarFooter(state) {
  const countEl = $('#sbCount');
  const statusEl = $('#sbStatus');
  if (countEl) {
    if (state.isSingleFile && state.rootPath) {
      countEl.textContent = '文件预览';
    } else {
      countEl.textContent = state.rootPath ? `${state.files.length} 篇文档` : '点击工作区展开';
    }
  }
  if (statusEl) {
    let dirtyCount = 0;
    if (state.workspaceDrafts?.size) {
      for (const m of state.workspaceDrafts.values()) {
        dirtyCount += m.size;
      }
    } else if (state.drafts) {
      dirtyCount = state.drafts.size;
    }
    statusEl.textContent = dirtyCount > 0 ? `${dirtyCount} 篇未保存` : '手动保存生效';
  }
}

function computeDropTarget(candidates, dragIdx, clientX, clientY, listRect) {
  if (!candidates || candidates.length < 2 || dragIdx < 0) return null;
  if (clientX < listRect.left - 60 || clientX > listRect.right + 90) return null;

  const rects = candidates.map((c) => c.groupEl.getBoundingClientRect());
  const headRects = candidates.map((c) => c.rowEl.getBoundingClientRect());

  let slot = candidates.length;
  for (let i = 0; i < candidates.length; i++) {
    const r = rects[i];
    const hr = headRects[i];
    let splitY;
    if (i > dragIdx) {
      splitY = Math.min(r.top + r.height * 0.5, hr.top + hr.height * 0.65);
    } else {
      splitY = r.top + r.height * 0.5;
    }
    if (clientY < splitY) {
      slot = i;
      break;
    }
  }

  if (slot === dragIdx || slot === dragIdx + 1) {
    return null;
  }

  const n = candidates.length;
  if (slot === 0) {
    return {
      targetId: candidates[0].id,
      position: 'before',
      viewportY: Math.max(listRect.top + 2, rects[0].top - 1),
    };
  }
  if (slot === n) {
    return {
      targetId: candidates[n - 1].id,
      position: 'after',
      viewportY: rects[n - 1].bottom + 1,
    };
  }
  return {
    targetId: candidates[slot].id,
    position: 'before',
    viewportY: (rects[slot - 1].bottom + rects[slot].top) * 0.5,
  };
}

function bindListDragReorder(
  listEl,
  { onReorderPinned, onReorderWorkspaces, onReorderSubfolders }
) {
  if (!listEl) return;

  const isMac = navigator.platform.toUpperCase().includes('MAC');
  const DRAG_THRESHOLD = 5;
  const SCROLL_ZONE = 32;
  const MAX_SCROLL_SPEED = 9;

  let drag = null;
  let suppressClickUntil = 0;

  listEl.addEventListener(
    'click',
    (e) => {
      if (performance.now() < suppressClickUntil) {
        suppressClickUntil = 0;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    true
  );

  const stopAutoScroll = () => {
    if (drag?.scrollRaf) {
      cancelAnimationFrame(drag.scrollRaf);
      drag.scrollRaf = 0;
    }
  };

  const updateDropIndicator = () => {
    if (!drag || !drag.started) return;
    if (!drag.groupEl.isConnected) {
      finishDrag(true);
      return;
    }
    const listRect = listEl.getBoundingClientRect();
    const target = computeDropTarget(
      drag.candidates,
      drag.dragIdx,
      drag.lastX,
      drag.lastY,
      listRect
    );
    drag.dropTarget = target;

    if (!drag.indicatorEl) return;
    if (!target) {
      drag.indicatorEl.hidden = true;
      return;
    }
    const topInList = target.viewportY - listRect.top + listEl.scrollTop - 1;
    const leftPx = drag.kind === 'dir' ? 8 + drag.depth * 14 : 8;
    drag.indicatorEl.style.top = `${Math.round(topInList)}px`;
    drag.indicatorEl.style.left = `${leftPx}px`;
    drag.indicatorEl.hidden = false;
  };

  const tickAutoScroll = () => {
    if (!drag || !drag.started) return;
    const listRect = listEl.getBoundingClientRect();
    let delta = 0;
    if (drag.lastY < listRect.top + SCROLL_ZONE && listEl.scrollTop > 0) {
      const ratio = Math.min(1, (listRect.top + SCROLL_ZONE - drag.lastY) / SCROLL_ZONE);
      delta = -Math.ceil(ratio * MAX_SCROLL_SPEED);
    } else if (
      drag.lastY > listRect.bottom - SCROLL_ZONE &&
      listEl.scrollTop + listEl.clientHeight < listEl.scrollHeight
    ) {
      const ratio = Math.min(1, (drag.lastY - (listRect.bottom - SCROLL_ZONE)) / SCROLL_ZONE);
      delta = Math.ceil(ratio * MAX_SCROLL_SPEED);
    }

    if (delta !== 0) {
      listEl.scrollTop += delta;
      updateDropIndicator();
      drag.scrollRaf = requestAnimationFrame(tickAutoScroll);
    } else {
      drag.scrollRaf = 0;
    }
  };

  const activateDrag = () => {
    if (!drag || drag.started) return;
    drag.started = true;
    document.body.classList.add('is-folder-dragging');
    drag.groupEl.classList.add('is-dragging');
    drag.rowEl.classList.add('is-dragging-row');

    const ghost = document.createElement('div');
    ghost.className = 'sb-drag-ghost';
    ghost.innerHTML = `${FOLDER_SVG}<span class="sb-drag-ghost-label">${esc(drag.label)}</span>`;
    document.body.appendChild(ghost);
    drag.ghostEl = ghost;

    const indicator = document.createElement('div');
    indicator.className = 'sb-drop-indicator';
    indicator.hidden = true;
    indicator.innerHTML = '<span class="sb-drop-dot"></span>';
    listEl.appendChild(indicator);
    drag.indicatorEl = indicator;
  };

  const finishDrag = (cancelled = false) => {
    if (!drag) return;
    const current = drag;
    drag = null;

    stopAutoScroll();
    activeDragCancelers.delete(handleCancel);
    window.removeEventListener('mousemove', handleMove);
    window.removeEventListener('mouseup', handleUp);
    window.removeEventListener('blur', handleCancel);
    document.removeEventListener('keydown', handleKeyDown, true);

    if (!current.started) return;

    suppressClickUntil = performance.now() + 140;
    document.body.classList.remove('is-folder-dragging');
    current.groupEl.classList.remove('is-dragging');
    current.rowEl.classList.remove('is-dragging-row');
    current.ghostEl?.remove();
    current.indicatorEl?.remove();

    if (cancelled || !current.dropTarget) return;

    const { targetId, position } = current.dropTarget;
    if (current.kind === 'pin') {
      onReorderPinned?.(current.id, targetId, position);
    } else if (current.kind === 'ws') {
      onReorderWorkspaces?.(current.id, targetId, position);
    } else if (current.kind === 'dir') {
      onReorderSubfolders?.({
        wsPath: current.wsPath,
        parentPath: current.parentPath,
        draggedDir: current.id,
        targetDir: targetId,
        position,
      });
    }
  };

  function handleMove(ev) {
    if (!drag) return;
    drag.lastX = ev.clientX;
    drag.lastY = ev.clientY;

    if (!drag.started) {
      if (Math.hypot(ev.clientX - drag.startX, ev.clientY - drag.startY) < DRAG_THRESHOLD) {
        return;
      }
      activateDrag();
    }

    if (drag.ghostEl) {
      const gx = Math.min(window.innerWidth - 180, Math.max(6, ev.clientX + 12));
      const gy = Math.min(window.innerHeight - 36, Math.max(6, ev.clientY - 14));
      drag.ghostEl.style.transform = `translate3d(${gx}px, ${gy}px, 0)`;
    }

    updateDropIndicator();
    if (!drag.scrollRaf) {
      tickAutoScroll();
    }
  }

  function handleUp() {
    finishDrag(false);
  }

  function handleCancel() {
    finishDrag(true);
  }

  function handleKeyDown(ev) {
    if (ev.key === 'Escape' && drag?.started) {
      ev.preventDefault();
      ev.stopPropagation();
      finishDrag(true);
    }
  }

  listEl.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || (isMac && e.ctrlKey)) return;
    if (e.target.closest('button, input, textarea, [data-ws-remove], [data-unpin-kind]')) return;

    const rowEl = e.target.closest('.pinned-row, .ws-root, .tree-dir');
    if (!rowEl) return;

    e.preventDefault();

    let kind = '';
    let id = '';
    let wsPath = '';
    let parentPath = '';
    let depth = 0;
    let label = '';
    let groupEl = rowEl;
    let candidates = [];

    if (rowEl.classList.contains('pinned-row')) {
      kind = 'pin';
      groupEl = rowEl.closest('.pinned-group') || rowEl;
      id = groupEl.dataset.pinKey || '';
      if (!id) return;
      const nameNode =
        rowEl.querySelector('.ws-root-name') || rowEl.querySelector('.pinned-dir-name');
      label = (nameNode?.textContent || id).replace(/^●\s*/, '');
      candidates = Array.from(listEl.querySelectorAll('.pinned-group'))
        .map((g) => {
          const r = g.querySelector('.pinned-row');
          return r ? { groupEl: g, rowEl: r, id: g.dataset.pinKey || '' } : null;
        })
        .filter((c) => c && c.id);
    } else if (rowEl.classList.contains('ws-root')) {
      kind = 'ws';
      id = rowEl.dataset.wsPath || '';
      if (!id) return;
      groupEl = rowEl.closest('.ws-group') || rowEl;
      const rawName = rowEl.querySelector('.ws-root-name')?.textContent || id;
      label = rawName.replace(/^●\s*/, '');
      candidates = Array.from(listEl.querySelectorAll('.ws-group'))
        .map((g) => {
          const r = g.querySelector('.ws-root');
          return r ? { groupEl: g, rowEl: r, id: g.dataset.wsGroup || r.dataset.wsPath || '' } : null;
        })
        .filter((c) => c && c.id);
    } else {
      kind = 'dir';
      wsPath = rowEl.dataset.ws || '';
      id = rowEl.dataset.dir || '';
      if (!wsPath || !id) return;
      groupEl = rowEl.closest('.tree-dir-group') || rowEl;
      parentPath = groupEl.dataset.parent || '';
      depth = Number(groupEl.dataset.depth) || 1;
      const rawName = rowEl.querySelector('.dir-name')?.textContent || id;
      label = rawName.replace(/^●\s*/, '');
      const siblingParent = groupEl.parentElement || listEl;
      candidates = Array.from(siblingParent.children)
        .filter(
          (g) =>
            g.classList?.contains('tree-dir-group') &&
            g.dataset.ws === wsPath &&
            (g.dataset.parent || '') === parentPath
        )
        .map((g) => {
          const r = g.querySelector(':scope > .tree-dir');
          return r ? { groupEl: g, rowEl: r, id: g.dataset.dir || r.dataset.dir || '' } : null;
        })
        .filter((c) => c && c.id);
    }

    const dragIdx = candidates.findIndex((c) => c.id === id);

    drag = {
      kind,
      id,
      wsPath,
      parentPath,
      depth,
      label,
      rowEl,
      groupEl,
      candidates,
      dragIdx,
      startX: e.clientX,
      startY: e.clientY,
      lastX: e.clientX,
      lastY: e.clientY,
      started: false,
      ghostEl: null,
      indicatorEl: null,
      dropTarget: null,
      scrollRaf: 0,
    };

    activeDragCancelers.add(handleCancel);
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
    window.addEventListener('blur', handleCancel);
    document.addEventListener('keydown', handleKeyDown, true);
  });
}

export function initSidebarDragReorder(callbacks) {
  bindListDragReorder($('#pinnedList'), callbacks);
  bindListDragReorder($('#fileList'), callbacks);
}
