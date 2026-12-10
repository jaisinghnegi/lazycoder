// Shared settings + provider presets. All providers speak the OpenAI-compatible
// /chat/completions API, so any open model host can be plugged in.

export const PROVIDERS = {
  openrouter: {
    label: "OpenRouter — free open models (free account key)",
    baseUrl: "https://openrouter.ai/api/v1",
    model: "nvidia/nemotron-3-ultra-550b-a55b:free",
    // Tried in order if the main model is rate-limited or down. Keep only :free IDs so it stays free.
    fallbackModels: "google/gemma-4-31b-it:free, openrouter/free",
    needsKey: true,
    keyUrl: "https://openrouter.ai/settings/keys",
  },
  groq: {
    label: "Groq — fast open models (free key)",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-120b",
    fallbackModels: "",
    needsKey: true,
    keyUrl: "https://console.groq.com/keys",
  },
  gemini: {
    label: "Google Gemini (free key from AI Studio)",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    model: "gemini-3.8-flash",
    fallbackModels: "",
    needsKey: true,
    keyUrl: "https://aistudio.google.com/api-keys",
  },
  ollama: {
    label: "Ollama — runs on your own computer (no key)",
    baseUrl: "http://localhost:11434/v1",
    model: "gemma4:12b-it-qat",
    fallbackModels: "",
    needsKey: false,
  },
  custom: {
    label: "Other OpenAI-compatible endpoint",
    baseUrl: "",
    model: "",
    fallbackModels: "",
    needsKey: false,
  },
};

export const DEFAULTS = {
  provider: "groq",
  baseUrl: PROVIDERS.groq.baseUrl,
  apiKey: "",
  model: PROVIDERS.groq.model,
  fallbackModels: PROVIDERS.groq.fallbackModels,
  reasoning: "off",           // off | medium | high (OpenRouter reasoning models). Off = fast replies.
  idleMinutes: 6,
  watchEditor: true,          // let LazyCoder read the LeetCode editor continuously
  liveGapSeconds: 45,         // Interview: minimum gap between automatic questions
  defaultMode: "live",        // learn | live (Interview)
  backupKeys: {},             // { openrouter?, groq?, gemini? }: used in this order when the main provider is out of requests
};

export const BACKUP_PROVIDERS = ["groq", "gemini", "openrouter"];   // tried in this order after the main provider

/** The main provider, then every backup provider that has a key (skipping the main one). */
export function providerChain(s) {
  const chain = [s];
  for (const id of BACKUP_PROVIDERS) {
    const key = (s.backupKeys || {})[id];
    if (!key || id === s.provider) continue;
    const p = PROVIDERS[id];
    chain.push({ ...s, provider: id, baseUrl: p.baseUrl, model: p.model, fallbackModels: p.fallbackModels, apiKey: key });
  }
  return chain;
}

export async function loadSettings() {
  const s = { ...DEFAULTS, ...(await chrome.storage.local.get(Object.keys(DEFAULTS))) };
  // A key saved by the earlier Claude-based version is useless here.
  if (s.apiKey.startsWith("sk-ant-")) s.apiKey = "";
  return s;
}

export function isReady(s) {
  const p = PROVIDERS[s.provider] || PROVIDERS.custom;
  return !!s.baseUrl && !!s.model && (!p.needsKey || !!s.apiKey);
}

/**
 * v0.6: Groq is the default. If OpenRouter was the main provider and a Groq key is saved as a backup,
 * make Groq the main one and keep the OpenRouter key as a backup. Runs once.
 */
export async function migrateToGroqDefault() {
  const st = await chrome.storage.local.get(["provider", "apiKey", "backupKeys", "groqDefaultMigrated"]);
  if (st.groqDefaultMigrated) return;
  const bk = { ...(st.backupKeys || {}) };
  const upd = { groqDefaultMigrated: true };
  if (st.provider === "openrouter" && bk.groq) {
    if (st.apiKey) bk.openrouter = st.apiKey;
    const groqKey = bk.groq;
    delete bk.groq;
    Object.assign(upd, { provider: "groq", baseUrl: PROVIDERS.groq.baseUrl, model: PROVIDERS.groq.model, fallbackModels: "", apiKey: groqKey, backupKeys: bk });
  }
  await chrome.storage.local.set(upd);
}
