// Configurable OpenAI-compatible chat client. No credentials are ever hardcoded.

import { storage } from './utils.js';

const SETTINGS_KEY = 'copro.settings.v1';

export class AIError extends Error {
  constructor(message, { code = 'ai', hint = '', status = 0 } = {}) {
    super(message);
    this.name = 'AIError';
    this.code = code;
    this.hint = hint;
    this.status = status;
  }
}

export const AI_DEFAULTS = Object.freeze({
  baseUrl: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
});

export function getSettings() {
  const raw = storage.get(SETTINGS_KEY, {}) || {};
  const ai = raw.ai || {};
  return {
    ai: {
      baseUrl: typeof ai.baseUrl === 'string' ? ai.baseUrl : '',
      model: typeof ai.model === 'string' ? ai.model : '',
      key: typeof ai.key === 'string' ? ai.key : '',
    },
    githubToken: typeof raw.githubToken === 'string' ? raw.githubToken : '',
    theme: ['dark', 'light', 'system'].includes(raw.theme) ? raw.theme : 'dark',
  };
}

export function saveSettings(next) {
  const merged = {
    ...getSettings(),
    ...next,
    ai: { ...getSettings().ai, ...(next.ai || {}) },
  };
  storage.set(SETTINGS_KEY, merged);
  return merged;
}

export function getAIConfig() {
  const { ai } = getSettings();
  return {
    baseUrl: (ai.baseUrl || AI_DEFAULTS.baseUrl).trim(),
    model: (ai.model || AI_DEFAULTS.model).trim(),
    key: ai.key.trim(),
  };
}

export function isAIConfigured() {
  const cfg = getAIConfig();
  return Boolean(cfg.key && cfg.baseUrl && cfg.model);
}

function buildEndpoint(baseUrl) {
  const trimmed = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) throw new AIError('No API endpoint configured.', { code: 'config', hint: 'Open Settings and enter an OpenAI-compatible base URL.' });
  if (/\/chat\/completions$/.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

function messageFromError(status, text) {
  let detail = '';
  try {
    const parsed = JSON.parse(text);
    detail = parsed?.error?.message || parsed?.message || '';
  } catch { detail = String(text || '').slice(0, 300); }

  if (status === 401 || status === 403) {
    return new AIError('The AI provider rejected the API key.', {
      code: 'auth', status,
      hint: detail || 'Check the key in Settings, and that it is allowed to use the selected model.',
    });
  }
  if (status === 404) {
    return new AIError('The AI endpoint or model was not found.', {
      code: 'endpoint', status,
      hint: detail || 'Verify the base URL (usually ending in /v1) and the exact model name.',
    });
  }
  if (status === 429) {
    return new AIError('The AI provider is rate limiting or out of quota.', {
      code: 'rate-limit', status,
      hint: detail || 'Wait a moment, check your provider quota, or choose a smaller model.',
    });
  }
  return new AIError(`AI request failed (${status}).`, {
    code: 'http', status,
    hint: detail || 'The provider returned an error. Check the endpoint, model and key.',
  });
}

function networkError(err) {
  if (err.name === 'AbortError') return err;
  return new AIError('Could not reach the AI provider.', {
    code: 'network',
    hint: 'The endpoint may be wrong, the provider may block browser (CORS) requests, or you may be offline. Many providers only allow server-side calls.',
  });
}

async function sendRequest(url, cfg, payload, signal) {
  return fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.key}`,
    },
    body: JSON.stringify(payload),
    signal,
  });
}

/**
 * Stream a chat completion. Returns the full text; onDelta(chunk, fullText)
 * is called for each streamed fragment when supported.
 */
export async function chat(messages, {
  signal,
  onDelta,
  temperature = 0.2,
  maxTokens = 1400,
  stream = true,
} = {}) {
  const cfg = getAIConfig();
  if (!cfg.key) {
    throw new AIError('AI is not configured yet.', {
      code: 'no-key',
      hint: 'Add an OpenAI-compatible endpoint, model and API key in Settings. Repository exploration works without it.',
    });
  }
  const url = buildEndpoint(cfg.baseUrl);

  const payload = {
    model: cfg.model,
    messages,
    temperature,
    max_tokens: maxTokens,
    stream,
  };

  let res;
  try {
    res = await sendRequest(url, cfg, payload, signal);
  } catch (err) {
    throw networkError(err);
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    // Some newer OpenAI models renamed max_tokens; retry once.
    if (res.status === 400 && /max_tokens/i.test(text)) {
      const retryPayload = { ...payload, max_completion_tokens: maxTokens };
      delete retryPayload.max_tokens;
      try {
        res = await sendRequest(url, cfg, retryPayload, signal);
      } catch (err) {
        throw networkError(err);
      }
      if (!res.ok) {
        const retryText = await res.text().catch(() => '');
        throw messageFromError(res.status, retryText);
      }
    } else {
      throw messageFromError(res.status, text);
    }
  }

  const contentType = res.headers.get('content-type') || '';
  if (!stream || !contentType.includes('text/event-stream') || !res.body) {
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch {
      throw new AIError('The provider returned an unexpected response.', {
        code: 'parse',
        hint: 'Make sure the endpoint implements the OpenAI chat-completions API.',
      });
    }
    if (data?.error) throw messageFromError(res.status, JSON.stringify(data));
    const content = data?.choices?.[0]?.message?.content
      ?? data?.choices?.[0]?.text
      ?? '';
    if (typeof content !== 'string' || !content.trim()) {
      throw new AIError('The provider returned an empty completion.', { code: 'empty', hint: 'Try another model or ask again.' });
    }
    if (onDelta) onDelta(content, content);
    return content;
  }

  // Parse Server-Sent Events.
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let finished = false;

  while (!finished) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    let newline;
    while ((newline = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, newline).replace(/\r$/, '');
      buffer = buffer.slice(newline + 1);
      if (!line.startsWith('data:')) continue;
      const payloadText = line.slice(5).trim();
      if (!payloadText) continue;
      if (payloadText === '[DONE]') { finished = true; break; }
      let json;
      try { json = JSON.parse(payloadText); } catch { continue; }
      if (json.error) throw messageFromError(500, JSON.stringify(json));
      const delta = json.choices?.[0]?.delta?.content
        ?? json.choices?.[0]?.delta?.reasoning_content
        ?? json.choices?.[0]?.text
        ?? '';
      if (delta) {
        full += delta;
        if (onDelta) onDelta(delta, full);
      }
    }
  }

  if (!full.trim()) {
    throw new AIError('The provider returned an empty response.', {
      code: 'empty',
      hint: 'The model may not support streaming with this endpoint. Try again, or choose a different model.',
    });
  }
  return full;
}

export async function testConnection() {
  const reply = await chat(
    [
      { role: 'system', content: 'You are a connectivity test. Reply with exactly: OK' },
      { role: 'user', content: 'Ping' },
    ],
    { stream: false, maxTokens: 8, temperature: 0 },
  );
  return reply.trim().slice(0, 40);
}
