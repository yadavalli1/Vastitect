// @ts-check
import { defineConfig } from "astro/config";
import starlight from "@astrojs/starlight";

const REPO = "https://github.com/yadavalli1/Vastitect";

// SITE_URL is the public address (a workers.dev URL or your own domain). It is used for canonical
// links and the sitemap. Set it as a repository variable; the default is only a placeholder.
const site = process.env.SITE_URL || "https://vastitecture.example.workers.dev";

export default defineConfig({
  site,
  trailingSlash: "ignore",
  integrations: [
    starlight({
      title: "Vastitecture",
      description:
        "Open-source, local-first architecture modelling: ArchiMate, C4, DDD and TOGAF in one model, built for AI agents.",
      logo: { src: "./src/assets/logo.png", replacesTitle: false },
      favicon: "/favicon.png",
      social: [{ icon: "github", label: "GitHub", href: REPO }],
      editLink: { baseUrl: `${REPO}/edit/main/website/` },
      customCss: ["./src/styles/docs.css"],
      head: [
        { tag: "meta", attrs: { property: "og:image", content: `${site.replace(/\/$/, "")}/og.png` } },
      ],
      sidebar: [
        {
          label: "Start here",
          items: [
            { label: "Introduction", slug: "docs" },
            { label: "Install", slug: "docs/install" },
            { label: "Quick start", slug: "docs/quick-start" },
          ],
        },
        {
          label: "Guides",
          items: [
            { label: "Model once, view many", slug: "docs/guides/concepts" },
            { label: "Notations", slug: "docs/guides/notations" },
            { label: "Import and export", slug: "docs/guides/import-export" },
            { label: "Discovery connectors", slug: "docs/guides/discovery" },
            { label: "Insights and analysis", slug: "docs/guides/insights" },
            { label: "Industry samples", slug: "docs/guides/samples" },
            { label: "AI assistant", slug: "docs/guides/ai-assistant" },
            { label: "Workspace on disk", slug: "docs/guides/workspace-format" },
          ],
        },
        {
          label: "AI agents",
          items: [
            { label: "Agents, skill and MCP", slug: "docs/reference/agents" },
            { label: "Model spec format", slug: "docs/reference/spec-format" },
          ],
        },
        {
          label: "Strategy",
          items: [{ label: "ORBIT", slug: "docs/reference/orbit" }],
        },
        {
          label: "Reference",
          items: [
            { label: "Command line and CI", slug: "docs/reference/cli" },
            { label: "Writing plugins", slug: "docs/reference/plugins" },
            { label: "Changelog", slug: "docs/reference/changelog" },
            { label: "Contributing", slug: "docs/reference/contributing" },
          ],
        },
      ],
    }),
  ],
});
