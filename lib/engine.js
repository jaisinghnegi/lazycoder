// The coach engine. Runs in the background service worker so it keeps working
// while the side panel is closed. The side panel and the in-editor popups
// (content/inline.js) are both views: they send commands here and render the
// session that this file stores in chrome.storage.local.

import { streamChat, providerName } from "./llm.js";
import { loadSettings, isReady, providerChain } from "./settings.js";
import { readPage, findProblemTab, slugOf, PROBLEM_TABS } from "./page.js";
import { renderMarkdown } from "./markdown.js";
import {
  MODES, systemPrompt, coachState, debriefRequest, HINT_LEVELS, MAX_HINT_LEVEL, TARGET_MINUTES,
  VISUALIZE_SYSTEM, visualizeRequest, EXPLAIN_LINES_SYSTEM, explainLinesRequest,
} from "./prompts.js";

export const sessionKey = (k) => `session3:${k}`;
const MIN_CHANGE_CHARS = 25;   // auto comments skip edits smaller than this
const PASS = /^\s*\[\[pass\]\]\s*$/i;
const CODE_REQUEST = /\b(give|show|write|send|tell|paste|need)\b.{0,30}\b(remaining|rest|full|complete|whole|entire|final|correct|actual)\b.{0,20}\b(code|solution|implementation|answer)\b|\b(remaining|rest of( the)?|full|complete|whole) (code|solution)\b|\bjust (give|show|tell) me\b|\bwrite (it|the code) for me\b/i;

// "I don't know", "can u tell the answer", "idk", "what's the answer?": answer the question LazyCoder just asked.
const ANSWER_REQUEST = /\b(i\s*)?(don'?t|dont|do not|dnt)\s+know\b|\bidk\b|\bno idea\b|\b(tell|give|show)\b.{0,15}\b(the\s+)?(answer|ans|asnwer|anwser|answr)\b|\bwhat('?s| is)\s+the\s+(answer|ans)\b|\bnot sure\b/i;
// Errors that make LazyCoder try the next provider: rate limits, out of credits, request too large, server errors, unreachable.
const SWITCH_ON = new Set([0, 402, 408, 413, 429, 500, 502, 503, 504, 529]);
const cooldown = new Map();   // provider -> time it may be used again (after a rate limit)
const THINK_WATCHDOG_MS = 35000;
const USER_TRIGGERS = new Set(["message", "first_message", "answer_request", "code_request", "stuck", "reveal"]);
const AUTO_TRIGGERS = new Set(["code_change", "test_run"]);   // no visible text after this long while "thinking": retry with thinking off
const LC_TABS = PROBLEM_TABS;
const cache = new Map();   // key -> session (authoritative while the worker is alive)
const busy = new Set();
const aborts = new Map();

// ---------- storage ----------
async function getSession(key) {
  if (!key) return null;
  if (cache.has(key)) return cache.get(key);
  const s = (await chrome.storage.local.get(sessionKey(key)))[sessionKey(key)] || null;
  if (s) {
    s.busy = busy.has(key);
    if (s.mode === "review") s.mode = "live";   // "After submit" was merged into Interview
    cache.set(key, s);
  }
  return s;
}
async function save(s) {
  cache.set(s.key, s);
  await chrome.storage.local.set({ [sessionKey(s.key)]: s });
  broadcastState(s);
}

function newSession(key, problem, mode) {
  const now = Date.now();
  return {
    key, problem, mode, api: [], view: [], busy: false,
    hintLevel: 0, stuckCount: 0, codeGiven: 0, revealed: false, ended: false,
    elapsedMs: 0, runningSince: null, autoPaused: false, lastActivity: now, idleDismissed: 0, createdAt: now,
    sentCode: null, probedCode: null, manualCode: null, editor: null,
    lastAutoAt: 0, lastUserAt: now,
    submissions: [], seenSubKey: null, pendingSubmission: null,
  };
}

// ---------- time ----------
const elapsedOf = (s) => s.elapsedMs + (s.runningSince ? Date.now() - s.runningSince : 0);
const targetOf = (s) => TARGET_MINUTES[(s.problem.difficulty || "").toLowerCase()] || null;
function startTimer(s) { if (!s.runningSince && !s.ended) { s.runningSince = Date.now(); s.autoPaused = false; } }
function pauseTimer(s, auto = false) {
  if (s.runningSince) { s.elapsedMs += Date.now() - s.runningSince; s.runningSince = null; s.autoPaused = auto; }
}

// ---------- talking to the views ----------
async function problemTabs(s) {
  if (s.problem.source !== "leetcode") return [];
  const tabs = await chrome.tabs.query({ url: LC_TABS });
  return tabs.filter((t) => slugOf(t.url) === s.problem.slug);
}
const toPanel = (msg) => chrome.runtime.sendMessage(msg).catch(() => {});
async function toPage(s, msg) {
  for (const t of await problemTabs(s)) chrome.tabs.sendMessage(t.id, msg).catch(() => {});
}
export function summary(s) {
  if (!s) return null;
  return {
    key: s.key, mode: s.mode, modeLabel: MODES[s.mode]?.label, title: s.problem.title, ended: s.ended, busy: !!s.busy,
    hintLevel: s.hintLevel, revealed: s.revealed, elapsedMs: s.elapsedMs, runningSince: s.runningSince, targetMin: targetOf(s),
  };
}
function broadcastState(s) { toPage(s, { type: "probe:state", session: summary(s) }); }

// ---------- code diff ----------
export function lineDiff(a, b) {
  const A = (a || "").split("\n"), B = (b || "").split("\n");
  if (A.length * B.length > 250000) return { text: "(large change)", chars: Math.abs((b || "").length - (a || "").length), lastAdded: B.length };
  const n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let chars = 0, i = 0, j = 0, lastAdded = null;
  while (i < n || j < m) {
    if (i < n && j < m && A[i] === B[j]) { i++; j++; continue; }
    if (j < m && (i >= n || L[i][j + 1] >= L[i + 1][j])) {
      if (B[j].trim()) { out.push(`+ line ${j + 1}: ${B[j]}`); chars += B[j].trim().length; lastAdded = j + 1; }
      j++;
    } else { if (A[i].trim()) { out.push(`- removed: ${A[i]}`); chars += A[i].trim().length; } i++; }
  }
  const text = out.length > 40 ? out.slice(0, 40).join("\n") + `\n… (${out.length - 40} more changed lines)` : out.join("\n");
  return { text, chars, lastAdded };
}

// ---------- turns ----------
const TAGS = /<\/?(coach_state|editor|edit|submission|run_result)\b[^>]*>/gi;
const scrub = (x) => (x || "").replace(TAGS, "");

function computeStats(s) {
  const lvl = s.revealed ? { name: "Solution revealed", short: "Reveal" } : HINT_LEVELS[s.hintLevel];
  const subs = s.submissions.map((x) => x.verdict);
  return {
    mode: s.mode, elapsedMin: Math.round(elapsedOf(s) / 60000), targetMin: targetOf(s), stuckCount: s.stuckCount,
    revealed: s.revealed, codeGiven: s.codeGiven, maxLevelName: lvl.name, maxLevelShort: lvl.short,
    submissions: subs.length ? `${subs.length} (${subs.join(", ")})` : "", submissionCount: subs.length,
  };
}

async function readEditor(s) {
  if (s.problem.source !== "leetcode") return null;
  const tab = await findProblemTab(s.problem.slug);
  return tab ? await readPage(tab) : null;
}

/** "line 7" / "Line 7," in a reply → 7, if that line exists. */
function lineFromReply(text, code) {
  const m = text.match(/\b[Ll]ines? (\d{1,4})\b/);
  const n = m ? +m[1] : null;
  return n && code && n <= code.split("\n").length ? n : null;
}

async function runTurn(s, opts) {
  const { trigger, text, viewItem, extras = {}, systemNote, asDebrief = false, allowPass = false, onRollback, revealOnce = false } = opts;
  let anchor = opts.anchor ?? null;
  const settings = await loadSettings();
  if (!isReady(settings)) { onRollback?.(); return { ok: false, error: "not-ready" }; }
  if (busy.has(s.key)) { onRollback?.(); return { ok: false, error: "busy" }; }
  busy.add(s.key);
  s.busy = true;
  s.lastActivity = Date.now();
  if (!["code_change", "test_run", "submission", "kickoff", "mode_change"].includes(trigger)) s.lastUserAt = Date.now();
  if (USER_TRIGGERS.has(trigger)) { s.pendingQuestion = false; s.autoSinceUser = 0; }   // they replied: the question is settled
  if (AUTO_TRIGGERS.has(trigger) && s.pendingQuestion) s.autoSinceUser = (s.autoSinceUser || 0) + 1;   // one check per unanswered question, even if it stays silent
  startTimer(s);

  let code = null, language = "";
  if (extras.code != null) { code = extras.code; language = extras.language || ""; }
  else if (s.problem.source === "leetcode") {
    const data = settings.watchEditor ? await readEditor(s) : null;
    if (data && data.code != null) { code = data.code; language = data.language || ""; }
  } else if (s.manualCode) code = s.manualCode;
  const codeChanged = code != null && !!code.trim() && code !== s.sentCode;
  const editorNote = code == null || !code.trim() ? "not visible (no code to show)"
    : codeChanged ? "current code is in the <editor> block below (it changed since you last saw it)"
    : "unchanged since you last saw it";

  const note = systemNote || coachState({
    mode: s.mode, trigger, hintLevel: s.hintLevel, elapsedMin: Math.round(elapsedOf(s) / 60000), targetMin: targetOf(s),
    revealAllowed: s.revealed || revealOnce, editor: editorNote,
    pendingQuestion: !!s.pendingQuestion && AUTO_TRIGGERS.has(trigger),
  });
  const parts = [`<coach_state>\n${note}\n</coach_state>`];
  if (codeChanged) {
    const numbered = scrub(code).split("\n").map((l, i) => `${String(i + 1).padStart(3)}| ${l}`).join("\n");
    parts.push(`<editor language="${scrub(language) || "unknown"}">\n${numbered}\n</editor>`);
  }
  if (extras.edit) parts.push(`<edit>\n${scrub(extras.edit)}\n</edit>`);
  if (extras.run) parts.push(`<run_result verdict="${scrub(extras.run.verdict)}">\n${scrub(extras.run.details)}\n</run_result>`);
  if (extras.submission) parts.push(`<submission verdict="${scrub(extras.submission.verdict)}">\n${scrub(extras.submission.details)}\n</submission>`);
  parts.push(`Candidate: ${scrub(text)}`);

  const baseLen = s.api.length, baseView = s.view.length;
  s.api.push({ role: "user", content: parts.join("\n\n") });
  if (viewItem) s.view.push(viewItem);
  await save(s);

  const id = `t${Date.now().toString(36)}`;
  const kind = asDebrief ? "debrief" : "assistant";
  const showOnPage = !asDebrief;
  // Auto comments (allowPass) appear on the page only once complete, so a [[pass]] never flashes
  // and the note can be anchored to the line the reply talks about.
  if (showOnPage && !allowPass) toPage(s, { type: "probe:bubble", id, anchor, html: "", streaming: true, label: viewItem?.kind === "user" ? viewItem.text : "" });
  let lastSent = 0;
  const ac = new AbortController();
  aborts.set(s.key, ac);
  let passed = false;
  try {
    const msgs = [{ role: "system", content: systemPrompt(s.mode, s.problem) }, ...s.api];
    const replyTokens = asDebrief || s.revealed || revealOnce ? 4096 : 1500;
    const onText = (t) => {
        if (allowPass && t.trimStart().startsWith("[[")) return;
        const now = Date.now();
        if (now - lastSent < 120) return;
        lastSent = now;
        const html = renderMarkdown(t);
        toPanel({ type: "probe:stream", key: s.key, kind, html });
        if (showOnPage && !allowPass) toPage(s, { type: "probe:bubble", id, anchor, html, streaming: true });
    };
    // Reasoning models spend hidden "thinking" tokens out of the same budget, so give thinking its own room.
    // If thinking takes too long or eats the whole budget (empty reply), retry once at once with thinking off.
    const thinking = settings.reasoning !== "off";
    const attempt = async (cfg, maxTokens, watchdogMs) => {
      const inner = new AbortController();
      const relay = () => inner.abort();
      ac.signal.addEventListener("abort", relay);
      let gotText = false, timedOut = false;
      const timer = watchdogMs ? setTimeout(() => { if (!gotText) { timedOut = true; inner.abort(); } }, watchdogMs) : null;
      try {
        return await streamChat(cfg, msgs, { signal: inner.signal, maxTokens, onText: (t) => { if (t) gotText = true; onText(t); } });
      } catch (e) {
        if (timedOut && !ac.signal.aborted) return { text: "", model: cfg.model, finishReason: "slow" };
        throw e;
      } finally {
        clearTimeout(timer);
        ac.signal.removeEventListener("abort", relay);
      }
    };
    // Per-minute rate limit (429): wait once and retry, unless it's an automatic comment (those just stay quiet).
    const tryOnce = async (cfg, maxTokens, watchdogMs) => {
      try {
        return await attempt(cfg, maxTokens, watchdogMs);
      } catch (e) {
        if (e.status !== 429 || e.daily || allowPass || ac.signal.aborted) throw e;
        const waitS = Math.min(Math.max(e.retryAfter || 8, 3), 20);
        toPanel({ type: "probe:stream", key: s.key, kind, html: `<p class="muted">The free model is busy, retrying in ${waitS} s\u2026</p>` });
        if (showOnPage) toPage(s, { type: "probe:bubble", id, anchor, html: `<p>The free model is busy, retrying in ${waitS} s\u2026</p>`, streaming: true });
        await new Promise((r, j) => { const t = setTimeout(r, waitS * 1000); ac.signal.addEventListener("abort", () => { clearTimeout(t); j(Object.assign(new Error("aborted"), { name: "AbortError" })); }, { once: true }); });
        return attempt(cfg, maxTokens, watchdogMs);
      }
    };
    // One provider: thinking budget + watchdog + empty-reply retry.
    const onProvider = async (cfg, canSwitch) => {
      const think = cfg.reasoning !== "off";
      const base = cfg.provider === "groq" || cfg.provider === "gemini" ? 2500 : 0;   // these always think a little
      const run = canSwitch ? attempt : tryOnce;   // with a backup ready, don't wait out a per-minute limit
      let r = await run(cfg, replyTokens + (think ? 6000 : base), think ? THINK_WATCHDOG_MS : 0);
      if (!r.text && think && !ac.signal.aborted) r = await run({ ...cfg, reasoning: "off" }, replyTokens + base, 0);
      return r;
    };
    // Main provider first, then backups (Groq, Gemini, OpenRouter) when it's out of requests, busy or failing.
    const full = providerChain(settings);
    let chain = full.filter((c) => !((cooldown.get(c.provider) || 0) > Date.now()));
    if (!chain.length) chain = full;
    let res = null, used = chain[0];
    for (let i = 0; i < chain.length; i++) {
      const cfg = chain[i], last = i === chain.length - 1;
      try {
        res = await onProvider(cfg, !last);
        used = cfg;
        if (res.text || last || allowPass) break;
      } catch (e) {
        if (e.status === 429) cooldown.set(cfg.provider, Date.now() + (e.daily ? 60 * 60 * 1000 : 60 * 1000));
        if (e.name === "AbortError" || !SWITCH_ON.has(e.status)) throw e;
        if (last) {
          if (chain.length > 1) e.message = `All your providers are out of free requests or busy right now (${full.map((c) => providerName(c.provider)).join(", ")}). ${providerName(cfg.provider)} said: ${e.message}`;
          throw e;
        }
      }
    }
    if (used.provider !== s.lastProvider && s.lastProvider) {
      s.view.push({ kind: "note", text: used.provider === settings.provider ? `Back on ${providerName(used.provider)}.` : `${providerName(s.lastProvider)} can't answer right now (out of free requests, busy or over its limit), so LazyCoder switched to ${providerName(used.provider)}.` });
    }
    s.lastProvider = used.provider;
    if (allowPass && (PASS.test(res.text) || !res.text)) { passed = true; throw new Error("pass"); }
    if (!res.text) throw new Error("Got an empty reply from the model. Try again.");
    const reply = allowPass ? res.text.replace(/\[\[pass\]\]/gi, "").trim() : res.text;
    s.api.push({ role: "assistant", content: reply });
    if (codeChanged) s.sentCode = code;
    if (revealOnce) s.codeGiven++;
    // One question at a time: remember that LazyCoder is waiting for an answer.
    if (!asDebrief) s.pendingQuestion = /\?/.test(reply.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "")) || (!!s.pendingQuestion && AUTO_TRIGGERS.has(trigger));

    s.view.push(asDebrief ? { kind: "debrief", text: reply, stats: computeStats(s) } : { kind: "assistant", text: reply });
    if (res.finishReason === "length") s.view.push({ kind: "note", text: "Reply was cut off at the length limit." });
    if (allowPass) anchor = lineFromReply(reply, code) ?? opts.fallbackLine ?? null;
    if (showOnPage) toPage(s, { type: "probe:bubble", id, anchor, html: renderMarkdown(reply), streaming: false });
    return { ok: true };
  } catch (e) {
    s.api.length = baseLen;
    s.view.length = baseView;
    onRollback?.();
    const aborted = e.name === "AbortError";
    // Rate-limited: pause automatic comments so they don't burn the remaining free requests.
    if (e.status === 429) s.autoPauseUntil = Date.now() + (e.daily ? 60 * 60 * 1000 : 60 * 1000);
    const quiet = passed || aborted || (allowPass && e.status === 429 && !e.daily);
    if (!quiet) s.view.push({ kind: "error", text: e.message || String(e) });
    if (showOnPage && !allowPass) toPage(s, passed || aborted
      ? { type: "probe:bubble", id, remove: true }
      : { type: "probe:bubble", id, anchor, html: `<p>${(e.message || String(e)).replace(/[<&]/g, (c) => (c === "<" ? "&lt;" : "&amp;"))}</p>`, streaming: false, error: true });
    return { ok: false, error: passed ? "pass" : e.message };
  } finally {
    busy.delete(s.key);
    aborts.delete(s.key);
    s.busy = false;
    await save(s);
    if (s.pendingSubmission && !s.ended) {
      const p = s.pendingSubmission;
      s.pendingSubmission = null;
      setTimeout(() => onSubmission(s, p), 0);
    } else if (s.pendingRun && !s.ended) {
      const p = s.pendingRun;
      s.pendingRun = null;
      setTimeout(() => onRun(s, p), 0);
    }
  }
}

function onRun(s, run) {
  return runTurn(s, {
    trigger: "test_run", text: "(I ran my code on the test cases.)", allowPass: true,
    extras: { run: { verdict: run.verdict, details: run.details }, code: run.code, language: run.language },
    viewItem: { kind: "event", cls: /accepted/i.test(run.verdict) ? "verdict-ok" : "verdict-bad", text: `Ran tests: ${run.verdict}` },
  });
}

async function onSubmission(s, sub) {
  if (busy.has(s.key)) { s.pendingSubmission = sub; return { ok: true, queued: true }; }
  const ok = sub.verdict === "Accepted";
  s.submissions.push({ verdict: sub.verdict, at: Date.now() });
  const r = await runTurn(s, {
    trigger: "submission", text: "(I just submitted my solution.)",
    extras: { submission: sub, code: sub.code ?? undefined, language: sub.language },
    viewItem: { kind: "event", cls: ok ? "verdict-ok" : "verdict-bad", text: `Submitted: ${sub.verdict}` },
    onRollback: () => s.submissions.pop(),
  });
  if (ok && s.mode !== "learn") { pauseTimer(s); await save(s); }
  return r;
}

async function startSession(key, problem, mode, firstMessage) {
  if (!MODES[mode]) mode = "live";
  const s = newSession(key, problem, mode);
  s.view.push({ kind: "note", text: `${MODES[mode].label} · ${problem.title || "Untitled"}` });
  startTimer(s);
  if (problem.source === "leetcode") {
    const tab = await findProblemTab(problem.slug);
    if (tab) await ensureInjected(tab.id);
  }
  await save(s);
  // Started by typing a question (or a suggestion card): answer that instead of the standard opening.
  const first = String(firstMessage || "").trim().slice(0, 4000);
  if (first) {
    return runTurn(s, {
      trigger: "first_message", text: first, viewItem: { kind: "user", text: first },
      revealOnce: CODE_REQUEST.test(first),
    });
  }
  return runTurn(s, { trigger: "kickoff", text: MODES[mode].kickoff });
}

// ---------- code visualizer ----------
// Ask the provider chain for a JSON answer; `accept` turns the parsed object into the result or null.
async function jsonCall(settings, msgs, accept, maxTokens) {
  const full = providerChain(settings);
  let chain = full.filter((c) => !((cooldown.get(c.provider) || 0) > Date.now()));
  if (!chain.length) chain = full;
  let lastErr = null;
  for (const cfg of chain) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const retry = attempt ? [{ role: "user", content: "Your last output was not a valid JSON object in the required schema. Return ONLY the JSON object, nothing else." }] : [];
        // Groq counts max_tokens against a small per-minute token budget, so ask for less there.
        const res = await streamChat(cfg, [...msgs, ...retry], { maxTokens: cfg.provider === "groq" ? Math.min(maxTokens, 5000) : maxTokens });
        const out = accept(parseJson(res.text));
        if (out) return { ok: true, ...out, model: res.model, provider: cfg.provider };
        lastErr = new Error("The model's answer couldn't be read. Try again.");
      } catch (e) {
        lastErr = e;
        if (e.status === 429) cooldown.set(cfg.provider, Date.now() + (e.daily ? 60 * 60 * 1000 : 60 * 1000));
        if (!SWITCH_ON.has(e.status)) return { ok: false, error: e.message };
        break;   // try the next provider
      }
    }
  }
  return { ok: false, error: lastErr?.message || "The model didn't answer." };
}

function visualize(settings, req) {
  const msgs = [{ role: "system", content: VISUALIZE_SYSTEM }, { role: "user", content: visualizeRequest(req) }];
  return jsonCall(settings, msgs, (j) => {
    const trace = checkTrace(j);
    return trace && { trace, code: req.code, language: req.language, problem: { title: req.problem.title, url: req.problem.url, difficulty: req.problem.difficulty } };
  }, 9000);
}

function explainLines(settings, req) {
  const msgs = [{ role: "system", content: EXPLAIN_LINES_SYSTEM }, { role: "user", content: explainLinesRequest(req) }];
  return jsonCall(settings, msgs, (j) => {
    if (!j || typeof j.lines !== "object" || !j.lines) return null;
    const lines = {};
    for (const [k, v] of Object.entries(j.lines)) if (/^\d+$/.test(k) && typeof v === "string") lines[k] = v.slice(0, 400);
    return Object.keys(lines).length ? { lines } : null;
  }, 6000);
}

function parseJson(text) {
  const t = String(text || "").replace(/^\s*```(?:json)?/i, "").replace(/```\s*$/, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(t.slice(a, b + 1)); } catch { return null; }
}

function checkTrace(j) {
  if (!j || !Array.isArray(j.steps)) return null;
  j.steps = j.steps.slice(0, 60).filter((st) => st && typeof st === "object");
  return j;
}

// ---------- content-script injection (for tabs opened before the extension loaded) ----------
export async function ensureInjected(tabId) {
  try {
    const r = await chrome.tabs.sendMessage(tabId, { type: "probe:ping" });
    if (r?.pong) return;
  } catch {}
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, files: ["content/inline.css"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content/bridge.js"] });
    await chrome.scripting.executeScript({ target: { tabId }, files: ["content/inline.js"], world: "MAIN" });
  } catch (e) { console.warn("LazyCoder: could not inject into tab", e); }
}

// ---------- commands ----------
const PAGE_CMDS = new Set(["hello", "start", "message", "stuck", "settled", "submission", "run", "mode", "visibility", "openPanel", "openOptions", "openVisualizer"]);   // vizExamples/visualize: extension pages only

export async function handle(msg, sender) {
  const fromPage = !!sender.tab && !String(sender.url || "").startsWith("chrome-extension://");   // the panel opened as a tab is still the panel
  if (fromPage && !PAGE_CMDS.has(msg.cmd)) return { ok: false, error: "not allowed" };
  const key = fromPage ? `lc:${slugOf(sender.tab.url)}` : msg.key;
  const s = await getSession(key);
  const settings = await loadSettings();

  switch (msg.cmd) {
    case "hello":
      return { session: summary(s), ready: isReady(settings), modes: Object.fromEntries(Object.entries(MODES).map(([k, v]) => [k, v.label])) };

    case "start": {
      let problem = msg.problem;
      if (fromPage) {
        const p = await readPage(sender.tab);
        if (!p) return { ok: false, error: "Couldn't read the problem from this page." };
        const { code, language, submission, ...rest } = p;
        problem = rest;
      }
      if (!problem) return { ok: false, error: "no problem" };
      const k = fromPage ? key : msg.key;
      if (k.startsWith("manual:")) await chrome.storage.local.set({ activeManual: k });
      if (!isReady(settings)) {
        const ns = newSession(k, problem, msg.mode);
        await save(ns);
        chrome.runtime.openOptionsPage();
        return { ok: false, error: "not-ready" };
      }
      return startSession(k, problem, msg.mode, msg.firstMessage);
    }

    case "openPanel":
      try { await chrome.sidePanel.open({ tabId: sender.tab.id }); return { ok: true }; }
      catch { return { ok: false, error: "Click the LazyCoder icon in the toolbar to open the panel." }; }

    case "openOptions":
      chrome.runtime.openOptionsPage();
      return { ok: true };

    case "openVisualizer": {
      const sl = fromPage ? slugOf(sender.tab.url) : msg.slug;
      if (!sl) return { ok: false, error: "Open a LeetCode or NeetCode problem first." };
      await chrome.tabs.create({ url: chrome.runtime.getURL(`visualizer/visualizer.html?slug=${encodeURIComponent(sl)}`) });
      return { ok: true };
    }

    case "vizExamples": {
      // The problem's example inputs, for the visualizer's input chips.
      const tab = await findProblemTab(msg.slug);
      const p = tab ? await readPage(tab) : null;
      const text = String(p?.description || "");
      const examples = [...text.matchAll(/Input:?\s*([\s\S]+?)\s*\n?\s*Output/g)]
        .map((m) => m[1].replace(/\s*\n\s*/g, " ").trim()).filter(Boolean).slice(0, 6);
      return { ok: true, examples };
    }

    case "explainLines": {
      if (!isReady(settings)) return { ok: false, error: "Set up a model provider in LazyCoder's settings first." };
      const code = String(msg.code || "").slice(0, 20000);
      if (!code.trim()) return { ok: false, error: "No code to explain." };
      return explainLines(settings, { title: String(msg.title || ""), code, language: String(msg.language || ""), summary: String(msg.summary || "").slice(0, 600) });
    }

    case "visualize": {
      // Trace the code currently in the LeetCode editor for this problem.
      const tab = await findProblemTab(msg.slug);
      if (!tab) return { ok: false, error: "Open this problem on LeetCode or NeetCode in a tab first, then try again." };
      const p = await readPage(tab);
      if (!p) return { ok: false, error: "Couldn't read the problem from its tab. Refresh that tab and try again." };
      const { code, language, submission, ...problem } = p;
      if (!code || !code.trim()) return { ok: false, error: "Your editor is empty. Write some code first, then visualize it." };
      if (!isReady(settings)) return { ok: false, error: "Set up a model provider in LazyCoder's settings first." };
      return visualize(settings, { problem, code, language, input: String(msg.input || "").slice(0, 600) });
    }
  }

  if (!s) return { ok: false, error: "no session" };

  switch (msg.cmd) {
    case "message": {
      const text = String(msg.text || "").trim().slice(0, 4000);
      if (!text) return { ok: false };
      const wantsCode = CODE_REQUEST.test(text) && !s.revealed;
      const wantsAnswer = !wantsCode && ANSWER_REQUEST.test(text);
      // Reply to a specific earlier LazyCoder message: tell the model which one.
      const quote = String(msg.quote || "").trim().slice(0, 1200);
      const forModel = quote ? `(Replying to this earlier message of yours: """${quote}""")\n${text}` : text;
      return runTurn(s, {
        trigger: wantsCode ? "code_request" : wantsAnswer ? "answer_request" : "message", text: forModel, anchor: msg.anchor ?? null, revealOnce: wantsCode,
        viewItem: quote ? { kind: "user", text, quote: quote.slice(0, 300) } : { kind: "user", text },
      });
    }

    case "stuck": {
      if (s.revealed) return { ok: false };
      const prev = s.hintLevel;
      s.hintLevel = Math.min(s.hintLevel + 1, MAX_HINT_LEVEL);
      s.stuckCount++;
      const label = s.mode === "learn" ? "Can you explain that more?" : "I'm stuck.";
      return runTurn(s, {
        trigger: "stuck", text: label, anchor: msg.anchor ?? null, viewItem: { kind: "user", text: label },
        onRollback: () => { s.hintLevel = prev; s.stuckCount--; },
      });
    }

    case "reveal":
      s.revealed = true;
      return runTurn(s, {
        trigger: "reveal", text: "Please show me the full solution.",
        viewItem: { kind: "user", text: "Show me the solution.", label: "reveal" },
        onRollback: () => { s.revealed = false; },
      });

    case "settled": {
      // The page reports code that has been still for a few seconds.
      const code = String(msg.code ?? "");
      s.editor = { language: msg.language || "", lines: code ? code.split("\n").length : 0, at: Date.now() };
      s.lastActivity = Date.now();
      if (s.ended || s.revealed || busy.has(s.key) || s.api.length === 0 || !settings.watchEditor || !["live", "learn"].includes(s.mode) || Date.now() < (s.autoPauseUntil || 0)) { await save(s); return { ok: true }; }
      const gap = (s.mode === "learn" ? Math.min(settings.liveGapSeconds, 25) : settings.liveGapSeconds) * 1000;
      const now = Date.now();
      // LazyCoder asked something and already commented once since: wait for their answer, don't pile on questions.
      if (s.pendingQuestion && (s.autoSinceUser || 0) >= 1) { await save(s); return { ok: true }; }
      const base = s.probedCode ?? s.sentCode ?? "";
      if (code === base) { await save(s); return { ok: true }; }
      const wait = Math.max(s.lastAutoAt + gap - now, s.lastUserAt + 10000 - now);
      if (wait > 0) { await save(s); return { ok: true, retryIn: wait + 500 }; }   // the page asks again later
      const change = lineDiff(base, code);
      s.probedCode = code;
      if (change.chars < MIN_CHANGE_CHARS) { await save(s); return { ok: true }; }
      s.lastAutoAt = now;
      const d = lineDiff(s.sentCode ?? "", code);
      return runTurn(s, {
        trigger: "code_change", text: "(No message. I paused while coding.)", allowPass: true,
        extras: { edit: d.text, code, language: msg.language }, fallbackLine: d.lastAdded,
        viewItem: { kind: "event", text: s.mode === "learn" ? "LazyCoder is reading your new lines" : "LazyCoder looked at your latest edit" },
      });
    }

    case "submission": {
      if (s.ended) return { ok: false };
      const sub = msg.submission || {};
      const subKey = sub.id || `${sub.verdict}|${String(sub.details || "").slice(0, 200)}`;
      if (subKey === s.seenSubKey) return { ok: true };
      s.seenSubKey = subKey;
      return onSubmission(s, { id: sub.id || "", verdict: String(sub.verdict || "Unknown"), details: String(sub.details || "").slice(0, 1500), code: msg.code, language: msg.language });
    }

    case "run": {
      // The candidate pressed Run on LeetCode's sample tests.
      const r = msg.result || {};
      if (s.ended || s.api.length === 0 || Date.now() < (s.autoPauseUntil || 0)) return { ok: true };
      const verdict = String(r.verdict || "").slice(0, 60);
      const code = msg.code != null ? String(msg.code) : undefined;
      const run = { verdict, details: String(r.details || "").slice(0, 1500), code, language: msg.language };
      if (busy.has(s.key)) { s.pendingRun = run; return { ok: true, queued: true }; }   // handled when the current reply ends
      return onRun(s, run);
    }

    case "manualSubmitted": {

      const data = await readEditor(s);
      const sub = data?.submission || { id: "", verdict: "Unknown", details: "(The candidate says they submitted; no verdict was visible to the extension.)" };
      if (data?.submission) s.seenSubKey = sub.id || `${sub.verdict}|${sub.details.slice(0, 200)}`;
      return onSubmission(s, { ...sub, code: data?.code, language: data?.language || "" });
    }

    case "visibility":
      if (s.ended) return { ok: true };
      if (msg.hidden && s.runningSince) { pauseTimer(s, true); await save(s); }
      else if (!msg.hidden && s.autoPaused && !s.runningSince) { startTimer(s); await save(s); }
      return { ok: true };

    case "pasteCode":
      s.manualCode = String(msg.code || "");
      return runTurn(s, { trigger: "message", text: "Here's my current code.", viewItem: { kind: "user", text: "Here's my current code." } });

    case "mode": {
      if (!MODES[msg.mode] || msg.mode === s.mode) return { ok: false };
      const prev = s.mode;
      s.mode = msg.mode;
      s.probedCode = null;
      return runTurn(s, {
        trigger: "mode_change", text: `(I switched to ${MODES[msg.mode].label} mode.)`,
        viewItem: { kind: "event", text: `Switched to ${MODES[msg.mode].label}` },
        onRollback: () => { s.mode = prev; },
      });
    }

    case "end": {
      pauseTimer(s);
      const r = await runTurn(s, {
        trigger: "message", text: "I'm done. Can I get my debrief?", asDebrief: true,
        viewItem: { kind: "note", text: "Session ended · writing your debrief" },
        systemNote: debriefRequest(computeStats(s)),
      });
      pauseTimer(s);
      if (r.ok) s.ended = true;
      await save(s);
      return r;
    }

    case "delete":
      aborts.get(s.key)?.abort();
      cache.delete(s.key);
      await chrome.storage.local.remove(sessionKey(s.key));
      if (s.key.startsWith("manual:")) await chrome.storage.local.remove("activeManual");
      toPage(s, { type: "probe:state", session: null });
      return { ok: true };

    case "timer":
      if (s.ended) return { ok: false };
      if (s.runningSince) pauseTimer(s); else { startTimer(s); s.lastActivity = Date.now(); }
      await save(s);
      return { ok: true };

    case "idleNudge":
      return runTurn(s, { trigger: "idle", text: "(I've been quiet for a while.)", viewItem: { kind: "event", text: "Asked for a check-in" } });

    case "idleDismiss":
      s.idleDismissed = Date.now();
      s.lastActivity = Date.now();
      await save(s);
      return { ok: true };

    case "stop":
      aborts.get(s.key)?.abort();
      return { ok: true };
  }
  return { ok: false, error: `unknown command ${msg.cmd}` };
}
