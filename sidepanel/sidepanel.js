// The side panel is a view: the coach engine runs in the service worker
// (lib/engine.js). The panel renders the session stored in chrome.storage.local,
// shows streamed replies, and sends commands for the buttons and chat box.
import { loadSettings as readSettings, isReady, DEFAULTS, PROVIDERS, BACKUP_PROVIDERS } from "../lib/settings.js";
import { getActiveTab, isSupported, readPage } from "../lib/page.js";
import { renderMarkdown } from "../lib/markdown.js";
import { MAX_HINT_LEVEL, TARGET_MINUTES, MODES } from "../lib/prompts.js";

const $ = (id) => document.getElementById(id);
const el = {
  chat: $("chat"), empty: $("empty"), composer: $("composer"), endedBar: $("ended-bar"),
  problemBar: $("problem-bar"), title: $("problem-title"), diff: $("problem-diff"), modeSelect: $("mode-select"),
  timerText: $("timer-text"), timerTarget: $("timer-target"), timerBtn: $("btn-timer"), ladder: $("ladder"),
  watch: $("watch"), watchText: $("watch-text"),
  input: $("input"), send: $("btn-send"), stuck: $("btn-stuck"), code: $("btn-code"), submitted: $("btn-submitted"),
  reveal: $("btn-reveal"), end: $("btn-end"),
  keyBanner: $("key-banner"), idleBanner: $("idle-banner"),
  emptyDetected: $("empty-detected"), detectedTitle: $("detected-title"), emptyHint: $("empty-hint"),
};

const sessionKey = (k) => `session3:${k}`;
let settings = { ...DEFAULTS };
let page = null;        // problem read from the active LeetCode tab
let session = null;     // the session shown (a copy of what the engine stored)
let selectedMode = "live";

const send = (cmd, extra = {}) =>
  chrome.runtime.sendMessage({ ...extra, type: "probe:cmd", cmd, key: extra.key ?? session?.key })
    .catch((e) => ({ ok: false, error: e.message }));
const busy = () => !!session?.busy;

async function loadSettings() {
  settings = await readSettings();
  if (!session) selectedMode = settings.defaultMode;
  el.keyBanner.classList.toggle("hidden", isReady(settings));
}
async function loadSession(key) {
  return (await chrome.storage.local.get(sessionKey(key)))[sessionKey(key)] || null;
}

// ---------- time ----------
const elapsed = () => !session ? 0 : session.elapsedMs + (session.runningSince ? Date.now() - session.runningSince : 0);
const targetMin = () => TARGET_MINUTES[(session?.problem?.difficulty || "").toLowerCase()] || null;
const fmt = (ms) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  const mm = String(m).padStart(2, "0"), ss = String(sec).padStart(2, "0");
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
};
function tick() {
  if (!session) return;
  const ms = elapsed();
  el.timerText.textContent = fmt(ms);
  const t = targetMin();
  el.timerTarget.textContent = t ? ` / ${t}:00` : "";
  el.timerText.parentElement.classList.toggle("over", !!t && ms > t * 60000);
  el.timerBtn.innerHTML = session.runningSince ? "&#x23f8;" : "&#x25b6;";
  const idle = session.runningSince && !busy() && !session.ended && settings.idleMinutes > 0 &&
    Date.now() - session.lastActivity > settings.idleMinutes * 60000 && session.idleDismissed < session.lastActivity;
  el.idleBanner.classList.toggle("hidden", !idle);
}
setInterval(tick, 1000);

// ---------- rendering ----------
function renderItem(item) {
  const div = document.createElement("div");
  div.className = `msg ${item.kind}${item.cls ? " " + item.cls : ""}`;
  if (item.kind === "debrief") {
    const s = item.stats || {};
    div.innerHTML = `<span class="tag">Debrief</span>
      <div class="stats">
        <div class="stat"><b>${s.elapsedMin ?? 0}m</b><span>time</span></div>
        <div class="stat"><b>${s.stuckCount ?? 0}</b><span>stuck presses</span></div>
        <div class="stat"><b>${s.maxLevelShort ?? "-"}</b><span>most help</span></div>
        <div class="stat"><b>${s.submissionCount ?? 0}</b><span>submissions</span></div>
      </div>${renderMarkdown(item.text)}`;
  } else if (["note", "error", "event"].includes(item.kind)) {
    div.textContent = item.text;
  } else {
    div.innerHTML = renderMarkdown(item.text);
    if (item.label) div.insertAdjacentHTML("afterbegin", `<span class="tag">${item.label}</span>`);
    if (item.kind === "user" && item.quote) {
      const q = document.createElement("div");
      q.className = "quote";
      q.textContent = shorten(item.quote, 140);
      div.prepend(q);
    }
    if (item.kind === "assistant" && item.text) {
      const b = document.createElement("button");
      b.className = "reply-btn";
      b.type = "button";
      b.title = "Reply to this message";
      b.textContent = "\u21a9 Reply";
      b.addEventListener("click", () => setReply(item.text));
      div.appendChild(b);
    }
  }
  el.chat.appendChild(div);
  return div;
}

// ---------- reply to a specific message ----------
let replyTo = null;
const shorten = (t, n) => { const s = String(t).replace(/```[\s\S]*?```/g, "[code]").replace(/[`*_#>]/g, "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "\u2026" : s; };
const replyBar = document.createElement("div");
replyBar.className = "reply-bar hidden";
replyBar.innerHTML = '<span class="reply-label">Replying to</span><span class="reply-text"></span><button type="button" class="reply-x" title="Cancel reply" aria-label="Cancel reply">\u00d7</button>';
el.input.closest(".input-row").before(replyBar);
replyBar.querySelector(".reply-x").addEventListener("click", () => setReply(null));
function setReply(text) {
  replyTo = text || null;
  replyBar.classList.toggle("hidden", !replyTo);
  replyBar.querySelector(".reply-text").textContent = replyTo ? shorten(replyTo, 110) : "";
  if (replyTo) el.input.focus();
}
const scrollDown = () => { el.chat.scrollTop = el.chat.scrollHeight; };

function renderLadder() {
  const lvl = session?.hintLevel ?? 0;
  el.ladder.classList.toggle("revealed", !!session?.revealed);
  el.ladder.querySelectorAll(".rung").forEach((r) => {
    const n = +r.dataset.level;
    r.classList.toggle("on", n <= lvl);
    r.classList.toggle("current", n === lvl && !session?.revealed);
  });
}

function updateWatch() {
  if (!session) return;
  const set = (state, text) => { el.watch.className = `watch ${state}`; el.watchText.textContent = text; };
  if (session.problem.source !== "leetcode") return set("off", session.manualCode ? "Using your pasted code" : "No editor for this problem. Use Paste code.");
  if (!settings.watchEditor) return set("off", "Editor watching is off (settings)");
  const what = session.mode === "live" ? "asks about your edits, interviews you after you submit" : "comments as you code";
  const ed = session.editor;
  const info = ed ? ` · ${ed.language || "code"} · ${ed.lines} lines` : "";
  set(busy() ? "on thinking" : "on", `Watching your editor${info} · ${what}`);
}

function renderControls() {
  const ready = isReady(settings);
  const isLc = session?.problem?.source === "leetcode";
  [el.send, el.stuck, el.code, el.submitted, el.reveal, el.end].forEach((b) => (b.disabled = busy() || !ready));
  el.stuck.disabled ||= !!session?.revealed;
  el.reveal.disabled ||= !!session?.revealed;
  const maxed = (session?.hintLevel ?? 0) >= MAX_HINT_LEVEL;
  el.stuck.textContent = session?.mode === "learn" ? "Explain more" : maxed ? "I'm still stuck" : "I'm stuck";
  el.submitted.classList.toggle("hidden", session?.mode !== "live");
  el.code.classList.toggle("hidden", !!isLc && settings.watchEditor);
  el.modeSelect.disabled = busy();
  updateWatch();
}

function renderModeCards() {
  if (!MODES[selectedMode]) selectedMode = "live";
  document.querySelectorAll(".mode-card").forEach((c) => {
    const on = c.dataset.mode === selectedMode;
    c.classList.toggle("selected", on);
    c.setAttribute("aria-checked", String(on));
  });
  $("mode-blurb").textContent = MODES[selectedMode].blurb;
}

// ---------- provider chips under the input ----------
const SHORT = { groq: "Groq", gemini: "Gemini", openrouter: "OpenRouter" };
const keyFor = (id) => (settings.provider === id ? settings.apiKey : (settings.backupKeys || {})[id]) || "";
function renderProviders() {
  const box = $("providers");
  box.innerHTML = "";
  for (const id of BACKUP_PROVIDERS) {
    const b = document.createElement("button");
    const has = !!keyFor(id), on = settings.provider === id;
    b.type = "button";
    b.className = `prov${on ? " on" : ""}${has ? "" : " locked"}`;
    b.textContent = SHORT[id];
    b.title = on ? `${SHORT[id]} answers first (${settings.model})` : has ? `Use ${SHORT[id]} first` : `Add a free ${SHORT[id]} key in settings`;
    b.addEventListener("click", () => (has ? useProvider(id) : chrome.runtime.openOptionsPage()));
    box.append(b);
  }
}
// Make another provider the main one; the old main key becomes a backup, so nothing is lost.
async function useProvider(id) {
  if (settings.provider === id) return;
  const bk = { ...(settings.backupKeys || {}) };
  if (BACKUP_PROVIDERS.includes(settings.provider) && settings.apiKey) bk[settings.provider] = settings.apiKey;
  const key = bk[id];
  delete bk[id];
  const p = PROVIDERS[id];
  await chrome.storage.local.set({ provider: id, baseUrl: p.baseUrl, model: p.model, fallbackModels: p.fallbackModels, apiKey: key, backupKeys: bk });
}

function render() {
  const has = !!session;
  el.empty.classList.toggle("hidden", has);
  el.chat.classList.toggle("hidden", !has);
  el.problemBar.classList.toggle("hidden", !has);
  el.composer.classList.toggle("hidden", has && session.ended);
  el.endedBar.classList.toggle("hidden", !has || !session.ended);
  document.querySelector(".actions.in-session").classList.toggle("hidden", !has);
  $("mode-pill").classList.toggle("hidden", !has);
  if (has) $("mode-pill").textContent = MODES[session.mode]?.label || session.mode;
  el.input.placeholder = has ? "Answer, ask, or think out loud..." : "Ask LazyCoder anything...";
  renderProviders();
  if (!has) {
    const detected = page && page.title;
    el.emptyDetected.classList.toggle("hidden", !detected);
    el.emptyHint.classList.toggle("hidden", !!detected);
    if (detected) el.detectedTitle.textContent = page.title;
    document.querySelectorAll(".sugg").forEach((b) => (b.disabled = !detected));
    el.send.disabled = !detected;
    renderModeCards();
    return;
  }
  el.title.textContent = session.problem.title || "Untitled problem";
  el.title.title = session.problem.title || "";
  const d = (session.problem.difficulty || "").toLowerCase();
  el.diff.textContent = session.problem.difficulty || "?";
  el.diff.className = `pill ${d}`;
  el.modeSelect.value = session.mode;
  el.chat.innerHTML = "";
  session.view.forEach(renderItem);
  if (busy()) renderItem({ kind: "assistant", text: "" }).classList.add("typing");
  scrollDown();
  renderLadder();
  renderControls();
  tick();
}

// ---------- keeping in sync with the engine ----------
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (Object.keys(DEFAULTS).some((k) => k in changes)) loadSettings().then(render);
  const want = session?.key || (page?.slug ? `lc:${page.slug}` : null);
  if (want && changes[sessionKey(want)]) {
    session = changes[sessionKey(want)].newValue || null;
    render();
  }
});
chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type !== "probe:stream" || msg.key !== session?.key) return;
  const bubble = el.chat.querySelector(".msg.typing");
  if (!bubble) return;
  bubble.innerHTML = (msg.kind === "debrief" ? '<span class="tag">Debrief</span>' : "") + msg.html;
  scrollDown();
});

async function refresh() {
  const tab = await getActiveTab();
  page = isSupported(tab) ? await readPage(tab) : null;
  if (page?.slug) session = await loadSession(`lc:${page.slug}`);
  else if (!session) {
    const { activeManual } = await chrome.storage.local.get("activeManual");
    if (activeManual) session = await loadSession(activeManual);
  } // on other tabs, keep showing the current session
  render();
}
let refreshTimer = null;
const refreshSoon = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 400); };
chrome.tabs.onActivated.addListener(refreshSoon);
chrome.tabs.onUpdated.addListener((_id, info, tab) => { if (tab.active && (info.url || info.status === "complete")) refreshSoon(); });
chrome.windows?.onFocusChanged?.addListener(refreshSoon);

// ---------- actions ----------
async function act(cmd, extra) {
  const r = await send(cmd, extra);
  if (r?.error === "not-ready") { el.keyBanner.classList.remove("hidden"); chrome.runtime.openOptionsPage(); }
  return r;
}

// Start a session on the detected problem, optionally with the learner's own first question.
async function startOnPage(firstMessage) {
  if (!page) return;
  if (!isReady(settings)) { chrome.runtime.openOptionsPage(); return; }
  const { code, language, submission, ...problem } = page;
  return act("start", { key: `lc:${page.slug}`, problem, mode: selectedMode, ...(firstMessage ? { firstMessage } : {}) });
}

async function sendMessage() {
  const raw = el.input.value.trim();
  if (raw && !session && page) {
    el.input.value = "";
    el.input.style.height = "auto";
    const r = await startOnPage(raw);
    if (r && !r.ok && !el.input.value && r.error !== "not-ready") el.input.value = raw;
    return;
  }
  if (!raw || busy() || !session) return;
  el.input.value = "";
  el.input.style.height = "auto";
  const quote = replyTo;
  setReply(null);
  const r = await act("message", quote ? { text: raw, quote } : { text: raw });
  if (r && !r.ok && !el.input.value) { el.input.value = raw; setReply(quote); }
}

function dialogResult(dlg) {
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue), { once: true });
    dlg.returnValue = "";
    dlg.showModal();
  });
}

document.querySelectorAll(".mode-card").forEach((c) =>
  c.addEventListener("click", () => {
    selectedMode = c.dataset.mode;
    chrome.storage.local.set({ defaultMode: selectedMode });
    renderModeCards();
  })
);

$("btn-start").addEventListener("click", () => startOnPage());
document.querySelectorAll(".sugg[data-q]").forEach((b) => b.addEventListener("click", () => startOnPage(b.dataset.q)));

$("btn-paste-problem").addEventListener("click", async () => {
  $("pp-title").value = ""; $("pp-desc").value = ""; $("pp-diff").value = "";
  if ((await dialogResult($("dlg-problem"))) !== "ok") return;
  const problem = { source: "manual", title: $("pp-title").value.trim(), difficulty: $("pp-diff").value, description: $("pp-desc").value.trim(), url: "" };
  if (!problem.description) return;
  const key = `manual:${Date.now()}`;
  session = { key, problem, mode: selectedMode, view: [], busy: true, elapsedMs: 0, runningSince: Date.now(), hintLevel: 0, submissions: [], lastActivity: Date.now(), idleDismissed: 0 };
  render();
  await act("start", { key, problem, mode: selectedMode });
  session = await loadSession(key);
  render();
});

el.send.addEventListener("click", sendMessage);
el.input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); sendMessage(); }
});
el.input.addEventListener("input", () => {
  el.input.style.height = "auto";
  el.input.style.height = Math.min(el.input.scrollHeight, 160) + "px";
});
el.stuck.addEventListener("click", () => !busy() && act("stuck"));
el.reveal.addEventListener("click", async () => {
  if (busy() || !session) return;
  if ((await dialogResult($("dlg-reveal"))) === "ok") act("reveal");
});
el.end.addEventListener("click", () => !busy() && act("end"));
el.submitted.addEventListener("click", () => !busy() && act("manualSubmitted"));
el.code.addEventListener("click", async () => {
  if (busy() || !session) return;
  $("pc-code").value = session.manualCode || "";
  if ((await dialogResult($("dlg-code"))) !== "ok") return;
  const code = $("pc-code").value;
  if (code.trim()) act("pasteCode", { code });
});
el.modeSelect.addEventListener("change", async () => {
  const mode = el.modeSelect.value;
  if (!session || busy() || mode === session.mode) { el.modeSelect.value = session?.mode || mode; return; }
  const r = await act("mode", { mode });
  if (!r?.ok && session) el.modeSelect.value = session.mode;
});
async function newSession() {
  if (!session) return;
  if (!session.ended && !confirm("Start over? This clears the current chat for this problem.")) return;
  selectedMode = session.mode;
  await send("delete");
  session = null;
  await refresh();
}
$("btn-new").addEventListener("click", newSession);
$("btn-newtop").addEventListener("click", newSession);
$("btn-refresh").addEventListener("click", refresh);
$("btn-options").addEventListener("click", () => chrome.runtime.openOptionsPage());
function openVisualizer() {
  const sl = page?.slug || session?.key?.replace(/^lc:/, "");
  if (!sl) return;
  chrome.tabs.create({ url: chrome.runtime.getURL(`visualizer/visualizer.html?slug=${encodeURIComponent(sl)}`) });
}
$("btn-viz").addEventListener("click", openVisualizer);
$("btn-viz-empty").addEventListener("click", openVisualizer);
document.addEventListener("keydown", (e) => {
  if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === "KeyV") { e.preventDefault(); openVisualizer(); }
});
$("btn-key").addEventListener("click", () => chrome.runtime.openOptionsPage());
el.timerBtn.addEventListener("click", () => session && !session.ended && send("timer"));
$("btn-idle-nudge").addEventListener("click", () => session && !busy() && act("idleNudge"));
$("btn-idle-dismiss").addEventListener("click", () => session && send("idleDismiss"));

// ---------- boot ----------
await loadSettings();
await refresh();
