import {
  $,
  $$,
  buildRelativeImgPath,
  copyText,
  encodeMarkdownImagePath,
  resolveRelPath,
  toast,
} from './utils.js';
import { pickImageFile, toSpecAssetUrl } from './ipc.js';
import { hasMermaid, renderMermaidSvgSafe } from './mermaid-runner.js';

function getRichLib() {
  return window.SpecRichEditor || null;
}

function resolveDisplayImageSrc(rawSrc, currentRelPath) {
  const s = (rawSrc || '').trim();
  if (!s) return '';
  if (/^(https?:|data:|spec-asset:|\/\/)/i.test(s)) return s;
  let decoded = s.split('#')[0].split('?')[0];
  try {
    decoded = decodeURIComponent(decoded);
  } catch {}
  const resolved = resolveRelPath(currentRelPath, decoded);
  return resolved ? toSpecAssetUrl(resolved) : s;
}

function createSpecCodeBlock(CodeBlock, { trackMermaidPromise, mermaidViews, onMermaidRendered }) {
  return CodeBlock.extend({
    addNodeView() {
      return ({ node, editor, getPos }) => {
        let curNode = node;
        let editingMermaid = false;

        const dom = document.createElement('div');
        let contentDOM = null;
        let svgWrap = null;
        let textarea = null;
        let toggleBtn = null;
        let mermaidHandle = null;

        const renderNormalCode = () => {
          dom.className = 'code-node-wrap';
          dom.innerHTML = '';

          const bar = document.createElement('div');
          bar.className = 'code-node-bar';
          const lang = curNode.attrs.language || '';
          if (lang) {
            const badge = document.createElement('span');
            badge.className = 'code-lang-badge';
            badge.textContent = lang;
            bar.appendChild(badge);
          }
          const copyBtn = document.createElement('button');
          copyBtn.className = 'node-action-btn';
          copyBtn.type = 'button';
          copyBtn.textContent = '复制';
          copyBtn.contentEditable = 'false';
          copyBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            copyText(curNode.textContent || '', '已复制代码', copyBtn);
          });
          bar.appendChild(copyBtn);

          const pre = document.createElement('pre');
          const code = document.createElement('code');
          if (lang) code.className = `language-${lang}`;
          pre.appendChild(code);

          dom.appendChild(bar);
          dom.appendChild(pre);
          contentDOM = code;
        };

        const renderMermaidSvg = (themeOverride = null) => {
          const targetWrap = svgWrap;
          const job = (async () => {
            if (!targetWrap) return;
            const src = curNode.textContent || '';
            if (!hasMermaid()) {
              targetWrap.textContent = '';
              const pre = document.createElement('pre');
              const code = document.createElement('code');
              code.textContent = src;
              pre.appendChild(code);
              targetWrap.appendChild(pre);
              return;
            }
            try {
              const res = await renderMermaidSvgSafe(src, themeOverride);
              if (targetWrap !== svgWrap || !dom.isConnected) return;
              targetWrap.innerHTML = res.svg;
              const cap = document.createElement('div');
              cap.className = 'mermaid-cap';
              cap.textContent = 'Mermaid 流程图';
              targetWrap.appendChild(cap);
              onMermaidRendered?.();
            } catch (err) {
              if (targetWrap !== svgWrap || !dom.isConnected) return;
              targetWrap.textContent = '';
              const errEl = document.createElement('div');
              errEl.className = 'mermaid-err';
              errEl.textContent = '⚠ Mermaid 渲染失败：' + ((err && err.message) || err);
              targetWrap.appendChild(errEl);
              onMermaidRendered?.();
            }
          })();
          trackMermaidPromise?.(job);
          return job;
        };

        const renderMermaidView = (themeOverride = null) => {
          contentDOM = null;
          dom.className = 'mermaid-node mermaid-box';
          dom.contentEditable = 'false';
          dom.innerHTML = '';

          const bar = document.createElement('div');
          bar.className = 'code-node-bar';
          toggleBtn = document.createElement('button');
          toggleBtn.className = 'node-action-btn';
          toggleBtn.type = 'button';
          toggleBtn.textContent = editingMermaid ? '预览图' : '编辑图表代码';
          toggleBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            editingMermaid = !editingMermaid;
            renderMermaidView();
          });
          bar.appendChild(toggleBtn);
          dom.appendChild(bar);

          if (editingMermaid) {
            svgWrap = null;
            textarea = document.createElement('textarea');
            textarea.className = 'mermaid-src-editor';
            textarea.value = curNode.textContent || '';
            textarea.addEventListener('input', () => {
              const pos = typeof getPos === 'function' ? getPos() : null;
              if (pos == null) return;
              const val = textarea.value;
              const { tr, schema } = editor.state;
              const nextNode = schema.nodes.codeBlock.create(
                { language: 'mermaid' },
                val ? schema.text(val) : undefined
              );
              editor.view.dispatch(tr.replaceWith(pos, pos + curNode.nodeSize, nextNode));
            });
            dom.appendChild(textarea);
          } else {
            textarea = null;
            svgWrap = document.createElement('div');
            dom.appendChild(svgWrap);
            return renderMermaidSvg(themeOverride);
          }
          return Promise.resolve();
        };

        if ((curNode.attrs.language || '').toLowerCase() === 'mermaid') {
          renderMermaidView();
          mermaidHandle = {
            rerender: (themeOverride = null) => {
              if (!editingMermaid) return renderMermaidSvg(themeOverride);
              return Promise.resolve();
            },
            exitEditing: (themeOverride = null) => {
              if (editingMermaid) {
                editingMermaid = false;
                return renderMermaidView(themeOverride);
              }
              return Promise.resolve();
            },
          };
          mermaidViews?.add(mermaidHandle);
        } else {
          renderNormalCode();
        }

        return {
          dom,
          contentDOM,
          update(updatedNode) {
            if (updatedNode.type !== curNode.type) return false;
            const prevLang = (curNode.attrs.language || '').toLowerCase();
            const nextLang = (updatedNode.attrs.language || '').toLowerCase();
            if (prevLang !== nextLang) {
              return false;
            }
            const textChanged = curNode.textContent !== updatedNode.textContent;
            curNode = updatedNode;
            if (nextLang === 'mermaid' && textChanged) {
              if (editingMermaid && textarea && textarea.value !== updatedNode.textContent) {
                textarea.value = updatedNode.textContent || '';
              } else if (!editingMermaid) {
                renderMermaidSvg();
              }
            }
            return true;
          },
          destroy() {
            if (mermaidHandle) {
              mermaidViews?.delete(mermaidHandle);
              mermaidHandle = null;
            }
          },
          stopEvent(event) {
            if ((curNode.attrs.language || '').toLowerCase() === 'mermaid') {
              return true;
            }
            if (event.target && event.target.closest?.('.code-node-bar')) {
              return true;
            }
            return false;
          },
          ignoreMutation(mutation) {
            if ((curNode.attrs.language || '').toLowerCase() === 'mermaid') {
              return true;
            }
            return !contentDOM || !contentDOM.contains(mutation.target);
          },
        };
      };
    },
  });
}

function createSpecImage(Image, getCurrentRelPath) {
  return Image.extend({
    addAttributes() {
      return {
        ...this.parent?.(),
        relSrc: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-rel-src') || el.getAttribute('src'),
          renderHTML: (attrs) => (attrs.relSrc ? { 'data-rel-src': attrs.relSrc } : {}),
        },
      };
    },
    renderHTML({ HTMLAttributes }) {
      const orig = HTMLAttributes['data-rel-src'] || HTMLAttributes.src || '';
      const displaySrc = resolveDisplayImageSrc(orig, getCurrentRelPath());
      const out = { ...HTMLAttributes, src: displaySrc };
      if (orig) out['data-rel-src'] = orig;
      return ['img', out];
    },
    addStorage() {
      return {
        markdown: {
          serialize(state, node) {
            const raw = node.attrs.relSrc || node.attrs.src || '';
            const alt = state.esc(node.attrs.alt || '');
            const title = node.attrs.title
              ? ` "${node.attrs.title.replace(/"/g, '\\"')}"`
              : '';
            state.write(`![${alt}](${raw}${title})`);
          },
          parse: {},
        },
      };
    },
  });
}

function createDetailsExtensions(Node, mergeAttributes) {
  const SpecDetails = Node.create({
    name: 'specDetails',
    group: 'block',
    content: 'specSummary specDetailsBody',
    defining: true,
    parseHTML() {
      return [{ tag: 'details' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['details', mergeAttributes(HTMLAttributes, { class: 'md-details', open: 'open' }), 0];
    },
    addStorage() {
      return {
        markdown: {
          serialize(state, node) {
            state.write('<details>\n');
            node.forEach((child) => state.render(child, node));
            state.write('</details>\n\n');
          },
          parse: {},
        },
      };
    },
  });

  const SpecSummary = Node.create({
    name: 'specSummary',
    content: 'inline*',
    defining: true,
    parseHTML() {
      return [{ tag: 'summary' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['summary', mergeAttributes(HTMLAttributes, { class: 'md-details-summary' }), 0];
    },
    addStorage() {
      return {
        markdown: {
          serialize(state, node) {
            state.write('<summary>');
            state.renderInline(node);
            state.write('</summary>\n\n');
          },
          parse: {},
        },
      };
    },
  });

  const SpecDetailsBody = Node.create({
    name: 'specDetailsBody',
    content: 'block+',
    defining: true,
    parseHTML() {
      return [{ tag: 'div.md-details-body' }];
    },
    renderHTML({ HTMLAttributes }) {
      return ['div', mergeAttributes(HTMLAttributes, { class: 'md-details-body' }), 0];
    },
    addStorage() {
      return {
        markdown: {
          serialize(state, node) {
            state.renderContent(node);
          },
          parse: {},
        },
      };
    },
  });

  return [SpecDetails, SpecSummary, SpecDetailsBody];
}

export class RichMarkdownController {
  constructor({ onDirtyChange, onHeadingsChange, onNavigateLink, getWorkspaceContext }) {
    this.editor = null;
    this.onDirtyChange = onDirtyChange;
    this.onHeadingsChange = onHeadingsChange;
    this.onNavigateLink = onNavigateLink;
    this.getWorkspaceContext = getWorkspaceContext;
    this.baselineMd = null;
    this.currentRelPath = '';
    this.suppressUpdate = false;
    this.wiredToolbar = false;
    this.mermaidPromises = [];
    this.mermaidViews = new Set();
    this.toolbarRaf = 0;
    this.syncTimer = null;
    this.pendingSync = false;
    this.lastTableActive = null;
    this.lastBtnStates = new Map();
  }

  mount(container, relPath, markdownText, isAlreadyDirty = false) {
    this.destroy();
    this.currentRelPath = relPath;
    this.mermaidPromises = [];
    this.mermaidViews.clear();
    this.lastTableActive = null;
    this.lastBtnStates.clear();

    const lib = getRichLib();
    if (!lib) {
      throw new Error('富文本编辑器组件未加载');
    }

    const {
      Editor,
      Node,
      mergeAttributes,
      StarterKit,
      CodeBlock,
      Link,
      Image,
      TaskList,
      TaskItem,
      Table,
      TableRow,
      TableCell,
      TableHeader,
      Placeholder,
      Markdown,
    } = lib;

    container.innerHTML = '<article class="md" id="richArticle"></article>';
    const mountEl = $('#richArticle', container);

    const SpecCodeBlock = createSpecCodeBlock(CodeBlock, {
      trackMermaidPromise: (p) => {
        this.mermaidPromises.push(p);
      },
      mermaidViews: this.mermaidViews,
      onMermaidRendered: () => {
        if (this.editor && !this.suppressUpdate) {
          this.syncHeadings();
        }
      },
    });
    const SpecImage = createSpecImage(Image, () => this.currentRelPath);
    const detailsExts = createDetailsExtensions(Node, mergeAttributes);

    this.suppressUpdate = true;
    this.editor = new Editor({
      element: mountEl,
      extensions: [
        StarterKit.configure({
          codeBlock: false,
          heading: { levels: [1, 2, 3, 4, 5, 6] },
        }),
        SpecCodeBlock,
        Link.configure({
          openOnClick: false,
          autolink: true,
          linkOnPaste: true,
        }),
        SpecImage.configure({ inline: false, allowBase64: true }),
        TaskList,
        TaskItem.configure({ nested: true }),
        Table.configure({ resizable: false }),
        TableRow,
        TableHeader,
        TableCell,
        Placeholder.configure({
          placeholder: '在此直接编辑 Markdown 内容（支持 # 标题、- 列表、``` 代码块等快捷语法）…',
        }),
        ...detailsExts,
        Markdown.configure({
          html: true,
          tightLists: true,
          bulletListMarker: '-',
          transformPastedText: true,
          transformCopiedText: true,
        }),
      ],
      content: markdownText,
      onSelectionUpdate: () => {
        this.scheduleToolbarSync();
      },
      onUpdate: ({ transaction }) => {
        this.scheduleToolbarSync();
        if (this.suppressUpdate || !transaction.docChanged) return;
        this.pendingSync = true;
        clearTimeout(this.syncTimer);
        this.syncTimer = setTimeout(() => {
          this.flushPendingSync();
        }, 220);
      },
    });

    this.baselineMd = isAlreadyDirty ? null : this.getMarkdown();
    this.suppressUpdate = false;

    this.wireClickHandling(mountEl);
    this.wireToolbarOnce();
    this.setToolbarVisible(true);
    this.syncToolbarState();
    this.syncHeadings(isAlreadyDirty ? undefined : markdownText);
  }

  discardPendingSync() {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.pendingSync = false;
  }

  flushPendingSync() {
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    if (!this.pendingSync || !this.editor) return;
    this.pendingSync = false;
    const nextMd = this.getMarkdown();
    const changed = this.baselineMd === null || nextMd !== this.baselineMd;
    this.onDirtyChange?.(nextMd, changed, this.currentRelPath);
    this.syncHeadings(nextMd);
  }

  getMarkdown() {
    if (!this.editor) return '';
    return this.editor.storage.markdown.getMarkdown();
  }

  getRootElement() {
    return this.editor ? $('#richArticle') : null;
  }

  markSaved(savedMd = null) {
    if (!this.editor) return;
    this.pendingSync = false;
    if (this.syncTimer) {
      clearTimeout(this.syncTimer);
      this.syncTimer = null;
    }
    this.baselineMd = savedMd !== null ? savedMd : this.getMarkdown();
  }

  async rerenderMermaid(themeOverride = null) {
    if (!this.editor || !this.mermaidViews.size) return;
    const jobs = [];
    for (const view of Array.from(this.mermaidViews)) {
      jobs.push(view.rerender(themeOverride));
    }
    await Promise.allSettled(jobs);
  }

  async exitMermaidEditing(themeOverride = null) {
    if (!this.editor || !this.mermaidViews.size) return;
    const jobs = [];
    for (const view of Array.from(this.mermaidViews)) {
      jobs.push(view.exitEditing(themeOverride));
    }
    await Promise.allSettled(jobs);
  }

  setToolbarVisible(visible) {
    const bar = $('#richToolbar');
    if (bar) bar.hidden = !visible;
    if (!visible) {
      this.closePopovers();
    }
  }

  closePopovers() {
    const menu = $('#rtMoreMenu');
    const moreBtn = $('#rtMoreBtn');
    const linkPop = $('#rtLinkPop');
    if (menu) menu.hidden = true;
    if (moreBtn) moreBtn.classList.remove('open');
    if (linkPop) linkPop.hidden = true;
  }

  async whenMermaidSettled() {
    if (!this.mermaidPromises.length) return;
    const pending = this.mermaidPromises.slice();
    await Promise.allSettled(pending);
  }

  syncHeadings(markdownText) {
    const art = this.getRootElement();
    if (!art) return;
    // Never mutate attributes on ProseMirror's <h1..h6> DOM nodes directly,
    // otherwise ProseMirror's DOMObserver marks Damage.Structure and replaces the nodes!
    const md = markdownText !== undefined ? markdownText : this.getMarkdown();
    this.onHeadingsChange?.(art, md, this.currentRelPath);
  }

  wireClickHandling(mountEl) {
    mountEl.addEventListener('click', (e) => {
      const a = e.target.closest('a');
      if (!a) return;
      const href = a.getAttribute('href') || '';
      if (e.metaKey || e.ctrlKey) {
        e.preventDefault();
        this.onNavigateLink?.(href);
        return;
      }
      e.preventDefault();
      this.openLinkPopover(href);
    });
  }

  openLinkPopover(existingHref = '') {
    const pop = $('#rtLinkPop');
    const input = $('#rtLinkInput');
    const openBtn = $('#rtLinkOpen');
    const rmBtn = $('#rtLinkRemove');
    if (!pop || !input || !this.editor) return;

    const currentHref = existingHref || this.editor.getAttributes('link').href || '';
    input.value = currentHref;
    openBtn.hidden = !currentHref;
    rmBtn.hidden = !currentHref;
    pop.hidden = false;
    input.focus();
    input.select();
  }

  scheduleToolbarSync() {
    if (this.toolbarRaf) return;
    this.toolbarRaf = requestAnimationFrame(() => {
      this.toolbarRaf = 0;
      this.syncToolbarState();
    });
  }

  syncToolbarState() {
    const bar = $('#richToolbar');
    if (!bar || bar.hidden || !this.editor) return;
    const ed = this.editor;

    const map = {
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
      bulletList: ed.isActive('bulletList'),
      orderedList: ed.isActive('orderedList'),
      taskList: ed.isActive('taskList'),
      blockquote: ed.isActive('blockquote'),
      link: ed.isActive('link'),
      codeBlock: ed.isActive('codeBlock'),
      details: ed.isActive('specDetails'),
    };

    const buttons = bar.querySelectorAll('[data-rt]');
    for (const btn of buttons) {
      const key = btn.getAttribute('data-rt');
      const active = !!map[key];
      if (this.lastBtnStates.get(btn) !== active) {
        this.lastBtnStates.set(btn, active);
        btn.classList.toggle('on', active);
      }
    }

    const tableSec = $('#rtTableActions');
    if (tableSec) {
      const tableActive = ed.isActive('table');
      if (this.lastTableActive !== tableActive) {
        this.lastTableActive = tableActive;
        tableSec.hidden = !tableActive;
      }
    }
  }

  pasteText(text) {
    const ed = this.editor;
    if (!ed || !text) return;
    ed.commands.focus();
    if (typeof ed.view?.pasteText === 'function') {
      ed.view.pasteText(text);
    } else {
      this.pastePlainText(text);
    }
  }

  pastePlainText(text) {
    const ed = this.editor;
    if (!ed || !text) return;
    ed.commands.focus();
    if (ed.isActive('codeBlock') || !text.includes('\n')) {
      ed.view.dispatch(ed.state.tr.insertText(text));
      return;
    }
    const lines = text.split(/\r?\n/);
    const content = lines.map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    }));
    ed.chain().focus().insertContent(content).run();
  }

  async runCommand(action) {
    const ed = this.editor;
    if (!ed) return;

    switch (action) {
      case 'paragraph':
        ed.chain().focus().setParagraph().run();
        break;
      case 'h1':
      case 'h2':
      case 'h3':
      case 'h4':
      case 'h5':
        ed.chain().focus().toggleHeading({ level: Number(action[1]) }).run();
        break;
      case 'bold':
        ed.chain().focus().toggleBold().run();
        break;
      case 'italic':
        ed.chain().focus().toggleItalic().run();
        break;
      case 'strike':
        ed.chain().focus().toggleStrike().run();
        break;
      case 'code':
        ed.chain().focus().toggleCode().run();
        break;
      case 'bulletList':
        ed.chain().focus().toggleBulletList().run();
        break;
      case 'orderedList':
        ed.chain().focus().toggleOrderedList().run();
        break;
      case 'taskList':
        ed.chain().focus().toggleTaskList().run();
        break;
      case 'blockquote':
        ed.chain().focus().toggleBlockquote().run();
        break;
      case 'link':
        this.openLinkPopover();
        return;
      case 'image':
        await this.insertWorkspaceImage();
        break;
      case 'codeBlock':
        ed.chain().focus().toggleCodeBlock().run();
        break;
      case 'mermaid':
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'codeBlock',
            attrs: { language: 'mermaid' },
            content: [{ type: 'text', text: 'flowchart LR\n  A[开始] --> B[处理] --> C[结束]' }],
          })
          .run();
        break;
      case 'table':
        ed.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
        break;
      case 'addRowAfter':
        ed.chain().focus().addRowAfter().run();
        break;
      case 'addColAfter':
        ed.chain().focus().addColumnAfter().run();
        break;
      case 'delRow':
        ed.chain().focus().deleteRow().run();
        break;
      case 'delCol':
        ed.chain().focus().deleteColumn().run();
        break;
      case 'delTable':
        ed.chain().focus().deleteTable().run();
        break;
      case 'hr':
        ed.chain().focus().setHorizontalRule().run();
        break;
      case 'details':
        ed
          .chain()
          .focus()
          .insertContent({
            type: 'specDetails',
            content: [
              { type: 'specSummary', content: [{ type: 'text', text: '可折叠小节标题' }] },
              {
                type: 'specDetailsBody',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: '在此输入折叠内容…' }] }],
              },
            ],
          })
          .run();
        break;
      default:
        break;
    }

    this.closePopovers();
    this.syncToolbarState();
  }

  async insertWorkspaceImage() {
    const ctx = this.getWorkspaceContext?.() || {};
    let picked = null;
    try {
      picked = await pickImageFile(ctx.rootPath);
    } catch (err) {
      toast('选择图片失败：' + (err?.message || err));
      return;
    }
    if (!picked) return;

    const rel = buildRelativeImgPath(ctx.rootPath, this.currentRelPath, picked);
    if (!rel) {
      toast('请选择当前工作区文件夹内的图片，以保持相对路径引用');
      return;
    }

    const fileName = rel.split('/').pop() || 'image';
    const encodedRel = encodeMarkdownImagePath(rel);
    this.editor
      ?.chain()
      .focus()
      .setImage({ src: encodedRel, relSrc: encodedRel, alt: fileName })
      .run();
  }

  wireToolbarOnce() {
    if (this.wiredToolbar) return;
    this.wiredToolbar = true;

    const bar = $('#richToolbar');
    const moreBtn = $('#rtMoreBtn');
    const moreMenu = $('#rtMoreMenu');
    const linkPop = $('#rtLinkPop');
    const linkInput = $('#rtLinkInput');

    if (!bar) return;

    bar.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-rt]');
      if (!btn) return;
      e.stopPropagation();
      this.runCommand(btn.getAttribute('data-rt'));
    });

    moreBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = moreMenu.hidden;
      this.closePopovers();
      moreMenu.hidden = !willOpen;
      moreBtn.classList.toggle('open', willOpen);
    });

    $('#rtLinkApply')?.addEventListener('click', () => {
      const url = (linkInput.value || '').trim();
      const ed = this.editor;
      if (ed) {
        if (url) {
          const { from, to } = ed.state.selection;
          if (from === to && !ed.isActive('link')) {
            ed
              .chain()
              .focus()
              .insertContent({
                type: 'text',
                text: url,
                marks: [{ type: 'link', attrs: { href: url } }],
              })
              .run();
          } else {
            ed.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
          }
        } else {
          ed.chain().focus().extendMarkRange('link').unsetLink().run();
        }
      }
      this.closePopovers();
    });

    $('#rtLinkOpen')?.addEventListener('click', () => {
      const url = (linkInput.value || '').trim();
      this.closePopovers();
      if (url) this.onNavigateLink?.(url);
    });

    $('#rtLinkRemove')?.addEventListener('click', () => {
      this.editor?.chain().focus().extendMarkRange('link').unsetLink().run();
      this.closePopovers();
    });

    linkInput?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('#rtLinkApply')?.click();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closePopovers();
        this.editor?.commands.focus();
      }
    });

    document.addEventListener('click', (e) => {
      if (!e.target.closest('#richToolbar')) {
        this.closePopovers();
      }
    });
  }

  destroy() {
    this.flushPendingSync();
    if (this.toolbarRaf) {
      cancelAnimationFrame(this.toolbarRaf);
      this.toolbarRaf = 0;
    }
    this.lastBtnStates.clear();
    this.lastTableActive = null;
    this.mermaidViews.clear();
    this.setToolbarVisible(false);
    if (this.editor) {
      this.editor.destroy();
      this.editor = null;
    }
    this.currentRelPath = '';
  }
}
