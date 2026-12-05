// Repository charts, computed from the real tree (no chart library).

import { h, s, clear, fmtBytes, fmtNum, pct } from '../utils.js';
import { extColor } from '../tree.js';
import { langColor } from './overview.js';

const numberFmt = new Intl.NumberFormat();

export function renderCharts(container, store) {
  const repo = store.repo;
  const stats = repo.stats;
  clear(container);

  const grid = h('div', { class: 'chart-grid' });

  // ---------------- complexity
  const score = stats.complexityScore;
  const complexity = h('section', { class: 'chart-card' },
    h('h3', {}, 'Repository complexity', h('span', {}, 'heuristic score')),
    h('div', { class: 'chart-body' },
      h('div', { class: 'kpi-row' },
        kpi(`${score}`, 'score / 100'),
        kpi(fmtNum(stats.files), 'files'),
        kpi(fmtNum(stats.dirs), 'folders'),
        kpi(String(stats.maxDepth), 'max depth'),
        kpi(stats.avgPath.toFixed(1), 'avg path len'),
      ),
      h('div', { class: 'bars', style: { marginTop: '12px' } },
        barRow('Complexity', score, 100, `${score}/100`, score > 70 ? 'var(--bad)' : score > 45 ? 'var(--warn)' : 'var(--good)'),
      ),
      h('p', { class: 'field-hint', style: { marginTop: '9px' } },
        'Score combines file count, directory depth, path length and branching. It describes size/complexity, not code quality.'),
    ),
  );
  grid.appendChild(complexity);

  // ---------------- languages
  const langEntries = Object.entries(repo.languages || {}).sort((a, b) => b[1] - a[1]).slice(0, 8);
  const langTotal = langEntries.reduce((sum, [, v]) => sum + v, 0);
  const languageCard = h('section', { class: 'chart-card' },
    h('h3', {}, 'Language distribution', h('span', {}, langEntries.length ? `${fmtBytes(langTotal)} total` : 'no data')),
    h('div', { class: 'chart-body' }),
  );
  if (langEntries.length) {
    languageCard.querySelector('.chart-body').appendChild(donutChart(
      langEntries.map(([name, bytes], i) => ({ label: name, value: bytes, color: langColor(name, i) })),
      fmtBytes(langTotal),
    ));
  } else {
    languageCard.querySelector('.chart-body').appendChild(h('p', { class: 'muted small' }, 'GitHub did not report a language breakdown.'));
  }
  grid.appendChild(languageCard);

  // ---------------- extensions
  const extEntries = [...stats.extCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12);
  const maxExt = extEntries[0]?.[1] || 1;
  const extCard = h('section', { class: 'chart-card' },
    h('h3', {}, 'File extensions', h('span', {}, `${stats.extCounts.size} distinct`)),
    h('div', { class: 'chart-body bars' },
      ...extEntries.map(([ext, count]) => barRow(
        ext === '(none)' ? 'no ext' : `.${ext}`,
        count, maxExt, fmtNum(count), ext === '(none)' ? '#64748b' : extColor(ext),
      )),
      extEntries.length ? null : h('p', { class: 'muted small' }, 'No files to chart.'),
    ),
  );
  grid.appendChild(extCard);

  // ---------------- files per directory
  const dirsByFiles = stats.topDirsByFiles;
  const maxDirFiles = dirsByFiles[0]?.files || 1;
  grid.appendChild(h('section', { class: 'chart-card' },
    h('h3', {}, 'Files per directory', h('span', {}, 'top folders')),
    h('div', { class: 'chart-body bars' },
      ...dirsByFiles.map((dir) => barRow(dir.path, dir.files, maxDirFiles, `${fmtNum(dir.files)}`)),
      dirsByFiles.length ? null : h('p', { class: 'muted small' }, 'No subdirectories.'),
    ),
  ));

  // ---------------- largest files
  const largest = stats.largest.slice(0, 10);
  const maxSize = largest[0]?.size || 1;
  const largestCard = h('section', { class: 'chart-card' },
    h('h3', {}, 'Largest files', h('span', {}, 'uncompressed')),
    h('div', { class: 'chart-body bars' }),
  );
  const largestBars = largestCard.querySelector('.bars');
  for (const file of largest) {
    const label = file.path.split('/').pop();
    largestBars.appendChild(barRow(label, file.size, maxSize, fmtBytes(file.size), '#38bdf8', file.path));
  }
  if (!largest.length) largestBars.appendChild(h('p', { class: 'muted small' }, 'No files.'));
  grid.appendChild(largestCard);

  // ---------------- directory sizes
  const dirsBySize = stats.topDirsBySize.slice(0, 10);
  const maxDirSize = dirsBySize[0]?.size || 1;
  grid.appendChild(h('section', { class: 'chart-card' },
    h('h3', {}, 'Directory sizes', h('span', {}, 'including children')),
    h('div', { class: 'chart-body bars' },
      ...dirsBySize.map((dir) => barRow(dir.path, dir.size, maxDirSize, fmtBytes(dir.size), '#a78bfa')),
      dirsBySize.length ? null : h('p', { class: 'muted small' }, 'No subdirectories.'),
    ),
  ));

  // ---------------- depth distribution
  const maxDepth = Math.max(1, stats.maxDepth);
  const depthRows = [];
  for (let d = 1; d <= maxDepth; d++) depthRows.push({ depth: d, count: stats.depthHist.get(d) || 0 });
  const maxDepthCount = Math.max(1, ...depthRows.map((r) => r.count));
  grid.appendChild(h('section', { class: 'chart-card' },
    h('h3', {}, 'File depth distribution', h('span', {}, 'levels below root')),
    h('div', { class: 'chart-body bars' },
      ...depthRows.map((r) => barRow(`depth ${r.depth}`, r.count, maxDepthCount, fmtNum(r.count), '#34d399')),
    ),
  ));

  // ---------------- totals
  grid.appendChild(h('section', { class: 'chart-card' },
    h('h3', {}, 'Repository totals', h('span', {}, 'from the file tree')),
    h('div', { class: 'chart-body' },
      h('div', { class: 'kpi-row' },
        kpi(fmtBytes(stats.totalSize), 'file bytes'),
        kpi(fmtBytes(stats.avgSize), 'avg file'),
        kpi(fmtBytes((repo.meta.size || 0) * 1024), 'git size'),
        kpi(fmtNum(repo.meta.stargazers_count), 'stars'),
      ),
      h('p', { class: 'field-hint', style: { marginTop: '9px' } },
        `GitHub reports ${numberFmt.format(repo.meta.size || 0)} KB of repository data; the file sizes above are the decoded contents of each mapped file.`),
    ),
  ));

  container.appendChild(grid);
}

function kpi(value, label) {
  return h('div', { class: 'kpi' }, h('b', {}, value), h('span', {}, label));
}

function barRow(label, value, max, valueLabel, color = null, title = '') {
  const width = Math.max(1.5, pct(value, max) * 100);
  return h('div', { class: 'bar-row', title: title || label },
    h('span', { class: 'label' }, label),
    h('span', { class: 'track' },
      h('span', { class: 'fill', style: { width: `${width}%`, background: color ? color : undefined } })),
    h('span', { class: 'val' }, valueLabel),
  );
}

function donutChart(entries, centerLabel) {
  const size = 152;
  const stroke = 17;
  const radius = (size - stroke) / 2 - 2;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * radius;
  const total = entries.reduce((sum, e) => sum + e.value, 0) || 1;

  const svg = s('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: 'donut', role: 'img', 'aria-label': 'Language distribution donut chart' });
  svg.appendChild(s('circle', { cx, cy, r: radius, fill: 'none', stroke: 'var(--panel-hi)', 'stroke-width': stroke }));

  let offset = 0;
  for (const entry of entries) {
    const len = (entry.value / total) * circumference;
    if (len <= 0) continue;
    const circle = s('circle', {
      cx, cy, r: radius, fill: 'none',
      stroke: entry.color,
      'stroke-width': stroke,
      'stroke-dasharray': `${Math.max(0.6, len - 1.2)} ${circumference}`,
      'stroke-dashoffset': -offset,
      transform: `rotate(-90 ${cx} ${cy})`,
    });
    circle.appendChild(s('title', {}, `${entry.label}: ${((entry.value / total) * 100).toFixed(1)}%`));
    svg.appendChild(circle);
    offset += len;
  }

  svg.appendChild(s('text', {
    x: cx, y: cy - 2, 'text-anchor': 'middle', 'font-size': '13', fill: 'var(--text)', 'font-weight': '600',
  }, centerLabel));
  svg.appendChild(s('text', {
    x: cx, y: cy + 15, 'text-anchor': 'middle', 'font-size': '9', fill: 'var(--faint)', 'letter-spacing': '0.08em',
  }, 'TOTAL BYTES'));

  const legend = h('div', { class: 'donut-legend' });
  for (const entry of entries) {
    legend.appendChild(h('div', {},
      h('span', { class: 'swatch', style: { background: entry.color } }),
      h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.label),
      h('span', { class: 'pct' }, `${((entry.value / total) * 100).toFixed(1)}%`),
    ));
  }

  return h('div', { class: 'donut-wrap' }, svg, legend);
}
