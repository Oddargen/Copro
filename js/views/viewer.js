// Lazy-loading source file viewer with syntax highlighting and line navigation.

import { h, clear, qs, fmtBytes, toast, copyText } from '../utils.js';
import { fetchFileText } from '../github.js';

const HLJS_URL = 'https://cdn.jsdelivr.net/npm/@highlightjs/cdn-assets@11.10.0/es/highlight.min.js';

const LANG_MAP = {
  js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
  ts: 'typescript', tsx: 'typescript', py: 'python', rb: 'ruby', go: 'go', rs: 'rust',
  java: 'java', kt: 'kotlin', kts: 'kotlin', c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', hpp: 'cpp',
  cs: 'csharp', php: 'php', swift: 'swift', sh: 'bash', bash: 'bash', zsh: 'bash',
  json: 'json', yml: 'yaml', yaml: 'yaml', toml: 'ini', ini: 'ini', sql: 'sql',
  html: 'xml', htm: 'xml', xml: 'xml', svg: 'xml', vue: 'xml', md: 'markdown', mdx: 'markdown',
  css: 'css', scss: 'scss', less: 'less', dockerfile: 'dockerfile', lua: 'lua', dart: 'dart',
  ex: 'elixir', exs: 'elixir', clj: 'clojure', hs: 'haskell', zig: 'zig', r: 'r', pl: 'perl',
};

let hljsPromise = null;
function loadHljs() {
  if (!hljsPromise) {
    hljsPromise = import(HLJS_URL)
      .then((mod) => mod.default || mod)
      .catch(() => null);
  }
  return hljsPromise;
}

const MAX_DISPLAY_LINES = 5000;
const MAX_HIGHLIGHT_CHARS = 380_000;

export function createViewer({ onAskAboutFile }) {
  const dialog = qs('#viewer-dialog');
  const titleEl = qs('#viewer-title');
  const metaEl = qs('#viewer-meta');
  const bodyEl = qs('#viewer-body');
  const askBtn = qs('#viewer-ask');
  const ghLink = qs('#viewer-github');
  const copyBtn = qs('#viewer-copy');

  let current = null; // { store, path, line, text }
  let requestId = 0;

  function close() {
    if (dialog.open) dialog.close();
  }

  async function open(repo, path, { line = null } = {}) {
    if (!repo) return;
    const id = ++requestId;
    current = { path, line, text: '' };

    titleEl.textContent = path;
    titleEl.title = path;
    metaEl.textContent = 'Loading…';
    ghLink.href = `https://github.com/${repo.owner}/${repo.name}/blob/${encodeURIComponent(repo.branch)}/${path.split('/').map(encodeURIComponent).join('/')}`;
    askBtn.onclick = () => {
      if (!current) return;
      onAskAboutFile?.(current.path);
      close();
    };
    copyBtn.onclick = async () => {
      if (!current?.text) return;
      toast(await copyText(current.text) ? 'File copied to clipboard.' : 'Copy failed — select the code manually.', 'info');
    };

    clear(bodyEl);
    bodyEl.appendChild(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), 'Loading file…'));
    if (!dialog.open) dialog.showModal();

    let file;
    try {
      file = await fetchFileText(repo.owner, repo.name, repo.branch, path);
    } catch (err) {
      if (id !== requestId) return;
      metaEl.textContent = 'Not available';
      clear(bodyEl);
      bodyEl.appendChild(h('div', { class: 'empty' },
        h('p', {}, err.message),
        err.hint ? h('p', { class: 'muted small' }, err.hint) : null,
        h('a', { class: 'btn ghost small', href: ghLink.href, target: '_blank', rel: 'noopener noreferrer' }, 'Open on GitHub')));
      return;
    }
    if (id !== requestId) return;

    current = { path, line, text: file.text };
    const lines = file.text.split('\n');
    const shown = lines.slice(0, MAX_DISPLAY_LINES);
    const truncated = lines.length > MAX_DISPLAY_LINES;
    metaEl.textContent = `${lines.length.toLocaleString()} lines · ${fmtBytes(file.size)}${truncated ? ` · showing first ${MAX_DISPLAY_LINES}` : ''}`;

    const gutter = h('div', { class: 'code-gutter' });
    for (let i = 0; i < shown.length; i++) {
      const lineNo = i + 1;
      gutter.appendChild(h('div', { class: line && lineNo === line ? 'target' : '', dataset: { line: lineNo } }, String(lineNo)));
    }

    const codeEl = h('code', { class: 'language-plaintext' });
    const pre = h('pre', {}, codeEl);
    const source = h('div', { class: 'code-source' }, pre);
    const table = h('div', { class: 'code-table' }, gutter, source);

    const displayText = shown.join('\n');
    const canHighlight = file.text.length <= MAX_HIGHLIGHT_CHARS && !truncated;
    let html = escapeCode(displayText);

    if (canHighlight) {
      const hljs = await loadHljs();
      if (id !== requestId) return;
      if (hljs) {
        const ext = path.split('.').pop().toLowerCase();
        const lang = LANG_MAP[ext] || (path.toLowerCase().includes('dockerfile') ? 'dockerfile' : null);
        try {
          if (lang && hljs.getLanguage(lang)) {
            html = hljs.highlight(displayText, { language: lang, ignoreIllegals: true }).value;
          } else {
            const auto = hljs.highlightAuto(displayText, ['javascript', 'typescript', 'python', 'bash', 'json', 'xml', 'css', 'yaml', 'markdown']);
            html = auto.value;
          }
          codeEl.className = `language-${lang || 'plaintext'}`;
        } catch { /* keep escaped text */ }
      }
    }

    clear(bodyEl);
    bodyEl.appendChild(table);
    codeEl.innerHTML = html;

    if (!canHighlight) {
      metaEl.textContent += file.text.length > MAX_HIGHLIGHT_CHARS ? ' · highlighting skipped (large file)' : '';
    }
    if (truncated) {
      bodyEl.appendChild(h('div', { class: 'empty', style: { borderTop: '1px solid var(--border)' } },
        h('p', {}, `This file is too long to render fully (${lines.length.toLocaleString()} lines).`),
        h('a', { class: 'btn ghost small', href: ghLink.href, target: '_blank', rel: 'noopener noreferrer' }, 'View the rest on GitHub')));
    }

    if (line) {
      requestAnimationFrame(() => {
        const target = gutter.querySelector('.target');
        if (target) bodyEl.scrollTop = Math.max(0, target.offsetTop - bodyEl.clientHeight / 3);
      });
    }
  }

  dialog.addEventListener('close', () => {
    requestId += 1;
    current = null;
    titleEl.textContent = '';
    metaEl.textContent = '';
    clear(bodyEl);
  });

  return { open, close };
}

function escapeCode(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}
