// AI features: grounded repository summary, improvement suggestions, retrieval chat.

import { chat } from './ai.js';
import {
  selectKeyFiles, buildRepoMap, loadContextFiles, retrieveFiles,
  formatFileBlock, repoFacts, scanSignals, isTextFile,
} from './repo-context.js';

const SUMMARY_SYSTEM = `You are Copro, a staff-level software engineer writing a grounded repository brief.
Use ONLY the evidence provided: repository metadata, the directory map and file excerpts. Never invent features, files, APIs, dependencies or behaviour.
When something is not evident, write "Not evident from the files provided".
Cite files in backticks, for example \`src/app.ts\`.

Return Markdown with exactly these sections, in this order:
## 1. What the project does
## 2. Main purpose
## 3. Important directories and files
## 4. Main technologies and languages
## 5. Application architecture
## 6. Important dependencies
## 7. How components interact
## 8. How the project starts and runs
## 9. Potential technical weaknesses

Rules:
- Be concrete and specific to this codebase; avoid generic filler.
- In section 9, separate "Confirmed observations" (with file evidence) from "Potential improvements". Never claim a vulnerability or a bug without evidence in the provided code.
- If repository metadata suggests something the files do not show, flag it as uncertain.
- Aim for 600–900 words total.`;

const NOTES_SYSTEM = `You are Copro, reading one part of a repository.
For each provided file, output 1–4 terse bullets: its role, the concrete exports/symbols it defines, dependencies it relies on, and anything that looks risky or unusual.
Start each file's bullets with the file path in backticks. Only use the code shown. Do not pad with generic advice.`;

const SUGGESTIONS_SYSTEM = `You are Copro, a careful senior code reviewer.
Analyse ONLY the provided repository facts, file excerpts and static signals. Return ONLY a JSON array — no prose, no markdown fences.

Each object must have:
{
  "title": "short specific issue title",
  "category": "Performance" | "Security" | "Code quality" | "Architecture" | "Maintainability" | "Readability" | "Best practices",
  "severity": "critical" | "high" | "medium" | "low",
  "evidence": "confirmed" | "potential",
  "file": "path exactly as provided, or empty string",
  "lines": "line or range, e.g. 42 or 42-58, or empty string",
  "problem": "what is wrong, with the concrete code pattern",
  "why": "why it matters in this codebase",
  "fix": "the recommended change",
  "patch": "minimal suggested diff or replacement snippet",
  "patchLanguage": "language id for the snippet"
}

Hard rules:
- "confirmed" only when the exact problematic code is visible in the excerpts. Otherwise use "potential".
- Never claim a CVE, exploit, data breach or vulnerability without direct code evidence. Phrase security items as risks with conditions.
- Do not invent files, functions or dependencies. "file" must be one of the provided paths.
- No cosmetic nitpicks, no advice that needs files you were not shown.
- Prefer 4–8 high-signal findings over many weak ones. If the code looks healthy in a category, omit it.
- The patch is a suggestion for a human; never imply it was applied.`;

function fallbackNotesError() {
  return new Error('No readable text files were found for this repository.');
}

export async function summarizeRepository(store, { onProgress = () => {}, onDelta, signal } = {}) {
  const repo = store.repo;
  const candidates = selectKeyFiles(repo.files, { limit: 12 });
  if (!candidates.length) throw fallbackNotesError();

  const facts = repoFacts(repo);
  const map = buildRepoMap(repo.root, { maxChars: 8000 });
  const chunks = [];
  for (let i = 0; i < candidates.length; i += 4) chunks.push(candidates.slice(i, i + 4));

  if (chunks.length <= 1) {
    onProgress(`Reading ${candidates.length} key files…`);
    const files = await loadContextFiles(store, candidates.map((f) => f.path), {
      perFileChars: 7000, totalChars: 34_000, signal, onProgress,
    });
    if (!files.length) throw fallbackNotesError();
    onProgress('Writing the summary…');
    const markdown = await chat([
      { role: 'system', content: SUMMARY_SYSTEM },
      {
        role: 'user',
        content: `${facts}

## Repository map
\`\`\`
${map}
\`\`\`

## Selected files
${files.map((f) => formatFileBlock(f, { maxChars: 7000 })).join('\n\n')}

Write the repository summary now, following the required sections.`,
      },
    ], { temperature: 0.2, maxTokens: 2600, onDelta, signal });
    return { markdown: markdown.trim(), filesUsed: files.length, mode: 'direct' };
  }

  // Map phase: notes per group of files.
  let notes = '';
  let used = 0;
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    onProgress(`Reading file group ${i + 1} of ${chunks.length}…`);
    const files = await loadContextFiles(store, chunks[i].map((f) => f.path), {
      perFileChars: 5000, totalChars: 20_000, signal, onProgress,
    });
    if (!files.length) continue;
    used += files.length;
    onProgress(`Summarising file group ${i + 1} of ${chunks.length}…`);
    const part = await chat([
      { role: 'system', content: NOTES_SYSTEM },
      {
        role: 'user',
        content: `${files.map((f) => formatFileBlock(f, { maxChars: 5000 })).join('\n\n')}\n\nWrite the per-file notes.`,
      },
    ], { temperature: 0.15, maxTokens: 1100, signal });
    notes += `\n\n### Group ${i + 1} notes\n${part.trim()}`;
  }

  if (!used) throw fallbackNotesError();
  onProgress('Synthesising the final summary…');

  const markdown = await chat([
    { role: 'system', content: SUMMARY_SYSTEM },
    {
      role: 'user',
      content: `${facts}

## Repository map
\`\`\`
${map}
\`\`\`

## Per-file notes gathered from the code
${notes}

Write the repository summary now. Ground every claim in the notes or the map. Mention uncertainty where the notes are thin.`,
    },
  ], { temperature: 0.2, maxTokens: 2600, onDelta, signal });

  return { markdown: markdown.trim(), filesUsed: used, mode: 'map-reduce' };
}

export async function suggestImprovements(store, { onProgress = () => {}, signal } = {}) {
  const repo = store.repo;
  const candidates = selectKeyFiles(repo.files, { limit: 10 });
  if (!candidates.length) throw fallbackNotesError();

  onProgress(`Reading ${candidates.length} representative files…`);
  const files = await loadContextFiles(store, candidates.map((f) => f.path), {
    perFileChars: 6000, totalChars: 32_000, signal, onProgress,
  });
  if (!files.length) throw fallbackNotesError();

  const signals = scanSignals(files);
  const signalText = signals.length
    ? signals.map((s) => `- ${s.file}:${s.line} — ${s.label}${s.snippet ? ` — \`${s.snippet.replaceAll('`', "'")}\`` : ''}`).join('\n')
    : 'No static patterns matched.';

  onProgress('Reviewing the code…');
  const raw = await chat([
    { role: 'system', content: SUGGESTIONS_SYSTEM },
    {
      role: 'user',
      content: `${repoFacts(repo)}

## Files under review
${files.map((f) => formatFileBlock(f, { maxChars: 6000 })).join('\n\n')}

## Static signals detected in those files (verify before treating as confirmed)
${signalText}

Return the JSON array of findings now.`,
    },
  ], { temperature: 0.15, maxTokens: 3200, signal });

  return { findings: parseFindings(raw), filesUsed: files.length, signals: signals.length };
}

export async function askQuestion(store, {
  question, filePath = null, history = [], signal, onDelta, onProgress = () => {},
}) {
  const repo = store.repo;
  const priorUser = history.filter((m) => m.role === 'user').slice(-2).map((m) => m.content).join(' ');
  const query = `${priorUser} ${question}`.trim();

  const picked = retrieveFiles(repo.files, query, { limit: filePath ? 5 : 6 }).map((f) => f.path);
  const paths = (filePath ? [filePath, ...picked.filter((p) => p !== filePath)] : picked)
    .filter(isTextFile)
    .slice(0, filePath ? 6 : 6);

  onProgress('Retrieving the most relevant files…');
  const files = await loadContextFiles(store, paths, {
    perFileChars: 5000, totalChars: 24_000, signal, onProgress,
  });

  const map = buildRepoMap(repo.root, { maxChars: 5000 });
  const system = `You are Copro, a precise assistant for this GitHub repository.

${repoFacts(repo)}

## Repository map
\`\`\`
${map}
\`\`\`

## Retrieved files (format: "  12| code" where 12 is the line number)
${files.length
  ? files.map((f) => formatFileBlock(f, { maxChars: 5000 })).join('\n\n')
  : 'No file contents could be retrieved for this question.'}

${filePath ? `The user is currently viewing \`${filePath}\`. Prioritise it when relevant.` : ''}

Answer rules:
- Answer from the provided context only. If the answer is not there, say what is missing instead of guessing.
- Cite files as \`path/to/file:line\` (ranges like \`path:12-30\` are fine) when you reference code.
- Be concrete and concise (under 400 words unless asked for a deep dive). Use bullets and small code snippets where they help.
- Never invent files, APIs or behaviour. Never claim a vulnerability without evidence.
- If the user asks for a beginner explanation, explain plainly and define jargon.`;

  const trimmedHistory = history.slice(-6).map((m) => ({
    role: m.role === 'assistant' ? 'assistant' : 'user',
    content: String(m.content || '').slice(0, 4000),
  })).filter((m) => m.content.trim());

  const messages = [
    { role: 'system', content: system },
    ...trimmedHistory,
    {
      role: 'user',
      content: filePath
        ? `${question}\n\n(Focus on \`${filePath}\` unless the question is about another file.)`
        : question,
    },
  ];

  onProgress('Thinking…');
  const text = await chat(messages, { temperature: 0.2, maxTokens: 1500, onDelta, signal });
  return { text, sources: files.map((f) => f.path) };
}

const CATEGORIES = new Set(['Performance', 'Security', 'Code quality', 'Architecture', 'Maintainability', 'Readability', 'Best practices']);
const SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);

export function parseFindings(raw) {
  let text = String(raw || '').trim();
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence) text = fence[1].trim();
  const start = text.indexOf('[');
  const end = text.lastIndexOf(']');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('The model did not return a JSON list of suggestions. Try again or use a stronger model.');
  }
  let json = text.slice(start, end + 1).replace(/,\s*([\]}])/g, '$1');
  let parsed;
  try { parsed = JSON.parse(json); }
  catch {
    throw new Error('The model returned malformed JSON. Re-run the review, or switch to a model that follows JSON instructions.');
  }
  if (!Array.isArray(parsed)) throw new Error('The model returned an unexpected suggestions format.');

  const seen = new Set();
  const findings = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') continue;
    const title = String(item.title || '').trim();
    if (!title) continue;
    const key = `${title.toLowerCase()}|${item.file || ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const severity = String(item.severity || 'medium').toLowerCase();
    const evidence = String(item.evidence || 'potential').toLowerCase();
    findings.push({
      title: title.slice(0, 200),
      category: CATEGORIES.has(item.category) ? item.category : 'Code quality',
      severity: SEVERITIES.has(severity) ? severity : 'medium',
      evidence: evidence === 'confirmed' ? 'confirmed' : 'potential',
      file: String(item.file || '').trim(),
      lines: item.lines == null ? '' : String(item.lines).trim().slice(0, 40),
      problem: String(item.problem || '').trim(),
      why: String(item.why || '').trim(),
      fix: String(item.fix || item.solution || '').trim(),
      patch: typeof item.patch === 'string' ? item.patch.trim() : '',
      patchLanguage: String(item.patchLanguage || '').trim().slice(0, 30),
    });
  }

  const severityRank = { critical: 0, high: 1, medium: 2, low: 3 };
  findings.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
  return findings.slice(0, 12);
}

export function findingsToMarkdown(findings) {
  return findings.map((f, i) => {
    const lines = [
      `### ${i + 1}. ${f.title}`,
      '',
      `- **Category:** ${f.category}`,
      `- **Severity:** ${f.severity}`,
      `- **Evidence:** ${f.evidence === 'confirmed' ? 'confirmed in code' : 'potential improvement'}`,
      f.file ? `- **File:** \`${f.file}${f.lines ? `:${f.lines}` : ''}\`` : '',
      '',
      `**Problem.** ${f.problem}`,
      '',
      `**Why it matters.** ${f.why}`,
      '',
      `**Recommended fix.** ${f.fix}`,
    ];
    if (f.patch) {
      lines.push('', '```' + (f.patchLanguage || 'diff'), f.patch, '```');
    }
    return lines.filter((l) => l !== undefined).join('\n');
  }).join('\n\n');
}
