import { $$ } from './utils.js';

let mmdSeq = 0;
let renderQueue = Promise.resolve();
let lastInitTheme = null;

export function hasMermaid() {
  return typeof window.mermaid !== 'undefined';
}

export function isMermaidPre(pre) {
  const code = pre.querySelector('code');
  return !!code && /(?:^|\s)language-mermaid(?:\s|$)/.test(code.className || '');
}

function resolveMermaidTheme(themeOverride = null) {
  if (themeOverride === 'dark') return 'dark';
  if (themeOverride === 'light' || themeOverride === 'default') return 'default';
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  return dark ? 'dark' : 'default';
}

function ensureMermaidInit(theme) {
  if (!hasMermaid()) return;
  if (lastInitTheme === theme) return;
  lastInitTheme = theme;
  window.mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme,
    fontFamily:
      '-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif',
    flowchart: { useMaxWidth: true, htmlLabels: true, curve: 'basis' },
  });
}

function cleanupMermaidTemp(id) {
  const orphan = document.getElementById(`d${id}`);
  if (orphan && orphan.parentElement === document.body) {
    orphan.remove();
  }
}

/**
 * Serialize all mermaid.initialize() + mermaid.render() calls so concurrent
 * blocks never race on Mermaid's shared global state or leave orphan error SVGs.
 */
export function renderMermaidSvgSafe(src, themeOverride = null) {
  if (!hasMermaid()) {
    return Promise.reject(new Error('Mermaid 未加载'));
  }
  const task = renderQueue.then(async () => {
    const theme = resolveMermaidTheme(themeOverride);
    ensureMermaidInit(theme);
    mmdSeq++;
    const id = `specview-mmd-${mmdSeq}`;
    try {
      return await window.mermaid.render(id, src);
    } finally {
      cleanupMermaidTemp(id);
    }
  });
  renderQueue = task.then(
    () => undefined,
    () => undefined
  );
  return task;
}

export async function renderMermaidBlocks(root, themeOverride = null) {
  if (!hasMermaid() || !root) return;
  const blocks = $$('pre', root).filter(isMermaidPre);
  if (!blocks.length) return;

  for (let i = 0; i < blocks.length; i++) {
    const pre = blocks[i];
    if (!pre.isConnected) return;
    const src = pre.querySelector('code')?.textContent || '';

    try {
      const res = await renderMermaidSvgSafe(src, themeOverride);
      if (!pre.isConnected) return;
      const wrap = document.createElement('div');
      wrap.className = 'mermaid-box';
      wrap.setAttribute('data-src', src);
      wrap.setAttribute('data-idx', String(i + 1));
      wrap.setAttribute('data-total', String(blocks.length));
      wrap.innerHTML = res.svg;

      const cap = document.createElement('div');
      cap.className = 'mermaid-cap';
      cap.textContent = `流程图 ${i + 1}/${blocks.length}`;
      wrap.appendChild(cap);

      pre.replaceWith(wrap);
    } catch (err) {
      if (!pre.isConnected) return;
      console.warn('mermaid render failed', err);
      const div = document.createElement('div');
      div.className = 'mermaid-err';
      div.textContent = '⚠ 流程图渲染失败，已按源码显示：' + ((err && err.message) || err);
      pre.classList.add('mermaid-fallback');
      pre.after(div);
    }
  }
}

export async function rerenderMermaidTheme(root, themeOverride = null) {
  if (!hasMermaid() || !root) return;
  const boxes = $$('.mermaid-box[data-src]', root);
  if (!boxes.length) return;

  for (const box of boxes) {
    if (!box.isConnected) return;
    const src = box.getAttribute('data-src');
    if (!src) continue;
    try {
      const res = await renderMermaidSvgSafe(src, themeOverride);
      if (!box.isConnected) return;
      const idx = box.getAttribute('data-idx') || '1';
      const total = box.getAttribute('data-total') || '1';
      box.innerHTML = res.svg;
      const cap = document.createElement('div');
      cap.className = 'mermaid-cap';
      cap.textContent = `流程图 ${idx}/${total}`;
      box.appendChild(cap);
    } catch (err) {
      console.warn('mermaid theme re-render failed', err);
    }
  }
}
