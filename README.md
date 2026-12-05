# Copro <span>· RepoMind</span>

A lightweight, fully client-side **GitHub repository analyzer**. Paste a public repository URL and Copro turns it into an explorable map: an interactive mind map, a 3D galaxy, computed charts, a virtualized file explorer, a streaming source viewer, and optional AI features (summary, chat, improvement suggestions) that you configure yourself.

No backend, no build step, no database, no accounts, no tracking. It is plain HTML/CSS/ES modules, so it hosts directly on GitHub Pages.

> The brief named the product **RepoMind** and then **Copro**; the app is branded **Copro** and shows “RepoMind” as its subtitle.

---

## What works

| Area | Behaviour |
| --- | --- |
| **Import** | Accepts `https://github.com/owner/repo`, `owner/repo`, URLs with `/tree/…` suffixes, `.git` endings. Public repos need no token. |
| **Data** | GitHub REST API for metadata, languages and the recursive git tree. File contents come from `raw.githubusercontent.com` (not counted against the API limit), with the contents API as a fallback. |
| **Overview** | Real metadata, language mix, README preview, top-level structure, largest files, stat grid, recent repos. |
| **Tree** | Virtualized rows (only visible rows exist in the DOM), folder expansion, search, type filters, expand/collapse. |
| **Mind map** | Custom SVG radial tree: zoom, pan, collapse, hover metadata, search highlighting, bounded node count. |
| **Galaxy** | Three.js (lazy-imported): directories as spheres, files as coloured points, parent links, orbit/zoom, hover tooltips, search dimming, click to focus a folder or open a file, full resource disposal. |
| **Charts** | Language donut, extensions, files per directory, largest files, directory sizes, depth distribution, complexity score, totals — all computed from the fetched tree. |
| **File viewer** | On-demand fetch, lazy Highlight.js, line numbers, language detection, >5,000-line guard, copy, open on GitHub, jump-to-line from AI citations. |
| **AI summary** | Nine grounded sections; small repos use a single pass, larger ones use map-reduce notes. Streams into the dialog; copy/download Markdown. |
| **AI chat** | Retrieval over paths + explicit file references, line-numbered context, follow-ups, file-scoped questions, streamed answers with clickable source chips and `path:line` links. |
| **Suggestions** | Severity/category findings as strict JSON, with evidence badges, affected file/line, rationale, fix and copyable patch. A local static-signal scan grounds the review. Nothing is ever written back to the repo. |
| **Extras** | Export a full Markdown report, recent repos (localStorage), dark/light/system theme, keyboard shortcuts, GitHub rate-limit indicator, API response caching. |

Everything except the AI buttons works with zero configuration.

---

## Run locally

ES modules and `fetch` need HTTP, not `file://`:

```bash
cd Copro
python -m http.server 8080
# or: npx serve .   /   bunx serve .
```

Open <http://127.0.0.1:8080>. No install step.

## Deploy to GitHub Pages

1. Push this folder to a GitHub repository (branch `main`).
2. Repository → **Settings → Pages → Build and deployment → Source: GitHub Actions**.
3. The included workflow (`.github/workflows/pages.yml`) uploads the folder on every push.
4. Your site appears at `https://<user>.github.io/<repo>/`.

All asset paths are relative (`./css/…`, `./js/…`), routing uses the URL hash (`#repo=owner/name&view=galaxy`), so it works from a project subpath. `.nojekyll` prevents Jekyll processing.

Manual alternative: **Deploy from a branch → `main` / root**.

---

## AI configuration

1. Open **Settings** (⚙) → **AI provider**.
2. Enter an OpenAI-compatible base URL (e.g. `https://api.openai.com/v1`), a model name (e.g. `gpt-4o-mini`), and a key.
3. **Test connection** performs a 1-token request against the exact values in the form.

Requirements: the endpoint must implement `POST /chat/completions` and allow **browser (CORS) requests** — many hosted providers do not, so a provider that permits client-side calls is required. Local servers such as Ollama or LM Studio with CORS enabled also work.

> **Security warning:** this is a static site. A key entered here lives in `localStorage` and is readable by any script running on this origin. Use a dedicated, limited key with a trusted provider, never a production or organization-wide secret. Nothing is sent anywhere except directly from your browser to the endpoint you chose.

Without a key the app still loads repositories, renders every visualization, and exports reports.

---

## GitHub API limits & safeguards

- Anonymous REST requests are limited to **60/hour per IP** (5,000/hour with a read-only token in Settings). Raw file downloads are separate.
- Metadata, tree, language and directory responses are cached in memory and `localStorage` with TTLs (15 min / 1 h / 24 h).
- `x-ratelimit-*` headers drive the header chip; 403/429 responses become a specific, actionable error with reset time.
- The recursive tree endpoint truncates very large repositories. In that case Copro walks directories breadth-first with a bounded request budget (≤70) and marks the map as **partial** everywhere it matters.
- Files are fetched only when opened or needed for AI context, with per-file and total character caps.
- 3D/mind map node counts and children per node are capped; the galaxy pauses when the tab is hidden and disposes WebGL resources on view change.
- The tree can contain very many files; the explorer virtualizes, and visualizations use a bounded display tree.

## AI context limits

- Summary: up to 12 selected files, 4 files per map step, ~34k characters direct / ~20k per chunk.
- Chat: up to 6 retrieved files, ~24k characters, last 6 turns of history.
- Suggestions: up to 10 files, ~32k characters, plus static signals.
- Large files are truncated at a line boundary and marked as truncated in context.

---

## Architecture

```
index.html              single page, dialogs, import map for Three.js
css/styles.css          theme tokens, layout, components
js/app.js               state, loading, routing, dialogs, AI panel, reports
js/github.js            REST client: cache, rate limits, tree fallback, raw files
js/tree.js              tree build, stats, display-tree caps, VirtualList
js/markdown.js          small HTML-escaping Markdown renderer (+ file links)
js/ai.js                settings, OpenAI-compatible streaming client
js/repo-context.js      file ranking, retrieval, repo map, bounded loading, static scan
js/analysis.js          summary (direct/map-reduce), chat, JSON suggestions
js/views/overview.js    repo overview + README
js/views/tree-view.js   virtualized explorer with search/filter
js/views/mindmap.js     SVG radial mind map
js/views/galaxy.js      Three.js 3D galaxy (dynamic import)
js/views/charts.js      custom SVG/HTML charts
js/views/viewer.js      lazy syntax-highlighted file viewer
```

**Dependencies (CDN, loaded on demand):** Three.js `0.169.0` (only when the Galaxy opens), Highlight.js `11.10.0` (only when a file is opened). Everything else is hand-written. No frameworks, no bundler.

**Design notes:** repository data flow is fully separate from AI. Views derive from one normalized tree; AI features build their own bounded context from that tree and fetch contents on demand. AI answers cannot alter app state or repository files.

---

## Testing performed

- Repository loading against live GitHub API (metadata, tree, languages, raw contents, CORS).
- Invalid URL, missing repository, rate-limit and truncated-tree paths handled with specific messages.
- All five views rendered, including 3D galaxy under WebGL.
- File navigation, search, filters, highlighting and line navigation from citations.
- Summary/chat/suggestion flows require a configured key; without one they open Settings instead of failing silently. Requests were validated against the OpenAI-compatible streaming format with mocked SSE responses during development.
- Responsive layout at a 390×844 mobile viewport (no horizontal overflow; AI panel becomes a full-height drawer) and desktop, plus dark/light themes.

Known limitations: GitHub may truncate very large trees, some AI providers block browser CORS, and `README` relative images may not resolve. AI output is model-dependent — verify before acting. The AI client was exercised end-to-end against a local OpenAI-compatible mock (CORS, SSE streaming, chat-completions JSON); no live third-party provider was called because no API key was available, so real provider latency/quotas are untested.
