// GitHub REST client with in-memory + localStorage caching, rate-limit reporting,
// pagination-aware directory listing, and truncated-tree fallback.

import { storage } from './utils.js';

const API = 'https://api.github.com';
const RAW = 'https://raw.githubusercontent.com';
const CACHE_PREFIX = 'copro.cache.v2.';
const TTL = {
  repo: 15 * 60 * 1000,
  languages: 24 * 60 * 60 * 1000,
  tree: 60 * 60 * 1000,
  dir: 60 * 60 * 1000,
};

export class GitHubError extends Error {
  constructor(message, { code = 'error', hint = '', status = 0 } = {}) {
    super(message);
    this.name = 'GitHubError';
    this.code = code;
    this.hint = hint;
    this.status = status;
  }
}

let authToken = '';
export function setAuthToken(token) { authToken = String(token || '').trim(); }
export function getAuthToken() { return authToken; }

export const rate = { remaining: null, limit: null, reset: null, resource: '' };
const rateListeners = new Set();
export function onRateChange(fn) {
  rateListeners.add(fn);
  return () => rateListeners.delete(fn);
}
function emitRate() {
  for (const fn of rateListeners) { try { fn(rate); } catch { /* ignore */ } }
}

const memCache = new Map(); // url -> { expires, data }

export function clearApiCache() {
  memCache.clear();
  for (const key of storage.keys()) {
    if (key.startsWith(CACHE_PREFIX)) storage.remove(key);
  }
}

function readCache(key) {
  const now = Date.now();
  const mem = memCache.get(key);
  if (mem && mem.expires > now) return mem.data;
  const stored = storage.get(CACHE_PREFIX + key);
  if (stored && typeof stored === 'object' && stored.expires > now) {
    memCache.set(key, stored);
    return stored.data;
  }
  return undefined;
}

function writeCache(key, data, ttl) {
  const entry = { expires: Date.now() + ttl, data };
  memCache.set(key, entry);
  try {
    const json = JSON.stringify(entry);
    // Keep localStorage small: skip anything over ~350 KB.
    if (json.length < 350_000) storage.set(CACHE_PREFIX + key, entry);
  } catch { /* ignore quota errors */ }
}

function headers(extra = {}) {
  const h = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...extra,
  };
  if (authToken) h.Authorization = `Bearer ${authToken}`;
  return h;
}

function updateRate(res) {
  const remaining = res.headers.get('x-ratelimit-remaining');
  const limit = res.headers.get('x-ratelimit-limit');
  const reset = res.headers.get('x-ratelimit-reset');
  if (remaining !== null) {
    rate.remaining = Number(remaining);
    rate.limit = limit !== null ? Number(limit) : rate.limit;
    rate.reset = reset !== null ? Number(reset) * 1000 : rate.reset;
    rate.resource = res.headers.get('x-ratelimit-resource') || rate.resource;
    emitRate();
  }
}

function rateLimitResetText() {
  if (!rate.reset) return 'the limit resets within the hour';
  try { return `the limit resets at ${new Date(rate.reset).toLocaleTimeString()}`; }
  catch { return 'the limit resets soon'; }
}

async function githubFetch(url, { ttl = 0, signal, raw = false } = {}) {
  const cacheKey = `${url}|${authToken ? 'auth' : 'anon'}`;
  if (ttl && !signal) {
    const cached = readCache(cacheKey);
    if (cached !== undefined) return cached;
  }

  let res;
  try {
    res = await fetch(url, { headers: headers(), signal });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new GitHubError('Could not reach the GitHub API.', {
      code: 'network',
      hint: 'Check your internet connection or any browser extension that blocks api.github.com, then retry.',
    });
  }
  updateRate(res);

  if (res.status === 404) {
    throw new GitHubError('Repository not found.', {
      code: 'not-found',
      status: 404,
      hint: authToken
        ? 'Double-check the owner and repository name. Private repositories also need a token with access.'
        : 'It may be private, deleted, or misspelled. Public repositories need no token.',
    });
  }
  if (res.status === 401) {
    throw new GitHubError('GitHub rejected the token.', {
      code: 'unauthorized',
      status: 401,
      hint: 'Open Settings and replace the personal access token with a valid one, or clear it to use anonymous requests.',
    });
  }
  if (res.status === 403 || res.status === 429) {
    const remaining = res.headers.get('x-ratelimit-remaining');
    if (remaining === '0' || res.status === 429) {
      throw new GitHubError('GitHub API rate limit reached.', {
        code: 'rate-limit',
        status: res.status,
        hint: `Anonymous requests are limited to ${rate.limit || 60} per hour per IP. ${rateLimitResetText()}. Add a read-only token in Settings to raise the limit to 5,000/hour.`,
      });
    }
    throw new GitHubError('GitHub refused the request.', {
      code: 'forbidden',
      status: 403,
      hint: 'This repository may be blocked or require different permissions.',
    });
  }
  if (!res.ok) {
    let detail = '';
    try { const body = await res.json(); detail = body && body.message ? ` ${body.message}` : ''; } catch { /* ignore */ }
    throw new GitHubError(`GitHub API error (${res.status}).${detail}`, {
      code: 'api',
      status: res.status,
      hint: 'This is usually temporary — retry in a moment.',
    });
  }

  if (raw) {
    const text = await res.text();
    if (ttl && !signal) writeCache(cacheKey, text, ttl);
    return text;
  }

  let data;
  try { data = await res.json(); }
  catch {
    throw new GitHubError('GitHub returned an unreadable response.', { code: 'parse', hint: 'Retry the request.' });
  }
  if (ttl && !signal) writeCache(cacheKey, data, ttl);
  return data;
}

const enc = encodeURIComponent;
const encPath = (path) => String(path || '').split('/').map(enc).join('/');

export async function fetchRepo(owner, name, opts = {}) {
  return githubFetch(`${API}/repos/${enc(owner)}/${enc(name)}`, { ttl: TTL.repo, ...opts });
}

export async function fetchLanguages(owner, name, opts = {}) {
  try {
    return await githubFetch(`${API}/repos/${enc(owner)}/${enc(name)}/languages`, { ttl: TTL.languages, ...opts });
  } catch {
    return {}; // Languages are decorative; never fail the load over them.
  }
}

/** Recursive tree (one request). Returns { entries, truncated }. */
export async function fetchTree(owner, name, branch, opts = {}) {
  const data = await githubFetch(
    `${API}/repos/${enc(owner)}/${enc(name)}/git/trees/${enc(branch)}?recursive=1`,
    { ttl: TTL.tree, ...opts },
  );
  if (!data || !Array.isArray(data.tree)) {
    throw new GitHubError('GitHub did not return a file tree.', { code: 'tree' });
  }
  return { entries: normalizeEntries(data.tree), truncated: Boolean(data.truncated) };
}

function normalizeEntries(list) {
  const out = [];
  for (const item of list) {
    if (!item || !item.path) continue;
    if (item.type === 'blob') out.push({ path: item.path, type: 'file', size: Number(item.size) || 0 });
    else if (item.type === 'tree') out.push({ path: item.path, type: 'dir' });
  }
  return out;
}

/** One directory listing via the contents API. */
export async function fetchDir(owner, name, path, ref, opts = {}) {
  const url = `${API}/repos/${enc(owner)}/${enc(name)}/contents/${encPath(path)}${ref ? `?ref=${enc(ref)}` : ''}`;
  const data = await githubFetch(url, { ttl: TTL.dir, ...opts });
  if (!Array.isArray(data)) return [];
  return normalizeEntries(data.map((item) => ({
    path: item.path,
    type: item.type === 'dir' ? 'tree' : 'blob',
    size: item.size,
  })));
}

/**
 * When the recursive tree is truncated (very large repos), walk directories
 * breadth-first with a request budget so we still get a real, useful map.
 */
async function walkTree(owner, name, branch, { onProgress, signal, maxRequests = 70 } = {}) {
  const entries = [];
  const queue = [''];
  let requests = 0;
  let truncated = false;
  const CONCURRENCY = 3;

  while (queue.length) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const batch = queue.splice(0, CONCURRENCY);
    const results = await Promise.all(batch.map(async (dir) => {
      try {
        return { dir, list: await fetchDir(owner, name, dir, branch, { signal }) };
      } catch (err) {
        if (err.name === 'AbortError') throw err;
        return { dir, list: null };
      }
    }));
    for (const { dir, list } of results) {
      requests++;
      if (!list) { truncated = true; continue; }
      for (const item of list) {
        entries.push(item);
        if (item.type === 'dir') {
          if (requests < maxRequests) queue.push(item.path);
          else truncated = true;
        }
      }
    }
    if (onProgress) onProgress(`Mapping directories… ${entries.filter((e) => e.type === 'dir').length} folders (${requests} requests)`);
  }
  return { entries, truncated };
}

/** Load repo metadata, languages and full (or partial) tree in one call. */
export async function loadRepository({ owner, name, signal, onProgress = () => {} }) {
  onProgress('Fetching repository metadata…');
  const meta = await fetchRepo(owner, name, { signal });

  let languages = {};
  const treePromise = (async () => {
    const branch = meta.default_branch || 'main';
    try {
      const result = await fetchTree(owner, name, branch, { signal });
      if (!result.truncated) return result;
      onProgress('Repository is very large — mapping directories in stages…');
      const walked = await walkTree(owner, name, branch, { signal, onProgress });
      return { entries: walked.entries, truncated: walked.truncated };
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      if (err.code === 'rate-limit') throw err;
      // The recursive tree can fail on unusual refs; try the root listing.
      const walked = await walkTree(owner, name, branch, { signal, onProgress });
      return { entries: walked.entries, truncated: walked.truncated };
    }
  })();

  onProgress('Loading language statistics…');
  languages = await fetchLanguages(owner, name, { signal });
  const tree = await treePromise;

  return {
    owner,
    name,
    full: `${owner}/${name}`,
    meta,
    languages,
    entries: tree.entries,
    treeTruncated: tree.truncated,
    branch: meta.default_branch || 'main',
  };
}

const contentCache = new Map(); // path -> {text, size, ref}

export function getCachedFile(path) {
  return contentCache.get(path);
}

export async function fetchFileText(owner, name, ref, path, { signal, cache = true } = {}) {
  if (cache && contentCache.has(path)) return contentCache.get(path);

  const useApi = Boolean(authToken);
  const rawUrl = `${RAW}/${enc(owner)}/${enc(name)}/${encPath(ref)}/${encPath(path)}`;

  const readResponse = async (res) => {
    if (!res.ok) return null;
    const buffer = await res.arrayBuffer();
    // Reject binary content early (null bytes).
    const head = new Uint8Array(buffer.slice(0, 800));
    if (head.includes(0)) return { binary: true };
    const text = new TextDecoder('utf-8').decode(buffer);
    return { text, size: buffer.byteLength };
  };

  const apiUrl = `${API}/repos/${enc(owner)}/${enc(name)}/contents/${encPath(path)}?ref=${enc(ref)}`;
  const attempts = useApi ? [apiUrl, rawUrl] : [rawUrl, apiUrl];

  for (const url of attempts) {
    let res;
    try {
      const isApi = url.startsWith(API);
      res = await fetch(url, {
        signal,
        // The contents endpoint always serves raw bytes with this Accept header.
        headers: isApi ? headers({ Accept: 'application/vnd.github.raw' }) : undefined,
      });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
      continue;
    }
    if (res.status === 404) continue;
    if (res.status === 403) {
      const remaining = res.headers.get('x-ratelimit-remaining');
      if (remaining === '0') {
        throw new GitHubError('GitHub API rate limit reached while loading the file.', {
          code: 'rate-limit',
          hint: `Anonymous API requests are limited per hour. ${rateLimitResetText()}. Raw file downloads still work; retry, or add a token in Settings.`,
        });
      }
    }
    if (!res.ok) continue;
    const result = await readResponse(res);
    if (!result) continue;
    if (result.binary) {
      throw new GitHubError('This file looks binary and cannot be shown as text.', { code: 'binary' });
    }
    const entry = { text: result.text, size: result.size, ref, path };
    if (cache) contentCache.set(path, entry);
    return entry;
  }

  throw new GitHubError(`Could not load "${path}".`, {
    code: 'file',
    hint: 'The file may have moved, be a submodule, or be too large for the GitHub API.',
  });
}

export function formatRate(rateState) {
  if (rateState.remaining === null || rateState.remaining === undefined) return 'API —';
  const limit = rateState.limit || 60;
  return `API ${rateState.remaining}/${limit}`;
}
