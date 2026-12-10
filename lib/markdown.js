// Tiny, safe Markdown renderer for chat bubbles. Escapes all HTML first,
// then supports fenced code, inline code, bold, italics, lists and paragraphs.

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(s) {
  const codes = [];
  s = s.replace(/`([^`\n]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s)
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[+i])}</code>`);
}

export function renderMarkdown(src) {
  const out = [];
  const lines = (src || "").replace(/\r\n/g, "\n").split("\n");
  let i = 0;
  let para = [];
  const flush = () => {
    if (para.length) out.push(`<p>${para.map(inline).join("<br>")}</p>`);
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w+#-]*)/);
    if (fence) {
      flush();
      const body = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++; // closing fence (or end of a still-streaming block)
      const lang = fence[1] ? ` data-lang="${esc(fence[1])}"` : "";
      out.push(`<pre${lang}><code>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const bullet = line.match(/^\s*(?:[-*]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      flush();
      const ordered = /^\s*\d/.test(line);
      const start = ordered ? parseInt(line.trim(), 10) : 1;
      const isItem = (l) => { const m = l.match(/^\s*([-*]|\d+[.)])\s+(.*)$/); return m && /\d/.test(m[1]) === ordered ? m : null; };
      const items = [];
      while (i < lines.length) {
        const m = isItem(lines[i]);
        if (m) { items.push([m[2]]); i++; continue; }
        if (!items.length) break;
        if (/^\s{2,}\S/.test(lines[i]) && !/^\s*```/.test(lines[i])) { items[items.length - 1].push(lines[i].trim()); i++; continue; }   // continuation line
        if (!lines[i].trim()) {   // a blank line only continues the list if another item follows
          let j = i;
          while (j < lines.length && !lines[j].trim()) j++;
          if (j < lines.length && isItem(lines[j])) { i = j; continue; }
        }
        break;
      }
      const lis = items.map((parts) => `<li>${parts.map(inline).join("<br>")}</li>`).join("");
      out.push(ordered ? `<ol${start > 1 ? ` start="${start}"` : ""}>${lis}</ol>` : `<ul>${lis}</ul>`);
      continue;
    }
    const heading = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (heading) {
      flush();
      out.push(`<p><strong>${inline(heading[1])}</strong></p>`);
      i++;
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
    i++;
  }
  flush();
  return out.join("");
}
