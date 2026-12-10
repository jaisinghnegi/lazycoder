// Code visualizer: asks the engine (service worker) for a step-by-step trace of the
// learner's code, then animates it: current line, variables and data-structure diagrams.
const $ = (id) => document.getElementById(id);
const slug = new URLSearchParams(location.search).get("slug") || "";

let data = null;      // { trace, code, language, problem, model, provider }
let steps = [];
let i = 0;
let timer = null;
let explainOn = localStorage.getItem("lc.viz.explain") === "1";   // off until the learner turns it on
let lineNotes = null;     // { "3": "what line 3 does", ... } once fetched
let explainState = "";    // "" | "loading" | error text
let picked = null;        // a line the learner clicked

// ---------- small helpers ----------
const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const show = (v) => (v === null || v === undefined ? "null" : typeof v === "string" ? v : typeof v === "object" ? JSON.stringify(v) : String(v));
const arr = (v) => (Array.isArray(v) ? v : []);
const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function el(tag, cls, html) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
}

// ---------- loading the trace ----------
async function load() {
  stop();
  $("viz").classList.add("hidden");
  $("failed").classList.add("hidden");
  $("loading").classList.remove("hidden");
  $("btn-trace").disabled = true;
  let r;
  try {
    r = await chrome.runtime.sendMessage({ type: "probe:cmd", cmd: "visualize", slug, input: $("custom-input").value.trim() });
  } catch (e) {
    r = { ok: false, error: e.message };
  }
  $("btn-trace").disabled = false;
  $("loading").classList.add("hidden");
  if (!r || !r.ok) {
    $("fail-text").textContent = r?.error || "Something went wrong.";
    $("failed").classList.remove("hidden");
    return;
  }
  data = r;
  lineNotes = null;
  explainState = "";
  picked = null;
  steps = arr(r.trace.steps);
  i = 0;
  setup();
  $("viz").classList.remove("hidden");
  setExplain(explainOn);
}

function setup() {
  const t = data.trace;
  document.title = `LazyCoder · Visualize · ${data.problem?.title || ""}`;
  $("problem").textContent = data.problem?.title ? `· ${data.problem.title}` : "";
  $("ov-input").textContent = show(t.input || "—");
  $("ov-summary").textContent = show(t.summary || "");
  $("ov-complexity").textContent = show(t.complexity || "—");
  $("lang").textContent = data.language || "";
  const code = $("code");
  code.innerHTML = "";
  data.code.split("\n").forEach((line, n) => {
    const ln = el("div", "ln");
    ln.dataset.n = n + 1;
    ln.append(el("span", "no", String(n + 1)));
    const txt = el("span", "tx");
    txt.textContent = line || " ";
    ln.append(txt);
    ln.addEventListener("click", () => pickLine(n + 1));
    code.append(ln);
  });
  const total = Math.max(steps.length, 1);
  $("slider").max = String(total - 1);
  const who = { groq: "Groq", gemini: "Gemini", openrouter: "OpenRouter" }[data.provider] || "the model";
  $("disclaimer").textContent = `Traced by ${data.model || who} (${who}). AI traces can contain mistakes: if something looks off, check it with the site's Run button.`;
}

// ---------- rendering one step ----------
function render() {
  const t = data.trace;
  const n = steps.length;
  const st = obj(steps[i]);
  const prev = i > 0 ? obj(steps[i - 1]) : null;

  // code lines
  const line = parseInt(st.line, 10);
  const prevLine = prev ? parseInt(prev.line, 10) : NaN;
  document.querySelectorAll("#code .ln").forEach((ln) => {
    const k = +ln.dataset.n;
    ln.classList.toggle("cur", k === line);
    ln.classList.toggle("prev", k === prevLine && k !== line);
  });
  renderExplain(st, prev, line);
  document.querySelector("#code .ln.cur")?.scrollIntoView({ block: "nearest" });
  $("step-line").textContent = Number.isFinite(line) ? `line ${line}` : "";

  // variables
  const vars = $("vars");
  vars.innerHTML = "";
  const pv = obj(prev?.vars);
  for (const [k, v] of Object.entries(obj(st.vars))) {
    const chip = el("span", "var" + (prev && !same(pv[k], v) ? " changed" : ""), `<b>${esc(k)}</b>${esc(show(v))}`);
    vars.append(chip);
  }

  // data structures
  const box = $("structures");
  box.innerHTML = "";
  const prevByName = Object.fromEntries(arr(prev?.structures).map((s) => [s?.name, s]));
  for (const s of arr(st.structures)) {
    if (!s || typeof s !== "object") continue;
    const wrap = el("div", "st");
    wrap.append(el("div", "st-title", `${esc(s.name || "")}<span class="kind">${esc(s.type || "")}</span>`));
    const draw = DRAW[s.type] || DRAW.array;
    try { wrap.append(draw(s, prevByName[s.name])); } catch { wrap.append(el("div", "empty-ds", esc(show(s.values ?? s.entries)))); }
    box.append(wrap);
  }
  if (!n) box.append(el("div", "empty-ds", "Nothing ran: see the note above."));

  // end of the trace: result or error
  const end = $("end");
  const atEnd = i >= n - 1;
  if (atEnd && (t.result || t.error)) {
    end.classList.remove("hidden");
    end.classList.toggle("error", !!t.error);
    end.innerHTML = t.error ? `<b>Error:</b> ${esc(show(t.error))}` : `<b>Result:</b> <code>${esc(show(t.result))}</code>`;
  } else end.classList.add("hidden");

  // player
  $("note").innerHTML = n
    ? `<span class="stepno">Step ${i + 1} / ${n}</span>${esc(show(st.note || ""))}`
    : esc(show(t.summary || "The code didn't run any steps."));
  $("counter").textContent = `${n ? i + 1 : 0} / ${n}`;
  $("slider").value = String(i);
  $("b-first").disabled = $("b-prev").disabled = i <= 0;
  $("b-last").disabled = $("b-next").disabled = i >= n - 1;
  setPlayIcon();
}

// ---------- line-by-line explanations ----------
async function fetchLineNotes() {
  if (lineNotes || explainState === "loading") return;
  explainState = "loading";
  render();
  let r;
  try {
    r = await chrome.runtime.sendMessage({ type: "probe:cmd", cmd: "explainLines", code: data.code, language: data.language, title: data.problem?.title, summary: data.trace?.summary });
  } catch (e) { r = { ok: false, error: e.message }; }
  if (r?.ok) { lineNotes = r.lines; explainState = ""; }
  else explainState = r?.error || "Couldn't get the explanations.";
  render();
}
function setExplain(on) {
  explainOn = on;
  localStorage.setItem("lc.viz.explain", on ? "1" : "0");
  const b = $("btn-explain");
  b.classList.toggle("on", on);
  b.setAttribute("aria-pressed", String(on));
  if (on) fetchLineNotes();
  render();
}
function pickLine(n) {
  if (!explainOn) setExplain(true);
  picked = n;
  // jump to the next step that runs this line (or the first one)
  const runs = steps.map((st, k) => (parseInt(obj(st).line, 10) === n ? k : -1)).filter((k) => k >= 0);
  if (runs.length) { stop(); i = runs.find((k) => k > i) ?? runs[0]; picked = null; }
  render();
}
const lineText = (n) => (data.code.split("\n")[n - 1] || "").trim();

function renderExplain(st, prev, line) {
  document.querySelectorAll("#code .why").forEach((w) => w.remove());
  const box = $("explain");
  document.querySelectorAll("#code .ln").forEach((ln) => ln.classList.toggle("explained", explainOn && !!lineNotes?.[ln.dataset.n]));
  if (!explainOn) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  const show1 = picked || line;
  const note = lineNotes?.[show1];
  // under the line in the code pane
  if (note) {
    const ln = document.querySelector(`#code .ln[data-n="${show1}"]`);
    const w = el("span", "why" + (picked ? " picked" : ""));
    w.textContent = note;
    ln?.after(w);
  }
  // the card above the diagrams
  let html = "";
  if (Number.isFinite(show1)) html += `<div class="ex-line"><b>Line ${show1}</b>${esc(lineText(show1))}</div>`;
  if (explainState === "loading") html += `<div class="muted-small">Writing the line-by-line explanations…</div>`;
  else if (explainState) html += `<div class="muted-small">${esc(explainState)} <button class="toggle" id="ex-retry" type="button">Try again</button></div>`;
  else html += `<div class="ex-text">${esc(note || "This line doesn't do anything on its own (a declaration or a closing line).")}</div>`;
  if (picked) html += `<div class="muted-small">This line doesn't run with this input.</div>`;
  else {
    if (st.calc) html += `<div class="ex-sub">With the current values</div><div class="ex-calc">${esc(show(st.calc)).replace(/ → /g, ' <span class="arrow-to">→</span> ')}</div>`;
    const changes = diffSteps(prev, st);
    html += `<div class="ex-sub">What this step changed</div>`;
    html += changes.length ? `<ul>${changes.map((c) => `<li>${c}</li>`).join("")}</ul>` : `<div class="muted-small">${prev ? "Nothing changed: this line only reads or checks values." : "This is the starting state."}</div>`;
  }
  box.innerHTML = html;
  $("ex-retry")?.addEventListener("click", () => { explainState = ""; fetchLineNotes(); });
}

// A readable list of what changed between two steps (values are escaped here).
function diffSteps(prev, st) {
  const out = [];
  const to = (a, b) => `${esc(show(a))} <span class="arrow-to">→</span> ${esc(show(b))}`;
  const pv = obj(prev?.vars), cv = obj(st.vars);
  for (const [k, v] of Object.entries(cv)) {
    if (!prev) out.push(`${esc(k)} = ${esc(show(v))}`);
    else if (!(k in pv)) out.push(`${esc(k)} = ${esc(show(v))} <span class="muted">(new)</span>`);
    else if (!same(pv[k], v)) out.push(`${esc(k)}: ${to(pv[k], v)}`);
  }
  if (!prev) return out;
  const before = Object.fromEntries(arr(prev.structures).map((x) => [x?.name, x]));
  for (const s of arr(st.structures)) {
    if (!s) continue;
    const p = before[s.name], name = esc(s.name || "");
    if (!p) { out.push(`${name}: created`); continue; }
    if (s.type === "map" || s.type === "set") {
      const m = (x) => new Map((Array.isArray(x.entries) ? x.entries : arr(x.values).map((v) => [v, null])).map((e) => [show(arr(e)[0]), arr(e)[1]]));
      const a = m(p), b = m(s);
      for (const [k, v] of b) {
        if (!a.has(k)) out.push(`${name}[${esc(k)}] = ${esc(show(v))} <span class="muted">(added)</span>`);
        else if (!same(a.get(k), v)) out.push(`${name}[${esc(k)}]: ${to(a.get(k), v)}`);
      }
      for (const k of a.keys()) if (!b.has(k)) out.push(`${name}[${esc(k)}] removed`);
      continue;
    }
    const a = arr(p.values), b = arr(s.values);
    if (["stack", "queue", "deque", "callstack"].includes(s.type) && !same(a, b)) {
      if (b.length > a.length && same(a, b.slice(0, a.length))) out.push(`${name}: pushed ${esc(b.slice(a.length).map(show).join(", "))}`);
      else if (b.length < a.length && same(b, a.slice(0, b.length))) out.push(`${name}: popped ${esc(a.slice(b.length).map(show).join(", "))}`);
      else if (b.length < a.length && same(b, a.slice(a.length - b.length))) out.push(`${name}: removed ${esc(a.slice(0, a.length - b.length).map(show).join(", "))} from the front`);
      else out.push(`${name}: ${to(a, b)}`);
      continue;
    }
    if (s.type === "grid") {
      a.forEach((row, r) => arr(row).forEach((v, c) => { const nv = arr(b[r])[c]; if (nv !== undefined && !same(v, nv)) out.push(`${name}[${r}][${c}]: ${to(v, nv)}`); }));
      continue;
    }
    // arrays, linked lists, trees: changed cells and moved pointers
    const n = Math.max(a.length, b.length);
    let changedCells = 0;
    for (let k = 0; k < n; k++) {
      if (!same(a[k], b[k])) {
        if (++changedCells <= 6) out.push(k >= a.length ? `${name}[${k}] = ${esc(show(b[k]))} <span class="muted">(added)</span>` : k >= b.length ? `${name}[${k}] removed` : `${name}[${k}]: ${to(a[k], b[k])}`);
      }
    }
    if (changedCells > 6) out.push(`${name}: ${changedCells - 6} more cells changed`);
    const pp = obj(p.pointers), cp = obj(s.pointers);
    for (const [k, v] of Object.entries(cp)) {
      if (!(k in pp)) { if (!(k in cv)) out.push(`${esc(k)} points at ${name}[${esc(show(v))}]`); }
      else if (!same(pp[k], v) && !(k in cv)) out.push(`${esc(k)} moved: ${to(pp[k], v)}`);
    }
  }
  return out;
}

// ---------- diagrams ----------
const DRAW = {
  array(s, prev) {
    const vals = arr(s.values);
    const hl = new Set(arr(s.highlight).map(Number));
    const pvals = arr(prev?.values);
    const ptrsAt = {};
    for (const [name, idx] of Object.entries(obj(s.pointers))) (ptrsAt[idx] ||= []).push(name);
    const row = el("div", "arr");
    if (!vals.length) return el("div", "empty-ds", "[ ] empty");
    vals.forEach((v, k) => {
      const w = el("div", "cellwrap");
      const changed = prev && k < pvals.length && !same(pvals[k], v);
      w.append(el("div", "cell" + (hl.has(k) ? " hl" : "") + (changed ? " changed" : ""), esc(show(v))));
      w.append(el("div", "idx", String(k)));
      const p = el("div", "ptrs");
      for (const name of ptrsAt[k] || []) p.append(el("span", "ptr", esc(name)));
      w.append(p);
      row.append(w);
    });
    // pointers past the end (e.g. j == len)
    for (const [idx, names] of Object.entries(ptrsAt)) {
      if (+idx >= vals.length || +idx < 0) row.append(el("div", "ptr", esc(`${names.join(", ")} = ${idx}`)));
    }
    return row;
  },

  string(s, prev) { return DRAW.array({ ...s, values: typeof s.values === "string" ? [...s.values] : s.values }, prev); },

  grid(s) {
    const rows = arr(s.values);
    if (!rows.length) return el("div", "empty-ds", "[ ] empty");
    const hl = new Set(arr(s.highlight).map((p) => (Array.isArray(p) ? `${p[0]},${p[1]}` : "")));
    const table = el("table", "grid");
    const cols = Math.max(...rows.map((r) => arr(r).length));
    const head = el("tr");
    head.append(el("th"));
    for (let c = 0; c < cols; c++) head.append(el("th", null, String(c)));
    table.append(head);
    rows.forEach((r, ri) => {
      const tr = el("tr");
      tr.append(el("th", null, String(ri)));
      arr(r).forEach((v, ci) => tr.append(el("td", hl.has(`${ri},${ci}`) ? "hl" : null, esc(show(v)))));
      table.append(tr);
    });
    return table;
  },

  map(s) {
    const entries = Array.isArray(s.entries) ? s.entries : Object.entries(obj(s.entries ?? s.values));
    if (!entries.length) return el("div", "empty-ds", "{ } empty");
    const hl = new Set(arr(s.highlight).map((k) => show(k)));
    const isSet = entries.every((e) => arr(e)[1] === null || arr(e)[1] === undefined);
    const table = el("table", "map");
    table.append(el("tr", null, isSet ? "<th>value</th>" : "<th>key</th><th>value</th>"));
    for (const e of entries) {
      const [k, v] = arr(e);
      const tr = el("tr", hl.has(show(k)) ? "hl" : null, isSet ? `<td>${esc(show(k))}</td>` : `<td>${esc(show(k))}</td><td>${esc(show(v))}</td>`);
      table.append(tr);
    }
    return table;
  },
  set(s) { return DRAW.map({ ...s, entries: arr(s.values ?? s.entries).map((v) => (Array.isArray(v) ? v : [v, null])) }); },

  stack(s) {
    const vals = arr(s.values);
    if (!vals.length) return el("div", "empty-ds", "[ ] empty");
    const hl = new Set(arr(s.highlight).map(show));
    const box = el("div", "stack");
    vals.forEach((v) => box.append(el("div", "item" + (hl.has(show(v)) ? " hl" : ""), esc(show(v)))));
    return box;
  },

  queue(s) {
    const vals = arr(s.values);
    if (!vals.length) return el("div", "empty-ds", "[ ] empty");
    const hl = new Set(arr(s.highlight).map(show));
    const box = el("div", "queue");
    box.append(el("span", "end-label", "front →"));
    vals.forEach((v) => box.append(el("div", "item" + (hl.has(show(v)) ? " hl" : ""), esc(show(v)))));
    box.append(el("span", "end-label", "← back"));
    return box;
  },
  deque(s) { return DRAW.queue(s); },
  heap(s, prev) { return DRAW.array(s, prev); },

  callstack(s) {
    const vals = arr(s.values);
    if (!vals.length) return el("div", "empty-ds", "no active calls");
    const box = el("div", "calls");
    vals.forEach((v, k) => box.append(el("div", "item" + (k === vals.length - 1 ? " top" : ""), esc(show(v)) + (k === vals.length - 1 ? '  <span class="muted">← running</span>' : ""))));
    return box;
  },

  linkedlist(s) {
    const vals = arr(s.values);
    const hl = new Set(arr(s.highlight).map(Number));
    const ptrsAt = {};
    for (const [name, idx] of Object.entries(obj(s.pointers))) (ptrsAt[idx] ||= []).push(name);
    const row = el("div", "ll");
    vals.forEach((v, k) => {
      const node = el("div", "node");
      node.append(el("div", "box" + (hl.has(k) || ptrsAt[k] ? " hl" : ""), esc(show(v))));
      const p = el("div", "ptrs");
      for (const name of ptrsAt[k] || []) p.append(el("span", "ptr", esc(name)));
      node.append(p);
      row.append(node, el("span", "arrow", "→"));
    });
    row.append(el("span", "null", "null"));
    return row;
  },

  tree(s) {
    // LeetCode level order: children of null are skipped.
    const vals = arr(s.values);
    if (!vals.length || vals[0] === null) return el("div", "empty-ds", "empty tree");
    const hl = new Set(arr(s.highlight).map(Number));
    const nodes = [{ v: vals[0], idx: 0, depth: 0, left: null, right: null }];
    const queue = [nodes[0]];
    let k = 1;
    while (queue.length && k < vals.length) {
      const parent = queue.shift();
      for (const side of ["left", "right"]) {
        if (k >= vals.length) break;
        const v = vals[k];
        if (v !== null && v !== undefined) {
          const child = { v, idx: k, depth: parent.depth + 1, left: null, right: null };
          parent[side] = child;
          nodes.push(child);
          queue.push(child);
        }
        k++;
      }
    }
    // in-order x positions, depth y positions
    let x = 0;
    const place = (n) => { if (!n) return; place(n.left); n.x = x++; place(n.right); };
    place(nodes[0]);
    const R = 17, GX = 46, GY = 58;
    const maxDepth = Math.max(...nodes.map((n) => n.depth));
    const W = Math.max(x * GX, GX) + 20, H = (maxDepth + 1) * GY + 10;
    const cx = (n) => 10 + n.x * GX + GX / 2, cy = (n) => 10 + R + n.depth * GY;
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`;
    for (const n of nodes) for (const c of [n.left, n.right]) if (c) svg += `<line x1="${cx(n)}" y1="${cy(n)}" x2="${cx(c)}" y2="${cy(c)}"/>`;
    for (const n of nodes) svg += `<circle class="${hl.has(n.idx) ? "hl" : ""}" cx="${cx(n)}" cy="${cy(n)}" r="${R}"/><text x="${cx(n)}" y="${cy(n)}">${esc(show(n.v))}</text>`;
    svg += "</svg>";
    return el("div", "tree", svg);
  },
};

// ---------- player ----------
function go(k) {
  picked = null;
  i = Math.max(0, Math.min(steps.length - 1, k));
  render();
}
function stop() { clearInterval(timer); timer = null; setPlayIcon(); }
function play() {
  if (!steps.length) return;
  if (i >= steps.length - 1) i = 0;
  stop();
  timer = setInterval(() => {
    if (i >= steps.length - 1) { stop(); return; }
    go(i + 1);
  }, +$("speed").value);
  setPlayIcon();
  render();
}
function setPlayIcon() {
  const b = $("b-play");
  b.innerHTML = timer ? '<svg viewBox="0 0 24 24"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg>' : '<svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z"/></svg>';
  b.setAttribute("aria-label", timer ? "Pause" : "Play");
}

$("b-first").addEventListener("click", () => { stop(); go(0); });
$("b-prev").addEventListener("click", () => { stop(); go(i - 1); });
$("b-next").addEventListener("click", () => { stop(); go(i + 1); });
$("b-last").addEventListener("click", () => { stop(); go(steps.length - 1); });
$("b-play").addEventListener("click", () => (timer ? stop() : play()));
$("btn-explain").addEventListener("click", () => setExplain(!explainOn));
$("slider").addEventListener("input", () => { stop(); go(+$("slider").value); });
$("speed").addEventListener("change", () => { if (timer) play(); });
document.addEventListener("keydown", (e) => {
  if (!data || ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (e.key === "ArrowRight") { stop(); go(i + 1); }
  else if (e.key === "ArrowLeft") { stop(); go(i - 1); }
  else if (e.key === "Home") { stop(); go(0); }
  else if (e.key === "End") { stop(); go(steps.length - 1); }
  else if (e.key === "e" || e.key === "E") setExplain(!explainOn);
  else if (e.key === " ") { e.preventDefault(); timer ? stop() : play(); }
});
$("input-form").addEventListener("submit", (e) => { e.preventDefault(); load(); });
$("custom-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); load(); }
});
$("custom-input").addEventListener("input", () => markChip());

// ---------- inputs: the problem's examples as chips, plus a custom box ----------
let examples = [];
function markChip() {
  const v = $("custom-input").value.trim();
  let hit = false;
  document.querySelectorAll("#examples .ex-chip").forEach((b) => {
    const on = v && examples[+b.dataset.i] === v;
    b.classList.toggle("on", !!on);
    hit ||= !!on;
  });
  $("ex-custom").classList.toggle("on", !!v && !hit);
}
async function loadExamples() {
  let r;
  try { r = await chrome.runtime.sendMessage({ type: "probe:cmd", cmd: "vizExamples", slug }); } catch {}
  examples = r?.examples || [];
  const box = $("examples");
  box.innerHTML = "";
  examples.forEach((ex, k) => {
    const b = el("button", "ex-chip");
    b.type = "button";
    b.dataset.i = k;
    b.textContent = `Example ${k + 1}`;
    b.title = ex;
    b.addEventListener("click", () => { $("custom-input").value = ex; markChip(); load(); });
    box.append(b);
  });
  if (examples.length && !$("custom-input").value) $("custom-input").value = examples[0];
  markChip();
}
$("ex-custom").addEventListener("click", () => {
  const t = $("custom-input");
  if (examples.includes(t.value.trim())) t.value = "";
  t.focus();
  markChip();
});
$("btn-retry").addEventListener("click", load);

if (!slug) {
  $("loading").classList.add("hidden");
  $("fail-text").textContent = "Open a LeetCode or NeetCode problem, then start the visualizer from LazyCoder.";
  $("failed").classList.remove("hidden");
} else loadExamples().then(load);
