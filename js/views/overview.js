// Repository overview: metadata, README, language mix, structure, quick actions.

import { h, clear, fmtBytes, fmtNum, fmtDate, timeAgo, qs } from '../utils.js';
import { fetchFileText } from '../github.js';
import { renderMarkdown } from '../markdown.js';
import { extGroup } from '../tree.js';

const LANG_COLORS = {
  JavaScript: '#f1e05a', TypeScript: '#3178c6', Python: '#3572A5', HTML: '#e34c26', CSS: '#563d7c',
  SCSS: '#c6538c', Shell: '#89e051', Go: '#00ADD8', Rust: '#dea584', Java: '#b07219',
  Ruby: '#701516', PHP: '#4F5D95', 'C++': '#f34b7d', C: '#555555', 'C#': '#178600',
  Swift: '#F05138', Kotlin: '#A97BFF', Dart: '#00B4AB', Vue: '#41b883', Svelte: '#ff3e00',
  Lua: '#000080', Haskell: '#5e5086', Elixir: '#6e4a7e', Clojure: '#db5855', Scala: '#c22d40',
  Jupyter: '#DA5B0B', 'Jupyter Notebook': '#DA5B0B', MDX: '#fcb32c', Dockerfile: '#384d54',
  Makefile: '#427819', Perl: '#0298c3', R: '#198CE7', Zig: '#ec915c', Nix: '#7e7eff',
};

export function langColor(name, index = 0) {
  const fallback = ['#38bdf8', '#a78bfa', '#34d399', '#fbbf24', '#f472b6', '#818cf8', '#22d3ee', '#fb923c'];
  return LANG_COLORS[name] || fallback[index % fallback.length];
}

export function renderOverview(container, store, actions) {
  const repo = store.repo;
  const meta = repo.meta;
  const stats = repo.stats;
  let cancelled = false;

  clear(container);
  const root = h('div', { class: 'panel-inner' });

  // ---- header with actions
  const head = h('div', { class: 'section-head' },
    h('div', {},
      h('h2', {}, 'Repository overview'),
      h('p', { class: 'muted small' }, `Analyzed ${fmtNum(stats.files)} files across ${fmtNum(stats.dirs)} folders.`),
    ),
    h('div', { class: 'repo-actions' },
      actionBtn('✦ Summarize Repository', 'primary', () => actions.summarize()),
      actionBtn('✧ Ask AI', '', () => actions.askAI('Give me a guided tour of this repository and where I should start reading.', { openPanel: true })),
      actionBtn('⚑ Suggest Improvements', '', () => actions.suggest()),
      actionBtn('↓ Export Report', 'ghost', () => actions.exportReport()),
    ),
  );
  root.appendChild(head);

  if (repo.treeTruncated) {
    root.appendChild(h('p', { class: 'hint-banner' },
      'This repository is very large, so the structure shown is a partial map. Visualizations and AI analysis use the files that were mapped.'));
  }

  const grid = h('div', { class: 'overview-grid' });

  // ---- README
  const readmeCard = h('div', { class: 'ov-card span-2' },
    h('div', { class: 'section-head', style: { marginBottom: '8px' } },
      h('h3', { style: { marginBottom: '0' } }, 'README'),
      h('span', { class: 'muted small', id: 'readme-state' }, ''),
    ),
    h('div', { class: 'md', id: 'readme-body' },
      h('div', { class: 'skeleton-bar', style: { width: '70%', margin: '6px 0' } }),
      h('div', { class: 'skeleton-bar', style: { width: '92%', margin: '6px 0' } }),
      h('div', { class: 'skeleton-bar', style: { width: '84%', margin: '6px 0' } }),
    ),
  );
  grid.appendChild(readmeCard);

  // ---- At a glance
  const glance = h('div', { class: 'ov-card' }, h('h3', {}, 'At a glance'));
  const kv = h('dl', { class: 'kv' });
  const rows = [
    ['Default branch', meta.default_branch || '—'],
    ['License', meta.license?.spdx_id || meta.license?.name || 'None declared'],
    ['Stars', fmtNum(meta.stargazers_count)],
    ['Forks', fmtNum(meta.forks_count)],
    ['Open issues', fmtNum(meta.open_issues_count)],
    ['Watchers', fmtNum(meta.subscribers_count ?? meta.watchers_count)],
    ['Repo size', fmtBytes((meta.size || 0) * 1024)],
    ['Updated', timeAgo(meta.pushed_at || meta.updated_at)],
    ['Created', fmtDate(meta.created_at)],
  ];
  for (const [k, v] of rows) kv.appendChild(h('div', {}, h('dt', {}, k), h('dd', {}, String(v))));
  glance.appendChild(kv);
  if (meta.homepage) {
    glance.appendChild(h('p', { style: { marginTop: '10px', fontSize: '12.5px' } },
      h('a', { href: meta.homepage, target: '_blank', rel: 'noopener noreferrer' }, meta.homepage)));
  }
  grid.appendChild(glance);

  // ---- Languages
  const langEntries = Object.entries(repo.languages || {}).sort((a, b) => b[1] - a[1]).filter(([, v]) => v > 0);
  const langCard = h('div', { class: 'ov-card' }, h('h3', {}, 'Language distribution'));
  if (langEntries.length) {
    const total = langEntries.reduce((s, [, v]) => s + v, 0);
    const bar = h('div', { class: 'lang-bar', title: `${langEntries.length} languages` });
    langEntries.slice(0, 8).forEach(([name, bytes], i) => {
      bar.appendChild(h('span', {
        style: { width: `${(bytes / total) * 100}%`, background: langColor(name, i) },
        title: `${name} — ${((bytes / total) * 100).toFixed(1)}%`,
      }));
    });
    const legend = h('div', { class: 'lang-legend' });
    const ul = h('ul', { style: { display: 'contents' } });
    langEntries.slice(0, 6).forEach(([name, bytes], i) => {
      ul.appendChild(h('li', {},
        h('span', { class: 'swatch', style: { background: langColor(name, i) } }),
        `${name} ${((bytes / total) * 100).toFixed(1)}%`,
      ));
    });
    legend.appendChild(ul);
    langCard.append(bar, legend);
  } else {
    langCard.appendChild(h('p', { class: 'muted small' }, 'GitHub reported no language breakdown for this repository.'));
  }
  grid.appendChild(langCard);

  // ---- Top-level structure
  const structureCard = h('div', { class: 'ov-card' }, h('h3', {}, 'Top-level structure'));
  const top = repo.root.children;
  if (!top.length) {
    structureCard.appendChild(h('p', { class: 'muted small' }, 'The repository root is empty.'));
  } else {
    const list = h('div', { class: 'mini-tree' });
    for (const node of top.slice(0, 16)) {
      if (node.type === 'dir') {
        list.appendChild(h('div', {},
          h('button', {
            class: 'link-btn',
            type: 'button',
            onclick: () => actions.revealDir(node.path),
            title: `Open ${node.path} in the tree`,
          }, `▸ ${node.name}/`),
          h('span', { class: 'muted' }, `  ${fmtNum(node.fileCount)} files · ${fmtBytes(node.totalSize)}`),
        ));
      } else {
        list.appendChild(h('div', {},
          h('button', {
            class: 'link-btn',
            type: 'button',
            onclick: () => actions.openFile(node.path),
            title: `Open ${node.path}`,
          }, `· ${node.name}`),
        ));
      }
    }
    if (top.length > 16) list.appendChild(h('div', { class: 'muted' }, `+${top.length - 16} more at root`));
    structureCard.appendChild(list);
  }
  grid.appendChild(structureCard);

  // ---- Largest files
  const largestCard = h('div', { class: 'ov-card' }, h('h3', {}, 'Largest files'));
  const largest = h('div', { class: 'mini-tree' });
  for (const file of stats.largest.slice(0, 10)) {
    largest.appendChild(h('div', {},
      h('button', { class: 'link-btn', type: 'button', onclick: () => actions.openFile(file.path), title: file.path },
        file.path.length > 46 ? `…${file.path.slice(-45)}` : file.path),
      h('span', { class: 'muted' }, `  ${fmtBytes(file.size)}`),
    ));
  }
  largestCard.appendChild(largest);
  grid.appendChild(largestCard);

  // ---- Existing AI summary preview
  if (store.summary) {
    const summaryCard = h('div', { class: 'ov-card span-2' },
      h('div', { class: 'section-head', style: { marginBottom: '6px' } },
        h('h3', { style: { marginBottom: 0 } }, 'AI summary'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => actions.showSummary() }, 'Open full summary')),
      h('p', { class: 'muted small' }, store.summary.slice(0, 360).replace(/[#*`>]/g, '').trim() + '…'),
    );
    grid.appendChild(summaryCard);
  }

  root.appendChild(grid);
  container.appendChild(root);

  // ---- load README
  loadReadme(store, actions, readmeCard, () => cancelled);

  return {
    destroy() { cancelled = true; },
  };
}

function actionBtn(label, kind, onClick) {
  return h('button', { class: `btn ${kind} small`, type: 'button', onclick: onClick }, label);
}

async function loadReadme(store, actions, card, isCancelled) {
  const repo = store.repo;
  const body = qs('#readme-body', card);
  const stateEl = qs('#readme-state', card);
  const readme = repo.files.find((f) => /^readme(\.[a-z0-9]+)?$/i.test(f.name) && !f.dir)
    || repo.files.find((f) => /^readme(\.[a-z0-9]+)?$/i.test(f.name))
    || repo.files.find((f) => /^(docs?\/)?(index|intro|getting-started)\.(md|mdx)$/i.test(f.path));

  if (!readme) {
    if (stateEl) stateEl.textContent = '';
    if (body) body.replaceChildren(h('p', { class: 'muted small' }, 'No README found at the repository root.'));
    return;
  }

  if (stateEl) stateEl.textContent = readme.path;
  try {
    const file = await fetchFileText(repo.owner, repo.name, repo.branch, readme.path);
    if (isCancelled()) return;
    const limit = 40_000;
    const text = file.text.length > limit ? `${file.text.slice(0, limit)}\n\n…README truncated…` : file.text;
    body.innerHTML = renderMarkdown(text, { onFileRef: (path, line) => actions.openFile(path, line) });
    if (file.text.length > limit) {
      body.appendChild(h('p', { class: 'muted small' }, h('button', {
        class: 'btn ghost small', type: 'button', onclick: () => actions.openFile(readme.path),
      }, 'Open full README')));
    }
  } catch (err) {
    if (isCancelled()) return;
    body.replaceChildren(h('p', { class: 'muted small' }, `Could not load the README: ${err.message}`));
  }
}
