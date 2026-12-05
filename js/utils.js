// Small DOM / formatting / storage helpers shared across the app.

export const qs = (sel, root = document) => root.querySelector(sel);
export const qsa = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const SVG_NS = 'http://www.w3.org/2000/svg';
const PROP_KEYS = new Set(['value', 'checked', 'disabled', 'selected', 'indeterminate', 'textContent']);

function applyAttrs(el, attrs) {
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === null || val === undefined || val === false) continue;
    if (key === 'class' || key === 'className') {
      el.setAttribute('class', Array.isArray(val) ? val.filter(Boolean).join(' ') : String(val));
    } else if (key === 'text') {
      el.textContent = String(val);
    } else if (key === 'html') {
      el.innerHTML = String(val);
    } else if (key === 'dataset') {
      Object.assign(el.dataset, val);
    } else if (key === 'style' && typeof val === 'object') {
      Object.assign(el.style, val);
    } else if (key === 'aria') {
      for (const [k, v] of Object.entries(val)) el.setAttribute(`aria-${k}`, String(v));
    } else if (key.startsWith('on') && typeof val === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (PROP_KEYS.has(key)) {
      el[key] = val;
    } else {
      el.setAttribute(key, val === true ? '' : String(val));
    }
  }
}

function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

/** Create an HTML element. `h('div', {class:'x', onclick: fn}, 'text', ...) */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  applyAttrs(el, attrs);
  appendChildren(el, children);
  return el;
}

/** Create an SVG element. */
export function s(tag, attrs = {}, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === null || val === undefined || val === false) continue;
    if (key === 'text') el.textContent = String(val);
    else if (key === 'class') el.setAttribute('class', String(val));
    else if (key === 'dataset') Object.assign(el.dataset, val);
    else if (key.startsWith('on') && typeof val === 'function') el.addEventListener(key.slice(2).toLowerCase(), val);
    else el.setAttribute(key, String(val));
  }
  appendChildren(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function fmtBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v >= 100 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`;
}

export function fmtNum(n) {
  const v = Number(n) || 0;
  if (Math.abs(v) >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
  if (Math.abs(v) >= 1e3) return `${(v / 1e3).toFixed(v >= 1e4 ? 0 : 1)}k`;
  return String(v);
}

export function pct(part, total) {
  if (!total) return 0;
  return (part / total) * 100;
}

export function timeAgo(input) {
  if (!input) return '—';
  const then = new Date(input).getTime();
  if (!Number.isFinite(then)) return '—';
  const diff = Date.now() - then;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.round(months / 12)}y ago`;
}

export function fmtDate(input) {
  if (!input) return '—';
  const d = new Date(input);
  return Number.isFinite(d.getTime()) ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—';
}

export function escapeHtml(str) {
  return String(str == null ? '' : str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function debounce(fn, ms = 150) {
  let t;
  const wrapped = (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(t);
  return wrapped;
}

export function extOf(path) {
  const base = String(path || '').split('/').pop() || '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot + 1).toLowerCase();
}

export function baseName(path) {
  return String(path || '').split('/').pop() || String(path || '');
}

export function dirName(path) {
  const parts = String(path || '').split('/');
  parts.pop();
  return parts.join('/');
}

export function isMarkdownDoc(name) {
  return /^(readme|contributing|changelog|history|code_of_conduct|security|architecture|license)(\.[a-z]+)?$/i.test(baseName(name));
}

/** Parse a GitHub URL or "owner/repo" shorthand. Throws a helpful Error. */
export function parseRepoInput(raw) {
  const input = String(raw || '').trim();
  if (!input) throw new Error('Enter a GitHub repository URL, for example https://github.com/owner/repository');
  const cleaned = input.replace(/^git\+/, '').replace(/\.git$/i, '').replace(/\/+$/, '');

  let owner = '';
  let name = '';
  if (/^https?:\/\//i.test(cleaned) || /^www\./i.test(cleaned)) {
    let url;
    try { url = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`); }
    catch { throw new Error('That does not look like a valid URL.'); }
    if (!/(^|\.)github\.com$/i.test(url.hostname)) {
      throw new Error('Only github.com repository URLs are supported.');
    }
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 2) throw new Error('The URL must include both an owner and a repository name.');
    owner = parts[0];
    name = parts[1];
    // Ignore /tree/branch, /blob/..., /issues and similar suffixes.
  } else {
    const parts = cleaned.split('/').filter(Boolean);
    if (parts.length === 2) { owner = parts[0]; name = parts[1]; }
    else if (parts.length === 1) {
      throw new Error('Include the owner too, for example "owner/repository".');
    } else {
      throw new Error('Use a repository URL like https://github.com/owner/repository');
    }
  }

  const valid = /^[A-Za-z0-9](?:[A-Za-z0-9-_.]{0,98})$/;
  if (!valid.test(owner) || !valid.test(name)) {
    throw new Error('The repository URL contains invalid characters.');
  }
  if (/_/.test(owner) || name === '.' || name === '..') {
    throw new Error('GitHub owner names cannot contain underscores.');
  }
  return { owner, name, full: `${owner}/${name}` };
}

const storage = {
  get(key, fallback = null) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : JSON.parse(raw);
    } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch { return false; }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  },
  keys() {
    try { return Object.keys(localStorage); } catch { return []; }
  },
};

export { storage };

let toastHost = null;
export function toast(message, type = 'info', ms = 4200) {
  if (!toastHost) toastHost = qs('#toasts') || document.body;
  const node = h('div', { class: `toast ${type}` }, message);
  toastHost.appendChild(node);
  setTimeout(() => {
    node.style.transition = 'opacity .2s ease';
    node.style.opacity = '0';
    setTimeout(() => node.remove(), 220);
  }, ms);
  return node;
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Legacy fallback for non-secure contexts / older browsers.
    try {
      const ta = h('textarea', { style: { position: 'fixed', top: '-1000px', opacity: '0' } });
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch { return false; }
  }
}

export function downloadFile(filename, text, mime = 'text/markdown;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function elFromHtml(html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = String(html).trim();
  return tpl.content.firstElementChild;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
