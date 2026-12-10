// Service worker: hosts the coach engine (lib/engine.js), makes the toolbar
// icon open the side panel, and sends first-time users to the options page.
import { handle, ensureInjected } from "./lib/engine.js";
import { migrateToGroqDefault } from "./lib/settings.js";
import { PROBLEM_TABS } from "./lib/page.js";

chrome.runtime.onInstalled.addListener(async ({ reason }) => {
  await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  if (reason === "install") {
    const { apiKey } = await chrome.storage.local.get("apiKey");
    if (!apiKey) chrome.runtime.openOptionsPage();
  }
  // v0.5: "Medium" thinking made free reasoning models slow (and sometimes empty). Switch the old default off once.
  const { reasoning, reasoningMigrated } = await chrome.storage.local.get(["reasoning", "reasoningMigrated"]);
  if (!reasoningMigrated) await chrome.storage.local.set({ reasoningMigrated: true, ...(reasoning === "medium" ? { reasoning: "off" } : {}) });
  await migrateToGroqDefault();
  // LeetCode and NeetCode tabs that were already open don't have the in-editor popups yet.
  const tabs = await chrome.tabs.query({ url: PROBLEM_TABS });
  for (const t of tabs) ensureInjected(t.id);
});

// setPanelBehavior persists, but re-apply on browser start in case it was reset.
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "probe:cmd" || sender.id !== chrome.runtime.id) return;
  // Open the side panel right away: Chrome only allows it while the user's click is still "fresh",
  // so this must not wait on anything else first.
  if (msg.cmd === "openPanel" && sender.tab) {
    chrome.sidePanel.open({ tabId: sender.tab.id })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false, error: "Click the LazyCoder icon in the toolbar to open the panel." }));
    return true;
  }
  handle(msg, sender)
    .then((r) => sendResponse(r ?? { ok: true }))
    .catch((e) => sendResponse({ ok: false, error: e?.message || String(e) }));
  return true;   // async response
});
