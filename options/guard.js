// Shown when options.html is opened as a plain file: chrome.* APIs don't exist there, so nothing can save.
if (!(window.chrome && chrome.storage)) {
  document.addEventListener("DOMContentLoaded", () => {
    const s = document.getElementById("status");
    s.className = "err";
    s.textContent =
      "This page was opened as a file, so it can't save. Open it from Chrome instead: right-click the LazyCoder icon → Options (or chrome://extensions → LazyCoder → Details → Extension options).";
  });
}
