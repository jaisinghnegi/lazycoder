// Isolated-world content script on LeetCode problem pages. It relays messages
// between the in-editor UI (inline.js, which runs in the page's MAIN world so it
// can use Monaco) and the coach engine in the service worker.
(() => {
  if (window.__probeBridge) return;
  window.__probeBridge = true;

  // Only these commands may come from the page; the engine checks again.
  const PAGE_CMDS = ["hello", "start", "message", "stuck", "settled", "submission", "run", "mode", "openPanel", "openOptions", "openVisualizer"];
  const toPage = (msg) => window.postMessage({ __probe: "to-page", msg }, location.origin);
  const send = (cmd, data = {}) => chrome.runtime.sendMessage({ ...data, type: "probe:cmd", cmd });

  window.addEventListener("message", async (e) => {
    if (e.source !== window || e.data?.__probe !== "to-ext") return;
    const { reqId, cmd, data } = e.data;
    if (!PAGE_CMDS.includes(cmd)) return;
    let res;
    try { res = await send(cmd, data && typeof data === "object" ? data : {}); }
    catch (err) { res = { ok: false, error: /context invalidated/i.test(String(err)) ? "LazyCoder was updated. Reload this page." : String(err?.message || err) }; }
    toPage({ type: "probe:reply", reqId, res });
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "probe:ping") { sendResponse({ pong: true }); return; }
    if (typeof msg?.type === "string" && msg.type.startsWith("probe:")) toPage(msg);
  });

  // Pause the session timer while this tab is in the background.
  document.addEventListener("visibilitychange", () => {
    send("visibility", { hidden: document.hidden }).catch(() => {});
  });
})();
