import { writeClipboard } from './ipc.js';

export const $ = (s, r) => (r || document).querySelector(s);
export const $$ = (s, r) => Array.prototype.slice.call((r || document).querySelectorAll(s));

export function esc(s) {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtSize(n) {
  if (n == null) return '';
  if (n < 1024) return n + ' B';
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
  return (n / 1024 / 1024).toFixed(1) + ' MB';
}

export function fmtTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return d.toLocaleDateString('zh-CN') + ' ' + d.toTimeString().slice(0, 5);
  } catch {
    return '';
  }
}

let toastTimer = null;
export function toast(msg) {
  const t = $('#toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    t.classList.remove('show');
  }, 2200);
}

export function flash(el) {
  if (!el) return;
  el.classList.remove('flash');
  void el.offsetWidth;
  el.classList.add('flash');
  setTimeout(() => {
    el.classList.remove('flash');
  }, 1800);
}

export function copyText(text, okMsg, btn) {
  function done() {
    if (btn) {
      if (btn.dataset.origLabel === undefined) {
        btn.dataset.origLabel = btn.textContent;
      }
      if (btn._copyTimer) {
        clearTimeout(btn._copyTimer);
      }
      btn.textContent = '✓ 已复制';
      btn._copyTimer = setTimeout(() => {
        btn.textContent = btn.dataset.origLabel;
        btn._copyTimer = null;
      }, 1400);
    }
    toast(okMsg);
  }

  function fallback() {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-999px;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      done();
    } catch {
      toast('复制失败，请手动选择复制');
    }
    ta.remove();
  }

  writeClipboard(text)
    .then((handled) => {
      if (handled) {
        done();
        return;
      }
      if (navigator.clipboard && navigator.clipboard.writeText) {
        return navigator.clipboard.writeText(text).then(done, fallback);
      }
      fallback();
    })
    .catch(() => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }
    });
}

/**
 * Resolve a relative POSIX link target from a workspace-relative document path.
 * Returns normalized POSIX path or null if it escapes above root.
 */
export function resolveRelPath(currentRelPath, hrefPath) {
  const cleanHref = hrefPath.replace(/\\/g, '/').trim();
  if (!cleanHref) return null;

  const baseParts = cleanHref.startsWith('/')
    ? []
    : (currentRelPath || '').split('/').slice(0, -1);

  for (const seg of cleanHref.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (baseParts.length === 0) return null;
      baseParts.pop();
    } else {
      baseParts.push(seg);
    }
  }
  return baseParts.join('/');
}

export function isWindowsOS() {
  return (
    navigator.platform.toUpperCase().includes('WIN') ||
    /windows/i.test(navigator.userAgent || '')
  );
}

/**
 * Compute a workspace-relative POSIX path from `currentRelPath` to `pickedAbsPath`.
 * Returns null if `pickedAbsPath` is outside `rootPath`.
 */
export function buildRelativeImgPath(rootPath, currentRelPath, pickedAbsPath) {
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const root = norm(rootPath);
  const picked = norm(pickedAbsPath);
  if (!root || !picked) return null;

  const isWin = isWindowsOS() || /^[a-z]:/i.test(root) || root.startsWith('//');
  const rootCmp = isWin ? root.toLowerCase() : root;
  const pickedCmp = isWin ? picked.toLowerCase() : picked;

  if (!pickedCmp.startsWith(rootCmp + '/')) {
    return null;
  }

  const pickedRel = picked.slice(root.length + 1);
  const docParts = (currentRelPath || '').split('/').filter(Boolean);
  docParts.pop();
  const imgParts = pickedRel.split('/').filter(Boolean);

  let common = 0;
  while (
    common < docParts.length &&
    common < imgParts.length &&
    (isWin
      ? docParts[common].toLowerCase() === imgParts[common].toLowerCase()
      : docParts[common] === imgParts[common])
  ) {
    common++;
  }
  const ups = new Array(docParts.length - common).fill('..');
  const rest = imgParts.slice(common);
  const rel = [...ups, ...rest].join('/');
  return rel.startsWith('../') ? rel : `./${rel}`;
}

/**
 * Encode path segments for Markdown `![](...)` syntax so spaces and parentheses don't break parsing.
 */
export function encodeMarkdownImagePath(relPath) {
  return String(relPath || '')
    .split('/')
    .map((seg) => {
      if (seg === '.' || seg === '..' || !seg) return seg;
      return seg.replace(/[ ()[\]<>#%?]/g, (ch) => encodeURIComponent(ch));
    })
    .join('/');
}
