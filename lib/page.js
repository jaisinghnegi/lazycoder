// Reads the problem and the editor code from a LeetCode tab.
// The extractor runs in the page's MAIN world so it can reach the Monaco
// editor model (the isolated content-script world can't see window.monaco).

export const SUPPORTED_HOST = /^https:\/\/((www\.)?leetcode\.(com|cn)|neetcode\.io)\/problems\//;
export const PROBLEM_TABS = ["https://leetcode.com/problems/*", "https://www.leetcode.com/problems/*", "https://leetcode.cn/problems/*", "https://neetcode.io/problems/*"];

// Must be self-contained: it is serialized and injected into the page.
function extractFromLeetCode() {
  const q = (s) => document.querySelector(s);
  const clean = (s) => (s || "").replace(/ /g, " ").replace(/\n{3,}/g, "\n\n").trim();

  const slug = (location.pathname.match(/\/problems\/([^/]+)/) || [])[1] || "";
  const neet = location.hostname === "neetcode.io";

  const titleEl =
    (neet && q("h1.problem-title")) ||
    q('[data-cy="question-title"]') ||
    q("div.text-title-large a") ||
    q("div.text-title-large") ||
    q('a[href*="/problems/"][class*="title"]');
  let title = clean(titleEl && titleEl.textContent);
  if (!title) title = clean(document.title.replace(/\s*-\s*(LeetCode|NeetCode).*$/i, ""));

  const descEl =
    (neet && (q("main.neeter-article-content") || q(".my-article-component-container"))) ||
    q('[data-track-load="description_content"]') ||
    q('div[class*="question-content"]') ||
    q('[class*="description__"] [class*="content"]');
  let description = clean(descEl && descEl.innerText);
  if (!description) {
    const meta = q('meta[name="description"]') || q('meta[property="og:description"]');
    description = clean(meta && meta.content);
  }

  const diffEl = q(".text-difficulty-easy, .text-difficulty-medium, .text-difficulty-hard") || q(".difficulty-pill") || q("[diff]");
  let difficulty = clean(diffEl && diffEl.textContent);
  if (!/^(easy|medium|hard)$/i.test(difficulty)) {
    const m = (document.body.innerText.slice(0, 4000).match(/\b(Easy|Medium|Hard)\b/) || [])[1];
    difficulty = m || "";
  }

  // Editor code: prefer the Monaco model (full text), fall back to visible lines.
  let code = "";
  let language = "";
  try {
    const models = (window.monaco && window.monaco.editor && window.monaco.editor.getModels()) || [];
    const candidates = models
      .filter((m) => !m.isDisposed || !m.isDisposed())
      .filter((m) => (m.getLanguageId ? m.getLanguageId() : "") !== "plaintext");
    const pick = (candidates.length ? candidates : models).sort((a, b) => b.getValueLength() - a.getValueLength())[0];
    if (pick) {
      code = pick.getValue();
      language = pick.getLanguageId ? pick.getLanguageId() : "";
    }
  } catch (e) {}
  if (!code) {
    // NeetCode bundles Monaco without exposing window.monaco: read the rendered lines in order.
    const host = q("app-code-editor .monaco-editor") || q(".my-code-editor .monaco-editor") || q(".monaco-editor");
    const lines = host ? Array.from(host.querySelectorAll(".view-lines .view-line")) : [];
    lines.sort((a, b) => (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0));
    code = lines.map((l) => l.textContent.replace(/\u00a0/g, " ")).join("\n").replace(/\s+$/, "");
  }
  if (!language) {
    const langBtn = Array.from(document.querySelectorAll("button")).find((b) =>
      /^(C\+\+|Java|Python3?|C|C#|JavaScript|TypeScript|PHP|Swift|Kotlin|Dart|Go|Ruby|Scala|Rust|Racket|Erlang|Elixir)$/.test(b.innerText.trim())
    );
    language = langBtn ? langBtn.innerText.trim() : "";
  }

  // Submission result: LeetCode moves to /problems/<slug>/submissions/<id>/ and shows a verdict.
  const VERDICT = /^(Accepted|Wrong Answer|Time Limit Exceeded|Memory Limit Exceeded|Output Limit Exceeded|Runtime Error|Compile Error|Internal Error)$/;
  const subId = (location.pathname.match(/\/submissions\/(\d+)/) || [])[1] || "";
  let verdictEl = q('[data-e2e-locator="submission-result"]');
  if (verdictEl && !VERDICT.test(clean(verdictEl.textContent))) verdictEl = null;
  if (!verdictEl && subId) {
    verdictEl = Array.from(document.querySelectorAll("span, div, h3, h4")).find(
      (e) => e.children.length === 0 && VERDICT.test(clean(e.textContent))
    ) || null;
  }
  let submission = null;
  if (verdictEl) {
    let box = verdictEl;
    for (let i = 0; i < 5 && box.parentElement && box.parentElement !== document.body; i++) box = box.parentElement;
    submission = { id: subId, verdict: clean(verdictEl.textContent), details: clean(box.innerText).slice(0, 1500) };
  }

  return { source: neet ? "neetcode" : "leetcode", slug, url: location.origin + "/problems/" + slug + "/", title, difficulty, description, code, language, submission };
}

export async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  return tab || null;
}

export function isSupported(tab) {
  return !!(tab && tab.url && SUPPORTED_HOST.test(tab.url));
}

export function slugOf(url) {
  return ((url || "").match(/\/problems\/([^/?#]+)/) || [])[1] || "";
}

/** The tab showing this problem: the active tab if it matches, else any open tab with the same problem. */
export async function findProblemTab(slug) {
  const active = await getActiveTab();
  if (isSupported(active) && slugOf(active.url) === slug) return active;
  const tabs = await chrome.tabs.query({ url: PROBLEM_TABS });
  return tabs.find((t) => slugOf(t.url) === slug) || null;
}

/** Returns page data or null if the tab isn't a supported problem page. */
export async function readPage(tab) {
  if (!isSupported(tab)) return null;
  try {
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: extractFromLeetCode,
    });
    const data = res?.result || null;
    // Bot-check interstitial or page not rendered yet: nothing usable.
    if (!data || (!data.description && /just a moment|attention required/i.test(data.title))) return null;
    return data;
  } catch (e) {
    console.warn("LazyCoder: could not read page", e);
    return null;
  }
}
