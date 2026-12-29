import { $, esc } from './utils.js';
import { formatError, searchDocs } from './ipc.js';

function markMatch(s, needleLower) {
  const i = s.toLowerCase().indexOf(needleLower);
  if (i < 0) return esc(s);
  return (
    esc(s.slice(0, i)) +
    '<mark>' +
    esc(s.slice(i, i + needleLower.length)) +
    '</mark>' +
    esc(s.slice(i + needleLower.length))
  );
}

export function openSearchModal(state) {
  if (!state.rootPath) return;
  const modal = $('#searchModal');
  const input = $('#searchInput');
  if (!modal || !input) return;
  modal.classList.add('show');
  input.focus();
  input.select();
}

export function closeSearchModal() {
  const modal = $('#searchModal');
  if (modal) modal.classList.remove('show');
}

export async function runSearch(state, qRaw) {
  const q = qRaw.trim();
  const metaEl = $('#searchMeta');
  const resultsEl = $('#searchResults');

  if (!state.rootPath) {
    if (metaEl) metaEl.hidden = true;
    if (resultsEl) resultsEl.innerHTML = '<div class="sm-empty">请先打开一个 Markdown 文件夹</div>';
    return;
  }

  if (!q) {
    if (metaEl) metaEl.hidden = true;
    if (resultsEl) {
      resultsEl.innerHTML = '<div class="sm-empty">输入关键字后按回车，跨当前工作区所有 Markdown 文档搜索</div>';
    }
    return;
  }

  let res;
  try {
    res = await searchDocs(q);
  } catch (err) {
    if (metaEl) metaEl.hidden = true;
    if (resultsEl) resultsEl.innerHTML = `<div class="sm-empty">搜索失败：${esc(formatError(err))}</div>`;
    return;
  }

  if (metaEl) {
    metaEl.hidden = false;
    metaEl.innerHTML =
      `<span>“${esc(res.query)}” · ${res.total_matches} 处匹配${res.truncated ? '（已截断至 800 处）' : ''}</span>` +
      `<span>${res.groups.length} 个文件</span>`;
  }

  if (!res.total_matches) {
    resultsEl.innerHTML = '<div class="sm-empty">没有找到匹配内容</div>';
    return;
  }

  const needle = res.query.toLowerCase();
  let html = '';
  res.groups.forEach((g) => {
    html +=
      `<div class="sp-file" data-file="${esc(g.rel_path)}">` +
      `${esc(g.name.replace(/\.(md|markdown)$/i, ''))} <span class="muted">${g.matches.length} 处</span></div>`;

    html += g.matches
      .map((m) => {
        return (
          `<div class="sp-item" data-file="${esc(g.rel_path)}" data-heading="${esc(m.heading || '')}">` +
          `<span class="sp-loc">L${m.line_no}${m.heading ? ' · ' + esc(m.heading) : ''}</span>` +
          `<span class="sp-line">${markMatch(m.snippet, needle)}</span></div>`
        );
      })
      .join('');
  });

  resultsEl.innerHTML = html;
  resultsEl.scrollTop = 0;
}
