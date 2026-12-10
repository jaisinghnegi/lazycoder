import { streamChat } from "../lib/llm.js";
import { PROVIDERS, BACKUP_PROVIDERS, loadSettings, isReady, providerChain } from "../lib/settings.js";

const $ = (id) => document.getElementById(id);
const status = (msg, err = false) => { $("status").textContent = msg; $("status").className = err ? "err" : ""; };

for (const [id, p] of Object.entries(PROVIDERS)) $("provider").add(new Option(p.label, id));

function read() {
  return {
    provider: $("provider").value,
    baseUrl: $("baseUrl").value.trim(),
    apiKey: $("apiKey").value.trim(),
    model: $("model").value.trim(),
    fallbackModels: $("fallbackModels").value.trim(),
    reasoning: $("reasoning").value,
    idleMinutes: Math.max(0, Math.min(60, parseInt($("idleMinutes").value, 10) || 0)),
    watchEditor: $("watchEditor").checked,
    liveGapSeconds: Math.max(15, Math.min(600, parseInt($("liveGapSeconds").value, 10) || 45)),
    backupKeys: Object.fromEntries(BACKUP_PROVIDERS.map((id) => [id, $(`bk-${id}`).value.trim()]).filter(([, k]) => k)),
  };
}

function showProvider(id) {
  document.querySelectorAll(".guide").forEach((g) => g.classList.add("hidden"));
  $(`guide-${id}`).classList.remove("hidden");
  $("fallback-field").classList.toggle("hidden", id !== "openrouter");
  $("reasoning-field").classList.toggle("hidden", !["openrouter", "groq", "gemini"].includes(id));
  // The main provider doesn't need a backup slot.
  document.querySelectorAll(".backup").forEach((b) => b.classList.toggle("hidden", b.dataset.id === id));
  $("key-field").classList.toggle("hidden", id === "ollama");
  $("key-optional").classList.toggle("hidden", !!PROVIDERS[id].needsKey);
  $("apiKey").placeholder = id === "openrouter" ? "sk-or-v1-..." : "";
}

const s = await loadSettings();
$("provider").value = s.provider;
$("baseUrl").value = s.baseUrl;
$("apiKey").value = s.apiKey;
$("model").value = s.model;
$("fallbackModels").value = s.fallbackModels;
$("reasoning").value = s.reasoning;
$("idleMinutes").value = s.idleMinutes;
$("watchEditor").checked = s.watchEditor;
$("liveGapSeconds").value = s.liveGapSeconds;
for (const id of BACKUP_PROVIDERS) $(`bk-${id}`).value = (s.backupKeys || {})[id] || "";
showProvider(s.provider);

$("provider").addEventListener("change", () => {
  const p = PROVIDERS[$("provider").value];
  $("baseUrl").value = p.baseUrl;
  $("model").value = p.model;
  $("fallbackModels").value = p.fallbackModels;
  if (!p.needsKey) $("apiKey").value = $("provider").value === "ollama" ? "" : $("apiKey").value;
  showProvider($("provider").value);
});

$("toggle").addEventListener("click", () => {
  const show = $("apiKey").type === "password";
  $("apiKey").type = show ? "text" : "password";
  $("toggle").textContent = show ? "Hide" : "Show";
});

// Hosts other than the preset ones need permission so the extension can reach them.
async function ensureHostPermission(baseUrl) {
  let origin;
  try { origin = new URL(baseUrl).origin + "/*"; } catch { throw new Error("The base URL isn't a valid URL."); }
  if (await chrome.permissions.contains({ origins: [origin] })) return true;
  try {
    return await chrome.permissions.request({ origins: [origin] });
  } catch (e) {
    // Happens when Chrome is still running an older manifest of this extension.
    throw new Error(
      "Chrome is still using an older version of LazyCoder. Go to chrome://extensions, click the reload icon on LazyCoder's card, then reopen this page.\n(" + e.message + ")"
    );
  }
}

async function save() {
  const v = read();
  if (!v.baseUrl || !v.model) { status("Base URL and model are required.", true); return null; }
  if (!(await ensureHostPermission(v.baseUrl))) { status("LazyCoder needs permission to contact " + v.baseUrl + ".", true); return null; }
  await chrome.storage.local.set(v);
  return v;
}

// Never fail silently: show any error from a button handler on the page.
const guarded = (fn) => async () => {
  try { await fn(); } catch (e) { console.error(e); status(e.message || String(e), true); }
};

$("save").addEventListener("click", guarded(async () => {
  const v = await save();
  if (!v) return;
  if (!isReady(v)) status("Saved — but this provider needs an API key before LazyCoder can start.", true);
  else status("Saved. Open a LeetCode or NeetCode problem and click the LazyCoder icon.");
}));

$("show-backups").addEventListener("click", () => {
  const show = $("bk-groq").type === "password";
  for (const id of BACKUP_PROVIDERS) $(`bk-${id}`).type = show ? "text" : "password";
  $("show-backups").textContent = show ? "Hide keys" : "Show keys";
});

$("test-backups").addEventListener("click", guarded(async () => {
  const v = await save();
  if (!v) return;
  const backups = providerChain(v).slice(1);
  if (!backups.length) return status("Paste at least one backup key first.", true);
  const lines = [];
  for (const b of backups) {
    status(`Testing ${PROVIDERS[b.provider].label.split(" —")[0]}…\n` + lines.join("\n"));
    try {
      const t0 = performance.now();
      const res = await streamChat(b, [
        { role: "system", content: "You are a connection test. Reply with exactly: ready" },
        { role: "user", content: "ping" },
      ], { maxTokens: 2500 });
      lines.push(`\u2713 ${b.provider}: ${res.model} replied in ${((performance.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) {
      lines.push(`\u2717 ${b.provider}: ${e.message}`);
    }
  }
  status(lines.join("\n"), lines.some((l) => l.startsWith("\u2717")));
}));

$("test").addEventListener("click", guarded(async () => {
  const v = await save();
  if (!v) return;
  if (!isReady(v)) return status("Add an API key first.", true);
  status(`Testing ${v.model}…`);
  try {
    const t0 = performance.now();
    const res = await streamChat(v, [
      { role: "system", content: "You are a connection test. Reply with exactly: ready" },
      { role: "user", content: "ping" },
    ], { maxTokens: 400 });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    status(`Works. ${res.model} replied in ${secs}s: "${res.text.slice(0, 60)}"`);
  } catch (e) {
    status(e.message, true);
  }
}));
