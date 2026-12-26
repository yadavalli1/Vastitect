# Changelog

## Unreleased

- Canvas, SVG, PNG and PDF: labels of several relationships between the same two nodes are placed together. A label that
  does not fit on its line is joined to it by a thin connector, so it cannot be read as another line's label.
- Mermaid flowcharts: a subgraph's own `direction` is applied on import and layout, and written back on export. As in
  Mermaid, a subgraph with a link from inside it to outside follows the direction around it; the import report says so.

## 0.10.0

### Features

- Import preview: anything in the source that could not be read is now listed in a warning at the top, before you apply,
  so a partial import is not mistaken for a complete one. Mermaid flowcharts use it first (#100).

### Fixes

- Canvas: a relationship's line no longer runs through its label, in either theme, and labels are easier to read (#99).
- Canvas, SVG, PNG and PDF: a label wider than the gap between two nodes is placed beside them instead of over them, and
  the labels of parallel relationships stay apart (#98).
- Mermaid flowcharts: an unclosed bracket, quote or subgraph is reported instead of being skipped silently (#100). Class
  suffixes (`A[Text]:::name`) no longer lose the node's text, and `direction` inside a subgraph no longer adds a node
  called "direction".

## 0.9.1

### Security

- Web version: a plugin approved without network access can no longer reach a server by importing data from it.
- A name pattern in a workspace's rules can no longer freeze the app, the command line or the MCP server. Patterns with
  lookahead, lookbehind or backreferences are no longer supported, and a pattern that cannot be used is now reported as
  a problem instead of being skipped.
- A plugin whose `plugin.json` holds something other than text for its name, version, description or entry is refused
  with a message instead of breaking the app.

## 0.9.0

### Features

- AI assistant settings: "Find models" asks your endpoint which models it offers and lets you pick one from a list. A
  successful "Test connection" fills the same list. You can still type a name for an endpoint that does not list its models.

## 0.8.4

### Security

- A workspace's own Git configuration can no longer run a program when the app reads its history,
  status or changes: content filters are switched off and nothing is ever fetched.
- Saving never follows a symbolic link planted under a temporary file name.
- MCP server: a tool argument can no longer add a command-line option (such as an output path), and a
  symbolic link can no longer lead it out of its folder.
- The desktop app reads and changes only folders you picked, confirmed or named on the command line. A
  recent folder from an earlier version asks once.
- `gcloud` and `az` run only commands from a fixed list.
- Requests: a plugin's approved hosts are checked on the first address as well as on redirects, keys in
  headers are not sent on to another site, and cloud metadata addresses are blocked.
- Discovery and workspace plugins skip symbolic links, pipes and devices; the command-line tool skips
  links in a workspace.
- Git discovery leaves user names, passwords and tokens out of the repository address. If you ran it on a
  repository cloned with a token in its URL, remove the token from the saved model and revoke it.
- An element type or notation in a workspace file can no longer place files outside the workspace.
- A plugin can request only `http` and `https` addresses, and can no longer reach the browser's own storage, locks or
  devices.
- ServiceNow: sign-in details go only to the instance you entered, and a write-back names one existing record.
- ZIP and Excel files with damaged or enormous contents are refused instead of filling memory.

### Fixes
- Files changed both here and on disk stay as they are on disk until you choose a version for each one: autosave, or
  resolving one of several conflicts, no longer overwrites the others. Resolve them before switching workspace.
- A file that cannot be read (bad YAML, Git conflict markers) is never deleted by "Take theirs", and a new or tidied
  element never takes its file name.
- Edits made while changes from disk are loading are kept, and deleted comments go away. A reload from disk clears the
  undo history, whose steps no longer fit the reloaded model.
- Switching workspace unloads the plugins that came with the previous folder and loads the new folder's, closes open
  proposals, and drops assistant answers and discovery results still on their way. The new folder is always watched.
- The browser asks before closing a tab whose edits have not reached the folder yet.
- A plugin that fails is fully unloaded.
- Editing a view as code: a relationship moved off a removed element is kept, entries without an `id` match the elements
  on the view, and in other languages a changed container or a removed step number reaches the diagram.
- Impact analysis no longer spreads from an affected part to the unrelated parts beside it, and counts the shortest path.
- `vastitecture apply --dry-run <dir> <spec>` is a dry run of `<dir>`; on/off options no longer take the next argument,
  and option values may contain `=`.
- Model specs: removing a decision works in the app's review, and badly shaped values are reported instead of crashing.
- Decisions with Windows line endings keep their title, status and date. Empty comments read back.
- Containers that contain each other no longer crash export and layout; an element with the id `root` is laid out.
- Links in decisions and assistant answers open outside the app, and unusual line separators in a heading no longer hang it.
- Lifecycle: an element with an end of life but no date counts as retired. The data exposure report no longer depends on
  the order of relationships.
- Importing a diagram again replaces properties and technology the source no longer has, and does not change the import.
- Deleting a relationship or a view deletes its comments. Two decisions compared across versions show their changes.
- Rules treat an empty value as missing, and accept YAML dates as text. Checks report relationships of an unknown type.
- Pictures and exports no longer cut off lines and labels that reach past the boxes. Bold and italic text in decisions
  reads as in other Markdown tools.
- Mermaid C4 and PlantUML: quotes, external databases and queues, and parts whose container is not in the view survive an
  export and import. Mermaid flowcharts read several links on a line, quoted text and entity codes.
- draw.io: colours, tooltips and nesting are kept. Large files with many `&` or `<` characters import (Archi, Excel too).
- Inventory import finds parents listed below their children.
- PDF: the opacity of a fill and of its line are kept apart.
- Structurizr: deployment views keep their instances and the lines between them, and `${name}` stays when it is no constant.
- Context Mapper: roles are kept for relationships written downstream first, a file that is cut off imports what it has,
  and one map's export no longer names subdomains it leaves out.
- Archi: an element inside a visual group inside another element stays in that element, in the right place.
- Discovery: single-item answers (LeanIX, Ardoq, Zipkin), tags, and long or non-English ServiceNow text are read.
- Assistant answers with braces or text around the JSON are read, and translating a view keeps arrow directions.
- ORBIT: likelihood goes up once when several indicators of a risk turn red, not every week; closed risks are left alone;
  a rejected next-period draft is not offered again; dates that are not dates no longer break scores.
- `vastitecture apply` reports each broken rule once, `orbit simulate --weeks 0` runs week 0, and the MCP server answers
  a malformed message instead of stopping.
- The plugin starter works through a linked command and with quotes in names.
- Edits made while another folder is being opened are saved in the folder they belong to.
- Code pane: an edit is applied when you leave the editor, close the pane or change the language, or you are told why not,
  and languages from plugins appear at once.
- Copying between views keeps places, sizes and containers; notes can be copied, cut and duplicated from the keyboard;
  aligning works on boxes inside containers; and a layout that finishes late no longer replaces a newer one.
- Shortcuts do nothing behind an open dialog, and nothing on the diagram can be changed while presenting.
- Plugins: a refused plugin is not remembered or asked about again and again, each version is approved by itself, and Reload
  reads the plugin from its folder.
- A half-written comment no longer moves to the next element you select, and deleting a comment deletes its replies.
- Fact sheets forget deleted rows and refuse annual costs that are not numbers. The roadmap skips dates it cannot read, and
  capabilities that contain each other no longer freeze the capability map.
- Panel buttons and shortcuts work from every page, discovery starts empty when you choose another connector, "Remove from
  recent" works for folders, and choosing another theme removes a plugin theme's colours.
- A click on a bend point or panel edge no longer moves it, and drags that the system interrupts stop.
- Markdown export keeps both views when their names look alike. Failures to read a folder or the Git history are shown.
- Git changes are found for files with accents or other special characters in their names, and in a workspace that is a
  subfolder of the repository.
- A damaged search index is rebuilt. Cloud commands stop after three minutes, or when their answer is far too large.
- The window remembers its size from before it was maximised and no longer grows at each start.
- Fewer file watchers in large folders, and a burst of changes on disk is read once.
- Linux: secrets are sent to the keyring encrypted.
- "Check for updates" says so when the build has no update key. The release workflow takes the public key from a variable.

## 0.8.3

### Fixes

- Rediscovery no longer overwrites a relationship you drew when the source has the same dependency, and no longer offers to remove it when the dependency goes away (#87).

## 0.8.2

### Fixes
- A view opened for you (by discovery, an overlay, a link from another page) keeps only the selection it
  shows, so the inspector never edits an element the canvas does not show (#84).
- PNG and SVG exports keep a short relationship's line and arrowhead visible: the label moves beside the
  line when it would cover it, and arrowheads are drawn over labels (#85).
- Mermaid flowcharts keep their direction: LR, RL and BT are laid out that way and written back (#86).
- Running a connector again offers to remove what the source no longer has (a removed service or
  depends_on), listed in the review before anything changes. Relationships a person drew are kept; ones
  discovered by 0.8.1 or earlier cannot be told apart from those and are kept too (#87).
- A workspace that cannot be opened (not a workspace, or a recent folder that was moved) says so at the
  top of the Workspace dialog and in a notice; the current workspace stays open (#57, #58).
- GitHub discovery: a failed request names its cause (timeout, DNS, TLS…), the rate limit is recognised
  from GitHub's headers with its reset time, a 403 says what GitHub answered, and connector fields are no
  longer capitalised or autocorrected (#73).
- About and Copy version name the exact build: its release tag and commit (#54).
- Tab adds a connected element only when the canvas has focus (after a search it moves focus as usual),
  and the shortcut is listed in Keyboard shortcuts (#55).
- A whole-workspace Structurizr JSON or DSL export reports the elements, relationships and views it leaves
  out, by name (#56).

## 0.8.1

### Fixes
- Open folder refuses a folder that is not a workspace, and a recent workspace whose folder was moved or
  deleted reports that instead of opening an empty Untitled model; the current workspace stays open (#57, #58).
- Redo brings the inspector back to the relationship or element it restores (#59).
- Focus mode hides the sidebar, rail, inspector, problems and status bar, keeping the tabs and diagram
  toolbar to switch it off (#60).
- Middle-click closes a view tab (#61). Global search groups results under Views, Elements and Decisions (#62).
- Escape closes an open canvas menu before it clears the selection (#63).
- A Shift-drag marquee selection updates the inspector and the selection count (#64).
- Dragging from the palette or the model list onto the canvas works in the desktop app: the window no
  longer swallows in-app drops (#65).
- Delete removes elements from the view only and keeps them in the model; Shift+Delete removes them from
  the model (#66).
- Collapsing a container shrinks it to its own size; expanding grows it to fit its children (#67).
- New Box layout, which packs elements in rows (#68).
- Lifecycle dates out of order are flagged in the inspector and in Problems (#69).
- Editing a view as CML or Structurizr DSL changes only what was edited: each edit is compared with the
  text it was made from, so a changed display name renames the element (a new DSL identifier is a new
  element), links and typed properties the language writes lossily keep their values, removing a context
  from a CML map's contains removes it, and shapes or relationships the language cannot express are no
  longer dropped (#70, #71). Leaving an element out of a DSL view's include keeps its relationships in
  the model, a cleared relationship label stays cleared, and what CML writes in another form (a
  container as a Module) no longer comes back as new elements. Elements with the same name under
  different parents (each system's API) and parallel relationships between the same pair keep their
  own identities, so an edit never changes the wrong one. A declaration added in the text never takes
  over a same-named element under another parent, and relationships shown on other views are left alone.
  Parallel relationships pair up unchanged ones first, and a whitespace edit of a dynamic view keeps
  elements no step uses. A declaration identical to an existing relationship reuses it with its properties.
- The Decisions page shows the file a decision is really stored in (#72).
- GitHub discovery sends a User-Agent, which GitHub requires (#73).
- An element made from the keyboard, or one being renamed, is scrolled into view (#74).
- Screen readers announce a connection by type and element names instead of internal ids (#75).
- Mermaid links survive text fields that turn "--" into a dash (#76).
- Pasted text that cannot be read (malformed Structurizr DSL, bad XML) is reported in the paste dialog and
  stays there to correct; opening it from the command palette with Enter no longer adds a blank line (#53, #77, #78).
- Insights overlays (costs, structure, data, plateaus, changes) follow edits and undo, and clear when
  nothing is left to mark (#79).
- The Problems button label gives the same total as the Problems panel, with info items counted
  separately from the errors and warnings on its badge (#80).
- Fact sheets: Show in diagrams marks the filtered elements, or exactly the checked ones, even those a later filter hides (#81).

## 0.8.0

### Fixes
- Structurizr workspace JSON export no longer writes relationships or view placements for elements it
  leaves out (for example an ArchiMate Data Object mapped to a container with no software system around
  it), so the file reimports without "unknown end" warnings (#50).
- Importing XML that is not well formed (pasted or from a file, ArchiMate or draw.io) is refused with the
  parser's message and position, instead of previewing a guess (#47).
- Radial layout stays compact on views with large nested containers such as ArchiSurance's Actor
  Cooperation view; containers whose children have no edges between them are packed (#48).
- Inline rename is readable in the dark theme, and Escape cancels the rename instead of keeping it (#49).
- On macOS, the open dialog for Import files, Discover and plugins no longer grays out a file that was
  just saved in another app: every file is shown and the extension is checked by the app (#46).

## 0.7.1

### Fixes
- Multiplicities sit beside the line, clear of the nodes and end markers, so they stay readable on
  diagonal relationships on the canvas and in SVG/PDF (#22).
- After Undo, the chat no longer says a proposal is applied: it says it was undone and offers the
  review again (#36).
- The review names the property that changed (for example an OpenAPI operation summary, old and new)
  instead of showing a cut-off JSON blob (#37).
- Import files, Discover and plugin install use the native open dialog in the desktop app, so clicking
  Open always delivers the file; a failure to read it is shown instead of nothing happening (#41).
- ArchiMate exchange export keeps owner, tags, lifecycle, links, relationship technology and
  multiplicities through a round trip, and a Role or other Common Domain element with no domain
  comes back grey instead of in the Business domain (#42, #43).
- Duplicate and paste place the copy beside the original, clear of other nodes, instead of on top of it (#44).
- A menu reopened soon after choosing from it no longer closes at once, and a dialog opened from a menu
  closes on Escape every time: a closed menu could stay invisibly on screen and take the next click or key.

## 0.7.0

### Fixes
- ArchiMate exchange import reads the older 2.x format (labels as names, its views and renamed concepts),
  keeps a node's fill colour and maps the view's viewpoint; export writes both back. Elements without a
  name are saved so they read back on reopen (#27, #28, #20).
- Relationship multiplicities are drawn at the ends of the line on the canvas and in SVG/PDF exports, and
  an impossible range such as `2..1` is flagged in Problems in every validity mode (#22, #23).
- Discovery: Kubernetes proposes nothing (and says why) when no resource is recognised; LeanIX/Ardoq
  views only hold what their viewpoint allows; OpenAPI keeps operation summaries (#32, #33, #37).
- C4-to-ArchiMate translation no longer puts a source-worded verb on a reversed arrow; the sentence is
  kept as documentation (#31).
- The canvas chat shows when its proposal was applied, and the review lists view changes in words
  rather than raw JSON (#36).
- Radial layout no longer stacks unconnected elements in the middle (#29).
- Palette clicks and reusing an element from the Model pane place the node in a free, visible spot;
  a palette filter no longer carries over to another notation's palette (#21, #24, #25).
- Undo and redo never leave a deleted element or relationship selected, and redoing an import shows its
  view again (#20, #26).
- Excel exports size columns to their content; fact sheet lifecycle values are readable; the roadmap
  tells "no matches for these filters" apart from "no lifecycle dates" (#30, #34, #35).

## 0.6.0

### Never lose work
- **Saved versions.** The app keeps versions of each workspace on this computer: when you open it,
  every few minutes while you edit, whenever a save to the folder fails, and when you close it.
  File > Compare saved versions… shows what restoring one would change and restores it in one undoable
  step. After a crash with edits that never reached the folder, a banner offers to bring them back.
- **Quit always saves first.** Quit, Cmd+Q and the Dock wait for the last autosave; if it fails, the
  app stays open and asks. Discarded edits are still kept as a saved version.
- Saves write every changed file to a temp file before replacing any, so a full disk or a permission
  error leaves the folder as it was. A failed save keeps the previous workspace open instead of
  switching away from it.

### Editing and navigation
- Copy, cut, paste and duplicate on the canvas, with right-click menus on nodes, the canvas and the
  sidebar.
- View tabs with Back and Forward, an edit-history drawer, a keyboard shortcuts sheet, a minimap,
  snap-to-grid and a status bar.
- Open a workspace folder from the command line (`vastitecture <folder>`), a native app menu (with a
  proper application menu on macOS), and the window remembers its size and position.
- Theme follows the system by default, with WCAG AA contrast in light and dark themes.

### Plugins, AI and diagnostics
- **Plugin time limits** in Settings: connectors, importers and exporters may run 5 minutes by
  default, other plugin calls 30 seconds; both can be changed, or set to no limit.
- AI settings can test the connection, and assistant requests can be cancelled.
- Copy or export diagnostics (app version, OS and recent log) from Settings or the Help menu.

### Look
- New app icon and favicons, and vector pictograms on ArchiMate elements.
- Parallel relationships between the same two elements are drawn apart instead of on top of each other.

### Security
- The desktop app sets a Content Security Policy, and only fetches http(s) URLs through its bridge.
- Exports are written by the native side to the file you pick in the save dialog; the page can no
  longer ask it to write to an arbitrary path.

## 0.5.1

### Fixes
- **The desktop app quits again when its window is closed.** Since save-on-exit, closing the window
  waited for a permission the app did not have, so the window and process stayed alive (reported on Linux).

## 0.5.0

### Strategy: ORBIT
- **The `orbit` notation pack**: objectives, key results, SWOT signals, risks and opportunities,
  risk indicators and treatments, mapped to ArchiMate Goal, Outcome, Assessment and Course of Action
  (on motivation views and in exchange-format exports). See `docs/ORBIT.md`.
- **Scoring** with signal decay, exposure and an impact floor from criticality, key result pace,
  objective confidence and indicator bands, tunable under `pluginSettings.orbit`.
- **The Auditor** in the problems panel and `vastitecture check`, and an ORBIT side panel.
- **Five agents** (Scout, Analyst, Strategist, Tracker, Auditor) that propose every change as a model
  spec and a reviewable diff, a loop simulator, and five scenarios on the industry samples.
- **`vastitecture orbit`** prints a workspace's scorecard; `vastitecture orbit simulate <scenario>`
  runs a quarter.
- **New rule kinds** for every workspace: `minIncoming`, `minOutgoing`, `when` (numeric conditions) and
  `maxAgeDays`.

### Releases
- Installers can now be signed: Developer ID and notarisation on macOS (App Store Connect API key or
  Apple ID), Azure Artifact Signing on Windows, and a GPG signature in the Linux AppImage. Each switches
  on when its secrets are added; see docs/RELEASE-SIGNING.md.
- Every release gets SHA256SUMS.txt and a build provenance attestation for each file.
- A release run fails if a platform that has signing secrets produces an unsigned installer.

### Industry samples
- **Government** (Westmark Regional Government): digital public services with one sign-in (WestID),
  population and business registers shared through a data exchange layer that signs and logs every
  query, a "having a baby" life-event value stream, eligibility rules written as code, data protection,
  accessibility and public records requirements, and a benefits mainframe replaced one benefit at a
  time. `vastitecture new <folder> --sample government`.

## 0.4.0

### AI agents
- **An agent skill** (`skills/vastitecture-modeling`) so Claude Code, Codex and other agents can create
  and change models. Install it with `vastitecture skill install` (Claude Code), `--target codex`, or
  into any folder.
- **Model specs:** a short YAML format that names elements, relationships, views and decisions without
  ids or coordinates.
- **New commands:**
  - `vastitecture apply` validates a spec against the notation packs, merges it, lays out new views,
    and refuses to write anything that has errors. Each error lists the valid choices.
  - `vastitecture show` prints a model in the same format.
  - `vastitecture types` lists the notation vocabulary.
- **An MCP server** (`vastitecture mcp`) offers the same commands to Claude Desktop, Cursor, Codex and
  other MCP clients. It is confined to one folder.
- Releases now attach the single-file CLI (`vastitecture.mjs`) and the skill as a zip.
- Setup for each tool is in `docs/AGENTS.md`.
- **AI agents page in the app:** paste a spec an agent wrote, check it, and apply it through the review
  dialog (undo reverts all of it); copy the current model as a spec; install the skill for Claude Code
  or Codex in one click (desktop app) or download it as a zip; copy ready-made MCP settings.

### Industry samples
- Five new sample workspaces beside the online shop:
  - banking (Northbridge Bank);
  - insurance (Harbour Mutual);
  - healthcare (Riverside Health);
  - manufacturing (Atlas Pumps);
  - telecommunications (Meridian Telecom).
- Each is modelled once and shown in C4, ArchiMate, DDD and TOGAF. Each also has portfolio data, a
  legacy system being replaced, the regulations that shape it, an event storm, decision records,
  architecture rules and saved filters. All names are fictional.
- Choose one under Workspace → New workspace → Template, or create one from the command line with
  `vastitecture new <folder> --sample <id>`. `vastitecture samples` lists them.

## 0.3.0

### Design
- A redesigned app: one title bar (workspace switcher with save status, undo/redo, search, Import and
  Export menus, problems, assistant, theme, help), a contextual diagram toolbar, and a grouped navigation
  rail with a consistent icon set.
- Every page has a header and description; tables, cards, menus, tooltips, toasts and dialogs share one
  design system in light and dark themes, with keyboard focus and contrast checked.
- Faster start-up: the XML parser, AI and format packages load on first use.

### Fixes
- Saving no longer deletes files that failed to load (for example after a Git merge conflict).
- Comments are read back by the desktop app.
- Folder pickers on Discover and Insights work in the macOS app.
- Switching workspace right after an edit no longer saves the old model into the new folder.

### Security
A full security review (cloudflare/security-audit-skill, standard profile) of 0.2.0 found 18 issues, all now fixed.
The theme: content or code from someone else (a shared workspace, an imported file, a plugin) could reach further than intended.
- **Plugins:** approval now covers the exact code and where it came from, so a workspace can no longer reuse an approval
  you gave another plugin. A plugin's network allow-list now also applies to redirects and cannot be bypassed through
  request options, panel images or theme styles. A plugin can no longer replace a built-in connector or exporter.
- **Workspace files:** symbolic links are never followed, so a workspace cannot make saves edit or delete files
  outside it. The search index moved to the app's cache folder. `git` runs with settings that stop a repository's
  own configuration from starting programs.
- **Cloud discovery:** the read-only check for `gcloud` and `az` now looks at the whole command, not its last word.
- **Exports:** text from the model can no longer become markup, script or commands in another tool: static HTML site,
  SVG, draw.io, CSV (formulas), C4-PlantUML, Mermaid and Structurizr DSL. Zip archives refuse unsafe file names.
- **Release workflow:** pull-request builds run only when the label is added and never receive signing secrets.
- Element links open only web and mail addresses; the CLI's GitHub annotations escape workspace text.

## 0.2.0

### Governance
- **Architecture rules** written as data in `vastitecture.yaml` (required fields, forbidden dependencies,
  system boundaries, fan-in/fan-out limits). Violations show live in the Problems panel and on a new
  Architecture rules page with an editor and a starter set.
- **`vastitecture` command-line tool** (`packages/cli`): `check` (text, JSON, GitHub annotations, Markdown),
  `diff` between two versions of a workspace, `export` to any format including SVG and vector PDF, and
  `rules init`. See `docs/CLI.md` for a ready-made GitHub workflow.

### Discovery and integrations
- ServiceNow CMDB (live or exports), with **reviewed write-back** of names, descriptions and dependencies.
- Google Cloud and Azure through your own `gcloud`/`az` sign-in; live Kubernetes through `kubectl get`.
- **Runtime traces** from OpenTelemetry, Jaeger, Zipkin or Datadog, compared with the model.
- GitHub organisation scan (CODEOWNERS as owners), Jira and Azure DevOps work items linked to elements.
- Imports from LeanIX, Ardoq and Sparx Enterprise Architect (XMI).
- Cloud costs from AWS, Azure and Google Cloud billing exports.

### Analysis
- **Insights** page: what changed since a commit or another copy (marked on the diagrams), as-is/to-be
  plateaus from lifecycle dates, dependency hotspots, cycles and single points of failure, classified data
  flow, and costs rolled up through the model.
- Comments on elements, stored in the workspace one file each.

### Assistant
- Chat beside the canvas: questions answered from the model, changes and decision records proposed as a
  reviewable diff.

### Export and accessibility
- PDF export is now vector (selectable text); image PDFs remain available.
- Automated WCAG 2.1 AA checks in light and dark themes; fixed missing roles and a low-contrast colour.

### Known limitations
- Installers are unsigned until signing certificates are added as repository secrets.
- LeanIX, Ardoq, Sparx, Jira, Azure DevOps, Datadog, GitHub and billing formats were built from public
  documentation and hand-written samples, not yet checked against real exports.

## 0.1.0
- First development builds: core model, C4, ArchiMate 4, DDD and TOGAF notations, plugins, discovery
  connectors, inventory, AI assistant, desktop app for macOS, Windows and Linux.
