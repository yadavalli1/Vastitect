// Copies the repository's own Markdown docs into the site so they have one source of truth.
// Runs before every `dev` and `build`. The output folder is gitignored: edit the originals.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_URL = "https://github.com/yadavalli1/Vastitect";
const BRANCH = "main";
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const outDir = resolve(here, "../src/content/docs/docs/reference");

/** Repository path → site slug (under /docs/reference/), with a sidebar description. */
const PAGES = {
  "docs/AGENTS.md": { slug: "agents", description: "Let Claude Code, Codex, Cursor and other agents create and change models through a skill, the CLI or MCP." },
  "skills/vastitecture-modeling/reference/spec-format.md": { slug: "spec-format", description: "The name-based YAML format agents write and `vastitecture apply` validates." },
  "docs/ORBIT.md": { slug: "orbit", description: "Strategy, risk and OKRs in one model, with five agents that propose every change as a diff." },
  "docs/CLI.md": { slug: "cli", description: "Check, diff and export workspaces without the app, and enforce architecture rules in CI." },
  "docs/PLUGINS.md": { slug: "plugins", description: "Write notation packs, importers, exporters, validators, connectors and panels." },
  "CHANGELOG.md": { slug: "changelog", title: "Changelog", description: "What changed in each release." },
  "CONTRIBUTING.md": { slug: "contributing", description: "How to set up the repository and send a change." },
};

const yamlString = (s) => JSON.stringify(s);

function rewriteLinks(markdown, sourcePath) {
  const sourceDir = posix.dirname(sourcePath);
  return markdown.replace(/(!?)\[([^\]]*)\]\(([^)\s]+)\)/g, (match, bang, text, href) => {
    if (/^(https?:|mailto:|#)/.test(href)) return match;
    const [pathPart, anchor = ""] = href.split("#");
    const target = posix.normalize(posix.join(sourceDir, pathPart)).replace(/\/$/, "");
    const hash = anchor ? `#${anchor}` : "";
    const page = PAGES[target];
    if (page) return `${bang}[${text}](/docs/reference/${page.slug}/${hash})`;
    if (target === "README.md") return `${bang}[${text}](/docs/)`;
    const kind = /\.[a-z0-9]+$/i.test(target) ? "blob" : "tree";
    const raw = bang ? `${REPO_URL}/raw/${BRANCH}/${target}` : `${REPO_URL}/${kind}/${BRANCH}/${target}${hash}`;
    return `${bang}[${text}](${raw})`;
  });
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

for (const [sourcePath, page] of Object.entries(PAGES)) {
  let body = readFileSync(join(root, sourcePath), "utf8").replace(/\r\n/g, "\n");
  let title = page.title;
  const h1 = body.match(/^# (.+)\n/);
  if (h1) {
    title ??= h1[1].trim();
    body = body.slice(h1.index + h1[0].length);
  }
  title ??= page.slug;
  body = rewriteLinks(body, sourcePath).replace(/^\n+/, "");
  const front = [
    "---",
    `title: ${yamlString(title)}`,
    `description: ${yamlString(page.description)}`,
    `editUrl: ${yamlString(`${REPO_URL}/edit/${BRANCH}/${sourcePath}`)}`,
    "---",
    `<!-- Generated from ${sourcePath} by website/scripts/sync-docs.mjs. Edit that file instead. -->`,
    "",
  ].join("\n");
  writeFileSync(join(outDir, `${page.slug}.md`), front + body);
  console.log(`sync-docs: ${sourcePath} → ${relative(resolve(here, ".."), join(outDir, page.slug + ".md"))}`);
}
