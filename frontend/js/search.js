import { $, $$, esc } from './utils.js';
import { formatError, searchDocs } from './ipc.js';

const MAX_DOC_HIGHLIGHTS = 600;
let searchSeq = 0;

function markMatch(s, needleLower) {
  if (!needleLower) return esc(s);
  let out = '';
  let from = 0;
  const lower = s.toLowerCase();
  while (from < s.length) {
    const i = lower.indexOf(needleLower, from);
    if (i < 0) {
      out += esc(s.slice(from));
      break;
    }
    out += esc(s.slice(from, i));
    out += '<mark>' + esc(s.slice(i, i + needleLower.length)) + '</mark>';
    from = i + needleLower.length;
  }
  return out;
}

export function openSearchModal(state) {
  if (!state.rootPath) return;
  const modal = $('#searchModal');
  const input = $('#searchInput');
  if (!modal || !input) return;
  if (state.searchQuery && !input.value) {
    input.value = state.searchQuery;
  }
  modal.classList.add('show');
  input.focus();
  input.select();
}

export function closeSearchModal() {
  const modal = $('#searchModal');
  if (modal) modal.classList.remove('show');
}

export async function runSearch(state, qRaw, onQueryChanged) {
  const seq = ++searchSeq;
  const wsRoot = state.rootPath;
  const q = qRaw.trim();
  const metaEl = $('#searchMeta');
  const resultsEl = $('#searchResults');

  if (!wsRoot) {
    if (metaEl) metaEl.hidden = true;
    if (resultsEl) resultsEl.innerHTML = '<div class="sm-empty">请先打开一个 Markdown 文件夹</div>';
    return;
  }

  state.searchQuery = q;
  onQueryChanged?.(q);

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
    if (seq !== searchSeq || state.rootPath !== wsRoot) return;
    if (metaEl) metaEl.hidden = true;
    if (resultsEl) resultsEl.innerHTML = `<div class="sm-empty">搜索失败：${esc(formatError(err))}</div>`;
    return;
  }

  if (seq !== searchSeq || state.rootPath !== wsRoot) return;

  state.searchQuery = res.query || q;
  onQueryChanged?.(state.searchQuery);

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
          `<div class="sp-item" data-file="${esc(g.rel_path)}" data-line="${m.line_no}" data-heading="${esc(m.heading || '')}">` +
          `<span class="sp-loc">L${m.line_no}${m.heading ? ' · ' + esc(m.heading) : ''}</span>` +
          `<span class="sp-line">${markMatch(m.snippet, needle)}</span></div>`
        );
      })
      .join('');
  });

  resultsEl.innerHTML = html;
  resultsEl.scrollTop = 0;
}

function findSegmentAt(segments, offset) {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = segments[mid];
    if (offset < s.start) {
      hi = mid - 1;
    } else if (offset >= s.end) {
      lo = mid + 1;
    } else {
      return s;
    }
  }
  return null;
}

function collectArticleMatches(art, query) {
  if (!art || !query) return [];
  const needle = query.toLowerCase();
  if (!needle) return [];

  const walker = document.createTreeWalker(art, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      if (
        node.parentElement?.closest(
          'svg, .code-copy, .tbl-copy, .h-anchor, .code-node-bar, .mermaid-src-editor'
        )
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const segments = [];
  let flatLower = '';
  let lastBlock = null;
  let node;

  while ((node = walker.nextNode())) {
    const block =
      node.parentElement?.closest(
        'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, summary, div.md-details-body'
      ) || art;
    if (lastBlock && block !== lastBlock) {
      flatLower += '\n';
    }
    lastBlock = block;

    const raw = node.nodeValue;
    const start = flatLower.length;
    flatLower += raw.toLowerCase();
    segments.push({ node, start, end: flatLower.length });
  }

  if (!flatLower || !segments.length) return [];

  const ranges = [];
  let from = 0;
  while (ranges.length < MAX_DOC_HIGHLIGHTS) {
    const idx = flatLower.indexOf(needle, from);
    if (idx < 0) break;
    const endIdx = idx + needle.length;
    const startSeg = findSegmentAt(segments, idx);
    const endSeg = findSegmentAt(segments, endIdx - 1);
    if (startSeg && endSeg) {
      try {
        const range = document.createRange();
        range.setStart(startSeg.node, idx - startSeg.start);
        range.setEnd(endSeg.node, endIdx - endSeg.start);
        ranges.push(range);
      } catch {}
    }
    from = idx + Math.max(1, needle.length);
  }
  return ranges;
}

function collectTextareaMatches(ta, query) {
  if (!ta || !query) return [];
  const needle = query.toLowerCase();
  const val = (ta.value || '').toLowerCase();
  const matches = [];
  let from = 0;
  while (matches.length < MAX_DOC_HIGHLIGHTS) {
    const idx = val.indexOf(needle, from);
    if (idx < 0) break;
    matches.push({ start: idx, end: idx + needle.length });
    from = idx + Math.max(1, needle.length);
  }
  return matches;
}

export function initDocSearchHighlighter({ getState, getMarkdownForCurrentDoc }) {
  const bar = $('#docSearchBar');
  const kwEl = $('#dsKeyword');
  const countEl = $('#dsCount');
  const prevBtn = $('#dsPrev');
  const nextBtn = $('#dsNext');
  const clearBtn = $('#dsClear');

  let activeIdx = 0;
  let lastDocKey = '';
  let matchTops = [];
  let textareaMatches = [];
  let rafId = 0;

  const clearLayers = () => {
    $$('.doc-search-hl, .doc-search-layer').forEach((el) => el.remove());
  };

  const getSurface = () => {
    const st = getState();
    if (!st.currentPath) return null;
    if (st.view === 'split') {
      const scroller = $('.split-right');
      const art = scroller ? $('article.md', scroller) : null;
      return scroller && art ? { kind: 'article', scroller, art } : null;
    }
    if (st.view === 'render') {
      const scroller = $('#content');
      const art = scroller ? $('article.md', scroller) : null;
      return scroller && art ? { kind: 'article', scroller, art } : null;
    }
    if (st.view === 'edit') {
      const ta = $('textarea.md-editor');
      return ta ? { kind: 'textarea', ta } : null;
    }
    return null;
  };

  const updateBar = (query, total) => {
    if (!bar) return;
    const st = getState();
    if (!query || !st.currentPath) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    if (kwEl) kwEl.textContent = query;
    if (countEl) {
      countEl.textContent = total > 0 ? `${Math.min(total, activeIdx + 1)} / ${total}` : '无匹配';
    }
    if (prevBtn) prevBtn.disabled = total <= 1;
    if (nextBtn) nextBtn.disabled = total <= 1;
  };

  const refreshSync = ({ scrollToActive = false, targetLine = null, resetIndex = false } = {}) => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    const st = getState();
    const query = (st.searchQuery || '').trim();
    const docKey = `${st.rootPath || ''}::${st.currentPath || ''}`;
    if (resetIndex || docKey !== lastDocKey) {
      activeIdx = 0;
      lastDocKey = docKey;
    }
    clearLayers();
    matchTops = [];
    textareaMatches = [];

    if (!query || !st.currentPath) {
      updateBar('', 0);
      return;
    }

    const surface = getSurface();
    if (!surface) {
      updateBar(query, 0);
      return;
    }

    if (surface.kind === 'textarea') {
      textareaMatches = collectTextareaMatches(surface.ta, query);
      if (!textareaMatches.length) {
        activeIdx = 0;
        updateBar(query, 0);
        return;
      }
      if (targetLine != null && targetLine > 0) {
        const lines = surface.ta.value.split('\n');
        let charPos = 0;
        for (let i = 0; i < Math.min(lines.length, targetLine - 1); i++) {
          charPos += lines[i].length + 1;
        }
        let bestIdx = 0;
        let bestDist = Infinity;
        textareaMatches.forEach((m, idx) => {
          const dist = Math.abs(m.start - charPos);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = idx;
          }
        });
        activeIdx = bestIdx;
      } else if (activeIdx >= textareaMatches.length || activeIdx < 0) {
        activeIdx = 0;
      }
      updateBar(query, textareaMatches.length);
      if (scrollToActive) {
        const hit = textareaMatches[activeIdx];
        surface.ta.focus();
        surface.ta.setSelectionRange(hit.start, hit.end);
        const lineIdx = surface.ta.value.slice(0, hit.start).split('\n').length - 1;
        const cs = getComputedStyle(surface.ta);
        const lineH = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.65 || 22;
        const targetScroll = Math.max(0, lineIdx * lineH - surface.ta.clientHeight * 0.35);
        surface.ta.scrollTop = targetScroll;
      }
      return;
    }

    const { scroller, art } = surface;
    const ranges = collectArticleMatches(art, query);
    if (!ranges.length) {
      activeIdx = 0;
      updateBar(query, 0);
      return;
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const allRectGroups = ranges.map((range) => {
      const rects = Array.from(range.getClientRects()).filter((r) => r.width >= 1 && r.height >= 1);
      const firstTop = rects.length
        ? scroller.scrollTop + (rects[0].top - scrollerRect.top)
        : 0;
      return { rects, top: firstTop };
    });

    matchTops = allRectGroups.map((g) => g.top);

    if (targetLine != null && targetLine > 0) {
      const mdText = getMarkdownForCurrentDoc() || '';
      const totalLines = Math.max(1, mdText.split(/\r?\n/).length);
      const ratio = Math.min(1, Math.max(0, (targetLine - 1) / Math.max(1, totalLines - 1)));
      const approxTop = ratio * Math.max(1, scroller.scrollHeight);
      let bestIdx = 0;
      let bestDist = Infinity;
      matchTops.forEach((t, idx) => {
        const dist = Math.abs(t - approxTop);
        if (dist < bestDist) {
          bestDist = dist;
          bestIdx = idx;
        }
      });
      activeIdx = bestIdx;
    } else if (activeIdx >= ranges.length || activeIdx < 0) {
      activeIdx = 0;
    }

    const layer = document.createElement('div');
    layer.className = 'doc-search-layer';
    const contentH = Math.max(
      scroller.clientHeight,
      (art.offsetTop || 0) + (art.offsetHeight || 0) + 32
    );
    layer.style.height = `${contentH}px`;

    const frag = document.createDocumentFragment();
    allRectGroups.forEach((group, idx) => {
      const isAct = idx === activeIdx;
      for (const r of group.rects) {
        const hl = document.createElement('div');
        hl.className = `doc-search-hl${isAct ? ' active' : ''}`;
        hl.style.top = `${scroller.scrollTop + (r.top - scrollerRect.top)}px`;
        hl.style.left = `${scroller.scrollLeft + (r.left - scrollerRect.left)}px`;
        hl.style.width = `${r.width}px`;
        hl.style.height = `${r.height}px`;
        frag.appendChild(hl);
      }
    });
    layer.appendChild(frag);
    scroller.appendChild(layer);

    updateBar(query, ranges.length);

    if (scrollToActive && matchTops[activeIdx] != null) {
      const targetTop = Math.max(0, matchTops[activeIdx] - 110);
      scroller.scrollTo({ top: targetTop, behavior: 'smooth' });
    }
  };

  const scheduleRefresh = () => {
    if (rafId) return;
    rafId = requestAnimationFrame(() => {
      rafId = 0;
      refreshSync();
    });
  };

  const stepMatch = (delta) => {
    const surface = getSurface();
    if (!surface) return;
    const total = surface.kind === 'textarea' ? textareaMatches.length : matchTops.length;
    if (!total) return;
    activeIdx = (activeIdx + delta + total) % total;
    refreshSync({ scrollToActive: true });
  };

  const clearSearch = () => {
    searchSeq++;
    const st = getState();
    st.searchQuery = '';
    activeIdx = 0;
    lastDocKey = '';
    const input = $('#searchInput');
    if (input) input.value = '';
    const metaEl = $('#searchMeta');
    if (metaEl) metaEl.hidden = true;
    const resultsEl = $('#searchResults');
    if (resultsEl) {
      resultsEl.innerHTML = '<div class="sm-empty">输入关键字后按回车，跨当前工作区所有 Markdown 文档搜索</div>';
    }
    clearLayers();
    updateBar('', 0);
  };

  prevBtn?.addEventListener('click', () => stepMatch(-1));
  nextBtn?.addEventListener('click', () => stepMatch(1));
  clearBtn?.addEventListener('click', clearSearch);

  window.addEventListener('resize', scheduleRefresh);

  return {
    refresh: scheduleRefresh,
    refreshSync,
    clear: clearSearch,
  };
}
