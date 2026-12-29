import { $, $$, esc, flash } from './utils.js';

export function buildOutline(headings) {
  const items = headings.filter((h) => +h.tagName[1] <= 4);
  if (!items.length) {
    $('#outlineNav').innerHTML = '<div class="empty" style="padding:6px 8px">无标题</div>';
    return;
  }
  $('#outlineNav').innerHTML = items
    .map((h) => {
      const lv = +h.tagName[1];
      const text = (h.getAttribute('data-otext') || h.textContent || '').trim();
      return `<div class="oc lv${lv}" data-id="${esc(h.id)}" title="${esc(text)}">${esc(text)}</div>`;
    })
    .join('');
}

export function updateSpy(headings) {
  if (!headings.length) return;
  const content = $('#content');
  if (!content) return;
  const top = content.getBoundingClientRect().top;
  let cur = null;
  for (let i = 0; i < headings.length; i++) {
    const r = headings[i].getBoundingClientRect();
    if (r.top - top <= 110) cur = headings[i];
    else break;
  }
  $$('#outlineNav .oc').forEach((el) => {
    el.classList.toggle('active', !!cur && el.getAttribute('data-id') === cur.id);
  });
  const act = $('#outlineNav .oc.active');
  if (act) act.scrollIntoView({ block: 'nearest' });
}

export function scrollToAnchor(headings, anchor) {
  if (!anchor) return;
  let el = document.getElementById(anchor);
  if (!el) {
    const needle = String(anchor).trim();
    el = headings.find((h) => (h.getAttribute('data-otext') || '').trim() === needle) || null;
  }
  if (el) {
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    flash(el);
  }
}
