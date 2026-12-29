import { $, esc } from './utils.js';
import { formatError, searchDocs } from './ipc.js';
import { chip } from './renderer.js';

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

export async function runSearch(state, qRaw) {
  const q = qRaw.trim();
  if (!q || !state.rootPath) return;

  let res;
  try {
    res = await searchDocs(q);
  } catch (err) {
    $('#content').innerHTML = `<div class="search-panel"><div class="sp-empty">搜索失败：${esc(formatError(err))}</div></div>`;
    return;
  }

  const needle = res.query.toLowerCase();
  let html =
    '<div class="search-panel">' +
    `<div class="sp-head"><span class="sp-title">“${esc(res.query)}” · ${res.total_matches} 处匹配` +
    (res.truncated ? '（已截断至 800 处）' : '') +
    '</span>' +
    '<button class="btn small" id="spClose" type="button">返回文档</button></div>';

  if (!res.total_matches) {
    html += '<div class="sp-empty">没有找到匹配内容</div>';
  }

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

  html += '</div>';
  $('#content').innerHTML = html;
  $('#content').scrollTop = 0;
  $('#docTitle').textContent = '搜索结果';
  $('#docMeta').innerHTML = chip(`${res.total_matches} 处匹配 · ${res.groups.length} 个文件`);
  state.headings = [];
}
