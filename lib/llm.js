// Streaming client for OpenAI-compatible chat APIs (OpenRouter, Ollama,
// Groq, vLLM, LM Studio, ...). Used with open-weight models.

export class LlmError extends Error {
  constructor(message, status, extra = {}) {
    super(message);
    this.status = status;
    Object.assign(this, extra);   // daily (bool), retryAfter (seconds)
  }
}

const isDaily = (m) => /per[-_ ]?day|perday|daily|\bRPD\b/i.test(m || "");
const NAMES = { openrouter: "OpenRouter", groq: "Groq", gemini: "Gemini", ollama: "Ollama" };
export const providerName = (id) => NAMES[id] || "the model server";

function friendly(status, message, s) {
  const where = providerName(s.provider);
  if (status === 401) return `${where} rejected the API key. Check it on the LazyCoder settings page.`;
  if (status === 402) return "This model needs credits on OpenRouter. Pick a model ending in :free in settings.";
  if (status === 403 && s.provider === "ollama")
    return "Ollama blocked the extension. Set the environment variable OLLAMA_ORIGINS=chrome-extension://* and restart Ollama (see README).";
  if (status === 404) return `Model "${s.model}" wasn't found on ${where}. ${s.provider === "ollama" ? `Run: ollama pull ${s.model}` : "Check the model name in settings."}`;
  if (status === 413) return `The conversation is too long for ${where}'s free limit. Start a new session, or use another provider.`;
  if (status === 429 && isDaily(message) && s.provider !== "openrouter") return `You've used today's free ${where} requests. They reset tomorrow.`;
  if (status === 429 && isDaily(message))
    return "You've used today's free OpenRouter requests (about 50 a day on an account with no credits). It resets at midnight UTC. To keep going now: add $10 of credit once on OpenRouter (free models then allow about 1,000 a day and you aren't charged for them), or switch to Ollama in LazyCoder's settings.";
  if (status === 429) return `${where}'s free model is busy right now (too many requests a minute). LazyCoder already waited and retried. Try again in a minute.`;
  if (status >= 500) return `${where} had a server error (${status}). Try again.`;
  return message || `Request failed (${status}).`;
}

/** Removes <think>…</think> reasoning that some open models print inline. */
export function stripThinking(text) {
  let t = text.replace(/<think>[\s\S]*?<\/think>/gi, "");
  const open = t.search(/<think>/i);           // still thinking while streaming
  if (open !== -1) t = t.slice(0, open);
  return t.replace(/^\s+/, "");
}

/**
 * Streams one reply.
 * @param {object} s  settings (provider, baseUrl, apiKey, model, fallbackModels, reasoning)
 * @param {{role:string, content:string}[]} messages  OpenAI-style messages incl. the system message
 * @returns {Promise<{text: string, model: string, finishReason: string|null}>}
 */
export async function streamChat(s, messages, { onText, signal, maxTokens = 4096 } = {}) {
  const body = { model: s.model, messages, stream: true, max_tokens: maxTokens, temperature: 0.6 };

  if (s.provider === "openrouter") {
    const fallbacks = (s.fallbackModels || "").split(",").map((m) => m.trim()).filter(Boolean);
    if (fallbacks.length) body.models = [s.model, ...fallbacks].slice(0, 3);
    body.reasoning = s.reasoning === "off" ? { enabled: false } : { effort: s.reasoning || "medium", exclude: true };
  } else if (s.provider === "groq" || s.provider === "gemini") {
    // gpt-oss on Groq and Gemini 3+ always think a little; "low" keeps replies fast.
    body.reasoning_effort = s.reasoning === "off" || !s.reasoning ? "low" : s.reasoning;
  }

  const headers = { "content-type": "application/json" };
  if (s.apiKey) headers.authorization = `Bearer ${s.apiKey}`;
  if (s.provider === "openrouter") headers["x-title"] = "LazyCoder Interview Coach";

  const url = s.baseUrl.replace(/\/+$/, "") + "/chat/completions";
  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e.name === "AbortError") throw e;
    throw new LlmError(
      s.provider === "ollama"
        ? "Couldn't reach Ollama at " + s.baseUrl + ". Is it running? (Start the Ollama app, or run: ollama serve)"
        : "Couldn't reach " + s.baseUrl + ". Check your connection and the URL in settings.",
      0
    );
  }
  if (!res.ok) {
    let message = "";
    try {
      let err = await res.json();
      if (Array.isArray(err)) err = err[0];   // Gemini wraps errors in an array
      message = err?.error?.message || err?.message || "";
    } catch {}
    const ra = parseInt(res.headers.get("retry-after") || "", 10);
    throw new LlmError(friendly(res.status, message, s), res.status, { daily: res.status === 429 && isDaily(message), retryAfter: Number.isFinite(ra) ? ra : null });
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "", raw = "", model = s.model, finishReason = null;

  const handleLine = (line) => {
    if (!line.startsWith("data:")) return;          // skips ": keep-alive" comments
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") return;
    let j;
    try { j = JSON.parse(data); } catch { return; }
    if (j.error) throw new LlmError(friendly(j.error.code || 0, j.error.message, s), j.error.code || 0, { daily: j.error.code === 429 && isDaily(j.error.message) });
    if (j.model) model = j.model;
    const choice = j.choices?.[0];
    if (!choice) return;
    const piece = choice.delta?.content;
    if (piece) {
      raw += piece;
      onText?.(stripThinking(raw));
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, nl).replace(/\r$/, "");
      buffer = buffer.slice(nl + 1);
      handleLine(line);
    }
  }
  if (buffer) handleLine(buffer.trim());
  return { text: stripThinking(raw).trim(), model, finishReason };
}
