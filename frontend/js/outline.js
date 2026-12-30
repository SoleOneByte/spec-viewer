import { $, $$, esc } from './utils.js';

const SCROLL_TOP_OFFSET = 20;
const SPY_THRESHOLD = SCROLL_TOP_OFFSET + 26;

let spyLock = null; // { allIdx, targetTop, expiresAt }
let lastActiveAllIdx = null;

export function clearOutlineLock() {
  spyLock = null;
}

export function getActiveScroller() {
  return $('.split-right') || $('#content');
}

export function getHeadingText(h) {
  if (!h) return '';
  const otext = h.getAttribute('data-otext');
  if (otext != null) return otext.trim();
  if (h.querySelector('.h-anchor')) {
    const clone = h.cloneNode(true);
    $$('.h-anchor', clone).forEach((a) => a.remove());
    return (clone.textContent || '').trim();
  }
  return (h.textContent || '').trim();
}

export function slugifyHeading(text) {
  return (
    String(text || '')
      .trim()
      .toLowerCase()
      .replace(/[^\w\u4e00-\u9fa5]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'h'
  );
}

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

export function collectHeadingEntries() {
  const scroller = getActiveScroller();
  if (!scroller) return [];
  const art = $('article.md', scroller);
  if (!art) return [];

  const nodes = $$('h1,h2,h3,h4,h5,h6', art);
  const seen = {};
  return nodes.map((el, allIdx) => {
    const level = Number(el.tagName[1]) || 1;
    const text = getHeadingText(el);
    const base = slugifyHeading(text);
    seen[base] = (seen[base] || 0) + 1;
    const slug = seen[base] > 1 ? `${base}-${seen[base]}` : base;
    return { el, allIdx, level, text, slug };
  });
}

export function buildOutline() {
  const entries = collectHeadingEntries().filter((e) => e.level <= 4);
  const nav = $('#outlineNav');
  lastActiveAllIdx = null;
  if (!nav) return;

  if (!entries.length) {
    nav.innerHTML = '<div class="empty" style="padding:6px 8px">无标题</div>';
    return;
  }

  nav.innerHTML = entries
    .map(
      (e) =>
        `<div class="oc lv${e.level}" data-all-idx="${e.allIdx}" data-slug="${esc(e.slug)}" data-text="${esc(e.text)}" title="${esc(e.text)}">${esc(e.text)}</div>`
    )
    .join('');
}

function setActiveOutlineByAllIdx(activeAllIdx) {
  if (activeAllIdx === lastActiveAllIdx && $('#outlineNav .oc.active')) {
    return;
  }
  lastActiveAllIdx = activeAllIdx;

  let act = null;
  $$('#outlineNav .oc').forEach((oc) => {
    const idx = Number(oc.getAttribute('data-all-idx'));
    const match = activeAllIdx != null && idx === activeAllIdx;
    oc.classList.toggle('active', match);
    if (match) act = oc;
  });

  const outlinePane = $('#outline');
  if (act && outlinePane) {
    const paneRect = outlinePane.getBoundingClientRect();
    const actRect = act.getBoundingClientRect();
    if (actRect.top < paneRect.top + 8) {
      outlinePane.scrollTop += actRect.top - paneRect.top - 12;
    } else if (actRect.bottom > paneRect.bottom - 8) {
      outlinePane.scrollTop += actRect.bottom - paneRect.bottom + 12;
    }
  }
}

export function updateSpy() {
  const scroller = getActiveScroller();
  if (!scroller) return;

  if (spyLock) {
    const now = Date.now();
    if (now < spyLock.expiresAt) {
      setActiveOutlineByAllIdx(spyLock.allIdx);
      return;
    }
    // Keep clicked heading highlighted if scroll settled at targetTop (e.g. bottom of document)
    if (Math.abs(scroller.scrollTop - spyLock.targetTop) <= 8) {
      setActiveOutlineByAllIdx(spyLock.allIdx);
      return;
    }
    spyLock = null;
  }

  const art = $('article.md', scroller);
  if (!art) return;
  const nodes = art.querySelectorAll('h1,h2,h3,h4,h5,h6');
  if (!nodes.length) return;

  const scrollerTop = scroller.getBoundingClientRect().top;
  let curIdx = null;
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    const level = Number(el.tagName[1]) || 1;
    if (level > 4) continue;
    if (curIdx === null) curIdx = i;
    const r = el.getBoundingClientRect();
    if (r.top - scrollerTop <= SPY_THRESHOLD) {
      curIdx = i;
    } else {
      break;
    }
  }

  setActiveOutlineByAllIdx(curIdx);
}

function showNonMutatingFlash(scroller, el) {
  if (!scroller || !el) return;
  $$('.anchor-flash-box', scroller).forEach((n) => n.remove());

  const scrollerRect = scroller.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const box = document.createElement('div');
  box.className = 'anchor-flash-box';
  box.style.top = `${scroller.scrollTop + (elRect.top - scrollerRect.top) - 4}px`;
  box.style.left = `${scroller.scrollLeft + (elRect.left - scrollerRect.left) - 8}px`;
  box.style.width = `${Math.max(40, elRect.width + 16)}px`;
  box.style.height = `${Math.max(24, elRect.height + 8)}px`;
  scroller.appendChild(box);
  setTimeout(() => box.remove(), 1850);
}

function findTargetHeadingEntry(entries, anchor, allIdx) {
  if (allIdx != null && Number.isFinite(allIdx) && entries[allIdx]) {
    return entries[allIdx];
  }
  if (!anchor) return null;

  const raw = String(anchor).trim();
  const stripped = stripInlineMarkdown(raw);
  const needleSlug = slugifyHeading(stripped);

  return (
    entries.find((e) => e.slug === raw || e.el.id === raw) ||
    entries.find((e) => e.text === raw || (stripped && e.text === stripped)) ||
    entries.find((e) => e.slug === needleSlug) ||
    (stripped
      ? entries.find((e) => e.text && (e.text.includes(stripped) || stripped.includes(e.text)))
      : null) ||
    null
  );
}

export function scrollToAnchor(anchor, allIdx = null, options = {}) {
  const scroller = getActiveScroller();
  if (!scroller) return false;

  const entries = collectHeadingEntries();
  if (!entries.length) return false;

  const target = findTargetHeadingEntry(entries, anchor, allIdx);
  if (!target || !target.el || !target.el.isConnected) return false;

  const scrollerRect = scroller.getBoundingClientRect();
  const elRect = target.el.getBoundingClientRect();
  const rawTop = scroller.scrollTop + (elRect.top - scrollerRect.top) - SCROLL_TOP_OFFSET;
  const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);

  let targetTop;
  if (target.allIdx === 0 && rawTop < 48) {
    targetTop = 0;
  } else {
    targetTop = Math.min(maxScroll, Math.max(0, Math.round(rawTop)));
  }

  // Find nearest outline entry (level <= 4) at or before target
  let outlineAllIdx = target.allIdx;
  for (let i = target.allIdx; i >= 0; i--) {
    if (entries[i].level <= 4) {
      outlineAllIdx = entries[i].allIdx;
      break;
    }
  }

  const instant = !!options.instant;
  spyLock = {
    allIdx: outlineAllIdx,
    targetTop,
    expiresAt: Date.now() + (instant ? 120 : 650),
  };
  setActiveOutlineByAllIdx(outlineAllIdx);

  if (instant) {
    scroller.scrollTop = targetTop;
  } else {
    scroller.scrollTo({ top: targetTop, behavior: 'smooth' });
  }

  if (!options.noFlash) {
    showNonMutatingFlash(scroller, target.el);
  }
  return true;
}
