import { $$ } from './utils.js';

let mmdSeq = 0;

export function hasMermaid() {
  return typeof window.mermaid !== 'undefined';
}

export function isMermaidPre(pre) {
  const code = pre.querySelector('code');
  return !!code && /(?:^|\s)language-mermaid(?:\s|$)/.test(code.className || '');
}

function initMermaid() {
  if (!hasMermaid()) return;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  window.mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: dark ? 'dark' : 'default',
    fontFamily: '-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Noto Sans CJK SC",sans-serif',
    flowchart: { useMaxWidth: true, htmlLabels: true, curve: 'basis' },
  });
}

export async function renderMermaidBlocks(root) {
  if (!hasMermaid()) return;
  const blocks = $$('pre', root).filter(isMermaidPre);
  if (!blocks.length) return;

  initMermaid();

  for (let i = 0; i < blocks.length; i++) {
    const pre = blocks[i];
    const src = pre.querySelector('code')?.textContent || '';
    mmdSeq++;
    const id = 'specview-mmd-' + mmdSeq;

    try {
      const res = await window.mermaid.render(id, src);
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
      console.warn('mermaid render failed', err);
      const div = document.createElement('div');
      div.className = 'mermaid-err';
      div.textContent = '⚠ 流程图渲染失败，已按源码显示：' + ((err && err.message) || err);
      pre.classList.add('mermaid-fallback');
      pre.after(div);
    }
  }
}

export async function rerenderMermaidTheme(root) {
  if (!hasMermaid() || !root) return;
  const boxes = $$('.mermaid-box[data-src]', root);
  if (!boxes.length) return;

  initMermaid();

  for (const box of boxes) {
    const src = box.getAttribute('data-src');
    if (!src) continue;
    mmdSeq++;
    const id = 'specview-mmd-' + mmdSeq;
    try {
      const res = await window.mermaid.render(id, src);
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
