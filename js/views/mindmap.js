// Interactive radial mind map: custom SVG, zoom/pan, collapse, search highlight.

import { h, s, clear, fmtBytes, fmtNum } from '../utils.js';
import { buildDisplayTree, extColor, extGroup } from '../tree.js';

export function createMindMap(container, store, actions) {
  const repo = store.repo;
  const collapsed = store.mindmapCollapsed instanceof Set ? store.mindmapCollapsed : (store.mindmapCollapsed = new Set());
  const view = { k: 1, x: 0, y: 0, dragging: false };
  let layout = null;
  let lastPointer = { x: 0, y: 0 };
  let disposed = false;

  clear(container);

  // ---------------- toolbar
  const searchInput = h('input', {
    type: 'search',
    placeholder: 'Highlight files…',
    spellcheck: 'false',
    'aria-label': 'Highlight nodes in the mind map',
  });
  const searchWrap = h('div', { class: 'search-field' },
    h('svg', { viewBox: '0 0 24 24', width: '13', height: '13', fill: 'none', stroke: 'currentColor', 'stroke-width': '2' },
      h('circle', { cx: '11', cy: '11', r: '7' }), h('path', { d: 'M20 20l-3.5-3.5' })),
    searchInput);

  const fitBtn = h('button', { class: 'btn ghost small', type: 'button' }, 'Fit');
  const foldBtn = h('button', { class: 'btn ghost small', type: 'button', title: 'Collapse every folder' }, 'Fold all');
  const hint = h('span', { class: 'viz-hint' }, 'Drag to pan · scroll to zoom · click a folder to expand');

  const toolbar = h('div', { class: 'viz-toolbar' }, searchWrap, fitBtn, foldBtn,
    h('span', { class: 'spacer' }), hint);

  // ---------------- svg
  const svg = s('svg', { class: 'mindmap', role: 'img', 'aria-label': 'Repository mind map' });
  const gRoot = s('g');
  const gLinks = s('g');
  const gNodes = s('g');
  gRoot.append(gLinks, gNodes);
  svg.appendChild(gRoot);

  const tooltip = h('div', { class: 'viz-tooltip hidden' });
  const wrap = h('div', { class: 'viz-wrap' }, toolbar, svg, tooltip);
  container.appendChild(wrap);

  // ---------------- layout
  function computeLayout() {
    const built = buildDisplayTree(repo.root, {
      collapsed,
      maxChildren: 14,
      maxNodes: 620,
      maxDepth: 12,
    });
    const tree = built.tree;

    let leaves = 0;
    const countLeaves = (node) => {
      if (node.type !== 'dir' || !node.children.length) { leaves += 1; return; }
      for (const child of node.children) countLeaves(child);
    };
    countLeaves(tree);

    const ringStep = leaves > 150 ? 48 : leaves > 90 ? 58 : leaves > 50 ? 70 : 86;
    const recs = [];
    const MAX_R = 1600;

    const walk = (node, parent, depth) => {
      const rec = { node, parent, depth, children: [] };
      if (parent) parent.children.push(rec);
      if (node.type !== 'dir' || !node.children.length) {
        rec.leaf = leafCounter++;
      } else {
        for (const child of node.children) walk(child, rec, depth + 1);
        rec.leaf = rec.children.length
          ? (rec.children[0].leaf + rec.children[rec.children.length - 1].leaf) / 2
          : leafCounter++;
      }
      rec.angle = ((rec.leaf + 0.5) / Math.max(1, leaves)) * Math.PI * 2 - Math.PI / 2;
      const radius = node.depth === 0 ? 0 : Math.min(MAX_R, 110 + (node.depth - 1) * ringStep);
      rec.x = Math.cos(rec.angle) * radius;
      rec.y = Math.sin(rec.angle) * radius;
      rec.r = nodeRadius(node);
      recs.push(rec);
      return rec;
    };
    let leafCounter = 0;
    walk(tree, null, 0);

    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const rec of recs) {
      minX = Math.min(minX, rec.x - 60);
      maxX = Math.max(maxX, rec.x + 60);
      minY = Math.min(minY, rec.y - 24);
      maxY = Math.max(maxY, rec.y + 24);
    }
    return { recs, leaves, minX, minY, maxX, maxY, truncated: built.truncated };
  }

  function render() {
    if (disposed) return;
    layout = computeLayout();
    const query = searchInput.value.trim().toLowerCase();

    const fragLinks = document.createDocumentFragment();
    const fragNodes = document.createDocumentFragment();

    for (const rec of layout.recs) {
      if (rec.parent) {
        const { x: px, y: py } = rec.parent;
        const { x: cx, y: cy } = rec;
        const mx = (px + cx) / 2;
        const my = (py + cy) / 2;
        fragLinks.appendChild(s('path', {
          class: 'link',
          d: `M${px.toFixed(1)},${py.toFixed(1)} Q${mx.toFixed(1)},${my.toFixed(1)} ${cx.toFixed(1)},${cy.toFixed(1)}`,
          'stroke-width': rec.depth === 1 ? 1.4 : 0.8,
          opacity: rec.depth <= 2 ? 0.85 : 0.45,
        }));
      }
    }

    for (const rec of layout.recs) {
      const node = rec.node;
      const isDir = node.type === 'dir';
      const isRoot = rec.depth === 0;
      const matched = query && node.path.toLowerCase().includes(query);
      const dimmed = query && !matched;
      const color = isRoot ? '#a78bfa' : isDir ? 'var(--accent)' : extColor(node.ext);
      const label = isRoot ? repo.name : isDir ? `${node.name}/` : node.name;

      const group = s('g', {
        class: `node ${matched ? 'match' : ''}`,
        opacity: dimmed ? 0.16 : 1,
        'data-path': node.path,
      });
      group.appendChild(s('title', {}, `${node.path || repo.name}${isDir ? '/' : ''}${node.size ? ` · ${fmtBytes(node.size)}` : ''}`));

      if (isRoot) {
        group.appendChild(s('circle', { cx: 0, cy: 0, r: rec.r + 7, fill: 'none', stroke: '#a78bfa', 'stroke-opacity': '0.28', 'stroke-dasharray': '3 6' }));
      }
      group.appendChild(s('circle', {
        cx: rec.x.toFixed(1),
        cy: rec.y.toFixed(1),
        r: rec.r,
        fill: color,
        opacity: node.type === 'more' ? 0.55 : 1,
      }));

      const showLabel = isRoot || isDir || layout.leaves <= 80 || matched;
      if (showLabel) {
        const dirOut = Math.cos(rec.angle) >= -0.15;
        group.appendChild(s('text', {
          x: (rec.x + (isRoot ? 0 : dirOut ? rec.r + 5 : -(rec.r + 5))).toFixed(1),
          y: (rec.y + 3.4).toFixed(1),
          'text-anchor': isRoot ? 'middle' : dirOut ? 'start' : 'end',
          class: `label ${isDir ? 'dir' : ''}`,
          opacity: dimmed ? 0.25 : 1,
          fill: matched ? 'var(--warn)' : undefined,
        }, label.length > 26 ? `${label.slice(0, 25)}…` : label));
      }

      group.addEventListener('pointerenter', () => {
        if (node.type === 'more') return;
        tooltip.textContent = '';
        tooltip.appendChild(h('div', {}, isRoot ? repo.full : node.path));
        tooltip.appendChild(h('div', { class: 'tt-meta' },
          isDir ? `${fmtNum(node.fileCount || 0)} files · ${fmtBytes(node.totalSize || 0)}` : `${fmtBytes(node.size)}`,
          node.ext ? ` · .${node.ext}` : ''));
        positionTooltip(lastPointer.x, lastPointer.y);
        tooltip.classList.remove('hidden');
      });
      group.addEventListener('pointerleave', () => tooltip.classList.add('hidden'));

      group.addEventListener('click', (event) => {
        event.stopPropagation();
        if (view.dragging) return;
        if (node.type === 'more') return;
        if (isRoot) { fit(); return; }
        if (isDir) {
          if (collapsed.has(node.path)) collapsed.delete(node.path);
          else collapsed.add(node.path);
          render();
          applyTransform();
        } else {
          actions.openFile(node.path);
        }
      });

      fragNodes.appendChild(group);
    }

    gLinks.replaceChildren(fragLinks);
    gNodes.replaceChildren(fragNodes);

    if (layout.truncated) {
      hint.textContent = `Showing a bounded map (${layout.recs.length} nodes) — scroll to zoom; click "Fit" to re-centre`;
    }
  }

  // ---------------- camera
  function applyTransform() {
    gRoot.setAttribute('transform', `translate(${view.x.toFixed(2)} ${view.y.toFixed(2)}) scale(${view.k.toFixed(4)})`);
  }

  function fit() {
    if (!layout) return;
    const w = svg.clientWidth || 800;
    const hgt = svg.clientHeight || 500;
    const bw = Math.max(60, layout.maxX - layout.minX);
    const bh = Math.max(60, layout.maxY - layout.minY);
    const k = Math.max(0.12, Math.min(1.5, Math.min(w / bw, hgt / bh) * 0.88));
    view.k = k;
    view.x = w / 2 - ((layout.minX + layout.maxX) / 2) * k;
    view.y = hgt / 2 - ((layout.minY + layout.maxY) / 2) * k;
    applyTransform();
  }

  function positionTooltip(px, py) {
    tooltip.style.left = `${px}px`;
    tooltip.style.top = `${py}px`;
  }

  // ---------------- events
  let dragStart = null;
  svg.addEventListener('pointerdown', (e) => {
    dragStart = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y, k: view.k };
    view.dragging = false;
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => {
    const rect = svg.getBoundingClientRect();
    lastPointer = { x: e.clientX - rect.left, y: e.clientY - rect.top };
    if (tooltip.classList.contains('hidden') === false) positionTooltip(lastPointer.x, lastPointer.y);
    if (!dragStart) return;
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    if (Math.abs(dx) + Math.abs(dy) > 4) {
      view.dragging = true;
      svg.classList.add('dragging');
    }
    view.x = dragStart.vx + dx;
    view.y = dragStart.vy + dy;
    applyTransform();
  });
  const endDrag = (e) => {
    if (dragStart && view.dragging) {
      // Suppress the click that follows a drag.
      setTimeout(() => { view.dragging = false; }, 0);
    } else {
      view.dragging = false;
    }
    svg.classList.remove('dragging');
    dragStart = null;
    try { svg.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
  };
  svg.addEventListener('pointerup', endDrag);
  svg.addEventListener('pointercancel', endDrag);

  svg.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = svg.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const factor = Math.exp(-e.deltaY * 0.0016);
    const next = Math.max(0.12, Math.min(5, view.k * factor));
    view.x = mx - (mx - view.x) * (next / view.k);
    view.y = my - (my - view.y) * (next / view.k);
    view.k = next;
    applyTransform();
  }, { passive: false });

  fitBtn.addEventListener('click', fit);
  foldBtn.addEventListener('click', () => {
    for (const node of repo.root.children) {
      if (node.type === 'dir') collapsed.add(node.path);
    }
    render();
    applyTransform();
  });

  let searchTimer = null;
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(render, 140);
  });

  const ro = typeof ResizeObserver !== 'undefined'
    ? new ResizeObserver(() => { if (layout) fit(); })
    : null;
  ro?.observe(svg);

  render();
  requestAnimationFrame(fit);

  return {
    destroy() {
      disposed = true;
      clearTimeout(searchTimer);
      ro?.disconnect();
      tooltip.remove();
    },
  };
}

function nodeRadius(node) {
  if (node.type === 'file') return 3.4;
  if (node.type === 'more') return 4;
  if (node.depth === 0) return 13;
  return Math.min(10, 4.6 + Math.log2((node.fileCount || 0) + 1) * 0.9);
}

export { extGroup };
