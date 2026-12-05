// Repository context building: file ranking, retrieval, repo maps, bounded loading.

import { fetchFileText } from './github.js';
import { fmtBytes, extOf, baseName } from './utils.js';

const TEXT_EXTS = new Set([
  'js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs', 'vue', 'svelte', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'kts',
  'c', 'h', 'cpp', 'cc', 'hpp', 'cs', 'php', 'swift', 'scala', 'dart', 'lua', 'pl', 'r', 'jl', 'ex', 'exs',
  'clj', 'hs', 'sol', 'zig', 'nim', 'sh', 'bash', 'zsh', 'fish', 'ps1', 'bat',
  'html', 'htm', 'xml', 'svg', 'md', 'mdx', 'rst', 'txt', 'adoc', 'css', 'scss', 'sass', 'less', 'styl',
  'json', 'jsonc', 'yml', 'yaml', 'toml', 'ini', 'cfg', 'conf', 'env', 'properties', 'gradle', 'lock',
  'sql', 'graphql', 'gql', 'proto', 'dockerfile', 'makefile', 'tf', 'hcl', 'nix', 'cmake', 'bzl', 'bat',
]);

const SPECIAL_FILES = /^(dockerfile|makefile|procfile|gemfile|rakefile|brewfile|justfile|license|licence|notice|readme|codeowners|\.gitignore|\.dockerignore|\.npmrc|\.nvmrc|\.editorconfig|\.env\.example|\.env\.sample)$/i;

const SKIP_DIR = /(^|\/)(node_modules|bower_components|vendor|dist|build|out|coverage|\.next|\.nuxt|\.svelte-kit|\.git|\.cache|__pycache__|\.venv|venv|target|bin|obj|Pods|DerivedData|\.idea|\.vscode-test)(\/|$)/i;
const SKIP_FILE = /(\.min\.(js|css)|\.map|\.lock$|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$|\.snap$|\.generated\.|\.d\.ts$)/i;

const MANIFESTS = new Set([
  'package.json', 'pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'pipfile', 'poetry.lock',
  'cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'settings.gradle', 'composer.json',
  'gemfile', 'gemspec', 'pubspec.yaml', 'mix.exs', 'project.clj', 'deno.json', 'bun.lockb', 'vcpkg.json',
  'package.swift', 'cmakelists.txt', 'makefile', 'justfile',
]);

const CONFIG_RE = /(^|\/)(tsconfig[^/]*\.json|jsconfig\.json|vite\.config\.[cm]?[jt]s|next\.config\.[cm]?[jt]s|nuxt\.config\.\w+|svelte\.config\.\w+|webpack\.config\.[cm]?[jt]s|rollup\.config\.[cm]?[jt]s|esbuild\.config\.[cm]?[jt]s|astro\.config\.\w+|tailwind\.config\.[cm]?[jt]s|postcss\.config\.\w+|babel\.config\.\w+|\.eslintrc[^/]*|eslint\.config\.\w+|\.prettierrc[^/]*|dockerfile|docker-compose\.ya?ml|\.github\/workflows\/.+\.ya?ml|nginx\.conf|\.env\.example|\.env\.sample)$/i;

const ENTRY_RE = /(^|\/)(index|main|app|server|bootstrap|cli|entry|program|init)\.(js|jsx|ts|tsx|mjs|cjs|py|rb|go|rs|java|kt|php|cs|swift|c|cpp|lua)$/i;

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'are', 'was', 'were', 'does', 'do',
  'how', 'what', 'where', 'which', 'when', 'why', 'who', 'can', 'could', 'should', 'would', 'you', 'your',
  'its', 'their', 'them', 'they', 'there', 'here', 'about', 'into', 'over', 'under', 'between', 'through',
  'explain', 'tell', 'show', 'give', 'help', 'please', 'code', 'file', 'files', 'project', 'repository',
  'repo', 'work', 'works', 'used', 'using', 'use', 'any', 'all', 'some', 'more', 'most', 'not', 'but',
  'system', 'part', 'thing', 'things', 'like', 'need', 'want', 'make', 'made', 'get', 'set', 'handle', 'handles',
]);

export function isTextFile(path) {
  const name = baseName(path);
  if (SPECIAL_FILES.test(name)) return true;
  if (/^\.env/.test(name)) return true;
  return TEXT_EXTS.has(extOf(path));
}

export function isAnalyzable(file) {
  if (!file || file.type === 'dir') return false;
  if (SKIP_DIR.test(file.path)) return false;
  if (SKIP_FILE.test(file.name || file.path)) return false;
  if (file.size > 160_000) return false;
  return isTextFile(file.path);
}

/** Heuristic importance score used to pick the files worth reading. */
export function keyFileScore(file) {
  if (!isAnalyzable(file)) return -1;
  const name = (file.name || '').toLowerCase();
  const path = file.path.toLowerCase();
  let score = 0;

  if (/^readme(\.[a-z]+)?$/.test(name)) score += 60;
  if (MANIFESTS.has(name)) score += 46;
  if (name === 'go.sum' || name === 'cargo.lock') score += 4;
  if (CONFIG_RE.test(path)) score += 30;
  if (ENTRY_RE.test(path)) score += 34;
  if (/(^|\/)(docs?|documentation)\//.test(path) && /\.(md|mdx|rst|txt)$/.test(name)) score += 12;
  if (/^(contributing|architecture|design|security|changelog)/i.test(name)) score += 14;
  if (/\.(md|mdx)$/.test(name) && !file.dir) score += 8;

  const depth = file.path.split('/').length - 1;
  score += Math.max(0, 10 - depth * 2);
  if (/(^|\/)(src|lib|app|core|packages|internal|cmd|pkg)\//.test(path)) score += 8;
  if (/(^|\/)(test|tests|spec|__tests__|e2e|cypress)\//.test(path)) score -= 10;
  if (/\.(test|spec)\.\w+$/.test(name)) score -= 8;
  if (/\.(js|ts|tsx|jsx|py|go|rs|java|rb|php|cs|c|cpp|kt|swift)$/.test(name)) score += 7;
  if (/\.d\.ts$/.test(name)) score -= 20;
  if (/^(license|licence|notice)/i.test(name)) score -= 6;
  if (file.size < 40) score -= 8;
  if (file.size > 60_000) score -= 6;
  return score;
}

export function selectKeyFiles(files, { limit = 14 } = {}) {
  const scored = files
    .map((file) => ({ file, score: keyFileScore(file) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.file.size - a.file.size);

  const chosen = [];
  const perDir = new Map();
  for (const { file } of scored) {
    if (chosen.length >= limit) break;
    const top = file.path.split('/')[0];
    const count = perDir.get(top) || 0;
    if (count >= Math.max(2, Math.ceil(limit / 3))) continue;
    perDir.set(top, count + 1);
    chosen.push(file);
  }
  // Backfill if diversity limits left us short.
  for (const { file } of scored) {
    if (chosen.length >= limit) break;
    if (!chosen.includes(file)) chosen.push(file);
  }
  return chosen;
}

/** Compact directory map, bounded by characters. */
export function buildRepoMap(root, { maxChars = 9000 } = {}) {
  const lines = [];
  let chars = 0;
  const push = (text) => {
    if (chars + text.length > maxChars) return false;
    lines.push(text);
    chars += text.length + 1;
    return true;
  };

  push(`${root.name || 'root'}/  (${root.fileCount || 0} files, ${fmtBytes(root.totalSize || 0)})`);

  let budgetNodes = 900;
  const walk = (node, depth) => {
    if (budgetNodes <= 0) return;
    const indent = '  '.repeat(depth);
    for (const child of node.children) {
      if (budgetNodes <= 0) return;
      budgetNodes -= 1;
      const label = child.type === 'dir'
        ? `${indent}${child.name}/  (${child.fileCount} files)`
        : `${indent}${child.name}`;
      if (!push(label)) return;
      if (child.type === 'dir' && depth < 5) walk(child, depth + 1);
    }
  };
  walk(root, 1);
  if (budgetNodes <= 0 || chars >= maxChars) push('… (map truncated)');
  return lines.join('\n');
}

function tokenize(text) {
  return String(text || '')
    .toLowerCase()
    .split(/[^a-z0-9_$]+/)
    .filter((t) => t.length > 2 && !STOPWORDS.has(t));
}

/** Pick files that likely contain the answer to a question. */
export function retrieveFiles(files, question, { limit = 6 } = {}) {
  const query = String(question || '');
  const tokens = [...new Set(tokenize(query))];
  const explicit = [];

  // Explicit path mentions such as src/auth.ts
  const pathMatches = query.match(/[\w@][\w./@-]*\.[A-Za-z0-9]{1,8}/g) || [];
  for (const candidate of pathMatches) {
    const normalized = candidate.replace(/^\.\//, '').replace(/:\d+(-\d+)?$/, '').toLowerCase();
    const found = files.find((f) => f.path.toLowerCase() === normalized)
      || files.find((f) => f.path.toLowerCase().endsWith(`/${normalized}`))
      || files.find((f) => f.name.toLowerCase() === normalized);
    if (found && !explicit.includes(found)) explicit.push(found);
  }

  const scored = [];
  for (const file of files) {
    if (!isAnalyzable(file)) continue;
    const path = file.path.toLowerCase();
    const name = (file.name || '').toLowerCase();
    let score = 0;
    for (const token of tokens) {
      if (name.includes(token)) score += 12;
      else if (path.includes(token)) score += 6;
      if (path.split('/').some((seg) => seg === token)) score += 4;
    }
    if (/^readme/.test(name)) score += tokens.some((t) => ['overview', 'purpose', 'project', 'start', 'run', 'install'].includes(t)) ? 18 : 5;
    if (MANIFESTS.has(name)) score += 6;
    if (ENTRY_RE.test(path)) score += 5;
    if (score > 0) scored.push({ file, score });
  }

  scored.sort((a, b) => b.score - a.score || a.file.path.localeCompare(b.file.path));
  const picked = [];
  for (const file of explicit) { if (picked.length < limit) picked.push(file); }
  for (const entry of scored) {
    if (picked.length >= limit) break;
    if (!picked.includes(entry.file)) picked.push(entry.file);
  }
  if (!picked.length) picked.push(...selectKeyFiles(files, { limit }).slice(0, limit));
  return picked;
}

/** Fetch and bound file contents with a concurrency limit. */
export async function loadContextFiles(store, paths, {
  perFileChars = 4200,
  totalChars = 26_000,
  onProgress,
  signal,
  concurrency = 3,
} = {}) {
  const repo = store.repo;
  const queue = paths.filter(isTextFile);
  const results = [];
  let usedChars = 0;
  let index = 0;

  const worker = async () => {
    while (index < queue.length) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      if (usedChars >= totalChars) return;
      const position = index++;
      const path = queue[position];
      try {
        const file = await fetchFileText(repo.owner, repo.name, repo.branch, path, { signal });
        if (signal?.aborted) return;
        const remaining = totalChars - usedChars;
        const cap = Math.max(600, Math.min(perFileChars, remaining));
        let text = file.text;
        let truncated = false;
        if (text.length > cap) {
          text = text.slice(0, cap);
          const lastNewline = text.lastIndexOf('\n');
          if (lastNewline > cap * 0.7) text = text.slice(0, lastNewline);
          truncated = true;
        }
        usedChars += text.length;
        results.push({
          path,
          text,
          totalLines: file.text.split('\n').length,
          shownLines: text.split('\n').length,
          truncated,
          size: file.size,
        });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        // Skip files we cannot read; context is best-effort.
      }
      if (onProgress) onProgress(`Reading ${Math.min(index, queue.length)}/${queue.length} files…`);
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
  // Preserve requested order.
  results.sort((a, b) => paths.indexOf(a.path) - paths.indexOf(b.path));
  return results;
}

export function numberLines(text, { maxChars = 6000 } = {}) {
  const clipped = text.length > maxChars ? text.slice(0, maxChars) : text;
  return clipped
    .split('\n')
    .map((line, i) => `${String(i + 1).padStart(4, ' ')}| ${line}`)
    .join('\n');
}

export function formatFileBlock(file, { numbered = true, maxChars = 6000 } = {}) {
  const body = numbered ? numberLines(file.text, { maxChars }) : file.text.slice(0, maxChars);
  const note = file.truncated ? ` (truncated — ${file.totalLines} lines total)` : '';
  return `### FILE: ${file.path}${note}\n\`\`\`\n${body}\n\`\`\``;
}

export function repoFacts(repo) {
  const meta = repo.meta || {};
  const langs = Object.entries(repo.languages || {})
    .sort((a, b) => b[1] - a[1]).slice(0, 6)
    .map(([name, bytes]) => `${name} (${fmtBytes(bytes)})`).join(', ');
  return [
    `Repository: ${repo.full}`,
    `Description: ${meta.description || '(none provided)'}`,
    `Default branch: ${repo.branch}`,
    `Primary language: ${meta.language || 'unknown'}`,
    `Languages by bytes: ${langs || 'not reported'}`,
    `Stars: ${meta.stargazers_count ?? 0} · Forks: ${meta.forks_count ?? 0} · Open issues: ${meta.open_issues_count ?? 0}`,
    `License: ${meta.license?.spdx_id || meta.license?.name || 'none declared'}`,
    `Topics: ${(meta.topics || []).join(', ') || 'none'}`,
    `Files mapped: ${repo.stats.files} · Folders: ${repo.stats.dirs} · Total file bytes: ${fmtBytes(repo.stats.totalSize)}`,
    `Partial tree (very large repo): ${repo.treeTruncated ? 'yes' : 'no'}`,
  ].join('\n');
}

/** Cheap local static signals used to ground improvement suggestions in real code. */
export function scanSignals(files) {
  const patterns = [
    { re: /\beval\s*\(/g, label: 'eval() usage' },
    { re: /new\s+Function\s*\(/g, label: 'dynamic Function constructor' },
    { re: /\.innerHTML\s*=/g, label: 'innerHTML assignment' },
    { re: /dangerouslySetInnerHTML/g, label: 'React dangerouslySetInnerHTML' },
    { re: /child_process\.(exec|execSync)\s*\(/g, label: 'shell execution via child_process' },
    { re: /(api[_-]?key|apikey|secret|password|access[_-]?token)\s*[:=]\s*['"][A-Za-z0-9_\-/.+=]{16,}['"]/gi, label: 'possible hardcoded credential' },
    { re: /http:\/\/(?!localhost|127\.0\.0\.1)/g, label: 'plain HTTP URL' },
    { re: /console\.(log|debug)\s*\(/g, label: 'console logging' },
    { re: /\b(?:TODO|FIXME|HACK|XXX)\b/g, label: 'TODO/FIXME marker' },
    { re: /:\s*any\b|\bas\s+any\b/g, label: 'TypeScript any' },
    { re: /\bvar\s+[A-Za-z_$]/g, label: 'var declaration' },
    { re: /\bexcept\s*:\s*$/gm, label: 'bare except (Python)' },
  ];

  const signals = [];
  for (const file of files) {
    const lines = file.text.split('\n');
    for (const { re, label } of patterns) {
      re.lastIndex = 0;
      let match;
      let count = 0;
      while ((match = re.exec(file.text)) !== null && count < 3) {
        const line = file.text.slice(0, match.index).split('\n').length;
        signals.push({ file: file.path, line, label, snippet: (lines[line - 1] || '').trim().slice(0, 160) });
        count += 1;
        if (re.lastIndex === match.index) re.lastIndex += 1;
      }
    }
  }
  return signals.slice(0, 40);
}

export { tokenize };
