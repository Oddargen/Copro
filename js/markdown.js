// Minimal, dependency-free, HTML-escaping Markdown renderer.
// Supports headings, fenced code, lists, tables, blockquotes, links, images,
// inline code, bold/italic, rules — and optional `path/to/file.js:12` links.

import { escapeHtml } from './utils.js';

function safeUrl(url) {
  const raw = String(url || '').trim();
  if (/^(https?:|mailto:)/i.test(raw) || raw.startsWith('#') || raw.startsWith('./') || raw.startsWith('../')) {
    return escapeHtml(raw);
  }
  return '#';
}

const FILE_REF = /^([\w@][\w./@%-]*\.[A-Za-z0-9]{1,8})(?::(\d+)(?:-(\d+))?)?$/;

function renderCodeSpan(code, opts) {
  const trimmed = code.trim();
  const match = FILE_REF.exec(trimmed);
  if (match && opts?.onFileRef && !trimmed.includes('://')) {
    const [, path, line] = match;
    return `<a href="#" class="file-link" data-file="${escapeHtml(path)}" data-line="${line || ''}" title="Open ${escapeHtml(path)}">${escapeHtml(code)}</a>`;
  }
  return `<code>${escapeHtml(code)}</code>`;
}

function inline(text, opts) {
  let out = escapeHtml(text);
  const codes = [];
  out = out.replace(/`([^`\n]+)`/g, (_, code) => {
    codes.push(code);
    return `\u0000${codes.length - 1}\u0000`;
  });
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, alt, src) =>
    `<img src="${safeUrl(src)}" alt="${alt}" loading="lazy" />`);
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, label, href) =>
    `<a href="${safeUrl(href)}" target="_blank" rel="noopener noreferrer">${label}</a>`);
  out = out.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  out = out.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
  out = out.replace(/(^|[^_\w])_([^_\n]+)_(?!_)/g, '$1<em>$2</em>');
  out = out.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  out = out.replace(/\u0000(\d+)\u0000/g, (_, i) => renderCodeSpan(codes[Number(i)], opts));
  return out;
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line);
}

function parseTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  const cells = [];
  let current = '';
  let inCode = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '`') inCode = !inCode;
    if (ch === '|' && !inCode) { cells.push(current.trim()); current = ''; }
    else current += ch;
  }
  cells.push(current.trim());
  return cells;
}

/** Render Markdown to a safe HTML string. */
export function renderMarkdown(source, opts = {}) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let i = 0;

  const renderList = (startIndex, baseIndent) => {
    const ordered = /^\s*\d+[.)]\s+/.test(lines[startIndex]);
    const tag = ordered ? 'ol' : 'ul';
    let items = '';
    let idx = startIndex;
    while (idx < lines.length) {
      const line = lines[idx];
      const m = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
      if (!m) {
        if (line.trim() === '') {
          // allow a single blank line inside a list
          if (idx + 1 < lines.length && /^\s*([-*+]|\d+[.)])\s+/.test(lines[idx + 1])) { idx++; continue; }
        }
        break;
      }
      const indent = m[1].replace(/\t/g, '  ').length;
      if (indent < baseIndent) break;
      if (indent >= baseIndent + 2) {
        // nested list: render the child block and attach to the previous item
        const nested = renderList(idx, indent);
        items = items.replace(/<\/li>\s*$/, `${nested.html}</li>\n`);
        idx = nested.next;
        continue;
      }
      items += `<li>${inline(m[3], opts)}</li>\n`;
      idx++;
    }
    return { html: `<${tag}>\n${items}</${tag}>\n`, next: idx };
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) { i++; continue; }

    // Fenced code
    const fence = /^```([\w+-]*)\s*$/.exec(trimmed);
    if (fence) {
      const lang = fence[1] || '';
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) { buf.push(lines[i]); i++; }
      i++; // closing fence
      const cls = lang ? ` class="language-${escapeHtml(lang)}"` : '';
      html += `<pre><code${cls}>${escapeHtml(buf.join('\n'))}</code></pre>\n`;
      continue;
    }

    // Headings
    const heading = /^(#{1,6})\s+(.*)$/.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      html += `<h${level}>${inline(heading[2].trim(), opts)}</h${level}>\n`;
      i++;
      continue;
    }

    // Horizontal rule
    if (/^([-*_])\1{2,}$/.test(trimmed)) { html += '<hr />\n'; i++; continue; }

    // Blockquote
    if (/^>\s?/.test(trimmed)) {
      const buf = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        buf.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      html += `<blockquote>${renderMarkdown(buf.join('\n'), opts)}</blockquote>\n`;
      continue;
    }

    // Table
    if (trimmed.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const head = parseTableRow(lines[i]);
      i += 2;
      let rows = '';
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        const cells = parseTableRow(lines[i]);
        rows += `<tr>${cells.map((c) => `<td>${inline(c, opts)}</td>`).join('')}</tr>\n`;
        i++;
      }
      html += `<table><thead><tr>${head.map((c) => `<th>${inline(c, opts)}</th>`).join('')}</tr></thead><tbody>${rows}</tbody></table>\n`;
      continue;
    }

    // Lists
    if (/^(\s*)([-*+]|\d+[.)])\s+/.test(line)) {
      const rendered = renderList(i, line.match(/^\s*/)[0].length);
      html += rendered.html;
      i = rendered.next;
      continue;
    }

    // Paragraph (join soft-wrapped lines)
    const buf = [trimmed];
    i++;
    while (i < lines.length) {
      const next = lines[i];
      if (!next.trim()) break;
      if (/^(#{1,6}\s|```|>|(\s*)([-*+]|\d+[.)])\s)/.test(next)) break;
      if (next.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) break;
      buf.push(next.trim());
      i++;
    }
    html += `<p>${inline(buf.join(' '), opts)}</p>\n`;
  }

  return html;
}
