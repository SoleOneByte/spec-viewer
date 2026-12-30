import { $, $$, esc, toast } from './utils.js';
import { exportHtml, pickSaveReviewPath, writeClipboard } from './ipc.js';

const STORAGE_PREFIX = 'spec-viewer:review-comments:v1:';

function stripInlineMarkdown(s) {
  return String(s || '')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/<[^>]+>/g, '')
    .trim();
}

function normalizeMatchText(s) {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveMarkdownLocation(mdText, quote, ratio = 0) {
  if (!mdText || !quote) {
    return { lineStart: 1, lineEnd: 1, section: '' };
  }

  const lines = mdText.split(/\r?\n/);
  const headings = new Array(lines.length).fill('');
  let currentHeading = '';
  let inFence = false;
  let fenceChar = '';

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trimStart();
    const fence = trimmed.match(/^(```+|~~~+)/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceChar = fence[1][0];
      } else if (trimmed.startsWith(fenceChar.repeat(3))) {
        inFence = false;
        fenceChar = '';
      }
    } else if (!inFence) {
      const hm = trimmed.match(/^(#{1,6})\s+(.+?)\s*#*$/);
      if (hm) {
        currentHeading = `${hm[1]} ${stripInlineMarkdown(hm[2])}`;
      }
    }
    headings[i] = currentHeading;
  }

  const targetLine = Math.max(0, Math.min(lines.length - 1, Math.round(ratio * Math.max(0, lines.length - 1))));
  const cleanQuote = normalizeMatchText(quote);
  const quoteLines = quote
    .split(/\r?\n/)
    .map((l) => normalizeMatchText(l))
    .filter(Boolean);
  const firstNeedle = quoteLines[0] || cleanQuote;

  const candidates = [];
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const strippedLine = normalizeMatchText(stripInlineMarkdown(rawLine).replace(/\|/g, ' '));
    const rawNorm = normalizeMatchText(rawLine);

    if (rawNorm.includes(firstNeedle) || strippedLine.includes(firstNeedle)) {
      let endIdx = i;
      if (quoteLines.length > 1) {
        endIdx = Math.min(lines.length - 1, i + quoteLines.length - 1);
      }
      candidates.push({
        start: i + 1,
        end: endIdx + 1,
        dist: Math.abs(i - targetLine),
      });
    }
  }

  if (candidates.length > 0) {
    candidates.sort((a, b) => a.dist - b.dist);
    const best = candidates[0];
    return {
      lineStart: best.start,
      lineEnd: best.end,
      section: headings[best.start - 1] || '',
    };
  }

  return {
    lineStart: targetLine + 1,
    lineEnd: targetLine + 1,
    section: headings[targetLine] || '',
  };
}

function getArticleTextAndOccurrence(art, range) {
  if (!art || !range) return { occurrence: 0, ratio: 0 };
  const quote = normalizeMatchText(range.toString());
  if (!quote) return { occurrence: 0, ratio: 0 };

  const preRange = document.createRange();
  preRange.selectNodeContents(art);
  preRange.setEnd(range.startContainer, range.startOffset);
  const beforeText = normalizeMatchText(preRange.toString());
  const fullText = normalizeMatchText(art.textContent || '');
  const ratio = fullText.length ? Math.min(1, Math.max(0, beforeText.length / fullText.length)) : 0;

  let occurrence = 0;
  let searchFrom = 0;
  while (true) {
    const idx = beforeText.indexOf(quote, searchFrom);
    if (idx === -1) break;
    occurrence++;
    searchFrom = idx + quote.length;
  }
  return { occurrence, ratio };
}

function findDomRangeForQuote(art, quote, targetOccurrence = 0) {
  if (!art || !quote) return null;
  const target = normalizeMatchText(quote);
  if (!target) return null;

  const walker = document.createTreeWalker(art, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue) return NodeFilter.FILTER_REJECT;
      if (node.parentElement?.closest('.code-copy, .tbl-copy, .h-anchor, .code-node-bar, .mermaid-src-editor')) {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const BLOCK_SEL = 'p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, summary, div.md-details-body';
  const segments = [];
  let flat = '';
  let lastBlock = null;
  let node;
  while ((node = walker.nextNode())) {
    const raw = node.nodeValue;
    const block = node.parentElement?.closest(BLOCK_SEL) || art;
    const isWhitespaceOnly = !raw.trim();
    if (isWhitespaceOnly && block !== lastBlock) {
      continue;
    }
    if (lastBlock && block !== lastBlock && flat.length > 0 && !flat.endsWith(' ')) {
      flat += ' ';
    }
    lastBlock = block;

    let norm = raw.replace(/\s+/g, ' ');
    let leadSkipped = 0;
    if ((flat.length === 0 || flat.endsWith(' ')) && norm.startsWith(' ')) {
      norm = norm.slice(1);
      leadSkipped = 1;
    }
    if (!norm) continue;
    const startFlat = flat.length;
    flat += norm;
    segments.push({ node, raw, norm, leadSkipped, startFlat, endFlat: flat.length });
  }

  if (!flat) return null;

  let matchIdx = -1;
  let searchPos = 0;
  for (let i = 0; i <= targetOccurrence; i++) {
    const found = flat.indexOf(target, searchPos);
    if (found === -1) break;
    matchIdx = found;
    searchPos = found + Math.max(1, target.length);
  }
  if (matchIdx === -1) {
    matchIdx = flat.indexOf(target);
  }
  if (matchIdx === -1) return null;

  const matchEnd = matchIdx + target.length;
  const startSeg = segments.find((s) => matchIdx >= s.startFlat && matchIdx < s.endFlat)
    || segments.find((s) => s.startFlat >= matchIdx);
  const endSeg = segments.find((s) => matchEnd > s.startFlat && matchEnd <= s.endFlat)
    || [...segments].reverse().find((s) => s.endFlat <= matchEnd);
  if (!startSeg || !endSeg) return null;

  const mapNormOffsetToRaw = (seg, normOffset) => {
    const adjOffset = Math.max(0, normOffset) + (seg.leadSkipped || 0);
    let n = 0;
    let r = 0;
    let inSpace = false;
    while (r < seg.raw.length && n < adjOffset) {
      const isWs = /\s/.test(seg.raw[r]);
      if (isWs) {
        if (!inSpace) {
          n++;
          inSpace = true;
        }
      } else {
        n++;
        inSpace = false;
      }
      r++;
    }
    return Math.min(seg.raw.length, r);
  };

  try {
    const range = document.createRange();
    range.setStart(startSeg.node, mapNormOffsetToRaw(startSeg, matchIdx - startSeg.startFlat));
    range.setEnd(endSeg.node, mapNormOffsetToRaw(endSeg, matchEnd - endSeg.startFlat));
    return range;
  } catch {
    return null;
  }
}

export function initReviewComments({
  getState,
  getMarkdownForCurrentDoc,
  getRichController,
  openFileAndScroll,
}) {
  const addBtn = $('#cmAddBtn');
  const composer = $('#cmComposer');
  const composerQuote = $('#cmComposerQuote');
  const composerInput = $('#cmInput');
  const composerDelete = $('#cmDelete');
  const composerCancel = $('#cmCancel');
  const composerSubmit = $('#cmSubmit');

  const drawer = $('#cmDrawer');
  const drawerBtn = $('#commentsBtn');
  const badgeEl = $('#commentsCount');
  const drawerCountEl = $('#cmDrawerCount');
  const drawerList = $('#cmDrawerList');
  const scopeAllBtn = $('#cmScopeAll');
  const scopeCurBtn = $('#cmScopeCur');

  let comments = [];
  let drawerScope = 'all'; // 'all' | 'current'
  let editingId = null;
  let pendingDraft = null; // { relPath, fileName, quote, occurrence, lineStart, lineEnd, section, scroller, rects, artRect, lastLineRect }
  let overlayRaf = 0;
  let selectionTimer = null;

  const storageKey = () => {
    const root = getState().rootPath;
    return root ? `${STORAGE_PREFIX}${root}` : null;
  };

  const loadForWorkspace = () => {
    const key = storageKey();
    if (!key) {
      comments = [];
    } else {
      try {
        const raw = localStorage.getItem(key);
        const parsed = raw ? JSON.parse(raw) : [];
        comments = Array.isArray(parsed) ? parsed : [];
      } catch {
        comments = [];
      }
    }
    updateCounts();
    renderDrawer();
    scheduleOverlayRefresh();
  };

  const saveForWorkspace = () => {
    const key = storageKey();
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(comments));
    } catch (err) {
      console.warn('persist comments failed', err);
    }
  };

  const getActiveDocSurface = () => {
    const st = getState();
    if (!st.currentPath) return null;
    if (st.view === 'split') {
      const scroller = $('.split-right');
      const art = scroller ? $('article.md', scroller) : null;
      return scroller && art ? { scroller, art } : null;
    }
    if (st.view === 'render') {
      const scroller = $('#content');
      const art = scroller ? $('article.md', scroller) : null;
      return scroller && art ? { scroller, art } : null;
    }
    return null;
  };

  const ensureLayer = (scroller) => {
    if (!scroller) return null;
    let layer = $('.doc-comment-layer', scroller);
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'doc-comment-layer';
      scroller.appendChild(layer);
    }
    return layer;
  };

  const clearAddTrigger = () => {
    if (addBtn) addBtn.hidden = true;
    if (!composer || composer.hidden) {
      pendingDraft = null;
    }
  };

  const clearAllLayers = () => {
    $$('.doc-comment-pin, .doc-comment-hl, .doc-comment-layer').forEach((el) => {
      el.remove();
    });
  };

  const closeComposer = () => {
    if (composer) composer.hidden = true;
    if (composerInput) composerInput.value = '';
    if (composerDelete) composerDelete.hidden = true;
    editingId = null;
    pendingDraft = null;
    refreshOverlaysSync();
  };

  const openEditComposer = (commentObj, anchorRect) => {
    if (!composer || !composerQuote || !composerInput || !commentObj) return;
    editingId = commentObj.id;
    pendingDraft = null;
    if (addBtn) addBtn.hidden = true;
    composerQuote.textContent = commentObj.quote;
    composerInput.value = commentObj.comment;
    if (composerSubmit) composerSubmit.textContent = '保存修改 ↵';
    if (composerDelete) composerDelete.hidden = false;

    composer.style.left = '0px';
    composer.style.top = '0px';
    composer.hidden = false;

    const compRect = composer.getBoundingClientRect();
    const pad = 12;
    let left = (anchorRect?.left ?? window.innerWidth - 360) - compRect.width - 10;
    if (left < pad) {
      left = Math.min(window.innerWidth - compRect.width - pad, (anchorRect?.right ?? pad) + 10);
    }
    const top = Math.max(pad, Math.min(anchorRect?.top ?? 120, window.innerHeight - compRect.height - pad));
    composer.style.left = `${Math.round(Math.max(pad, left))}px`;
    composer.style.top = `${Math.round(top)}px`;
    requestAnimationFrame(() => composerInput.focus());
  };

  const deleteCommentById = (id) => {
    if (!id) return;
    comments = comments.filter((c) => c.id !== id);
    if (editingId === id) {
      if (composer) composer.hidden = true;
      if (composerInput) composerInput.value = '';
      if (composerDelete) composerDelete.hidden = true;
      editingId = null;
    }
    pendingDraft = null;
    saveForWorkspace();
    updateCounts();
    renderDrawer();
    refreshOverlaysSync();
  };

  const refreshOverlays = () => {
    const st = getState();
    const surface = getActiveDocSurface();
    if (!surface) {
      clearAllLayers();
      return;
    }

    const { scroller, art } = surface;
    const docComments = comments.filter((c) => c.relPath === st.currentPath);
    const hasDraft = Boolean(
      composer && !composer.hidden && pendingDraft && pendingDraft.relPath === st.currentPath && pendingDraft.rects?.length
    );

    if (!docComments.length && !hasDraft) {
      clearAllLayers();
      return;
    }

    // Recreate layer cleanly with full scrollable dimensions so WebKit paint invalidation covers the margin gutter
    $$('.doc-comment-layer', scroller).forEach((el) => el.remove());
    const layer = ensureLayer(scroller);
    if (!layer) return;
    const contentH = Math.max(
      scroller.clientHeight,
      (art.offsetTop || 0) + (art.offsetHeight || 0) + 32
    );
    layer.style.height = `${contentH}px`;

    const scrollerRect = scroller.getBoundingClientRect();
    const artRect = art.getBoundingClientRect();
    const frag = document.createDocumentFragment();

    const appendRangeHighlight = (rects, isDraft, commentObj, numberIdx) => {
      let minTop = Infinity;
      for (const r of rects) {
        if (r.width < 1 || r.height < 1) continue;
        const top = scroller.scrollTop + (r.top - scrollerRect.top);
        const left = scroller.scrollLeft + (r.left - scrollerRect.left);
        if (top < minTop) minTop = top;
        const hl = document.createElement('div');
        hl.className = `doc-comment-hl${isDraft ? ' draft' : ''}`;
        hl.style.top = `${top}px`;
        hl.style.left = `${left}px`;
        hl.style.width = `${r.width}px`;
        hl.style.height = `${r.height}px`;
        frag.appendChild(hl);
      }

      if (!isDraft && commentObj && Number.isFinite(minTop)) {
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.className = 'doc-comment-pin';
        pin.title = commentObj.comment;
        const pinLeft = Math.min(
          scroller.scrollLeft + scrollerRect.width - 38,
          scroller.scrollLeft + (artRect.right - scrollerRect.left) - 40
        );
        pin.style.top = `${Math.max(4, minTop - 1)}px`;
        pin.style.left = `${Math.max(8, pinLeft)}px`;
        pin.textContent = `#${numberIdx}`;
        pin.addEventListener('click', (e) => {
          e.stopPropagation();
          openEditComposer(commentObj, pin.getBoundingClientRect());
        });
        frag.appendChild(pin);
      }
    };

    docComments.forEach((c, idx) => {
      const range = findDomRangeForQuote(art, c.quote, c.occurrence || 0);
      if (!range) return;
      const rects = Array.from(range.getClientRects());
      if (rects.length) {
        appendRangeHighlight(rects, false, c, idx + 1);
      }
    });

    if (composer && !composer.hidden && pendingDraft && pendingDraft.relPath === st.currentPath && pendingDraft.rects?.length) {
      for (const box of pendingDraft.rects) {
        const hl = document.createElement('div');
        hl.className = 'doc-comment-hl draft';
        hl.style.top = `${box.top}px`;
        hl.style.left = `${box.left}px`;
        hl.style.width = `${box.width}px`;
        hl.style.height = `${box.height}px`;
        frag.appendChild(hl);
      }
    }

    layer.textContent = '';
    if (frag.childNodes.length) {
      layer.appendChild(frag);
    }
  };

  const refreshOverlaysSync = () => {
    if (overlayRaf) {
      cancelAnimationFrame(overlayRaf);
      overlayRaf = 0;
    }
    refreshOverlays();
  };

  const scheduleOverlayRefresh = () => {
    if (overlayRaf) return;
    overlayRaf = requestAnimationFrame(() => {
      overlayRaf = 0;
      refreshOverlays();
    });
  };

  const updateCounts = () => {
    const total = comments.length;
    if (badgeEl) {
      badgeEl.textContent = String(total);
      badgeEl.hidden = total === 0;
    }
    if (drawerBtn) {
      drawerBtn.classList.toggle('has-comments', total > 0);
    }
    if (drawerCountEl) {
      drawerCountEl.textContent = String(total);
    }
  };

  const getScopedComments = () => {
    const st = getState();
    if (drawerScope === 'current' && st.currentPath) {
      return comments.filter((c) => c.relPath === st.currentPath);
    }
    return comments.slice();
  };

  const formatForAiMarkdown = (list = comments) => {
    const st = getState();
    const groups = new Map();
    for (const c of list) {
      if (!groups.has(c.relPath)) groups.set(c.relPath, []);
      groups.get(c.relPath).push(c);
    }

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;

    const lines = [
      '# 文档审阅批注（供 AI 智能体修改）',
      '',
      `- **工作区**：\`${st.rootName || '未命名工作区'}\` (${st.rootPath || ''})`,
      `- **批注总数**：${list.length} 条（涉及 ${groups.size} 个文件）`,
      `- **导出时间**：${stamp}`,
      '',
      '> 请根据下方每条批注中的文件路径、行号、所属章节与选中原文，直接修改对应文档内容，未提及部分请保持原样。',
      '',
    ];

    let fileIdx = 1;
    for (const [relPath, list] of groups.entries()) {
      lines.push('---', '', `## ${fileIdx}. \`${relPath}\``, '');
      fileIdx++;
      list.forEach((c, idx) => {
        const lineLabel = c.lineEnd > c.lineStart ? `L${c.lineStart}-L${c.lineEnd}` : `L${c.lineStart}`;
        lines.push(`### 批注 ${idx + 1}`);
        lines.push(`- **位置**：\`${relPath}\` \`${lineLabel}\`${c.section ? `（章节：\`${c.section}\`）` : ''}`);
        lines.push('- **选中原文**：');
        for (const ql of c.quote.split(/\r?\n/)) {
          lines.push(`  > ${ql}`);
        }
        lines.push('- **修改意见**：');
        for (const cl of c.comment.split(/\r?\n/)) {
          lines.push(`  ${cl}`);
        }
        lines.push('');
      });
    }

    return lines.join('\n').trimEnd() + '\n';
  };

  const formatAsJson = (list = comments) => {
    const st = getState();
    return JSON.stringify(
      {
        format: 'spec-viewer-ai-review-v1',
        workspace: {
          name: st.rootName || '',
          path: st.rootPath || '',
        },
        exported_at: new Date().toISOString(),
        total: list.length,
        comments: list.map((c) => ({
          file: c.relPath,
          line_start: c.lineStart,
          line_end: c.lineEnd,
          section: c.section,
          quote: c.quote,
          comment: c.comment,
        })),
      },
      null,
      2
    );
  };

  const renderDrawer = () => {
    if (!drawerList) return;
    const st = getState();
    const list =
      drawerScope === 'current'
        ? comments.filter((c) => c.relPath === st.currentPath)
        : comments.slice();

    if (scopeAllBtn) scopeAllBtn.classList.toggle('on', drawerScope === 'all');
    if (scopeCurBtn) scopeCurBtn.classList.toggle('on', drawerScope === 'current');

    if (!list.length) {
      drawerList.innerHTML =
        '<div class="empty" style="padding:18px 8px;text-align:center">' +
        '选中文档中的任意文字后，点击右侧出现的 <b>+</b> 即可添加 AI 修改批注' +
        '</div>';
      return;
    }

    const groups = new Map();
    for (const c of list) {
      if (!groups.has(c.relPath)) groups.set(c.relPath, []);
      groups.get(c.relPath).push(c);
    }

    let html = '';
    for (const [relPath, items] of groups.entries()) {
      html += `<div class="cm-file-group-head" title="${esc(relPath)}">📄 ${esc(relPath)}</div>`;
      for (const c of items) {
        const lineLabel = c.lineEnd > c.lineStart ? `L${c.lineStart}-${c.lineEnd}` : `L${c.lineStart}`;
        html +=
          `<div class="cm-card" data-comment-id="${esc(c.id)}">` +
          `<div class="cm-card-meta">` +
          `<span class="cm-card-loc">` +
          `<span class="cm-line-tag">${lineLabel}</span>` +
          (c.section ? `<span class="cm-sec-tag" title="${esc(c.section)}">${esc(c.section)}</span>` : '') +
          `</span>` +
          `<span class="cm-card-ops">` +
          `<button class="cm-op-btn" type="button" data-cm-edit="${esc(c.id)}">编辑</button>` +
          `<button class="cm-op-btn danger" type="button" data-cm-del="${esc(c.id)}">删除</button>` +
          `</span>` +
          `</div>` +
          `<div class="cm-card-quote">${esc(c.quote)}</div>` +
          `<div class="cm-card-body">${esc(c.comment)}</div>` +
          `</div>`;
      }
    }
    drawerList.innerHTML = html;
  };

  const openDrawer = (scope = null) => {
    if (!drawer) return;
    if (scope) drawerScope = scope;
    drawer.hidden = false;
    drawerBtn?.classList.add('on');
    renderDrawer();
  };

  const closeDrawer = () => {
    if (!drawer) return;
    drawer.hidden = true;
    drawerBtn?.classList.remove('on');
  };

  const positionAddButton = (artRect, scrollerRect, lastRect) => {
    if (!addBtn) return;
    const pad = 8;
    const btnSize = 28;
    const gutterLeft = artRect.right - 40;
    let left = Math.min(scrollerRect.right - btnSize - pad, Math.max(gutterLeft, lastRect.right + 8));
    if (left < scrollerRect.left + pad) left = scrollerRect.right - btnSize - pad;

    let top = lastRect.bottom + 2;
    if (top < scrollerRect.top + 6) top = scrollerRect.top + 6;
    if (top + btnSize > scrollerRect.bottom - pad) top = lastRect.bottom - btnSize - 4;
    top = Math.max(8, Math.min(top, window.innerHeight - btnSize - pad));

    addBtn.style.left = `${Math.round(left)}px`;
    addBtn.style.top = `${Math.round(top)}px`;
    addBtn.hidden = false;
  };

  const openComposerFromDraft = (draft, anchorClientRect) => {
    if (!composer || !composerQuote || !composerInput || !draft) return;
    pendingDraft = draft;
    editingId = null;
    if (addBtn) addBtn.hidden = true;

    composerQuote.textContent = draft.quote;
    composerInput.value = '';
    if (composerSubmit) composerSubmit.textContent = '添加备注 ↵';
    if (composerDelete) composerDelete.hidden = true;

    composer.style.left = '0px';
    composer.style.top = '0px';
    composer.hidden = false;

    const compRect = composer.getBoundingClientRect();
    const pad = 12;
    let left = (anchorClientRect?.right || draft.artRect?.right || window.innerWidth / 2) + 12;
    if (left + compRect.width > window.innerWidth - pad) {
      left = Math.max(pad, window.innerWidth - compRect.width - pad);
    }
    let top = (anchorClientRect?.top ?? window.innerHeight / 3) - 18;
    if (top + compRect.height > window.innerHeight - pad) {
      top = Math.max(pad, window.innerHeight - compRect.height - pad);
    }
    top = Math.max(pad, top);

    composer.style.left = `${Math.round(left)}px`;
    composer.style.top = `${Math.round(top)}px`;

    scheduleOverlayRefresh();
    requestAnimationFrame(() => composerInput.focus());
  };

  const handleSelectionCheck = (fallbackMouseEvent = null) => {
    if (composer && !composer.hidden) return;
    const st = getState();
    if (!st.currentPath) {
      clearAddTrigger();
      return;
    }

    const activeIsTextarea = Boolean(document.activeElement?.matches?.('textarea.md-editor'));
    if (
      st.view === 'edit' ||
      activeIsTextarea ||
      (fallbackMouseEvent?.target && fallbackMouseEvent.target.closest('textarea.md-editor'))
    ) {
      const ta = $('textarea.md-editor');
      if (!ta || ta.selectionStart === ta.selectionEnd) {
        clearAddTrigger();
        return;
      }
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const quote = ta.value.slice(start, end).trim();
      if (!quote) {
        clearAddTrigger();
        return;
      }
      const taRect = ta.getBoundingClientRect();
      const before = ta.value.slice(0, start);
      const selectedPart = ta.value.slice(start, end);
      const lineStart = before.split('\n').length;
      const lineEnd = lineStart + selectedPart.split('\n').length - 1;
      const ratio = ta.value.length ? start / ta.value.length : 0;
      const loc = resolveMarkdownLocation(ta.value, quote, ratio);
      const anchorY = fallbackMouseEvent?.clientY ?? taRect.top + 80;
      const lastRect = {
        top: anchorY - 18,
        bottom: anchorY + 4,
        right: Math.min(taRect.right - 16, fallbackMouseEvent?.clientX ?? taRect.right - 20),
      };
      pendingDraft = {
        relPath: st.currentPath,
        fileName: st.currentPath.split('/').pop() || st.currentPath,
        quote,
        occurrence: 0,
        lineStart,
        lineEnd,
        section: loc.section,
        rects: [],
        artRect: taRect,
        lastLineRect: lastRect,
      };
      positionAddButton(taRect, taRect, lastRect);
      return;
    }

    const surface = getActiveDocSurface();
    if (!surface) {
      clearAddTrigger();
      return;
    }
    const { scroller, art } = surface;
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      clearAddTrigger();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!art.contains(range.commonAncestorContainer)) {
      clearAddTrigger();
      return;
    }

    const quote = sel.toString().trim();
    if (!quote) {
      clearAddTrigger();
      return;
    }

    const rawRects = Array.from(range.getClientRects()).filter((r) => r.width >= 1 && r.height >= 1);
    if (!rawRects.length) {
      clearAddTrigger();
      return;
    }

    const scrollerRect = scroller.getBoundingClientRect();
    const artRect = art.getBoundingClientRect();
    const lastRect = rawRects[rawRects.length - 1];
    const { occurrence, ratio } = getArticleTextAndOccurrence(art, range);
    const mdText = getMarkdownForCurrentDoc() || '';
    const loc = resolveMarkdownLocation(mdText, quote, ratio);

    pendingDraft = {
      relPath: st.currentPath,
      fileName: st.currentPath.split('/').pop() || st.currentPath,
      quote,
      occurrence,
      lineStart: loc.lineStart,
      lineEnd: loc.lineEnd,
      section: loc.section,
      rects: rawRects.map((r) => ({
        top: scroller.scrollTop + (r.top - scrollerRect.top),
        left: scroller.scrollLeft + (r.left - scrollerRect.left),
        width: r.width,
        height: r.height,
      })),
      artRect,
      lastLineRect: lastRect,
    };

    positionAddButton(artRect, scrollerRect, lastRect);
  };

  const submitComposer = () => {
    const text = (composerInput?.value || '').trim();
    if (!text) {
      toast('请输入批注内容');
      composerInput?.focus();
      return;
    }

    if (editingId) {
      const target = comments.find((c) => c.id === editingId);
      if (target) {
        target.comment = text;
        saveForWorkspace();
        updateCounts();
        renderDrawer();
        refreshOverlaysSync();
        toast('已更新批注');
      }
      closeComposer();
      return;
    }

    if (!pendingDraft) return;
    const item = {
      id: `c_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      relPath: pendingDraft.relPath,
      fileName: pendingDraft.fileName,
      quote: pendingDraft.quote,
      occurrence: pendingDraft.occurrence,
      lineStart: pendingDraft.lineStart,
      lineEnd: pendingDraft.lineEnd,
      section: pendingDraft.section,
      comment: text,
      createdAt: Date.now(),
    };
    comments.push(item);
    saveForWorkspace();
    updateCounts();
    renderDrawer();
    closeComposer();
    window.getSelection()?.removeAllRanges();
    toast('已添加 AI 审阅批注');
  };

  addBtn?.addEventListener('mousedown', (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  addBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (!pendingDraft) return;
    const btnRect = addBtn.getBoundingClientRect();
    openComposerFromDraft(pendingDraft, btnRect);
  });

  composerDelete?.addEventListener('click', () => {
    if (editingId) {
      deleteCommentById(editingId);
      toast('已删除批注');
    }
  });
  composerCancel?.addEventListener('click', closeComposer);
  composerSubmit?.addEventListener('click', submitComposer);
  composerInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      submitComposer();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeComposer();
    }
  });

  drawerBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (drawer?.hidden) openDrawer();
    else closeDrawer();
  });
  $('#cmDrawerClose')?.addEventListener('click', closeDrawer);
  scopeAllBtn?.addEventListener('click', () => {
    drawerScope = 'all';
    renderDrawer();
  });
  scopeCurBtn?.addEventListener('click', () => {
    drawerScope = 'current';
    renderDrawer();
  });

  $('#cmCopyAiBtn')?.addEventListener('click', async () => {
    const scoped = getScopedComments();
    if (!scoped.length) {
      toast(drawerScope === 'current' ? '当前文档还没有批注' : '当前还没有任何批注');
      return;
    }
    const md = formatForAiMarkdown(scoped);
    try {
      const ok = await writeClipboard(md);
      if (ok) {
        toast(`已复制 ${scoped.length} 条批注`);
      } else {
        toast('复制失败，请使用导出文件功能');
      }
    } catch {
      toast('复制失败，请使用导出文件功能');
    }
  });

  $('#cmExportAiBtn')?.addEventListener('click', async () => {
    const scoped = getScopedComments();
    if (!scoped.length) {
      toast(drawerScope === 'current' ? '当前文档还没有批注' : '当前还没有任何批注');
      return;
    }
    const rawRoot =
      (getState().rootName || 'spec')
        .replace(/\.(md|markdown)$/i, '')
        .replace(/[\\/:*?"<>|]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'spec';
    const baseName = `${rawRoot}-ai-review.md`;
    let targetPath;
    try {
      targetPath = await pickSaveReviewPath(baseName);
    } catch (err) {
      toast('打开保存弹窗失败：' + (err?.message || err));
      return;
    }
    if (!targetPath) return;

    const content = /\.json$/i.test(targetPath) ? formatAsJson(scoped) : formatForAiMarkdown(scoped);
    try {
      await exportHtml(targetPath, content);
      toast('已导出 AI 审阅批注文件');
    } catch (err) {
      toast('导出失败：' + (err?.message || err));
    }
  });

  $('#cmClearBtn')?.addEventListener('click', () => {
    const prevLen = comments.length;
    if (!prevLen) return;
    const st = getState();
    if (drawerScope === 'current' && st.currentPath) {
      comments = comments.filter((c) => c.relPath !== st.currentPath);
    } else {
      comments = [];
    }
    if (comments.length === prevLen) {
      toast('当前文档没有可清空的批注');
      return;
    }
    editingId = null;
    pendingDraft = null;
    if (composer) composer.hidden = true;
    if (composerDelete) composerDelete.hidden = true;
    saveForWorkspace();
    updateCounts();
    renderDrawer();
    clearAllLayers();
    refreshOverlaysSync();
    toast('已清空批注');
  });

  drawerList?.addEventListener('click', async (e) => {
    const delBtn = e.target.closest('[data-cm-del]');
    if (delBtn) {
      e.stopPropagation();
      const id = delBtn.getAttribute('data-cm-del');
      deleteCommentById(id);
      return;
    }

    const editBtn = e.target.closest('[data-cm-edit]');
    if (editBtn) {
      e.stopPropagation();
      const id = editBtn.getAttribute('data-cm-edit');
      const target = comments.find((c) => c.id === id);
      if (!target) return;
      const cardRect = editBtn.closest('.cm-card')?.getBoundingClientRect();
      openEditComposer(target, cardRect);
      return;
    }

    const card = e.target.closest('.cm-card');
    if (card) {
      const id = card.getAttribute('data-comment-id');
      const target = comments.find((c) => c.id === id);
      if (!target) return;
      const opened = await openFileAndScroll(target);
      if (opened === false || getState().currentPath !== target.relPath) return;
      const surface = getActiveDocSurface();
      if (surface) {
        const range = findDomRangeForQuote(surface.art, target.quote, target.occurrence || 0);
        if (range) {
          const r = range.getBoundingClientRect();
          const sr = surface.scroller.getBoundingClientRect();
          surface.scroller.scrollTo({
            top: Math.max(0, surface.scroller.scrollTop + (r.top - sr.top) - 96),
            behavior: 'smooth',
          });
          scheduleOverlayRefresh();
        }
      }
    }
  });

  const contentEl = $('#content');
  contentEl?.addEventListener('mouseup', (e) => {
    clearTimeout(selectionTimer);
    selectionTimer = setTimeout(() => handleSelectionCheck(e), 30);
  });
  contentEl?.addEventListener('keyup', (e) => {
    if (e.shiftKey || e.key.startsWith('Arrow')) {
      clearTimeout(selectionTimer);
      selectionTimer = setTimeout(() => handleSelectionCheck(null), 40);
    }
  });
  contentEl?.addEventListener(
    'scroll',
    () => {
      if (addBtn && !addBtn.hidden) clearAddTrigger();
    },
    { passive: true, capture: true }
  );

  document.addEventListener('mousedown', (e) => {
    if (
      composer &&
      !composer.hidden &&
      !e.target.closest('#cmComposer') &&
      !e.target.closest('#cmAddBtn') &&
      !e.target.closest('.doc-comment-pin')
    ) {
      closeComposer();
    }
    if (
      drawer &&
      !drawer.hidden &&
      !e.target.closest('#cmDrawer') &&
      !e.target.closest('#commentsBtn') &&
      !e.target.closest('#cmComposer')
    ) {
      closeDrawer();
    }
    if (addBtn && !addBtn.hidden && !e.target.closest('#cmAddBtn') && !e.target.closest('#content')) {
      clearAddTrigger();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (composer && !composer.hidden) {
        e.preventDefault();
        closeComposer();
      } else if (drawer && !drawer.hidden) {
        e.preventDefault();
        closeDrawer();
      }
    }
  });

  document.addEventListener('selectionchange', () => {
    if (composer && !composer.hidden) return;
    const st = getState();
    if (st.view === 'edit' || document.activeElement?.matches?.('textarea.md-editor')) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      if (addBtn && !addBtn.hidden) clearAddTrigger();
    }
  });

  window.addEventListener('resize', () => {
    clearAddTrigger();
    scheduleOverlayRefresh();
  });

  return {
    loadForWorkspace,
    refreshOverlays: scheduleOverlayRefresh,
    renderDrawer,
    closeAll: () => {
      clearAddTrigger();
      closeComposer();
      closeDrawer();
    },
  };
}
