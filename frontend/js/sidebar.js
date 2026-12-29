import { $, esc, fmtSize } from './utils.js';

export function renderSidebar(state) {
  const q = ($('#fileFilter')?.value || '').trim().toLowerCase();
  const list = state.files.filter(
    (f) => !q || f.name.toLowerCase().includes(q) || f.rel_path.toLowerCase().includes(q)
  );
  const el = $('#fileList');
  if (!state.files.length) {
    el.innerHTML = '<div class="empty">尚未加载文件</div>';
    return;
  }
  if (!list.length) {
    el.innerHTML = '<div class="empty">无匹配文件</div>';
    return;
  }

  const groups = [];
  const idx = {};
  list.forEach((f) => {
    if (!(f.dir in idx)) {
      idx[f.dir] = groups.length;
      groups.push({ dir: f.dir, files: [] });
    }
    groups[idx[f.dir]].files.push(f);
  });

  let html = '';
  groups.forEach((g) => {
    if (g.dir) html += `<div class="dir-label">${esc(g.dir)}</div>`;
    html += g.files
      .map((f) => {
        const act = f.rel_path === state.currentPath ? ' active' : '';
        return (
          `<div class="file-item${act}" data-path="${esc(f.rel_path)}" title="${esc(f.rel_path)}">` +
          `<span class="f-name">${esc(f.name.replace(/\.(md|markdown)$/i, ''))}</span>` +
          `<span class="f-size">${fmtSize(f.size)}</span></div>`
        );
      })
      .join('');
  });
  el.innerHTML = html;
}

export function updateFolderInfo(state) {
  const info = $('#folderInfo');
  if (!info) return;
  if (!state.rootPath) {
    info.textContent = '';
    info.title = '';
    return;
  }
  let s = `${state.files.length} 个文档`;
  if (state.rootName) s = `${state.rootName} · ${s}`;
  info.textContent = s;
  info.title = state.rootPath;
}
