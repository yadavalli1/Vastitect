const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(s: string): string {
  // Code and link tags are set aside while emphasis is read, so a * in them is never taken for one.
  const kept: string[] = [];
  const keep = (html: string) => `\0${kept.push(html) - 1}\0`;
  return esc(s.replace(/\0/g, ""))
    .replace(/`([^`]+)`/g, (_m, code: string) => keep(`<code>${code}</code>`))
    .replace(/\[([^\]]+)\]\(((?:https?:|mailto:|#|\.{0,2}\/(?![/\\])|[\w-]+\.)[^)\s\0]*)\)/g, (_m, text: string, href: string) =>
      // A link must not replace the page it is shown on: in the app, that page is the whole app.
      `${keep(href.startsWith("#") ? `<a href="${href}">` : `<a href="${href}" target="_blank" rel="noopener noreferrer">`)}${text}${keep("</a>")}`,
    )
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1<em>$2</em>")
    .replace(/\0(\d+)\0/g, (_m, i: string) => kept[Number(i)]);
}

/**
 * A small, safe Markdown renderer for ADRs and descriptions: headings, paragraphs, lists, block quotes,
 * fenced code, inline code, emphasis and links. Raw HTML is escaped, and only http(s), mailto and
 * relative link targets are produced, so the output is safe to show.
 */
export function markdownToHtml(md: string): string {
  const out: string[] = [];
  const lines = md.replace(/\r/g, "").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^```(\w*)/.exec(line);
    if (fence) {
      const body: string[] = [];
      for (i++; i < lines.length && !/^```/.test(lines[i]); i++) body.push(lines[i]);
      i++;
      out.push(`<pre><code${fence[1] ? ` class="language-${fence[1]}"` : ""}>${esc(body.join("\n"))}</code></pre>`);
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/s.exec(line);
    if (h) {
      out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
      i++;
      continue;
    }
    if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      for (; i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(/^\s*([-*+]|\d+\.)\s+/, ""))}</li>`);
      out.push(`<${ordered ? "ol" : "ul"}>${items.join("")}</${ordered ? "ol" : "ul"}>`);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const q: string[] = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) q.push(lines[i].replace(/^>\s?/, ""));
      out.push(`<blockquote>${markdownToHtml(q.join("\n"))}</blockquote>`);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    // The first line is always taken, so every pass moves on whatever the line holds.
    const para: string[] = [lines[i++]];
    for (; i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|>|\s*([-*+]|\d+\.)\s)/.test(lines[i]); i++) para.push(lines[i]);
    out.push(`<p>${inline(para.join(" "))}</p>`);
  }
  return out.join("\n");
}
