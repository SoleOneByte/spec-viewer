import { $, $$, copyText, esc, fmtSize, fmtTime, resolveRelPath } from './utils.js';
import { highlightCodeBlocks, toSpecAssetUrl } from './ipc.js';
import { isMermaidPre } from './mermaid-runner.js';

export function parseMarkdown(text) {
  if (typeof window.marked === 'undefined') {
    throw new Error('内置 Markdown 解析库加载失败');
  }
  return window.marked.parse(text);
}

export function sanitize(root) {
  $$(
    'script,iframe,object,embed,form,link,meta,base,style,foreignobject,animate,set,animatemotion,animatetransform',
    root
  ).forEach((n) => n.remove());
  $$('*', root).forEach((el) => {
    const tag = (el.tagName || '').toLowerCase();
    Array.prototype.slice.call(el.attributes).forEach((a) => {
      const n = a.name.toLowerCase();
      const v = (a.value || '').trim();
      if (n.indexOf('on') === 0 || n === 'srcdoc' || n === 'formaction' || n === 'action') {
        el.removeAttribute(a.name);
        return;
      }
      if (n === 'href' || n === 'src' || n === 'xlink:href') {
        const cleaned = v.replace(/[\u0000-\u0020]+/g, '');
        if (/^(javascript|vbscript):/i.test(cleaned)) {
          el.removeAttribute(a.name);
        } else if (/^data:/i.test(cleaned)) {
          const isSafeImg =
            tag === 'img' &&
            n === 'src' &&
            /^data:image\/(png|jpeg|jpg|gif|webp|bmp);base64,/i.test(cleaned);
          if (!isSafeImg) {
            el.removeAttribute(a.name);
          }
        }
      }
    });
  });
}

export function createSanitizedArticle(rawHtml) {
  const doc = new DOMParser().parseFromString(rawHtml || '', 'text/html');
  sanitize(doc.body);
  const art = document.createElement('article');
  art.className = 'md';
  while (doc.body.firstChild) {
    art.appendChild(document.adoptNode(doc.body.firstChild));
  }
  return art;
}

export function rewriteLocalImages(root, currentRelPath) {
  $$('img', root).forEach((img) => {
    const raw = (img.getAttribute('src') || '').trim();
    if (!raw) return;
    if (/^(https?:|data:|spec-asset:|\/\/)/i.test(raw)) return;

    let decoded = raw.split('#')[0].split('?')[0];
    try {
      decoded = decodeURIComponent(decoded);
    } catch {}

    const resolved = resolveRelPath(currentRelPath, decoded);
    if (resolved) {
      img.setAttribute('data-rel-path', resolved);
      img.setAttribute('src', toSpecAssetUrl(resolved));
    }
  });
}

function slug(t) {
  return t.trim().toLowerCase().replace(/[^\w\u4e00-\u9fa5]+/g, '-').replace(/^-+|-+$/g, '');
}

export function tagHeadings(root) {
  const seen = {};
  $$('h1,h2,h3,h4,h5,h6', root).forEach((h) => {
    const base = slug(h.textContent) || 'h';
    seen[base] = (seen[base] || 0) + 1;
    h.id = seen[base] > 1 ? `${base}-${seen[base]}` : base;
    h.setAttribute('data-otext', h.textContent);
    const a = document.createElement('a');
    a.className = 'h-anchor';
    a.href = '#' + h.id;
    a.textContent = '¶';
    h.appendChild(a);
  });
}

function tableToTSV(t) {
  return $$('tr', t)
    .map((r) =>
      $$('td,th', r)
        .map((c) => c.textContent.trim().replace(/\s+/g, ' '))
        .join('\t')
    )
    .join('\n');
}

export function wrapTables(root) {
  $$('table', root).forEach((t) => {
    if (t.parentElement && t.parentElement.classList.contains('table-wrap')) return;
    const w = document.createElement('div');
    w.className = 'table-wrap';
    t.parentNode.insertBefore(w, t);
    w.appendChild(t);
    const b = document.createElement('button');
    b.className = 'tbl-copy';
    b.type = 'button';
    b.textContent = '复制表格';
    b.addEventListener('click', () => {
      copyText(tableToTSV(t), '已复制表格（TSV，可直接粘贴到 Excel）', b);
    });
    w.appendChild(b);
  });
}

/* ---- lightweight syntax highlighter ---- */
const SQL_KW = 'SELECT FROM WHERE GROUP ORDER LIMIT OFFSET INSERT INTO VALUES UPDATE DELETE SET CREATE TABLE DATABASE DROP ALTER ADD CHANGE MODIFY COLUMN COMMENT PRIMARY UNIQUE INDEX KEY FOREIGN REFERENCES DEFAULT NULL NOT AND OR IN LIKE BETWEEN EXISTS CASCADE UNION ALL AS ON IS ASC DESC DISTINCT JOIN LEFT RIGHT INNER OUTER CONCAT COUNT SUM AVG MAX MIN CASE WHEN THEN ELSE END IF ENGINE CHARSET COLLATE AUTO_INCREMENT TINYINT SMALLINT INT BIGINT DECIMAL VARCHAR TEXT DATETIME TIMESTAMP DATE BOOLEAN ENUM JSON BIT UNSIGNED'.split(' ');
const JS_KW = 'var let const function return if else for while do switch case break continue new class extends import export from default async await true false null undefined this typeof instanceof try catch finally throw of in delete void yield static get set'.split(' ');

function hl(code, lang) {
  const L = (lang || '').toLowerCase();
  const isSql = L === 'sql' || L === 'mysql';
  const isJson = L === 'json' || L === 'json5';
  const isJs = L === 'javascript' || L === 'js' || L === 'ts' || L === 'typescript' || L === 'java';
  const kw = isSql ? SQL_KW : (isJs ? JS_KW : (isJson ? ['true', 'false', 'null'] : []));
  const out = [];
  const push = (cls, s) => {
    out.push(cls ? `<span class="${cls}">${esc(s)}</span>` : esc(s));
  };

  let i = 0;
  const n = code.length;
  while (i < n) {
    const c = code[i];
    if (c === '"' || c === "'" || c === '`') {
      let j = i + 1;
      while (j < n) {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === c) { j++; break; }
        j++;
      }
      let k = j;
      while (k < n && /\s/.test(code[k])) k++;
      const isKey = isJson && code[k] === ':';
      push(isKey ? 'tk-key' : 'tk-s', code.slice(i, j));
      i = j;
      continue;
    }
    if ((c === '-' && code[i + 1] === '-') || (c === '/' && code[i + 1] === '/') || (c === '#' && isSql)) {
      let j2 = code.indexOf('\n', i);
      if (j2 < 0) j2 = n;
      push('tk-c', code.slice(i, j2));
      i = j2;
      continue;
    }
    if (c === '/' && code[i + 1] === '*') {
      let j3 = code.indexOf('*/', i + 2);
      j3 = j3 < 0 ? n : j3 + 2;
      push('tk-c', code.slice(i, j3));
      i = j3;
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^(0x[0-9a-fA-F]+|\d+(\.\d+)?([eE][+-]?\d+)?)/.exec(code.slice(i));
      if (m) {
        push('tk-n', m[0]);
        i += m[0].length;
        continue;
      }
    }
    if (/[A-Za-z_$\u4e00-\u9fa5]/.test(c)) {
      let j4 = i;
      while (j4 < n && /[A-Za-z0-9_$\u4e00-\u9fa5]/.test(code[j4])) j4++;
      const w = code.slice(i, j4);
      const isKw = kw.indexOf(isSql ? w.toUpperCase() : w) >= 0;
      push(isKw ? 'tk-kw' : null, w);
      i = j4;
      continue;
    }
    push(null, c);
    i++;
  }
  return out.join('');
}

export async function decorCode(root) {
  const jobs = [];
  $$('pre', root).forEach((pre) => {
    if (isMermaidPre(pre)) return;
    const code = $('code', pre);
    let lang = '';
    if (code) {
      const m = /language-([\w-]+)/.exec(code.className || '');
      if (m) lang = m[1];
    }
    const raw = code ? code.textContent : pre.textContent;

    const b = document.createElement('button');
    b.className = 'code-copy';
    b.type = 'button';
    b.textContent = '复制';
    b.addEventListener('click', () => copyText(raw, '已复制代码', b));
    pre.appendChild(b);

    if (code) {
      jobs.push({ code, lang, raw });
    }
  });

  if (!jobs.length) return;

  try {
    const highlighted = await highlightCodeBlocks(
      jobs.map((j) => ({ lang: j.lang, code: j.raw }))
    );
    jobs.forEach((j, idx) => {
      if (typeof highlighted[idx] === 'string') {
        j.code.innerHTML = highlighted[idx];
      } else {
        j.code.innerHTML = hl(j.raw, j.lang);
      }
    });
  } catch (err) {
    console.warn('syntect highlight fallback', err);
    jobs.forEach((j) => {
      j.code.innerHTML = hl(j.raw, j.lang);
    });
  }
}

export function chip(text) {
  return `<span class="chip">${esc(text)}</span>`;
}

export function updateDocHeader(entry, text, art, rootName = '', isSingleFile = false) {
  const dirLabel = isSingleFile ? '文件' : (entry.dir || rootName);
  const crumbDir = $('#crumbDir');
  const crumbSep = $('#crumbSep');
  if (crumbDir && crumbSep) {
    if (dirLabel) {
      crumbDir.textContent = dirLabel;
      crumbDir.hidden = false;
      crumbSep.hidden = false;
    } else {
      crumbDir.hidden = true;
      crumbSep.hidden = true;
    }
  }

  $('#docTitle').textContent = entry.name;

  const heads = art
    ? $$('h1,h2,h3,h4,h5,h6', art).length
    : (text.match(/^\s{0,3}#{1,6}\s/gm) || []).length;
  const tables = art ? $$('table', art).length : 0;
  const codes = art ? $$('pre', art).filter((p) => !isMermaidPre(p)).length : 0;
  const mmds = (text.match(/^[ \t]*(?:```|~~~)\s*mermaid\b/gim) || []).length;
  const chars = text.replace(/\s/g, '').length;

  const grid = $('#docMetaGrid');
  if (grid) {
    const cells = [
      { v: fmtSize(entry.size), k: '文件大小' },
      { v: `${heads} 个`, k: '章节标题' },
      { v: `${tables} 个`, k: '数据表格' },
      { v: `${chars}`, k: mmds ? `字符 · ${mmds} 张流程图` : `字符 · ${codes} 段代码` },
    ];
    grid.innerHTML = cells
      .map((c) => `<div class="meta-cell"><b>${esc(c.v)}</b><span>${esc(c.k)}</span></div>`)
      .join('');
  }

  const upd = $('#docMetaUpdated');
  if (upd) {
    upd.textContent = entry.modified_ms ? `最近更新：${fmtTime(entry.modified_ms)}` : '';
  }
}
