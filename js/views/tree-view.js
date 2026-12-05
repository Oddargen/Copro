// Virtualized, searchable, filterable file explorer.

import { h, clear, fmtBytes, fmtNum, debounce, baseName } from '../utils.js';
import { searchFiles, extGroup, extColor, VirtualList } from '../tree.js';

const FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'code', label: 'Code' },
  { id: 'markup', label: 'Docs' },
  { id: 'data', label: 'Config' },
  { id: 'image', label: 'Assets' },
];

export function createTreeView(container, store, actions) {
  const repo = store.repo;
  const state = store.explorer;
  let filterSet = null;
  let lastFilter = null;

  clear(container);
  const root = h('div', { class: 'explorer' });

  // ---------------- toolbar
  const search = h('input', {
    type: 'search',
    placeholder: 'Search files and folders…',
    spellcheck: 'false',
    value: state.query || '',
    'aria-label': 'Search files and folders',
  });
  const searchWrap = h('div', { class: 'search-field' },
    h('svg', { viewBox: '0 0 24 24', width: '13', height: '13', fill: 'none', stroke: 'currentColor', 'stroke-width': '2' },
      h('circle', { cx: '11', cy: '11', r: '7' }),
      h('path', { d: 'M20 20l-3.5-3.5' })),
    search,
  );

  const chips = h('div', { style: { display: 'flex', gap: '5px', flexWrap: 'wrap' } });
  for (const f of FILTERS) {
    chips.appendChild(h('button', {
      class: `chip ${state.filter === f.id ? 'active' : ''}`,
      type: 'button',
      onclick: () => {
        state.filter = f.id;
        for (const b of chips.children) b.classList.toggle('active', b.dataset.filter === f.id);
        refresh();
      },
      dataset: { filter: f.id },
    }, f.label));
  }

  const expandBtn = h('button', { class: 'btn ghost small', type: 'button', title: 'Expand directories up to three levels' }, 'Expand');
  const collapseBtn = h('button', { class: 'btn ghost small', type: 'button' }, 'Collapse');

  const toolbar = h('div', { class: 'explorer-toolbar' }, searchWrap, chips,
    h('div', { style: { display: 'flex', gap: '5px', marginLeft: 'auto' } }, expandBtn, collapseBtn));

  // ---------------- list
  const scroller = h('div', { class: 'explorer-scroll', style: { minHeight: '380px' } });
  const foot = h('div', { class: 'explorer-foot' });

  root.append(toolbar, scroller, foot);
  container.appendChild(root);

  const list = new VirtualList(scroller, {
    rowHeight: 30,
    render: (row) => renderRow(row, store, actions, refresh),
  });

  // ---------------- filtering helpers
  function allowedPaths(filter) {
    if (!filter || filter === 'all') return null;
    const set = new Set();
    const walk = (node) => {
      if (node.type === 'file') {
        const ok = extGroup(node.ext) === filter;
        if (ok) set.add(node.path);
        return ok;
      }
      let any = false;
      for (const child of node.children) {
        if (walk(child)) any = true;
      }
      if (any) set.add(node.path);
      return any;
    };
    walk(repo.root);
    return set;
  }

  function ensureFilter() {
    if (lastFilter !== state.filter) {
      filterSet = allowedPaths(state.filter);
      lastFilter = state.filter;
    }
    return filterSet;
  }

  function treeRows() {
    const out = [];
    const allowed = ensureFilter();
    const walk = (node, depth) => {
      for (const child of node.children) {
        if (allowed && !allowed.has(child.path)) continue;
        out.push({ node: child, depth, kind: 'tree' });
        if (child.type === 'dir' && state.expanded.has(child.path)) walk(child, depth + 1);
      }
    };
    walk(repo.root, 0);
    return out;
  }

  function searchRows() {
    const allowed = ensureFilter();
    let results = searchFiles(repo.files, state.query, 800);
    if (allowed) results = results.filter((f) => allowed.has(f.path));
    return results.map((file) => ({ node: file, depth: 0, kind: 'search' }));
  }

  function refresh() {
    state.query = search.value.trim();
    const rows = state.query ? searchRows() : treeRows();
    list.setItems(rows);
    updateFoot(rows.length);
  }

  function updateFoot(shown) {
    const trunc = repo.treeTruncated ? ' · partial structure (large repository)' : '';
    const filterLabel = state.filter === 'all' ? '' : ` · filtered: ${state.filter}`;
    foot.textContent = `${fmtNum(shown)} rows shown · ${fmtNum(repo.stats.files)} files · ${fmtNum(repo.stats.dirs)} folders · ${fmtBytes(repo.stats.totalSize)}${filterLabel}${trunc}`;
  }

  // ---------------- events
  function toggleDir(path) {
    if (state.expanded.has(path)) state.expanded.delete(path);
    else state.expanded.add(path);
    refresh();
  }

  const onSearch = debounce(() => refresh(), 130);
  search.addEventListener('input', onSearch);

  expandBtn.addEventListener('click', () => {
    const allowed = ensureFilter();
    let budget = 400;
    const walk = (node, depth) => {
      if (node.type !== 'dir' || depth > 2 || budget <= 0) return;
      if (allowed && !allowed.has(node.path)) return;
      state.expanded.add(node.path);
      budget -= 1;
      for (const child of node.children) walk(child, depth + 1);
    };
    walk(repo.root, 0);
    refresh();
  });

  collapseBtn.addEventListener('click', () => {
    state.expanded.clear();
    refresh();
  });

  refresh();
  search.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { search.value = ''; refresh(); }
  });

  return {
    destroy() {
      onSearch.cancel();
      search.removeEventListener('input', onSearch);
      list.destroy();
    },
    focusSearch() {
      search.focus();
      search.select();
    },
    refresh,
  };
}

function iconFor(node) {
  if (node.type === 'dir') return h('span', { class: 'tree-icon', style: { background: 'var(--accent-soft)', color: 'var(--accent)' } }, '▸');
  const ext = node.ext || '';
  const color = extColor(ext);
  return h('span', {
    class: 'tree-icon',
    style: { background: color, opacity: '0.9' },
    title: ext ? `.${ext}` : 'file',
  }, ext ? ext.slice(0, 2).toUpperCase() : '·');
}

function renderRow(row, store, actions, refresh) {
  const { node, depth, kind } = row;
  if (kind === 'search') {
    const file = node;
    const dir = file.dir ? `${file.dir}/` : '';
    return h('div', {
      class: `tree-row ${store.filePath === file.path ? 'active' : ''}`,
      title: file.path,
      onclick: () => actions.openFile(file.path),
    },
      iconFor(file),
      h('span', { class: 'name' }, h('span', { class: 'muted' }, dir), baseName(file.path)),
      h('span', { class: 'size' }, fmtBytes(file.size)),
    );
  }

  const isDir = node.type === 'dir';
  const open = isDir && store.explorer.expanded.has(node.path);
  return h('div', {
    class: `tree-row ${open ? 'open' : ''} ${!isDir && store.filePath === node.path ? 'active' : ''}`,
    title: node.path || node.name,
    style: { paddingLeft: `${8 + depth * 14}px` },
    onclick: () => {
      if (isDir) {
        if (store.explorer.expanded.has(node.path)) store.explorer.expanded.delete(node.path);
        else store.explorer.expanded.add(node.path);
        refresh();
      } else {
        actions.openFile(node.path);
      }
    },
  },
    isDir
      ? h('span', { class: 'caret' }, h('svg', { viewBox: '0 0 24 24', width: '9', height: '9', fill: 'currentColor' }, h('path', { d: 'M9 5l7 7-7 7z' })))
      : h('span', { class: 'caret' }),
    iconFor(node),
    h('span', { class: `name ${isDir ? 'dir' : ''}` }, isDir ? `${node.name}/` : node.name),
    isDir
      ? h('span', { class: 'count' }, `${fmtNum(node.fileCount)} files`)
      : h('span', { class: 'size' }, fmtBytes(node.size)),
  );
}
