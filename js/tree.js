// Repository tree construction, statistics, display-tree building and virtual list.

import { h, fmtBytes, extOf, baseName } from './utils.js';

/** Build a nested tree from the flat GitHub tree entries. */
export function buildTree(entries, rootName = 'repository') {
  const root = {
    name: rootName,
    path: '',
    type: 'dir',
    depth: 0,
    size: 0,
    ext: '',
    children: [],
    _map: new Map(),
  };

  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  for (const entry of sorted) {
    if (!entry.path) continue;
    const parts = entry.path.split('/');
    let parent = root;
    let acc = '';
    for (let i = 0; i < parts.length; i++) {
      acc = acc ? `${acc}/${parts[i]}` : parts[i];
      const isLast = i === parts.length - 1;
      let node = parent._map.get(parts[i]);
      if (!node) {
        node = {
          name: parts[i],
          path: acc,
          type: isLast ? (entry.type === 'dir' ? 'dir' : 'file') : 'dir',
          depth: parent.depth + 1,
          size: isLast ? (Number(entry.size) || 0) : 0,
          ext: isLast ? extOf(acc) : '',
          children: [],
          _map: new Map(),
        };
        parent._map.set(parts[i], node);
        parent.children.push(node);
      }
      parent = node;
    }
    if (entry.type === 'file' && parent.type !== 'file') {
      parent.size = Number(entry.size) || 0;
    }
  }

  cleanMaps(root);
  computeSizes(root);
  sortChildren(root);
  return root;
}

function cleanMaps(node) {
  delete node._map;
  for (const child of node.children) cleanMaps(child);
}

function sortChildren(node) {
  if (!node.children.length) return;
  node.children.sort((a, b) => {
    if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
  });
  for (const child of node.children) sortChildren(child);
}

/** Post-order size + file/dir counts. */
function computeSizes(node) {
  if (node.type === 'file') {
    node.totalSize = node.size;
    node.fileCount = 1;
    node.dirCount = 0;
    return node;
  }
  let size = 0;
  let files = 0;
  let dirs = 0;
  for (const child of node.children) {
    computeSizes(child);
    size += child.totalSize;
    files += child.fileCount;
    dirs += 1 + child.dirCount;
  }
  node.totalSize = size;
  node.fileCount = files;
  node.dirCount = dirs;
  return node;
}

/** Flat file list with directory context, for search / charts. */
export function flattenFiles(root) {
  const out = [];
  const walk = (node) => {
    if (node.type === 'file') {
      const segments = node.path.split('/');
      out.push({
        path: node.path,
        name: node.name,
        dir: segments.slice(0, -1).join('/'),
        size: node.size,
        ext: node.ext,
        depth: node.depth,
      });
      return;
    }
    for (const child of node.children) walk(child);
  };
  walk(root);
  return out;
}

export function flattenDirs(root) {
  const out = [];
  const walk = (node) => {
    for (const child of node.children) {
      if (child.type !== 'dir') continue;
      out.push({ path: child.path, files: child.fileCount, dirs: child.dirCount, size: child.totalSize });
      walk(child);
    }
  };
  walk(root);
  return out;
}

export function computeStats(root, files = flattenFiles(root)) {
  const extCounts = new Map();
  const extBytes = new Map();
  let maxDepth = 0;
  let totalPathLen = 0;
  const depthHist = new Map();

  for (const file of files) {
    const ext = file.ext || '(none)';
    extCounts.set(ext, (extCounts.get(ext) || 0) + 1);
    extBytes.set(ext, (extBytes.get(ext) || 0) + file.size);
    if (file.depth > maxDepth) maxDepth = file.depth;
    totalPathLen += file.path.length;
    depthHist.set(file.depth, (depthHist.get(file.depth) || 0) + 1);
  }

  const dirs = flattenDirs(root).map((d) => ({ ...d }));
  const largest = [...files].sort((a, b) => b.size - a.size).slice(0, 15);
  const topDirsByFiles = [...dirs]
    .filter((d) => d.path.split('/').length <= 3)
    .sort((a, b) => b.files - a.files)
    .slice(0, 12);
  const topDirsBySize = [...dirs].sort((a, b) => b.size - a.size).slice(0, 12);

  const extList = [...extCounts.entries()].sort((a, b) => b[1] - a[1]);
  const languageLike = extList.slice(0, 12);

  // Complexity heuristic: weighted depth, branching, and size. Documented in the UI.
  const avgPath = files.length ? totalPathLen / files.length : 0;
  const avgSize = files.length ? files.reduce((sum, f) => sum + f.size, 0) / files.length : 0;
  const complexityScore = Math.round(
    Math.min(100,
      Math.log2(files.length + 1) * 9 +
      maxDepth * 2.4 +
      Math.log2(avgPath + 1) * 4 +
      Math.log2(dirs.length + 1) * 3),
  );

  return {
    files: files.length,
    dirs: dirs.length,
    totalSize: files.reduce((sum, f) => sum + f.size, 0),
    maxDepth,
    avgPath,
    avgSize,
    complexityScore,
    extCounts,
    extBytes,
    extList,
    languageLike,
    largest,
    topDirsByFiles,
    topDirsBySize,
    depthHist,
  };
}

/** Case-insensitive fuzzy-ish path search. */
export function searchFiles(files, query, limit = 400) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const terms = q.split(/\s+/).filter(Boolean);
  const scored = [];
  for (const file of files) {
    const hay = file.path.toLowerCase();
    let ok = true;
    let score = 0;
    for (const term of terms) {
      const idx = hay.indexOf(term);
      if (idx === -1) { ok = false; break; }
      score += idx === 0 ? 40 : idx + hay.lastIndexOf('/') < 12 ? 16 : 6;
      if (file.name.toLowerCase() === term) score += 60;
    }
    if (!ok) continue;
    score -= file.path.length * 0.05;
    scored.push({ file, score });
    if (scored.length > 3000) break;
  }
  scored.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
  return scored.slice(0, limit).map((s) => s.file);
}

/**
 * Build a bounded display tree for visualizations.
 * Caps children per node and total nodes so huge repositories stay renderable.
 */
export function buildDisplayTree(root, {
  collapsed = new Set(),
  maxChildren = 16,
  maxNodes = 900,
  maxDepth = 14,
} = {}) {
  let count = 0;
  const state = { truncated: false };

  const clone = (node, depth) => {
    const out = {
      name: node.name,
      path: node.path,
      type: node.type,
      size: node.size,
      totalSize: node.totalSize,
      fileCount: node.fileCount,
      ext: node.ext,
      depth,
      children: [],
    };
    count += 1;
    if (node.type !== 'dir' || collapsed.has(node.path) || depth >= maxDepth) return out;

    const kids = node.children;
    const limit = Math.max(2, maxChildren);
    let shown = kids;
    let extra = 0;
    if (kids.length > limit) {
      shown = kids.slice(0, limit - 1);
      extra = kids.length - shown.length;
    }
    for (const child of shown) {
      if (count >= maxNodes) { extra += 1; state.truncated = true; continue; }
      out.children.push(clone(child, depth + 1));
    }
    if (extra > 0) {
      state.truncated = true;
      out.children.push({
        name: `+${extra} more`,
        path: `${node.path}__more`,
        type: 'more',
        size: 0,
        totalSize: 0,
        fileCount: 0,
        ext: '',
        depth: depth + 1,
        children: [],
      });
    }
    return out;
  };

  const tree = clone(root, 0);
  return { tree, truncated: state.truncated };
}

export function countDisplayNodes(tree) {
  let n = 0;
  const walk = (node) => { n += 1; for (const c of node.children) walk(c); };
  walk(tree);
  return n;
}

/** Flatten a display tree into nodes with parent pointers (for 3D / mind map). */
export function flattenDisplay(tree) {
  const nodes = [];
  const walk = (node, parent) => {
    const rec = { ...node, parent: parent ? parent.path : null, index: nodes.length };
    nodes.push(rec);
    for (const child of node.children) walk(child, rec);
  };
  walk(tree, null);
  return nodes;
}

// ------------------------------ file type colors ------------------------------
export const EXT_GROUPS = {
  code: ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts', 'c', 'h', 'cpp', 'hpp', 'cc', 'cs', 'php', 'swift', 'scala', 'dart', 'lua', 'pl', 'r', 'jl', 'ex', 'exs', 'clj', 'hs', 'sol', 'zig', 'nim'],
  markup: ['html', 'htm', 'xml', 'svg', 'md', 'mdx', 'rst', 'txt', 'adoc'],
  style: ['css', 'scss', 'sass', 'less', 'styl'],
  data: ['json', 'yml', 'yaml', 'toml', 'ini', 'csv', 'tsv', 'lock', 'env'],
  shell: ['sh', 'bash', 'zsh', 'fish', 'ps1', 'bat'],
  image: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'avif'],
  binary: ['zip', 'gz', 'tar', 'pdf', 'woff', 'woff2', 'ttf', 'otf', 'wasm', 'exe', 'dll', 'so', 'dylib', 'jar', 'mp4', 'mp3'],
};

const EXT_COLOR = {
  js: '#f7df1e', jsx: '#61dafb', ts: '#3178c6', tsx: '#61dafb', mjs: '#f7df1e', cjs: '#f7df1e',
  vue: '#42b883', svelte: '#ff3e00', py: '#3776ab', rb: '#cc342d', go: '#00add8', rs: '#dea584',
  java: '#b07219', kt: '#a97bff', c: '#555555', h: '#555555', cpp: '#f34b7d', cs: '#178600',
  php: '#4f5d95', swift: '#f05138', dart: '#00b4ab', lua: '#000080', scala: '#c22d40',
  html: '#e34c26', htm: '#e34c26', css: '#563d7c', scss: '#c6538c', sass: '#c6538c', less: '#1d365d',
  md: '#38bdf8', mdx: '#38bdf8', json: '#a5e844', yml: '#cb171e', yaml: '#cb171e', toml: '#9c4221',
  sh: '#89e051', bash: '#89e051', zsh: '#89e051', sql: '#e38c00', svg: '#ffb13b',
  png: '#a78bfa', jpg: '#a78bfa', jpeg: '#a78bfa', gif: '#a78bfa', webp: '#a78bfa', ico: '#a78bfa',
};

export function extColor(ext) {
  if (!ext) return '#64748b';
  return EXT_COLOR[ext] || (EXT_GROUPS.code.includes(ext) ? '#818cf8'
    : EXT_GROUPS.markup.includes(ext) ? '#38bdf8'
    : EXT_GROUPS.style.includes(ext) ? '#f472b6'
    : EXT_GROUPS.data.includes(ext) ? '#34d399'
    : EXT_GROUPS.image.includes(ext) ? '#a78bfa'
    : '#94a3b8');
}

export function extGroup(ext) {
  for (const [group, list] of Object.entries(EXT_GROUPS)) {
    if (list.includes(ext)) return group;
  }
  return 'other';
}

// ------------------------------ virtual list ------------------------------
/**
 * Fixed-height virtualized list. Only visible rows exist in the DOM.
 * render(item, index) must return an element.
 */
export class VirtualList {
  constructor(container, { rowHeight = 30, overscan = 8, render, emptyText = 'No matches.' } = {}) {
    this.container = container;
    this.rowHeight = rowHeight;
    this.overscan = overscan;
    this.render = render;
    this.items = [];
    this.rows = new Map();
    this.range = [0, 0];

    this.inner = h('div', { class: 'vlist-inner', style: { position: 'relative' } });
    this.container.appendChild(this.inner);
    this.scroller = container;
    this.onScroll = () => this.paint();
    this.container.addEventListener('scroll', this.onScroll, { passive: true });
    this.ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => this.paint()) : null;
    this.ro?.observe(container);
  }

  setItems(items) {
    this.items = items;
    this.rows.forEach((row) => row.remove());
    this.rows.clear();
    this.inner.style.height = `${items.length * this.rowHeight}px`;
    this.scroller.scrollTop = 0;
    this.paint(true);
  }

  paint(force = false) {
    const total = this.items.length;
    const height = this.scroller.clientHeight || 400;
    const scrollTop = this.scroller.scrollTop || 0;
    const start = Math.max(0, Math.floor(scrollTop / this.rowHeight) - this.overscan);
    const end = Math.min(total, Math.ceil((scrollTop + height) / this.rowHeight) + this.overscan);
    if (!force && start === this.range[0] && end === this.range[1]) return;
    this.range = [start, end];

    for (const [index, row] of this.rows) {
      if (index < start || index >= end) { row.remove(); this.rows.delete(index); }
    }
    for (let i = start; i < end; i++) {
      if (this.rows.has(i)) continue;
      const item = this.items[i];
      if (!item) continue;
      const node = this.render(item, i);
      node.classList.add('vlist-row');
      node.style.top = `${i * this.rowHeight}px`;
      this.inner.appendChild(node);
      this.rows.set(i, node);
    }
  }

  destroy() {
    this.container.removeEventListener('scroll', this.onScroll);
    this.ro?.disconnect();
    this.rows.clear();
    this.inner.remove();
  }
}

export function fileTypeLabel(node) {
  if (node.type === 'dir') return 'folder';
  const ext = node.ext || baseName(node.path).replace(/^.*\./, '');
  return ext ? `.${ext}` : 'file';
}

export { fmtBytes };
