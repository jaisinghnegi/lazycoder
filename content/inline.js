// Runs in the LeetCode / NeetCode page's MAIN world (it uses window.monaco when the page exposes it;
// NeetCode doesn't, so there it drives the editor through its DOM instead).
// - Watches the code editor: reports code once you pause typing, and detects submissions.
// - Shows LazyCoder inside the editor: a small dock in the top-right corner (start a mode,
//   timer, latest message) and notes anchored under a specific line of your code,
//   each with a reply box, Hint and a close button.
// All model calls happen in the extension's service worker; this file only renders.
(() => {
  // Versioned guard: after the extension updates, a new copy of this script is injected into
  // tabs that were already open. It takes over from the old copy instead of exiting.
  const VERSION = "0.8.0";
  const LOGO = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#ffffff"/><rect x="15" y="22" width="34" height="30" fill="#9cccff"/><rect x="11" y="13" width="4.5" height="39" fill="#e8312b"/><rect x="48.5" y="22" width="4.5" height="30" fill="#e8312b"/><rect x="5.5" y="44" width="3.5" height="8" fill="#111"/><rect x="21" y="27" width="3.5" height="25" fill="#111"/><rect x="28" y="41" width="3.5" height="11" fill="#111"/><rect x="35" y="31" width="3.5" height="21" fill="#111"/><rect x="41.5" y="13" width="3.5" height="39" fill="#111"/><rect x="4" y="51.5" width="56" height="1.6" fill="#111"/></svg>';
  if (window.__probeInline === VERSION) return;
  const replacing = !!window.__probeInline;   // an older LazyCoder script still lives in this tab
  window.dispatchEvent(new CustomEvent("probe:teardown"));   // newer copies listen for this
  window.__probeInline = VERSION;
  let dead = false;
  const timers = [];
  const every = (fn, ms) => timers.push(setInterval(() => { if (!dead) fn(); }, ms));
  window.addEventListener("probe:teardown", () => {
    dead = true;
    timers.forEach(clearInterval);
    try { detach(); } catch {}
    document.querySelector(".probe-launch")?.remove();
  });
  let staleSeen = replacing;

  const SETTLE_MS = 6000;   // how long you must stop typing before LazyCoder looks at an edit
  const VERDICT = /^(Accepted|Wrong Answer|Time Limit Exceeded|Memory Limit Exceeded|Output Limit Exceeded|Runtime Error|Compile Error|Internal Error)$/;
  const clean = (x) => (x || "").replace(/ /g, " ").replace(/\n{3,}/g, "\n\n").trim();
  const slugNow = () => (location.pathname.match(/\/problems\/([^/]+)/) || [])[1] || "";
  const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

  // ---------- messaging (via content/bridge.js) ----------
  let seq = 0;
  const pending = new Map();
  function cmd(name, data = {}) {
    const reqId = ++seq;
    window.postMessage({ __probe: "to-ext", reqId, cmd: name, data }, location.origin);
    return new Promise((resolve) => {
      pending.set(reqId, resolve);
      setTimeout(() => { if (pending.delete(reqId)) resolve({ ok: false, error: "timeout" }); }, 180000);
    });
  }
  window.addEventListener("message", (e) => {
    if (dead || e.source !== window || e.data?.__probe !== "to-page") return;
    const m = e.data.msg || {};
    if (m.type === "probe:reply") {
      // An old bridge left over from before an update answers instantly with "context invalidated".
      // Ignore it and wait for the live bridge's real answer.
      if (/context invalidated|Reload this page/i.test(m.res?.error || "")) { staleSeen = true; return; }
      pending.get(m.reqId)?.(m.res); pending.delete(m.reqId);
    }
    else if (m.type === "probe:state") setSession(m.session);
    else if (m.type === "probe:bubble") onBubble(m);
  });

  // ---------- state ----------
  let session = null, ready = true, modes = { learn: "Learn", live: "Interview" };
  let connected = false, minimized = false, slug = slugNow(), panelOpened = false;

  async function hello() {
    for (let i = 0; i < 20 && !connected; i++) {
      const r = await Promise.race([cmd("hello"), new Promise((res) => setTimeout(() => res(null), 1500))]);
      if (r && r.modes) {
        connected = true;
        ready = r.ready; modes = r.modes;
        setSession(r.session);
        return;
      }
    }
  }

  // ---------- editor ----------
  let ed = null, layoutSub = null, changeSub = null, settleT = null, lastSettled = null;
  function findEditor() {
    try {
      const eds = window.monaco?.editor?.getEditors?.() || [];
      const real = eds.find((e) => {
        const m = e.getModel();
        return m && m.getLanguageId() !== "plaintext" && e.getDomNode()?.isConnected;
      });
      if (real) return real;
    } catch {}
    // No Monaco API (NeetCode bundles it privately): wrap the editor's DOM.
    const node = document.querySelector("app-code-editor .monaco-editor, .my-code-editor .monaco-editor");
    if (!node) return null;
    if (!domEditors.has(node)) domEditors.set(node, domEditor(node));
    return domEditors.get(node);
  }

  // A small stand-in for the Monaco editor API, built on the rendered DOM. Enough for the dock,
  // cards and reading code; line-anchored notes fall back to the dock card.
  const domEditors = new WeakMap();
  function domEditor(node) {
    const guard = () => node.querySelector(".overflow-guard") || node;
    const readCode = () => {
      const lines = Array.from(node.querySelectorAll(".view-lines .view-line"));
      lines.sort((a, b) => (parseFloat(a.style.top) || 0) - (parseFloat(b.style.top) || 0));
      return lines.map((l) => l.textContent.replace(/\u00a0/g, " ")).join("\n").replace(/\s+$/, "");
    };
    const langName = () => {
      const b = Array.from(document.querySelectorAll("button")).find((x) => /^(C\+\+|Java|Python3?|C|C#|JavaScript|TypeScript|Go|Rust|Swift|Kotlin|Dart|Ruby|Scala|PHP)$/.test(x.innerText.trim()));
      return b ? b.innerText.trim().toLowerCase() : "";
    };
    const model = { getValue: readCode, getLanguageId: langName, getLineCount: () => readCode().split("\n").length };
    const widgets = new Map();
    return {
      __dom: true,
      getModel: () => model,
      getDomNode: () => node,
      addOverlayWidget(w) {
        const el = w.getDomNode();
        el.style.position = "absolute";
        el.style.top = "0";
        el.style.right = "16px";
        el.style.zIndex = "50";
        guard().append(el);
        widgets.set(w.getId(), el);
      },
      removeOverlayWidget(w) { widgets.get(w.getId())?.remove(); widgets.delete(w.getId()); },
      removeContentWidget() {},
      onDidChangeModelContent(cb) {
        let last = readCode();
        const target = node.querySelector(".view-lines") || node;
        const mo = new MutationObserver(() => { const now = readCode(); if (now !== last) { last = now; cb(); } });
        mo.observe(target, { childList: true, subtree: true, characterData: true });
        return { dispose: () => mo.disconnect() };
      },
      onDidLayoutChange(cb) {
        const ro = new ResizeObserver(() => cb());
        ro.observe(node);
        return { dispose: () => ro.disconnect() };
      },
      getLayoutInfo: () => ({ height: node.clientHeight, width: node.clientWidth, contentLeft: 0, contentWidth: node.clientWidth }),
    };
  }
  function attach() {
    if (slugNow() !== slug) {          // the site navigated to another problem without a reload
      slug = slugNow();
      connected = false; session = null; lastSettled = null; subBase = undefined; runBase = undefined;
      removeLine(); hideCard();
      hello();
    }
    const e = findEditor();
    if (e === ed) return;
    detach();
    ed = e;
    if (!ed) return;
    if (replacing) {   // hide what an older copy of this script put in the editor
      for (const id of ["probe.dock", "probe.line"]) {
        try { ed.removeOverlayWidget({ getId: () => id }); } catch {}
        try { ed.removeContentWidget({ getId: () => id }); } catch {}
      }
    }
    ed.addOverlayWidget(dockWidget);
    changeSub = ed.onDidChangeModelContent(() => {
      clearTimeout(settleT);
      settleT = setTimeout(settled, SETTLE_MS);
      if (lineB) trackLine();
    });
    layoutSub = ed.onDidLayoutChange?.(() => { fitCard(); relayoutLine(); });
    renderDock();
  }
  // Keep the card inside the editor: LeetCode's code area can be short, and anything
  // that sticks out below it gets cut off. The message scrolls; header and reply box stay.
  function fitCard() {
    if (!ed || card.classList.contains("probe-hidden")) return;
    const H = ed.getLayoutInfo().height;
    card.style.maxHeight = Math.max(120, H - (chip.offsetHeight || 36) - 26) + "px";
  }
  function detach() {
    layoutSub?.dispose();
    layoutSub = null;
    try { ed?.removeOverlayWidget(dockWidget); } catch {}
    removeLine();
    changeSub?.dispose();
    changeSub = null;
  }
  function settled() {
    if (!ed || !session || session.ended) return;
    const code = ed.getModel().getValue();
    if (code === lastSettled) return;
    lastSettled = code;
    cmd("settled", { code, language: ed.getModel().getLanguageId() }).then((r) => {
      if (r?.retryIn) { lastSettled = null; clearTimeout(settleT); settleT = setTimeout(settled, Math.min(r.retryIn, 120000)); }
    });
  }
  const currentCode = () => { try { return ed?.getModel().getValue() ?? null; } catch { return null; } };

  // ---------- submissions ----------
  let subBase;   // undefined until the first check: a result already on screen is ignored
  function readSubmission() {
    const id = (location.pathname.match(/\/submissions\/(\d+)/) || [])[1] || "";
    let v = document.querySelector('[data-e2e-locator="submission-result"]');
    if (v && !VERDICT.test(clean(v.textContent))) v = null;
    if (!v && id) v = Array.from(document.querySelectorAll("span, div, h3, h4")).find((x) => x.children.length === 0 && VERDICT.test(clean(x.textContent))) || null;
    if (!v) return null;
    let box = v;
    for (let i = 0; i < 5 && box.parentElement && box.parentElement !== document.body; i++) box = box.parentElement;
    return { id, verdict: clean(v.textContent), details: clean(box.innerText).slice(0, 1500) };
  }
  // "Run" results in LeetCode's Test Result tab (not a submission).
  let runBase;
  // NeetCode shows Run and Submit results in its console panel (best effort: needs a signed-in account).
  const NC_VERDICT = /\b(Accepted|Wrong Answer|Time Limit Exceeded|Memory Limit Exceeded|Runtime Error|Compil(?:e|ation) Error|All (?:test )?cases passed|Passed|Failed)\b/i;
  function readNeetRun() {
    const box = document.querySelector(".console-content");
    const text = clean(box && box.innerText);
    const m = text.match(NC_VERDICT);
    if (!m) return null;
    return { verdict: m[1], details: text.slice(0, 1500) };
  }
  function readRun() {
    if (location.hostname === "neetcode.io") return readNeetRun();
    if (/\/submissions\//.test(location.pathname)) return null;
    const v = document.querySelector('[data-e2e-locator="console-result"]');
    const verdict = clean(v && v.textContent);
    if (!verdict) return null;
    let box = v;
    for (let i = 0; i < 6 && box.parentElement && box.parentElement !== document.body; i++) box = box.parentElement;
    return { verdict, details: clean(box.innerText).slice(0, 1500) };
  }
  function checkRun() {
    const r = readRun();
    const k = r ? `${r.verdict}|${r.details}` : null;
    if (runBase === undefined) { runBase = k; return; }
    if (r && k !== runBase) {
      runBase = k;
      if (session && !session.ended) cmd("run", { result: r, code: currentCode(), language: ed?.getModel().getLanguageId() || "" });
    }
  }
  function checkSubmission() {
    const s = readSubmission();
    const k = s ? s.id || `${s.verdict}|${s.details.slice(0, 200)}` : null;
    if (subBase === undefined) { subBase = k; return; }
    if (s && k !== subBase) {
      subBase = k;
      if (session && !session.ended) cmd("submission", { submission: s, code: currentCode(), language: ed?.getModel().getLanguageId() || "" });
    }
  }

  // ---------- dock (top-right of the editor) ----------
  const dock = h("div", "probe-dock");
  const dockWidget = { getId: () => "probe5.dock", getDomNode: () => dock, getPosition: () => ({ preference: 0 }) };
  const chip = h("div", "probe-chip");
  const card = h("div", "probe-card probe-hidden");
  dock.append(chip, card);
  ["mousedown", "keydown", "keyup", "keypress", "wheel"].forEach((t) => dock.addEventListener(t, (e) => e.stopPropagation()));

  function setSession(s) {
    session = s;
    if (!s) hideCard();
    renderDock();
  }
  const fmt = (ms) => {
    const t = Math.floor(ms / 1000), m = Math.floor(t / 60), sec = t % 60;
    return `${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
  };
  const elapsed = () => !session ? 0 : session.elapsedMs + (session.runningSince ? Date.now() - session.runningSince : 0);

  function btn(label, onClick, cls = "") {
    const b = h("button", `probe-btn ${cls}`, label);
    b.type = "button";
    b.addEventListener("click", (e) => { e.preventDefault(); onClick(e); });
    return b;
  }

  const hintLabel = () => (session?.mode === "learn" ? "Explain more" : "Hint");
  function closeBtn(onClick, title = "Close") {
    const b = btn("×", onClick, "probe-x");
    b.title = title;
    b.setAttribute("aria-label", title);
    return b;
  }

  function renderDock() {
    chip.textContent = "";
    dock.classList.toggle("probe-min", minimized);
    const mark = h("span", "probe-mark");
    mark.innerHTML = LOGO;
    mark.title = minimized ? "Show LazyCoder" : "LazyCoder";
    if (minimized) { updateLauncher?.(); return; }   // fully hidden; the edge tab's eye button brings it back
    chip.append(mark, h("span", "probe-name", "LazyCoder"));
    const hide = closeBtn(() => { minimized = true; renderDock(); }, "Hide LazyCoder (bring it back with the eye on the LazyCoder tab at the right edge)");
    if (!connected) { chip.append(h("span", "probe-meta", "Connecting…"), hide); return; }
    if (!ready) { chip.append(btn("Set up a model", () => cmd("openOptions"), "probe-primary"), hide); return; }
    if (!session) {
      chip.append(h("span", "probe-sep"), h("span", "probe-meta", "Start"));
      for (const [k, label] of Object.entries(modes)) chip.append(btn(label, () => start(k), "probe-ghost"));
      chip.append(hide);
      return;
    }
    // Mode switcher: move between Learn and Interview at any time.
    const sel = h("select", "probe-select");
    sel.title = "Switch mode";
    for (const [k, label] of Object.entries(modes)) {
      const o = h("option", null, label);
      o.value = k;
      sel.append(o);
    }
    sel.value = session.mode;
    sel.disabled = !!session.busy || session.ended;
    sel.addEventListener("change", async () => {
      const r = await cmd("mode", { mode: sel.value });
      if (r && r.ok === false) { sel.value = session.mode; if (FAIL_TEXT[r.error]) showCard({ note: FAIL_TEXT[r.error] }); }
    });
    const meta = h("span", "probe-meta", "");
    meta.dataset.timer = "1";
    updateMeta(meta);
    chip.append(h("span", "probe-sep"), sel, meta, h("span", "probe-sep"));
    if (session.ended) chip.append(btn("View debrief", openPanel, "probe-ghost"));
    else chip.append(
      btn("Ask", () => showCard({ ask: true }), "probe-ghost"),
      btn(hintLabel(), () => hint(null), "probe-ghost"),
      btn("Panel", openPanel, "probe-ghost"),
    );
    chip.append(hide);
  }
  function updateMeta(m) {
    m.textContent = fmt(elapsed());
    m.classList.toggle("probe-busy", !!session.busy);
  }
  every(() => {
    const m = chip.querySelector("[data-timer]");
    if (m && session) updateMeta(m);
  }, 1000);

  async function start(mode) {
    chip.querySelectorAll("button").forEach((b) => (b.disabled = true));
    showCard({ html: "<p>Starting your session…</p>", streaming: true });
    const r = await cmd("start", { mode });
    if (r && r.ok === false && r.error && r.error !== "not-ready") showCard({ note: r.error, error: true });
    renderDock();
  }
  async function openPanel() {
    panelOpened = true;
    const r = await cmd("openPanel");
    if (r && r.ok === false) showCard({ note: r.error || "Click the LazyCoder icon in the toolbar to open the panel." });
  }
  function hint(anchor) {
    if (!session || session.busy) return;
    cmd("stuck", { anchor });
  }
  function ask(text, anchor) {
    text = text.trim();
    if (!text || !session) return false;
    cmd("message", { text, anchor });
    return true;
  }

  // Header (title, Hint, close) and a reply box: shared by the corner card and line notes.
  function header(title, onClose, getAnchor) {
    const head = h("div", "probe-head");
    const t = h("span", "probe-title", title);
    const hb = btn(hintLabel(), () => hint(getAnchor()), "probe-ghost probe-small");
    hb.title = session?.mode === "learn" ? "Explain this step more simply" : "Get a hint for this";
    head.append(t, hb, closeBtn(onClose));
    return { head, title: t, hintBtn: hb };
  }
  const FAIL_TEXT = {
    "not-ready": "Set up a model first: click the ? and then Set up a model.",
    busy: "LazyCoder is still answering. Send again in a moment.",
    "no session": "No session is running. Start one from the bar above.",
    timeout: "No answer from LazyCoder. Check your model in LazyCoder's settings, then try again.",
  };
  function flash(host, text) {
    const f = host.querySelector(".probe-flash");
    if (!f) return;
    f.textContent = text;
    clearTimeout(f._t);
    f._t = setTimeout(() => (f.textContent = ""), 7000);
    relayoutLine();
  }
  const quickReplies = () => session?.mode === "learn"
    ? ["I'm not sure", "Show me this line", "What's the next step?"]
    : ["I'm not sure", "Can you rephrase that?", "Give me an example"];

  // Reply box + quick replies, shared by the corner card and line notes.
  function composer(getAnchor, host, placeholder) {
    const wrap = h("div", "probe-compose");
    const row = h("div", "probe-input");
    const input = h("textarea");
    input.rows = 1;
    input.placeholder = placeholder;
    async function submit(text, fromInput) {
      text = text.trim();
      if (!text) return;
      if (!session) return flash(host, FAIL_TEXT["no session"]);
      if (session.busy) return flash(host, FAIL_TEXT.busy);
      if (fromInput) input.value = "";
      const you = host.querySelector(".probe-you");
      if (you) you.textContent = text;
      host.querySelector(".probe-flash").textContent = "";
      const r = await cmd("message", { text, anchor: getAnchor() });
      if (r && r.ok === false && FAIL_TEXT[r.error]) {
        flash(host, FAIL_TEXT[r.error]);
        if (fromInput && !input.value) input.value = text;
      }
    }
    const send = btn("Send", () => submit(input.value, true), "probe-primary probe-small");
    input.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send.click(); }
      if (e.key === "Escape") input.blur();
    });
    // Clicking into a reply box also opens the side panel (once per page), so the full
    // conversation is visible. Typing here keeps working either way.
    input.addEventListener("focus", () => { if (!panelOpened) { panelOpened = true; cmd("openPanel"); } });
    input.addEventListener("input", () => { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 110) + "px"; relayoutLine(); });
    row.append(input, send);
    const quick = h("div", "probe-quick");
    const fillQuick = () => {
      quick.textContent = "";
      for (const q of quickReplies()) quick.append(btn(q, () => submit(q, false), "probe-chipbtn"));
    };
    fillQuick();
    wrap.append(h("div", "probe-flash"), row, quick);
    return { row: wrap, input, fillQuick };
  }

  // "Copy" on every code block LazyCoder shows you.
  function addCopyButtons(body) {
    body.querySelectorAll("pre").forEach((pre) => {
      if (pre.querySelector(".probe-copy")) return;
      const b = btn("Copy", async () => {
        const text = (pre.querySelector("code") || pre).innerText.replace(/\n?Copy(ed)?$/, "");
        try { await navigator.clipboard.writeText(text); b.textContent = "Copied"; }
        catch { b.textContent = "Select & copy"; }
        setTimeout(() => (b.textContent = "Copy"), 1500);
      }, "probe-copy");
      pre.append(b);
    });
  }

  // ---------- card (messages not tied to a line) ----------
  let cardId = null, cardParts = null;
  function hideCard() { card.classList.add("probe-hidden"); card.textContent = ""; cardId = null; cardParts = null; }
  function showCard({ id = null, html = "", streaming = false, error = false, note = "", ask: wantInput = false, label = "" }) {
    if (minimized) { minimized = false; renderDock(); }
    if (!cardParts) {
      card.textContent = "";
      const { head, title, hintBtn } = header("", hideCard, () => null);
      const body = h("div", "probe-body");
      const you = h("div", "probe-you");
      const c = composer(() => null, card, "Type your answer or question…  (Enter to send)");
      card.append(head, you, body, c.row);
      cardParts = { title, body, you, input: c.input, hintBtn, fillQuick: c.fillQuick };
    }
    cardParts.fillQuick();
    if (id && id !== cardId) cardParts.you.textContent = label;
    cardParts.hintBtn.textContent = hintLabel();
    cardParts.title.textContent = session ? `LazyCoder · ${session.modeLabel}` : "LazyCoder";
    cardId = id || cardId;
    const { body } = cardParts;
    if (note) body.textContent = note;
    else if (html) { body.innerHTML = html; addCopyButtons(body); }
    else if (wantInput) { if (!body.textContent.trim()) body.innerHTML = '<p class="probe-empty">Ask anything about this problem, or explain your thinking.</p>'; }
    else body.innerHTML = '<p class="probe-dots">Thinking…</p>';
    card.classList.toggle("probe-streaming", streaming);
    card.classList.toggle("probe-error", error);
    card.classList.remove("probe-hidden");
    fitCard();
    body.scrollTop = streaming ? body.scrollHeight : 0;   // finished replies open at the top
    if (wantInput) setTimeout(() => cardParts?.input.focus(), 0);
  }

  // ---------- note under a line of code ----------
  let lineB = null;
  function removeLine() {
    if (!lineB) return;
    const b = lineB;
    lineB = null;
    try { ed?.removeOverlayWidget(b.widget); } catch {}
    try { ed?.changeViewZones((a) => a.removeZone(b.zoneId)); } catch {}
    try { b.dec?.clear ? b.dec.clear() : ed?.deltaDecorations(b.decIds || [], []); } catch {}
  }
  function trackLine() {
    if (!lineB || !ed) return;
    try {
      const r = lineB.dec?.getRange ? lineB.dec.getRange(0) : ed.getModel().getDecorationRange(lineB.decIds?.[0]);
      if (r) lineB.line = r.startLineNumber;
      lineB.title.textContent = `LazyCoder · Line ${lineB.line}`;
    } catch {}
  }
  function relayoutLine() {
    if (!lineB || !ed) return;
    // setTimeout rather than requestAnimationFrame: rAF doesn't run in background tabs.
    setTimeout(() => {
      if (!lineB || !ed) return;
      const b = lineB;
      const li = ed.getLayoutInfo();
      b.node.style.left = li.contentLeft + 4 + "px";
      b.node.style.width = Math.max(220, Math.min(640, li.contentWidth - (li.verticalScrollbarWidth || 14) - 16)) + "px";
      // A note never grows taller than ~70% of the editor; longer replies scroll inside it.
      b.body.style.maxHeight = Math.max(120, Math.round(li.height * 0.7) - 110) + "px";
      b.zone.heightInPx = b.node.offsetHeight + 12;
      try { ed.changeViewZones((a) => a.layoutZone(b.zoneId)); } catch {}
    }, 0);
  }
  function createLine(line) {
    const node = h("div", "probe-line");
    const b = { line, node };
    const { head, title } = header(`LazyCoder · Line ${line}`, removeLine, () => b.line);
    const body = h("div", "probe-body");
    const you = h("div", "probe-you");
    const c = composer(() => b.line, node, "Reply…  (Enter to send)");
    node.append(head, you, body, c.row);
    b.fillQuick = c.fillQuick;
    Object.assign(b, { title, body, you });
    ["mousedown", "keydown", "keyup", "keypress"].forEach((t) => node.addEventListener(t, (e) => e.stopPropagation()));
    // A view zone makes room under the line (pushing the code below it down, even when
    // the line wraps); an overlay widget holds the note and follows the zone as you scroll.
    b.widget = { getId: () => "probe5.line", getDomNode: () => node, getPosition: () => null };
    b.zone = { afterLineNumber: line, heightInPx: 60, domNode: h("div"), onDomNodeTop: (top) => { node.style.top = top + "px"; } };
    ed.addOverlayWidget(b.widget);
    ed.changeViewZones((acc) => { b.zoneId = acc.addZone(b.zone); });
    const range = new window.monaco.Range(line, 1, line, 1);
    const deco = [{ range, options: { isWholeLine: true, className: "probe-line-hl", stickiness: 1 } }];
    if (ed.createDecorationsCollection) b.dec = ed.createDecorationsCollection(deco);
    else b.decIds = ed.deltaDecorations([], deco);
    return b;
  }
  function showLine({ id, anchor, html, streaming, error, label }) {
    if (!ed || ed.__dom) return false;
    const line = Math.min(Math.max(1, anchor), ed.getModel().getLineCount());
    if (!lineB || lineB.line !== line) { removeLine(); lineB = createLine(line); }
    if (id !== lineB.id) lineB.you.textContent = label || "";
    lineB.id = id;
    lineB.fillQuick();
    lineB.body.innerHTML = html || '<p class="probe-dots">Thinking…</p>';
    addCopyButtons(lineB.body);
    lineB.node.classList.toggle("probe-streaming", !!streaming);
    lineB.node.classList.toggle("probe-error", !!error);
    ed.revealLineInCenterIfOutsideViewport(line);
    relayoutLine();
    return true;
  }

  function onBubble(m) {
    if (m.remove) {
      if (lineB && lineB.id === m.id) removeLine();
      if (cardId === m.id) hideCard();
      return;
    }
    if (m.anchor && showLine(m)) {
      if (cardId === m.id) hideCard();
      return;
    }
    showCard(m);
  }

  // ---------- edge launcher: a small LazyCoder tab on the right edge of the page ----------
  const ICON = {
    viz: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="5" height="5" rx="1"/><rect x="16" y="4" width="5" height="5" rx="1"/><rect x="9.5" y="15" width="5" height="5" rx="1"/><path d="M5.5 9v2.5h13V9M12 11.5V15"/></svg>',
    eye: '<svg viewBox="0 0 24 24"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
    eyeOff: '<svg viewBox="0 0 24 24"><path d="M3 3l18 18M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 5.4-1.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>',
    gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.6 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.6-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/></svg>',
  };
  let launcher = null, eyeBtn = null;
  function buildLauncher() {
    document.querySelector(".probe-launch")?.remove();   // a copy left by an older version
    const L = h("div", "probe-launch");
    L.style.top = (parseFloat(localStorage.getItem("probe.launchTop")) || 42) + "%";
    const grip = h("div", "probe-launch-grip");
    grip.title = "Drag to move";
    const mk = (cls, label, inner, fn) => {
      const b = h("button", "probe-launch-btn" + (cls ? " " + cls : ""));
      b.type = "button";
      b.title = label;
      b.setAttribute("aria-label", label);
      b.innerHTML = inner;
      b.addEventListener("click", (e) => { e.stopPropagation(); fn(); });
      return b;
    };
    const main = mk("probe-launch-main", "Open the LazyCoder panel", LOGO, openPanel);
    eyeBtn = mk("", "", "", () => { minimized = !minimized; renderDock(); updateLauncher(); });
    const viz = mk("", "Visualize my code step by step (Alt+Shift+V)", ICON.viz, () => cmd("openVisualizer"));
    const gear = mk("", "LazyCoder settings", ICON.gear, () => cmd("openOptions"));
    L.append(grip, main, viz, eyeBtn, gear);
    // Drag the tab up or down by its grip; the position is remembered.
    grip.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      const move = (ev) => { L.style.top = Math.min(88, Math.max(6, (ev.clientY / innerHeight) * 100)) + "%"; };
      grip.addEventListener("pointermove", move);
      grip.addEventListener("pointerup", () => {
        grip.removeEventListener("pointermove", move);
        localStorage.setItem("probe.launchTop", String(parseFloat(L.style.top)));
      }, { once: true });
    });
    document.body.append(L);
    launcher = L;
    updateLauncher();
  }
  function updateLauncher() {
    if (!launcher) return;
    if (!launcher.isConnected) document.body.append(launcher);   // the page re-rendered its body
    launcher.classList.toggle("probe-launch-live", !!session && !session.ended);
    launcher.classList.toggle("probe-launch-busy", !!session?.busy);
    const hidden = minimized;
    eyeBtn.innerHTML = hidden ? ICON.eyeOff : ICON.eye;
    eyeBtn.title = hidden ? "Show LazyCoder in the editor" : "Hide LazyCoder in the editor";
    eyeBtn.setAttribute("aria-label", eyeBtn.title);
  }

  // Alt+Shift+V opens the code visualizer (capture phase, so the editor doesn't swallow it).
  const onKey = (e) => {
    if (dead || !e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== "KeyV") return;
    e.preventDefault();
    e.stopPropagation();
    cmd("openVisualizer");
  };
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("probe:teardown", () => window.removeEventListener("keydown", onKey, true));

  // ---------- boot ----------
  checkSubmission();   // baseline now: results already on screen are old, anything after this is new
  checkRun();
  buildLauncher();
  hello();
  attach();
  every(attach, 1500);
  every(updateLauncher, 1000);
  every(() => { checkSubmission(); checkRun(); }, 2000);
  if (replacing) setTimeout(() => showCard({ note: "LazyCoder was just updated. Refresh this page (F5) so the old version stops running." }), 2500);
})();
