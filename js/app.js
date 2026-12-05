// Copro / RepoMind — application controller.

import {
  qs, qsa, h, clear, parseRepoInput, toast, storage, downloadFile, copyText,
  fmtBytes, fmtNum, timeAgo,
} from './utils.js';
import {
  loadRepository, setAuthToken, onRateChange, formatRate, rate, clearApiCache,
} from './github.js';
import { buildTree, flattenFiles, computeStats } from './tree.js';
import { renderOverview } from './views/overview.js';
import { createTreeView } from './views/tree-view.js';
import { createMindMap } from './views/mindmap.js';
import { createGalaxy } from './views/galaxy.js';
import { renderCharts } from './views/charts.js';
import { createViewer } from './views/viewer.js';
import {
  getSettings, saveSettings, getAIConfig, isAIConfigured, testConnection,
} from './ai.js';
import { summarizeRepository, suggestImprovements, askQuestion, findingsToMarkdown } from './analysis.js';
import { renderMarkdown } from './markdown.js';

const VIEWS = ['overview', 'tree', 'mindmap', 'galaxy', 'charts'];
const RECENT_KEY = 'copro.recent.v1';

const state = {
  repo: null,
  pathSet: null,
  view: 'overview',
  filePath: null,
  summary: null,
  summaryMeta: '',
  suggestions: null,
  suggestionFilter: 'all',
  chat: [],
  chatBusy: false,
  suggestBusy: false,
  summaryBusy: false,
  aiOpen: false,
  aiScopePath: null,
  explorer: { query: '', filter: 'all', expanded: new Set() },
  mindmapCollapsed: new Set(),
  loadAbort: null,
  chatAbort: null,
  summaryAbort: null,
};

const systemTheme = window.matchMedia('(prefers-color-scheme: light)');
let activeView = null;
let galaxyToken = 0;
let viewer = null;

// ============================================================ bootstrap
function init() {
  const settings = getSettings();
  setAuthToken(settings.githubToken);
  applyTheme(settings.theme);
  syncAIStatus();
  renderRecent();
  renderQuickPrompts();
  renderChat();
  wireEvents();
  onRateChange(updateRateChip);
  updateRateChip(rate);

  const { repo, view } = parseHash();
  if (repo) {
    setRepoInputs(repo);
    loadRepo(repo, { view });
  }
}

function wireEvents() {
  // Repository forms
  for (const id of ['#repo-form-top', '#repo-form-hero']) {
    const form = qs(id);
    if (!form) continue;
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const input = form.querySelector('.repo-input');
      loadRepo(input.value);
    });
  }

  for (const btn of qsa('[data-repo]')) {
    btn.addEventListener('click', () => {
      const full = btn.dataset.repo;
      setRepoInputs(full);
      loadRepo(full);
    });
  }

  qs('#error-dismiss').addEventListener('click', hideError);

  // Tabs
  for (const tab of qsa('.tab[data-view]')) {
    tab.addEventListener('click', () => setView(tab.dataset.view));
  }

  // Theme + settings
  qs('#theme-btn').addEventListener('click', toggleTheme);
  qs('#settings-btn').addEventListener('click', openSettings);
  qs('#ai-note-settings').addEventListener('click', openSettings);
  qs('#save-settings').addEventListener('click', saveSettingsFromForm);
  qs('#clear-cache').addEventListener('click', () => {
    clearApiCache();
    updateCacheInfo();
    toast('Cached GitHub data cleared.', 'success');
  });
  qs('#ai-forget').addEventListener('click', () => {
    qs('#ai-key').value = '';
    saveSettings({ ai: { key: '' } });
    syncAIStatus();
    qs('#ai-test-result').textContent = 'Key removed.';
    toast('AI key removed from this browser.', 'info');
  });
  qs('#ai-test').addEventListener('click', runConnectionTest);

  for (const btn of qsa('[data-close]')) {
    btn.addEventListener('click', () => btn.closest('dialog')?.close());
  }

  // Rate chip
  qs('#rate-chip').addEventListener('click', () => {
    const reset = rate.reset ? new Date(rate.reset).toLocaleTimeString() : 'unknown';
    toast(`GitHub API: ${rate.remaining ?? '—'} of ${rate.limit ?? '—'} requests left. Resets ${reset}. A read-only token in Settings gives 5,000/hour.`, 'info', 6500);
  });

  // AI panel
  qs('#ai-open-btn').addEventListener('click', () => openAI(true));
  qs('#ai-close').addEventListener('click', closeAI);
  qs('#ai-clear').addEventListener('click', () => {
    if (state.chatAbort) state.chatAbort.abort();
    state.chat = [];
    renderChat();
    toast('Conversation cleared.', 'info');
  });
  qs('#ai-form').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = qs('#ai-input');
    const question = input.value.trim();
    if (!question) return;
    if (state.chatBusy) { toast('Wait for the current answer to finish.', 'info'); return; }
    input.value = '';
    askAI(question);
  });
  qs('#ai-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      qs('#ai-form').requestSubmit();
    }
  });

  // Summary + suggestion dialogs
  qs('#summary-copy').addEventListener('click', async () => {
    if (!state.summary) { toast('No summary to copy yet.', 'info'); return; }
    toast(await copyText(state.summary) ? 'Summary copied as Markdown.' : 'Copy failed.', 'info');
  });
  qs('#summary-download').addEventListener('click', () => {
    if (!state.summary) { toast('No summary to download yet.', 'info'); return; }
    const { owner, name } = state.repo;
    downloadFile(`copro-${owner}-${name}-summary.md`,
      `# ${state.repo.full} — repository summary\n\n${state.summary}\n`);
  });
  qs('#summary-rerun').addEventListener('click', runSummary);

  qs('#suggestions-download').addEventListener('click', () => {
    if (!state.suggestions?.length) { toast('No suggestions to download yet.', 'info'); return; }
    const { owner, name } = state.repo;
    downloadFile(`copro-${owner}-${name}-improvements.md`,
      `# ${state.repo.full} — improvement suggestions\n\n${findingsToMarkdown(state.suggestions)}\n`);
  });
  qs('#suggestions-rerun').addEventListener('click', runSuggestions);
  qs('#summary-dialog').addEventListener('close', () => state.summaryAbort?.abort());

  // File links inside rendered Markdown
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target.closest('a.file-link') : null;
    if (!target) return;
    e.preventDefault();
    const path = target.dataset.file;
    const line = Number(target.dataset.line) || null;
    if (!path || !state.repo) return;
    if (state.pathSet && !state.pathSet.has(path)) {
      toast(`“${path}” is not in the mapped repository tree.`, 'info');
      return;
    }
    actions.openFile(path, line);
  });

  // Brand → landing
  qs('#brand-link').addEventListener('click', (e) => {
    e.preventDefault();
    goHome();
  });

  // Routing
  window.addEventListener('hashchange', onHashChange);

  // Keyboard shortcuts
  document.addEventListener('keydown', onKeyDown);

  systemTheme.addEventListener('change', () => {
    if (getSettings().theme === 'system') applyTheme('system');
  });
}

// ============================================================ repository loading
async function loadRepo(rawInput, { view = 'overview' } = {}) {
  let parsed;
  try {
    parsed = parseRepoInput(rawInput);
  } catch (err) {
    showError('Invalid repository URL', err.message, 'Paste something like https://github.com/owner/repository');
    return;
  }

  if (state.loadAbort) state.loadAbort.abort();
  const controller = new AbortController();
  state.loadAbort = controller;

  // Reset per-repository UI state.
  if (state.chatAbort) state.chatAbort.abort();
  state.repo = null;
  state.chat = [];
  state.summary = null;
  state.summaryMeta = '';
  state.suggestions = null;
  state.aiScopePath = null;
  updateScopeChip();
  for (const dlg of qsa('dialog[open]')) dlg.close();
  closeAI();
  hideError();
  setRepoInputs(parsed.full);
  setLoadBusy(true);

  qs('#landing').hidden = true;
  qs('#workspace').hidden = false;
  qs('#panels').hidden = true;

  const bar = qs('#repo-bar');
  clear(bar);
  const progress = h('p', { class: 'repo-desc' }, 'Fetching repository metadata…');
  bar.appendChild(h('div', { class: 'repo-head' },
    h('div', { class: 'repo-avatar', style: { display: 'grid', placeItems: 'center' } }, h('span', { class: 'spinner' })),
    h('div', { class: 'repo-title-wrap' },
      h('div', { class: 'repo-title' }, `${parsed.owner}/`, parsed.name),
      progress,
    ),
    h('div', { class: 'repo-tags' }, h('span', { class: 'tag' }, 'public GitHub API')),
  ));

  try {
    const data = await loadRepository({
      owner: parsed.owner,
      name: parsed.name,
      signal: controller.signal,
      onProgress: (msg) => { progress.textContent = msg; },
    });
    if (controller.signal.aborted) return;

    const root = buildTree(data.entries, data.name);
    const files = flattenFiles(root);
    const stats = computeStats(root, files);

    state.repo = { ...data, root, files, stats };
    state.pathSet = new Set(files.map((f) => f.path));
    state.explorer = {
      query: '',
      filter: 'all',
      expanded: new Set(root.children.filter((c) => c.type === 'dir').slice(0, 14).map((c) => c.path)),
    };
    state.mindmapCollapsed = new Set();
    state.view = VIEWS.includes(view) ? view : 'overview';

    renderRepoBar();
    renderChat();
    qs('#panels').hidden = false;
    setView(state.view, { updateHash: false });

    saveRecent(parsed.full);
    document.title = `${parsed.owner}/${parsed.name} — Copro`;
    history.replaceState(null, '', `#repo=${encodeURIComponent(parsed.full)}&view=${state.view}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });

    if (data.treeTruncated) {
      toast('This repository is very large — showing a partial but real file map.', 'info', 6000);
    }
  } catch (err) {
    if (err.name === 'AbortError') return;
    state.repo = null;
    qs('#workspace').hidden = true;
    qs('#landing').hidden = false;
    clear(bar);
    showError(
      err.code === 'not-found' ? 'Repository not found'
        : err.code === 'rate-limit' ? 'GitHub rate limit reached'
        : err.code === 'unauthorized' ? 'GitHub token rejected'
        : 'Could not load that repository',
      err.message,
      err.hint,
    );
  } finally {
    if (!controller.signal.aborted) setLoadBusy(false);
  }
}

function renderRepoBar() {
  const repo = state.repo;
  const bar = qs('#repo-bar');
  clear(bar);
  if (!repo) return;
  const meta = repo.meta;

  const tags = h('div', { class: 'repo-tags' });
  if (meta.language) {
    tags.appendChild(h('span', { class: 'tag' },
      h('span', { class: 'swatch', style: { background: 'var(--accent)' } }), meta.language));
  }
  if (meta.license?.spdx_id) tags.appendChild(h('span', { class: 'tag' }, meta.license.spdx_id));
  tags.appendChild(h('span', { class: 'tag' }, `branch: ${repo.branch}`));
  tags.appendChild(h('span', { class: 'tag' }, `updated ${timeAgo(meta.pushed_at)}`));
  if (repo.treeTruncated) {
    tags.appendChild(h('span', {
      class: 'tag',
      style: { color: 'var(--warn)', borderColor: 'color-mix(in srgb, var(--warn) 45%, transparent)' },
      title: 'GitHub truncated the tree; Copro mapped directories with a bounded number of requests.',
    }, 'partial tree'));
  }

  const head = h('div', { class: 'repo-head' },
    meta.owner?.avatar_url
      ? h('img', {
        class: 'repo-avatar', src: meta.owner.avatar_url, alt: '', loading: 'lazy',
        onerror: (e) => { e.target.style.display = 'none'; },
      })
      : null,
    h('div', { class: 'repo-title-wrap' },
      h('div', { class: 'repo-title' },
        h('a', { class: 'owner', href: meta.html_url, target: '_blank', rel: 'noopener noreferrer' }, `${repo.owner}/`),
        h('span', {}, repo.name),
      ),
      h('p', { class: 'repo-desc' }, meta.description || 'No description provided.'),
      tags,
    ),
    h('div', { class: 'repo-actions' },
      h('button', { class: 'btn primary small', type: 'button', onclick: () => runSummary() }, '✦ Summarize'),
      h('button', { class: 'btn small', type: 'button', onclick: () => openAI(true) }, '✧ Ask AI'),
      h('button', { class: 'btn small', type: 'button', onclick: () => runSuggestions() }, '⚑ Suggest improvements'),
      h('button', { class: 'btn ghost small', type: 'button', onclick: exportReport }, '↓ Export report'),
      h('a', {
        class: 'btn ghost small', href: meta.html_url, target: '_blank', rel: 'noopener noreferrer',
      }, 'GitHub ↗'),
    ),
  );

  const stats = h('dl', { class: 'stat-grid' });
  const items = [
    ['Files', fmtNum(repo.stats.files)],
    ['Folders', fmtNum(repo.stats.dirs)],
    ['Mapped size', fmtBytes(repo.stats.totalSize)],
    ['Max depth', String(repo.stats.maxDepth)],
    ['Complexity', `${repo.stats.complexityScore}/100`],
    ['Stars', fmtNum(meta.stargazers_count)],
    ['Forks', fmtNum(meta.forks_count)],
    ['Open issues', fmtNum(meta.open_issues_count)],
  ];
  for (const [label, value] of items) {
    stats.appendChild(h('div', { class: 'stat' }, h('dt', {}, label), h('dd', {}, value)));
  }

  bar.append(head, stats);
}

// ============================================================ views & routing
function setView(view, { updateHash = true } = {}) {
  if (!state.repo) return;
  const next = VIEWS.includes(view) ? view : 'overview';
  state.view = next;

  for (const tab of qsa('.tab[data-view]')) {
    const on = tab.dataset.view === next;
    tab.classList.toggle('active', on);
    tab.setAttribute('aria-selected', String(on));
  }
  for (const panel of qsa('.panel')) {
    const on = panel.dataset.panel === next;
    panel.classList.toggle('active', on);
    panel.hidden = !on;
  }

  renderView();
  if (updateHash) history.replaceState(null, '', `#repo=${encodeURIComponent(state.repo.full)}&view=${next}`);
}

function renderView() {
  if (!state.repo) return;
  try { activeView?.destroy?.(); } catch { /* ignore */ }
  activeView = null;
  galaxyToken += 1;
  const token = galaxyToken;
  const panel = qs(`#view-${state.view}`);
  if (!panel) return;

  if (state.view === 'overview') {
    activeView = renderOverview(panel, state, actions);
  } else if (state.view === 'tree') {
    activeView = createTreeView(panel, state, actions);
  } else if (state.view === 'mindmap') {
    activeView = createMindMap(panel, state, actions);
  } else if (state.view === 'charts') {
    renderCharts(panel, state);
  } else if (state.view === 'galaxy') {
    clear(panel);
    panel.appendChild(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), 'Loading the 3D engine…'));
    createGalaxy(panel, state, actions).then((instance) => {
      if (token !== galaxyToken) instance.destroy();
      else activeView = instance;
    }).catch((err) => {
      if (token !== galaxyToken) return;
      clear(panel);
      panel.appendChild(h('div', { class: 'empty' },
        h('p', {}, 'The 3D view could not start.'),
        h('p', { class: 'muted small' }, err?.message || 'Unknown error.'),
        h('button', {
          class: 'btn ghost small', type: 'button',
          onclick: () => setView('mindmap'),
        }, 'Open the mind map instead')));
    });
  }
}

function parseHash() {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  return { repo: params.get('repo') || '', view: params.get('view') || 'overview' };
}

async function onHashChange() {
  const { repo, view } = parseHash();
  if (!repo) { if (state.repo) goHome(); return; }
  if (!state.repo) { setRepoInputs(repo); loadRepo(repo, { view }); return; }
  if (repo.toLowerCase() !== state.repo.full.toLowerCase()) {
    setRepoInputs(repo);
    loadRepo(repo, { view });
    return;
  }
  if (view !== state.view) setView(view, { updateHash: false });
}

function goHome() {
  if (state.loadAbort) state.loadAbort.abort();
  if (state.chatAbort) state.chatAbort.abort();
  galaxyToken += 1;
  try { activeView?.destroy?.(); } catch { /* ignore */ }
  activeView = null;
  state.repo = null;
  state.pathSet = null;
  state.chat = [];
  state.summary = null;
  state.suggestions = null;
  state.view = 'overview';
  qs('#workspace').hidden = true;
  qs('#landing').hidden = false;
  qs('#panels').hidden = false;
  clear(qs('#repo-bar'));
  closeAI();
  renderChat();
  renderRecent();
  hideError();
  history.replaceState(null, '', location.pathname + location.search);
  document.title = 'Copro — RepoMind · GitHub Repository Analyzer';
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ============================================================ theme / rate / recent
function applyTheme(theme) {
  const effective = theme === 'system' ? (systemTheme.matches ? 'light' : 'dark') : theme;
  document.documentElement.dataset.theme = effective;
  document.documentElement.style.colorScheme = effective;
}

function toggleTheme() {
  const current = document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  const next = current === 'light' ? 'dark' : 'light';
  saveSettings({ theme: next });
  applyTheme(next);
  qs('#theme-select').value = next;
}

function updateRateChip(state_) {
  const chip = qs('#rate-chip');
  if (!chip) return;
  chip.textContent = formatRate(state_);
  if (state_.remaining === null || state_.remaining === undefined) {
    chip.dataset.level = '';
    chip.title = 'GitHub API rate limit for this browser';
    return;
  }
  const limit = state_.limit || 60;
  const ratio = state_.remaining / limit;
  chip.dataset.level = ratio <= 0.1 ? 'bad' : ratio <= 0.3 ? 'warn' : '';
  const reset = state_.reset ? new Date(state_.reset).toLocaleTimeString() : 'unknown';
  chip.title = `${state_.remaining} of ${limit} GitHub API requests left. Resets ${reset}.`;
}

function renderRecent() {
  const wrap = qs('#recent');
  const list = qs('#recent-list');
  clear(list);
  const recent = (storage.get(RECENT_KEY, []) || []).filter((r) => r && r.full).slice(0, 5);
  if (!recent.length) { wrap.hidden = true; return; }
  wrap.hidden = false;
  for (const entry of recent) {
    list.appendChild(h('button', {
      class: 'example', type: 'button', title: `Load ${entry.full}`,
      onclick: () => { setRepoInputs(entry.full); loadRepo(entry.full); },
    }, entry.full));
  }
}

function saveRecent(full) {
  const existing = storage.get(RECENT_KEY, []) || [];
  const next = [{ full, at: Date.now() }, ...existing.filter((r) => r.full !== full)].slice(0, 6);
  storage.set(RECENT_KEY, next);
  renderRecent();
}

// ============================================================ settings
function openSettings() {
  const settings = getSettings();
  qs('#ai-base-url').value = settings.ai.baseUrl || '';
  qs('#ai-model').value = settings.ai.model || '';
  qs('#ai-key').value = settings.ai.key || '';
  qs('#gh-token').value = settings.githubToken || '';
  qs('#theme-select').value = settings.theme;
  qs('#ai-test-result').textContent = '';
  updateCacheInfo();
  qs('#settings-dialog').showModal();
}

function updateCacheInfo() {
  const count = storage.keys().filter((key) => key.startsWith('copro.cache.v2.')).length;
  qs('#cache-info').textContent = `${count} cached GitHub response${count === 1 ? '' : 's'}`;
}

function saveSettingsFromForm() {
  const baseUrl = qs('#ai-base-url').value.trim();
  const model = qs('#ai-model').value.trim();
  const key = qs('#ai-key').value.trim();
  const githubToken = qs('#gh-token').value.trim();
  const theme = qs('#theme-select').value;

  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) {
    qs('#ai-test-result').textContent = 'The API base URL must start with http:// or https://';
    return;
  }

  saveSettings({ ai: { baseUrl, model, key }, githubToken, theme });
  setAuthToken(githubToken);
  applyTheme(theme);
  syncAIStatus();
  qs('#settings-dialog').close();
  toast('Settings saved in this browser.', 'success');
}

async function runConnectionTest() {
  const result = qs('#ai-test-result');
  const baseUrl = qs('#ai-base-url').value.trim();
  const model = qs('#ai-model').value.trim();
  const key = qs('#ai-key').value.trim();
  if (!key) { result.textContent = 'Add an API key first.'; return; }
  if (baseUrl && !/^https?:\/\//i.test(baseUrl)) { result.textContent = 'The base URL must start with http:// or https://'; return; }

  result.textContent = 'Testing…';
  saveSettings({ ai: { baseUrl, model, key } });
  syncAIStatus();
  try {
    const reply = await testConnection();
    result.textContent = `Connected. Model replied: “${reply}”`;
  } catch (err) {
    result.textContent = `${err.message}${err.hint ? ` — ${err.hint}` : ''}`;
  }
}

function syncAIStatus() {
  const el = qs('#ai-status');
  if (!el) return;
  if (!isAIConfigured()) {
    el.textContent = 'AI not configured — add a key in Settings';
    el.className = 'ai-status warn';
    return;
  }
  const cfg = getAIConfig();
  let host = '';
  try { host = new URL(cfg.baseUrl).host; } catch { host = cfg.baseUrl; }
  el.textContent = `${cfg.model} · ${host}`;
  el.className = 'ai-status ok';
}

function ensureAI() {
  if (isAIConfigured()) return true;
  openSettings();
  toast('Add an AI API key to use AI features. Exploration and charts work without it.', 'info', 6000);
  return false;
}

// ============================================================ errors
function showError(title, message, hint = '') {
  qs('#error-title').textContent = title;
  qs('#error-text').textContent = [message, hint].filter(Boolean).join(' ');
  qs('#error-banner').classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function hideError() {
  qs('#error-banner').classList.add('hidden');
}

function setLoadBusy(busy) {
  const btn = qs('#load-btn-top');
  btn.disabled = busy;
  btn.textContent = busy ? 'Loading…' : 'Load repo';
}

function setRepoInputs(value) {
  qs('#repo-input-top').value = value;
  qs('#repo-input-hero').value = value;
}

// ============================================================ AI chat
function openAI(focus = false) {
  if (!state.repo) { toast('Load a repository first.', 'info'); return; }
  state.aiOpen = true;
  qs('#ai-panel').classList.add('open');
  qs('#workspace-grid').classList.add('with-ai');
  if (focus) setTimeout(() => qs('#ai-input').focus(), 30);
}

function closeAI() {
  state.aiOpen = false;
  qs('#ai-panel').classList.remove('open');
  qs('#workspace-grid').classList.remove('with-ai');
}

function renderQuickPrompts() {
  const box = qs('#ai-quick');
  clear(box);
  const prompts = [
    'What does this project do?',
    'Where is the main entry point?',
    'Explain the architecture to a beginner',
    'How do I run it locally?',
  ];
  for (const prompt of prompts) {
    box.appendChild(h('button', {
      type: 'button',
      onclick: () => { if (!state.repo) { toast('Load a repository first.', 'info'); return; } askAI(prompt); },
    }, prompt));
  }
}

function renderChat() {
  const box = qs('#ai-messages');
  if (!box) return;
  clear(box);

  if (!state.repo) {
    box.appendChild(h('div', { class: 'ai-empty' },
      h('strong', {}, 'Load a repository to start'),
      h('p', {}, 'Copro retrieves the most relevant files before answering, so questions stay grounded in the code.'),
    ));
    return;
  }

  if (!state.chat.length) {
    box.appendChild(h('div', { class: 'ai-empty' },
      h('strong', {}, 'Ask about this repository'),
      h('p', {}, `Questions are answered from ${state.repo.full} with file and line references.`),
      h('p', { class: 'small muted' }, isAIConfigured()
        ? 'Tip: open a file and choose “Ask AI about this file” to focus the next answers.'
        : 'Add an AI provider in Settings to enable answers. Everything else works without it.'),
    ));
  }

  for (const message of state.chat) {
    const body = h('div', { class: 'md' });
    if (message.role === 'assistant') body.innerHTML = renderMarkdown(message.content || '', { onFileRef: true });
    else body.textContent = message.content;

    const bubble = h('div', { class: 'msg-bubble' }, body);

    if (message.sources?.length) {
      const sources = h('div', { class: 'msg-sources' });
      for (const path of message.sources) {
        sources.appendChild(h('button', {
          class: 'file-chip', type: 'button', title: `Open ${path}`,
          onclick: () => actions.openFile(path),
        }, path));
      }
      bubble.appendChild(sources);
    }

    const wrapper = h('div', { class: `msg ${message.role}` },
      h('div', { class: 'msg-role' }, message.role === 'user' ? 'You' : 'Copro'),
      bubble,
    );

    if (message.role === 'assistant' && message.content) {
      wrapper.appendChild(h('div', { class: 'msg-actions' },
        h('button', {
          class: 'file-chip', type: 'button', title: 'Copy this answer',
          onclick: async () => {
            toast(await copyText(message.content) ? 'Answer copied.' : 'Copy failed.', 'info');
          },
        }, 'Copy')));
    }

    box.appendChild(wrapper);
  }

  box.scrollTop = box.scrollHeight;
}

function scrollChat() {
  const box = qs('#ai-messages');
  if (box) box.scrollTop = box.scrollHeight;
}

function setChatBusy(busy) {
  state.chatBusy = busy;
  const send = qs('#ai-send');
  send.disabled = busy;
  send.textContent = busy ? '…' : 'Send';
}

async function askAI(question, { file = null, openPanel = true } = {}) {
  if (!state.repo) { toast('Load a repository first.', 'info'); return; }
  if (!ensureAI()) return;
  if (state.chatBusy) { toast('Wait for the current answer to finish.', 'info'); return; }
  if (openPanel) openAI();

  const scope = file || state.aiScopePath || null;
  const history = state.chat.map((m) => ({ role: m.role, content: m.content }));

  state.chat.push({ role: 'user', content: question });
  const assistant = { role: 'assistant', content: '', sources: [] };
  state.chat.push(assistant);
  renderChat();

  const box = qs('#ai-messages');
  const last = box.lastElementChild;
  const bodyEl = last?.querySelector('.md');
  if (bodyEl) bodyEl.textContent = 'Retrieving relevant files…';

  const controller = new AbortController();
  state.chatAbort = controller;
  setChatBusy(true);

  try {
    const result = await askQuestion(state, {
      question,
      filePath: scope,
      history,
      signal: controller.signal,
      onProgress: (text) => { if (bodyEl) { bodyEl.textContent = text; scrollChat(); } },
      onDelta: (_chunk, full) => {
        assistant.content = full;
        if (bodyEl) { bodyEl.textContent = full; scrollChat(); }
      },
    });
    assistant.content = result.text;
    assistant.sources = result.sources;
    renderChat();
  } catch (err) {
    if (err.name === 'AbortError') return;
    assistant.content = `**Could not answer.** ${err.message}${err.hint ? `\n\n_${err.hint}_` : ''}`;
    renderChat();
  } finally {
    state.chatAbort = null;
    setChatBusy(false);
  }
}

function updateScopeChip() {
  const el = qs('#ai-scope');
  if (!el) return;
  clear(el);
  if (!state.aiScopePath) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  el.append(
    h('span', {}, 'File focus:'),
    h('button', {
      class: 'file-chip', type: 'button', title: state.aiScopePath,
      onclick: () => actions.openFile(state.aiScopePath),
    }, state.aiScopePath),
    h('button', {
      type: 'button', 'aria-label': 'Clear file focus',
      onclick: () => { state.aiScopePath = null; updateScopeChip(); },
    }, 'clear'),
  );
}

// ============================================================ summary
function showProgress(el, text) {
  el.classList.remove('hidden');
  clear(el);
  el.append(h('span', { class: 'spinner' }), h('span', {}, text));
}

async function runSummary() {
  if (!state.repo) return;
  if (!ensureAI()) return;
  if (state.summaryBusy) { toast('A summary is already running.', 'info'); return; }

  const dialog = qs('#summary-dialog');
  if (!dialog.open) dialog.showModal();
  const bodyEl = qs('#summary-body');
  const progress = qs('#summary-progress');
  const meta = qs('#summary-meta');
  qs('#summary-title').textContent = `Summarizing ${state.repo.full}`;

  state.summaryBusy = true;
  clear(bodyEl);
  meta.textContent = '';
  showProgress(progress, 'Selecting representative files…');
  qs('#summary-rerun').disabled = true;
  qs('#summary-copy').disabled = true;
  qs('#summary-download').disabled = true;

  const controller = new AbortController();
  state.summaryAbort = controller;

  try {
    const result = await summarizeRepository(state, {
      signal: controller.signal,
      onProgress: (text) => showProgress(progress, text),
      onDelta: (_chunk, full) => {
        bodyEl.classList.add('streaming');
        bodyEl.textContent = full;
        bodyEl.scrollTop = bodyEl.scrollHeight;
      },
    });
    state.summary = result.markdown;
    bodyEl.classList.remove('streaming');
    bodyEl.innerHTML = renderMarkdown(result.markdown, { onFileRef: true });
    state.summaryMeta = `${result.filesUsed} files read · ${result.mode === 'map-reduce' ? 'chunked map-reduce' : 'direct synthesis'} · ${new Date().toLocaleTimeString()}`;
    meta.textContent = state.summaryMeta;
    progress.classList.add('hidden');
    toast('Repository summary ready.', 'success');
    if (state.view === 'overview') renderView();
  } catch (err) {
    if (err.name === 'AbortError') return;
    bodyEl.classList.remove('streaming');
    progress.classList.add('hidden');
    bodyEl.replaceChildren(aiErrorBlock(err));
    meta.textContent = 'Summary failed';
  } finally {
    state.summaryBusy = false;
    state.summaryAbort = null;
    qs('#summary-rerun').disabled = false;
    qs('#summary-copy').disabled = !state.summary;
    qs('#summary-download').disabled = !state.summary;
  }
}

function openSummaryDialog() {
  const dialog = qs('#summary-dialog');
  const bodyEl = qs('#summary-body');
  const progress = qs('#summary-progress');
  progress.classList.add('hidden');
  qs('#summary-title').textContent = state.repo ? `Repository summary · ${state.repo.full}` : 'Repository summary';
  if (state.summary) {
    bodyEl.innerHTML = renderMarkdown(state.summary, { onFileRef: true });
    qs('#summary-meta').textContent = state.summaryMeta;
  } else {
    bodyEl.replaceChildren(h('p', { class: 'muted' }, 'No summary yet. Choose “Re-run” to analyze this repository.'));
    qs('#summary-meta').textContent = '';
  }
  qs('#summary-copy').disabled = !state.summary;
  qs('#summary-download').disabled = !state.summary;
  qs('#summary-rerun').disabled = false;
  dialog.showModal();
}

function aiErrorBlock(err) {
  return h('div', { class: 'empty' },
    h('p', {}, h('strong', {}, err.message || 'The AI request failed.')),
    err.hint ? h('p', { class: 'muted small' }, err.hint) : null,
    h('button', { class: 'btn ghost small', type: 'button', onclick: openSettings }, 'Open settings'),
  );
}

// ============================================================ suggestions
async function runSuggestions() {
  if (!state.repo) return;
  if (!ensureAI()) return;
  if (state.suggestBusy) { toast('A review is already running.', 'info'); return; }

  const dialog = qs('#suggestions-dialog');
  if (!dialog.open) dialog.showModal();
  const bodyEl = qs('#suggestions-body');
  const progress = qs('#suggestions-progress');
  const meta = qs('#suggestions-meta');

  state.suggestBusy = true;
  state.suggestionFilter = 'all';
  clear(bodyEl);
  clear(qs('#suggestions-filters'));
  meta.textContent = '';
  showProgress(progress, 'Selecting representative files…');
  qs('#suggestions-rerun').disabled = true;
  qs('#suggestions-download').disabled = true;

  try {
    const result = await suggestImprovements(state, {
      onProgress: (text) => showProgress(progress, text),
    });
    state.suggestions = result.findings;
    progress.classList.add('hidden');
    meta.textContent = `${result.findings.length} findings · ${result.filesUsed} files reviewed · ${result.signals} static signals`;
    renderSuggestionFilters(result.findings);
    renderSuggestionList();
    qs('#suggestions-download').disabled = !result.findings.length;
    if (!result.findings.length) {
      bodyEl.replaceChildren(h('div', { class: 'empty' }, 'The review returned no findings. Try again with a stronger model.'));
    }
  } catch (err) {
    progress.classList.add('hidden');
    bodyEl.replaceChildren(aiErrorBlock(err));
    meta.textContent = 'Review failed';
  } finally {
    state.suggestBusy = false;
    qs('#suggestions-rerun').disabled = false;
  }
}

function renderSuggestionFilters(findings) {
  const box = qs('#suggestions-filters');
  clear(box);
  const categories = ['all', ...new Set(findings.map((f) => f.category))];
  for (const category of categories) {
    const count = category === 'all' ? findings.length : findings.filter((f) => f.category === category).length;
    box.appendChild(h('button', {
      class: `chip ${state.suggestionFilter === category ? 'active' : ''}`,
      type: 'button',
      onclick: () => {
        state.suggestionFilter = category;
        for (const chip of box.children) chip.classList.toggle('active', chip.dataset.cat === category);
        renderSuggestionList();
      },
      dataset: { cat: category },
    }, `${category === 'all' ? 'All' : category} (${count})`));
  }
}

function renderSuggestionList() {
  const bodyEl = qs('#suggestions-body');
  clear(bodyEl);
  const findings = state.suggestions || [];
  const filtered = state.suggestionFilter === 'all'
    ? findings
    : findings.filter((f) => f.category === state.suggestionFilter);

  if (!filtered.length) {
    bodyEl.appendChild(h('div', { class: 'empty' }, 'No findings in this category.'));
    return;
  }

  for (const finding of filtered) {
    const card = h('article', { class: 'suggestion' });
    card.appendChild(h('div', { class: 'suggestion-head' },
      h('span', { class: `badge sev-${finding.severity}` }, finding.severity),
      h('span', { class: `badge evidence-${finding.evidence}` },
        finding.evidence === 'confirmed' ? 'confirmed in code' : 'potential'),
      h('span', { class: 'badge' }, finding.category),
      h('h3', {}, finding.title),
    ));

    if (finding.file) {
      const line = Number((finding.lines.match(/\d+/) || [])[0]) || null;
      card.appendChild(h('button', {
        class: 'suggestion-file link-btn',
        type: 'button',
        onclick: () => actions.openFile(finding.file, line),
      }, `${finding.file}${finding.lines ? `:${finding.lines}` : ''}`));
    }

    if (finding.problem) card.appendChild(h('p', {}, h('strong', {}, 'Problem. '), finding.problem));
    if (finding.why) card.appendChild(h('p', {}, h('strong', {}, 'Why it matters. '), finding.why));
    if (finding.fix) card.appendChild(h('p', {}, h('strong', {}, 'Suggested fix. '), finding.fix));

    if (finding.patch) {
      card.appendChild(h('pre', {}, h('code', { class: finding.patchLanguage ? `language-${finding.patchLanguage}` : '' }, finding.patch)));
      card.appendChild(h('div', { class: 'suggestion-actions' },
        h('button', {
          class: 'file-chip', type: 'button',
          onclick: async () => {
            toast(await copyText(finding.patch) ? 'Patch copied.' : 'Copy failed.', 'info');
          },
        }, 'Copy patch')));
    }
    card.appendChild(h('p', { class: 'field-hint', style: { marginTop: '9px' } },
      'Suggestion only — Copro never modifies repository files.'));

    bodyEl.appendChild(card);
  }
}

// ============================================================ report export
function exportReport() {
  if (!state.repo) return;
  const repo = state.repo;
  const meta = repo.meta;
  const stats = repo.stats;
  const langs = Object.entries(repo.languages || {}).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const langTotal = langs.reduce((sum, [, bytes]) => sum + bytes, 0) || 1;

  const lines = [
    `# ${repo.full}`,
    '',
    meta.description ? `> ${meta.description}` : '',
    '',
    `- **URL:** ${meta.html_url}`,
    `- **Default branch:** \`${repo.branch}\``,
    `- **Primary language:** ${meta.language || 'unknown'}`,
    `- **License:** ${meta.license?.spdx_id || 'none declared'}`,
    `- **Stars / forks / open issues:** ${fmtNum(meta.stargazers_count)} / ${fmtNum(meta.forks_count)} / ${fmtNum(meta.open_issues_count)}`,
    `- **Last push:** ${meta.pushed_at ? new Date(meta.pushed_at).toISOString().slice(0, 10) : 'unknown'}`,
    `- **Generated:** ${new Date().toISOString().slice(0, 10)} by Copro`,
    '',
    '## Repository statistics',
    '',
    '| Metric | Value |',
    '| --- | --- |',
    `| Files mapped | ${fmtNum(stats.files)} |`,
    `| Folders | ${fmtNum(stats.dirs)} |`,
    `| Total file bytes | ${fmtBytes(stats.totalSize)} |`,
    `| Largest depth | ${stats.maxDepth} |`,
    `| Average path length | ${stats.avgPath.toFixed(1)} |`,
    `| Complexity score | ${stats.complexityScore}/100 |`,
    `| Tree complete | ${repo.treeTruncated ? 'No — partial map' : 'Yes'} |`,
    '',
    '## Languages',
    '',
    '| Language | Bytes | Share |',
    '| --- | --- | --- |',
    ...langs.map(([name, bytes]) => `| ${name} | ${fmtBytes(bytes)} | ${((bytes / langTotal) * 100).toFixed(1)}% |`),
    '',
    '## Largest files',
    '',
    ...stats.largest.slice(0, 10).map((file) => `- \`${file.path}\` — ${fmtBytes(file.size)}`),
    '',
    '## Largest directories',
    '',
    ...stats.topDirsBySize.slice(0, 10).map((dir) => `- \`${dir.path}\` — ${fmtBytes(dir.size)} (${fmtNum(dir.files)} files)`),
    '',
  ];

  if (state.summary) {
    lines.push('---', '', '## AI repository summary', '', state.summary, '');
  } else {
    lines.push('---', '', '_No AI summary was generated. Use “Summarize Repository” to add one._', '');
  }

  if (state.suggestions?.length) {
    lines.push('---', '', '## AI improvement suggestions', '', findingsToMarkdown(state.suggestions), '');
  }

  lines.push(
    '---',
    '',
    '_Generated by Copro / RepoMind from public GitHub data. AI sections reflect the configured model’s reading of the selected files; verify before acting. No repository files were modified._',
  );

  downloadFile(`copro-${repo.owner}-${repo.name}-report.md`, lines.filter((l) => l !== null).join('\n'));
  toast('Report downloaded as Markdown.', 'success');
}

// ============================================================ actions
const actions = {
  openFile(path, line) {
    if (!state.repo) return;
    state.filePath = path;
    viewer.open(state.repo, path, { line: line || null });
  },
  setView(view) {
    setView(view);
  },
  revealDir(path) {
    if (!state.repo) return;
    const parts = path.split('/');
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      state.explorer.expanded.add(acc);
    }
    setView('tree');
  },
  summarize: () => runSummary(),
  suggest: () => runSuggestions(),
  exportReport: () => exportReport(),
  showSummary: () => openSummaryDialog(),
  askAI: (question, opts) => askAI(question, opts),
  openAI: () => openAI(true),
};

// ============================================================ shortcuts
function onKeyDown(e) {
  const target = e.target;
  const tag = (target?.tagName || '').toLowerCase();
  const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;

  if (e.key === 'Escape' && state.aiOpen && window.innerWidth <= 1180) {
    const dialogOpen = qsa('dialog[open]').length > 0;
    if (!dialogOpen) closeAI();
    return;
  }

  if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
  // While a modal dialog is open, let the browser handle focus and Escape.
  if (qsa('dialog[open]').length) return;

  if (e.key === '?') {
    e.preventDefault();
    openSettings();
    return;
  }
  if (e.key === '/') {
    e.preventDefault();
    focusRepoInput();
    return;
  }
  if (!state.repo) return;
  if (['1', '2', '3', '4', '5'].includes(e.key)) {
    setView(VIEWS[Number(e.key) - 1]);
  } else if (e.key === 'k' || e.key === 'K') {
    e.preventDefault();
    openAI(true);
  }
}

function focusRepoInput() {
  const top = qs('#repo-input-top');
  if (top && top.offsetParent !== null) { top.focus(); top.select(); return; }
  const hero = qs('#repo-input-hero');
  hero?.focus();
  hero?.select();
}

// ============================================================ start
let booted = false;
function boot() {
  if (booted) return;
  booted = true;
  viewer = createViewer({
    onAskAboutFile(path) {
      state.aiScopePath = path;
      updateScopeChip();
      openAI(true);
      const input = qs('#ai-input');
      if (input && !input.value) input.value = `Explain ${path} like I'm a beginner.`;
      input?.focus();
    },
  });
  init();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}
