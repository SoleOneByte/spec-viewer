import { $, $$, toast } from './utils.js';
import { pickImageFile, readClipboard, writeClipboard } from './ipc.js';

function isMacOS() {
  return navigator.platform.toUpperCase().includes('MAC');
}

function buildRelativeImgPath(rootPath, currentRelPath, pickedAbsPath) {
  const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const root = norm(rootPath);
  const picked = norm(pickedAbsPath);
  if (!root || !picked) return null;

  const isWinPath = /^[a-z]:/i.test(root);
  const rootCmp = isWinPath ? root.toLowerCase() : root;
  const pickedCmp = isWinPath ? picked.toLowerCase() : picked;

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
    docParts[common] === imgParts[common]
  ) {
    common++;
  }
  const ups = new Array(docParts.length - common).fill('..');
  const rest = imgParts.slice(common);
  const rel = [...ups, ...rest].join('/');
  return rel.startsWith('.') ? rel : `./${rel}`;
}

function replaceTextareaSelection(ta, nextText, selectMode = 'end') {
  const start = ta.selectionStart ?? 0;
  const end = ta.selectionEnd ?? start;
  ta.focus();
  ta.setRangeText(nextText, start, end, selectMode);
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

function wrapTextareaInline(ta, prefix, suffix, placeholder) {
  const start = ta.selectionStart ?? 0;
  const end = ta.selectionEnd ?? start;
  const selected = ta.value.slice(start, end);
  if (
    selected.startsWith(prefix) &&
    selected.endsWith(suffix) &&
    selected.length >= prefix.length + suffix.length
  ) {
    const inner = selected.slice(prefix.length, selected.length - suffix.length);
    ta.focus();
    ta.setRangeText(inner, start, end, 'select');
  } else if (selected) {
    ta.focus();
    ta.setRangeText(`${prefix}${selected}${suffix}`, start, end, 'select');
  } else {
    const text = `${prefix}${placeholder}${suffix}`;
    ta.focus();
    ta.setRangeText(text, start, end, 'end');
    ta.setSelectionRange(start + prefix.length, start + prefix.length + placeholder.length);
  }
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

function applyTextareaLinePrefix(ta, prefix, stripPattern = null) {
  const val = ta.value;
  const start = ta.selectionStart ?? 0;
  const end = ta.selectionEnd ?? start;
  const lineStart = val.lastIndexOf('\n', Math.max(0, start - 1)) + 1;
  const lineEndIdx = val.indexOf('\n', end);
  const lineEnd = lineEndIdx === -1 ? val.length : lineEndIdx;
  const block = val.slice(lineStart, lineEnd);
  const lines = block.split('\n');

  const nextLines = lines.map((line, idx) => {
    const resolvedPrefix = typeof prefix === 'function' ? prefix(idx) : prefix;
    const cleaned = stripPattern ? line.replace(stripPattern, '') : line;
    if (resolvedPrefix && cleaned === line && line.startsWith(resolvedPrefix)) {
      return line.slice(resolvedPrefix.length);
    }
    return `${resolvedPrefix}${cleaned}`;
  });

  const replacement = nextLines.join('\n');
  ta.focus();
  ta.setRangeText(replacement, lineStart, lineEnd, 'select');
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}

export function initContextMenu({ getState, getRichController }) {
  const menu = $('#ctxMenu');
  const content = $('#content');
  if (!menu || !content) return;

  if (!isMacOS()) {
    const kbdCut = $('[data-ctx-kbd="cut"]', menu);
    const kbdCopy = $('[data-ctx-kbd="copy"]', menu);
    const kbdAll = $('[data-ctx-kbd="selectAll"]', menu);
    if (kbdCut) kbdCut.textContent = 'Ctrl+X';
    if (kbdCopy) kbdCopy.textContent = 'Ctrl+C';
    if (kbdAll) kbdAll.textContent = 'Ctrl+A';
  }

  let activeCtx = null; // { kind: 'rich' | 'textarea' | 'readonly', ta?, selectionText, rootEl? }
  let subCloseTimer = null;

  const closeSubmenus = () => {
    $$('.ctx-has-sub', menu).forEach((wrap) => {
      wrap.classList.remove('open');
      const sub = $('.ctx-sub', wrap);
      if (sub) {
        sub.hidden = true;
        sub.classList.remove('flip-left');
        sub.style.top = '';
      }
    });
  };

  const hideMenu = () => {
    if (menu.hidden) return;
    clearTimeout(subCloseTimer);
    closeSubmenus();
    menu.hidden = true;
    activeCtx = null;
  };

  const positionMenu = (x, y) => {
    menu.style.left = '0px';
    menu.style.top = '0px';
    menu.hidden = false;

    const rect = menu.getBoundingClientRect();
    const pad = 8;
    const left = Math.max(pad, Math.min(x, window.innerWidth - rect.width - pad));
    const top = Math.max(pad, Math.min(y, window.innerHeight - rect.height - pad));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
  };

  const openSubmenu = (wrap) => {
    clearTimeout(subCloseTimer);
    $$('.ctx-has-sub', menu).forEach((other) => {
      if (other !== wrap) {
        other.classList.remove('open');
        const sub = $('.ctx-sub', other);
        if (sub) {
          sub.hidden = true;
          sub.classList.remove('flip-left');
          sub.style.top = '';
        }
      }
    });

    const sub = $('.ctx-sub', wrap);
    if (!sub) return;
    wrap.classList.add('open');
    sub.classList.remove('flip-left');
    sub.style.top = '-5px';
    sub.hidden = false;

    const menuRect = menu.getBoundingClientRect();
    const subRect = sub.getBoundingClientRect();
    const pad = 8;

    if (menuRect.right + subRect.width > window.innerWidth - pad) {
      sub.classList.add('flip-left');
    }

    const updatedRect = sub.getBoundingClientRect();
    if (updatedRect.bottom > window.innerHeight - pad) {
      const shift = updatedRect.bottom - (window.innerHeight - pad);
      sub.style.top = `${-5 - shift}px`;
    }
  };

  const updateMenuState = (ctx) => {
    const richCtrl = getRichController();
    const ed = ctx.kind === 'rich' ? richCtrl?.editor : null;
    const canEdit = ctx.kind === 'rich' || ctx.kind === 'textarea';
    const hasSel = Boolean(ctx.selectionText);

    const linkItem = $('[data-ctx="link"]', menu);
    if (linkItem) {
      const lbl = $('.ctx-label', linkItem);
      if (lbl) {
        lbl.textContent = ed?.isActive('link') ? '编辑链接' : '添加链接';
      }
    }

    $$('.ctx-has-sub', menu).forEach((wrap) => {
      wrap.classList.toggle('disabled', !canEdit);
      const btn = $('[data-ctx-sub]', wrap);
      if (btn) btn.classList.toggle('disabled', !canEdit);
    });

    const activeMap = ed
      ? {
          paragraph: ed.isActive('paragraph') && !ed.isActive('heading'),
          h1: ed.isActive('heading', { level: 1 }),
          h2: ed.isActive('heading', { level: 2 }),
          h3: ed.isActive('heading', { level: 3 }),
          h4: ed.isActive('heading', { level: 4 }),
          h5: ed.isActive('heading', { level: 5 }),
          bold: ed.isActive('bold'),
          italic: ed.isActive('italic'),
          strike: ed.isActive('strike'),
          code: ed.isActive('code'),
          codeBlock: ed.isActive('codeBlock'),
          blockquote: ed.isActive('blockquote'),
          bulletList: ed.isActive('bulletList'),
          orderedList: ed.isActive('orderedList'),
          taskList: ed.isActive('taskList'),
          link: ed.isActive('link'),
        }
      : {};

    $$('[data-ctx]', menu).forEach((btn) => {
      const act = btn.getAttribute('data-ctx');
      btn.classList.toggle('on', Boolean(activeMap[act]));

      let disabled = false;
      if (act === 'copy') {
        disabled = !hasSel;
      } else if (act === 'cut') {
        disabled = !canEdit || !hasSel;
      } else if (act === 'paste' || act === 'pastePlain') {
        disabled = !canEdit;
      } else if (act === 'selectAll') {
        disabled = false;
      } else {
        disabled = !canEdit;
      }
      btn.classList.toggle('disabled', disabled);
    });
  };

  const runTextareaAction = async (ta, action) => {
    const start = ta.selectionStart ?? 0;
    const end = ta.selectionEnd ?? start;
    const selected = ta.value.slice(start, end);

    switch (action) {
      case 'bold':
        wrapTextareaInline(ta, '**', '**', '加粗文本');
        break;
      case 'italic':
        wrapTextareaInline(ta, '*', '*', '斜体文本');
        break;
      case 'strike':
        wrapTextareaInline(ta, '~~', '~~', '删除文本');
        break;
      case 'code':
        wrapTextareaInline(ta, '`', '`', 'code');
        break;
      case 'codeBlock':
        if (selected) {
          replaceTextareaSelection(ta, `\n\`\`\`\n${selected}\n\`\`\`\n`, 'select');
        } else {
          const code = '\n```\n\n```\n';
          replaceTextareaSelection(ta, code, 'end');
          ta.setSelectionRange(start + 5, start + 5);
        }
        break;
      case 'blockquote':
        applyTextareaLinePrefix(ta, '> ');
        break;
      case 'paragraph':
        applyTextareaLinePrefix(ta, '', /^(#{1,6}\s+|>\s+|[-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/);
        break;
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
        applyTextareaLinePrefix(ta, `${'#'.repeat(Number(action[1]))} `, /^#{1,6}\s+/);
        break;
      case 'bulletList':
        applyTextareaLinePrefix(ta, '- ', /^([-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/);
        break;
      case 'orderedList':
        applyTextareaLinePrefix(ta, (i) => `${i + 1}. `, /^([-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/);
        break;
      case 'taskList':
        applyTextareaLinePrefix(ta, '- [ ] ', /^([-*+]\s+\[[ xX]\]\s+|[-*+]\s+|\d+\.\s+)/);
        break;
      case 'link': {
        const label = selected || '链接文本';
        const md = `[${label}](https://)`;
        replaceTextareaSelection(ta, md, 'end');
        const urlStart = start + label.length + 3;
        ta.setSelectionRange(urlStart, urlStart + 'https://'.length);
        break;
      }
      case 'image': {
        const st = getState();
        let picked = null;
        try {
          picked = await pickImageFile(st.rootPath);
        } catch (err) {
          toast('选择图片失败：' + (err?.message || err));
          return;
        }
        if (!picked) return;
        const rel = buildRelativeImgPath(st.rootPath, st.currentPath, picked);
        if (!rel) {
          toast('请选择当前工作区文件夹内的图片，以保持相对路径引用');
          return;
        }
        const name = rel.split('/').pop() || 'image';
        replaceTextareaSelection(ta, `![${name}](${rel})`, 'end');
        break;
      }
      case 'hr':
        replaceTextareaSelection(ta, '\n---\n', 'end');
        break;
      case 'copy':
        if (selected) {
          await writeClipboard(selected);
        }
        break;
      case 'cut':
        if (selected) {
          await writeClipboard(selected);
          replaceTextareaSelection(ta, '', 'end');
        }
        break;
      case 'paste':
      case 'pastePlain': {
        const text = await readClipboard();
        if (text) replaceTextareaSelection(ta, text, 'end');
        break;
      }
      case 'selectAll':
        ta.focus();
        ta.select();
        break;
      default:
        break;
    }
  };

  const runContextAction = async (action) => {
    const ctx = activeCtx;
    hideMenu();
    if (!ctx) return;

    if (ctx.kind === 'textarea' && ctx.ta) {
      await runTextareaAction(ctx.ta, action);
      return;
    }

    if (ctx.kind === 'readonly') {
      if (action === 'copy' && ctx.selectionText) {
        await writeClipboard(ctx.selectionText);
      } else if (action === 'selectAll' && ctx.rootEl) {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(ctx.rootEl);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      }
      return;
    }

    const richCtrl = getRichController();
    const ed = richCtrl?.editor;
    if (!richCtrl || !ed) return;

    if (
      ctx.savedSelection &&
      ctx.savedSelection.from !== ctx.savedSelection.to &&
      ed.state.selection.from === ed.state.selection.to
    ) {
      try {
        ed.commands.setTextSelection(ctx.savedSelection);
      } catch {}
    }

    switch (action) {
      case 'copy': {
        const { from, to } = ed.state.selection;
        if (from === to) return;
        let ok = false;
        try {
          ed.commands.focus();
          ok = document.execCommand('copy');
        } catch {}
        if (!ok) {
          const text = ed.state.doc.textBetween(from, to, '\n');
          if (text) await writeClipboard(text);
        }
        break;
      }
      case 'cut': {
        const { from, to } = ed.state.selection;
        if (from === to) return;
        const text = ed.state.doc.textBetween(from, to, '\n');
        let ok = false;
        try {
          ed.commands.focus();
          ok = document.execCommand('copy');
        } catch {}
        if (!ok && text) {
          await writeClipboard(text);
        }
        ed.chain().focus().deleteSelection().run();
        break;
      }
      case 'paste': {
        try {
          const text = await readClipboard();
          if (text) {
            richCtrl.pasteText(text);
          }
        } catch (err) {
          toast('读取剪贴板失败：' + (err?.message || err));
        }
        break;
      }
      case 'pastePlain': {
        try {
          const text = await readClipboard();
          if (text) {
            richCtrl.pastePlainText(text);
          }
        } catch (err) {
          toast('读取剪贴板失败：' + (err?.message || err));
        }
        break;
      }
      case 'selectAll':
        ed.chain().focus().selectAll().run();
        break;
      default:
        await richCtrl.runCommand(action);
        break;
    }
  };

  menu.addEventListener('mousedown', (e) => {
    // Keep editor selection intact until action executes
    e.preventDefault();
  });

  menu.addEventListener('mouseover', (e) => {
    const wrap = e.target.closest('.ctx-has-sub');
    if (wrap && !wrap.classList.contains('disabled')) {
      openSubmenu(wrap);
      return;
    }
    if (e.target.closest('.ctx-menu > .ctx-item')) {
      clearTimeout(subCloseTimer);
      subCloseTimer = setTimeout(closeSubmenus, 90);
    }
  });

  menu.addEventListener('click', (e) => {
    const subTrigger = e.target.closest('[data-ctx-sub]');
    if (subTrigger) {
      e.stopPropagation();
      const wrap = subTrigger.closest('.ctx-has-sub');
      if (wrap && !wrap.classList.contains('disabled')) {
        openSubmenu(wrap);
      }
      return;
    }
    const btn = e.target.closest('[data-ctx]');
    if (!btn || btn.classList.contains('disabled')) return;
    e.stopPropagation();
    runContextAction(btn.getAttribute('data-ctx'));
  });

  let preRightClickSel = null;
  content.addEventListener(
    'mousedown',
    (e) => {
      if (e.button === 2 || (isMacOS() && e.button === 0 && e.ctrlKey)) {
        const richCtrl = getRichController();
        const ed = richCtrl?.editor;
        if (ed) {
          const { from, to } = ed.state.selection;
          const coords = ed.view?.posAtCoords?.({ left: e.clientX, top: e.clientY });
          const hitPos = coords?.pos;
          const inRange = hitPos == null || (hitPos >= from - 1 && hitPos <= to + 1);
          preRightClickSel = from !== to && inRange ? { from, to } : null;
        } else {
          preRightClickSel = null;
        }
      }
    },
    true
  );

  content.addEventListener('contextmenu', (e) => {
    if (e.target.closest('.welcome')) return;

    const st = getState();
    const ta =
      e.target.closest('textarea.md-editor') ||
      (e.target.closest('.edit-wrap, .split-left') && $('textarea.md-editor', content));
    if (ta) {
      e.preventDefault();
      const start = ta.selectionStart ?? 0;
      const end = ta.selectionEnd ?? start;
      activeCtx = {
        kind: 'textarea',
        ta,
        selectionText: ta.value.slice(start, end),
      };
      updateMenuState(activeCtx);
      positionMenu(e.clientX, e.clientY);
      return;
    }

    const richCtrl = getRichController();
    const richArt = $('#richArticle', content);
    if (st.view === 'render' && richArt && richCtrl?.editor) {
      e.preventDefault();
      const ed = richCtrl.editor;
      let { from, to } = ed.state.selection;
      if (from === to && preRightClickSel) {
        try {
          ed.commands.setTextSelection(preRightClickSel);
          from = preRightClickSel.from;
          to = preRightClickSel.to;
        } catch {}
      }
      preRightClickSel = null;
      const selText =
        from !== to
          ? ed.state.doc.textBetween(from, to, '\n')
          : (window.getSelection()?.toString() || '');
      activeCtx = {
        kind: 'rich',
        selectionText: selText,
        savedSelection: { from, to },
        rootEl: richArt,
      };
      updateMenuState(activeCtx);
      positionMenu(e.clientX, e.clientY);
      return;
    }

    const roArt = e.target.closest('article.md') || $('.split-right article.md', content);
    if (roArt) {
      e.preventDefault();
      activeCtx = {
        kind: 'readonly',
        selectionText: window.getSelection()?.toString() || '',
        rootEl: roArt,
      };
      updateMenuState(activeCtx);
      positionMenu(e.clientX, e.clientY);
    }
  });

  document.addEventListener('mousedown', (e) => {
    if (!menu.hidden && !e.target.closest('#ctxMenu')) {
      hideMenu();
    }
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      e.preventDefault();
      e.stopPropagation();
      hideMenu();
    }
  });
  content.addEventListener('scroll', hideMenu, { passive: true });
  window.addEventListener('blur', hideMenu);
  window.addEventListener('resize', hideMenu);
}
