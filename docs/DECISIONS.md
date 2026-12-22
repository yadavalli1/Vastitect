# Vastitecture — Decisions

Defaults chosen without asking, newest last. Each can be reversed; say so in review.

## D-01 Product name vs repository name
The product is **Vastitecture** (per the build prompt); the repository is `Vastitect`. Package scope is `@vastitecture/*`, config file `vastitecture.yaml`, user folder `~/.vastitecture`. The repository is not renamed.

## D-02 Licence left unchanged pending confirmation
The repository was created with an MIT `LICENSE`; the prompt asks for Apache-2.0. Relicensing is the owner's call, so the file is untouched. Once confirmed, swap the file and add a `NOTICE`.

## D-03 UI runs in a plain browser build as well as in Tauri
All file access goes through a `WorkspaceFS` interface with Tauri and in-memory implementations. Playwright tests run against the Vite web build using the memory implementation. Reasons: the prompt already wants domain logic reusable in a future web build, and the development container has no WebKitGTK, so Tauri binaries cannot be built or launched there. Tauri builds are verified in GitHub Actions on all three operating systems.

## D-04 One primary type per element, other notations via mapping
An element has a single `type`. Appearing in another notation is resolved through the workspace mapping table or a per-element facet, not by storing several types. Keeps identity, validation and file diffs simple.

## D-05 One-to-many mappings are relationships, not aliases
"A business system is one or more bounded contexts" is modelled as separate elements linked by a realisation relationship declared in the mapping rule, since a single element cannot stand in for several.

## D-06 File names do not follow renames
Element files are named from the slug at creation. Renaming changes only the `name` field, giving a one-line diff. A "Tidy file names" command renames on demand.

## D-07 Relationships in one sorted file
As the prompt specifies. Sorted by (source, target, type, id) so concurrent additions usually merge cleanly. Revisit (shard by source element) if merge conflicts prove common.

## D-08 Element path includes the pack
`model/elements/<pack>/<type>/<slug>.yaml` (e.g. `c4/software-system/order-service.yaml`) rather than a flat `<type>` folder, because type ids are namespaced and `:` is not portable in file names.

## D-09 Shapes are declarative
Packs describe shapes as data (SVG path templates, label slots, icon) rendered by the host, instead of shipping React components. This is what lets packs run in a worker sandbox. Interactive custom views use a sandboxed iframe.

## D-10 Built-in packs run in-process until Milestone 5
M1–M4 register packs through the final registry interfaces but in the main thread. M5 moves them behind the worker boundary. The interfaces are async and data-only from the start so the move is mechanical.

## D-11 Immer for the immutable store
Structural sharing with ordinary-looking reducers; patches give inverses for undo cheaply.

## D-12 ArchiMate validity table is never authored by us
Permissive mode ships until tables from a licensed specification are supplied. The engine is tested against a small synthetic table.

## D-13 Git integration is read-only in v1
Status, diff and log in-app; pull/push/commit are left to the user's own Git tooling. The watcher picks up their results.

## D-14 ArchiMate 4 facts taken from the build prompt
The April 2026 release, the 60 → 42 concept reduction and the removed-concept mappings are implemented as stated in the prompt and its listed sources; they will be checked against the published summary when the pack's data files are written in M3, and any discrepancy reported rather than guessed.

## D-15 Plugin sandbox is a Web Worker with globals removed
Third-party plugins run in one module worker each. Network and storage globals are deleted before
the plugin's code is imported, its `@vastitecture/plugin-sdk` import is rewritten to a small shim, and
everything else goes through a structured-clone RPC whose host checks capabilities and permissions.
Built-ins run in a shared worker through the same RPC. UI-capable plugins get a script-less iframe
panel only; richer interactive plugin UI is a later step.

## D-16 Renderer-dependent exporters run in the app
PDF, the static HTML site and Markdown docs need the SVG renderer and every installed notation's
shapes, so they register (through the same plugin API) in the app rather than in the worker.
PDF pages were high-resolution JPEGs of each view; see D-36 for the vector PDF that replaced them as the default.

## D-17 The `ulid` package was replaced
It refuses to run in workers. `newId()` now generates ULIDs with `crypto.getRandomValues`.

## D-18 Fixture sources
Published samples are read from npm packages at test time rather than copied in (see
`fixtures/README.md`). Where no published sample was reachable (docker-compose, Kubernetes, Helm,
Terraform, AsyncAPI, draw.io) the fixtures were written for this project.

## D-19 ArchiMate 4 element list is unverified
The pack's element list follows the public summaries quoted in the build prompt because the
specification and the vendor change summaries could not be fetched from the build environment.
`packs/archimate/elements.json` is marked `"verified": false` and the problems panel says so.

## D-20 View translation is deterministic, not generated
"Translate a C4 view into an ArchiMate view" uses the mapping table and per-notation relationship rules
("A uses B" becomes "B serves A"), so it is repeatable and works with the assistant switched off. The
assistant's own actions (draft, suggest, explain, review) are the generative ones.

## D-21 AWS discovery goes through the AWS CLI
Rather than embedding an AWS SDK and request signing, the desktop app runs an allow-list of read-only
`describe-`/`list-` commands with the user's installed CLI and local profile. The browser build accepts
the same commands' saved JSON output.

## D-22 Reading YAML with js-yaml, writing with yaml
`yaml` produces the stable, minimal output the Git-friendly format needs; `js-yaml` reads 5,000 files
about four times faster. Both use the JSON schema subset, so they agree.

## D-23 Updater artifacts are opt-in
`createUpdaterArtifacts` is off in `tauri.conf.json` so local and unsigned builds work. The release
workflow turns it on when the `TAURI_SIGNING_PRIVATE_KEY` secret exists.

## D-24 Google Cloud and Azure use their CLIs; ServiceNow uses its REST Table API
Same reasoning as D-21: the desktop app runs an allow-list of read-only `list`/`describe`/`show` commands
with the user's own `gcloud` or `az` sign-in. Every allowed command is listed in full in the Rust shell
(`GCLOUD_READ` and `AZ_READ`), because the words of a command do not say whether it is safe; a connector
that needs another one adds it there. `cloud_cli` rejects anything else and only accepts the
`--project`, `--subscription`, `--profile` and `--region` flags. ServiceNow has no comparable CLI,
so the connector calls the Table API directly through the plugin's permission-checked `net.fetch`, limited to
`*.service-now.com` and `*.servicenowservices.com`. Its password or OAuth token is stored only in the OS
keychain. Browsers block those requests (CORS), so the web build imports Table API JSON or list CSV exports
instead. All three are read-only; CMDB write-back is not built.

## D-25 Architecture rules are declarative data
Rules are YAML in `vastitecture.yaml` (selectors plus `require`, `forbid` and fan-in/fan-out limits)
rather than scripts, so they can be reviewed in a pull request, run identically in the app and in CI,
and never execute code from a workspace. Rules are stored raw and validated when checked, so one broken
rule is reported as a problem without stopping the workspace from loading. The starter set lives with the
other notation-aware defaults in `core/defaults.ts`.

## D-26 The command-line tool is a single bundled file
`@vastitecture/cli` bundles the core, notations and exporters with esbuild into
`packages/cli/dist/vastitecture.mjs`, which runs on plain Node 20+. Discovery connectors are left out so
the CLI never reaches the network.

## D-27 Traces are compared with the model, not imported over it
The trace connector matches observed services to existing runnable elements (containers, components,
systems, application components, nodes) by normalised name or a `service` property. It proposes only
relationships that are missing, never edits or deletes existing ones, and lists modelled dependencies
that were not observed in its report for a person to judge: a quiet week of traces is not proof that a
dependency is gone. Datadog is read live (API and application keys in the keychain); Jaeger, Zipkin and
OpenTelemetry are read from exported JSON because their query endpoints are self-hosted.

## D-28 Work items annotate elements; they do not become elements
Jira issues and Azure DevOps work items are linked to the elements they change (by label, tag,
component or area path matching an element's name, or its `workItemKey` property). Matched elements
get links and a delivery-status property; no elements are created, so the model stays about
architecture, not backlog.

## D-29 Other EA tools are imported into ArchiMate
LeanIX, Ardoq and Sparx EA content is mapped to ArchiMate 4 types with a stable `externalId`, so a
second import updates the first. Ardoq types are user-defined and therefore mapped by keyword; anything
unrecognised is listed in the report rather than guessed. Sparx models that are already ArchiMate should
use the Open Exchange importer instead of XMI.

## D-30 kubectl is limited to `get`
The desktop shell runs `kubectl get <resources> -o json` only, with `--context`/`--namespace` as the only
flags, and refuses any resource list that includes secrets.

## D-31 Write-back is planned live, picked by the user, and never deletes
Connectors may offer `planWriteBack` and `applyWriteBack`. For ServiceNow the plan reads the CMDB as it
is now and lists renames, description changes and missing "Depends on::Used by" relationships between
CIs that came from ServiceNow. The user ticks the changes and confirms a second time before anything is
sent. Each item carries the exact request that will be sent, and the connector refuses requests outside
`cmdb_ci` and `cmdb_rel_ci`. Deleting CIs or relationships is deliberately not offered. Owner and lifecycle
are not written: they are reference and choice fields whose values differ per instance.

## D-32 Plateaus are derived from lifecycle dates
Rather than maintaining separate as-is and to-be copies of the model, the state on a date is computed
from each element's lifecycle dates. The migration view generated from it (ArchiMate plateaus aggregating
the elements) is a normal, reviewable patch.

## D-33 Data exposure stops at boundaries
Classified data is followed along relationships in both directions (requests and answers), except where a
relationship is marked `dataFlow: none`. An element cleared for a lower classification, or marked
external, is reported and not traversed further, so one finding does not cascade into dozens.

## D-34 Comments are one file per comment
`comments/<id>.yaml` keeps concurrent comments from conflicting in Git. Ids are ULIDs, so files sort by
time. Deleting an element deletes its comments; deleting a comment deletes its replies.

## D-35 Comparing versions reads Git through the shell
The desktop shell returns the workspace's files at a revision (`git ls-tree` and `git show`), refusing
revision names that look like options or ranges. The comparison itself is `diffWorkspaces` in core, the
same function the CLI's `diff` command uses.

## D-36 Vector PDF without a PDF library
The renderer writes a small, known subset of SVG, so `io-formats/vectorpdf.ts` converts that subset to
PDF operators directly (arcs to Béziers, opacity through ExtGState) and uses the standard Helvetica fonts
without embedding. Text is selectable and searchable; characters outside Windows-1252 print as "?".
Image-based PDFs remain available as "PDF as an image". Because the converter needs no browser, the CLI
exports PDF and SVG too.

## D-37 Accessibility is checked by axe in CI
`e2e/a11y.spec.ts` runs axe-core (WCAG 2.0/2.1 A and AA rules) over nine screens in both themes. The
test bypasses the app's Content Security Policy only to inject the checker. A manual screen-reader pass is
still needed: automated checks find roughly a third of real-world problems.

## D-38 One design system, built on tokens and a few primitives
Colours, type, radii, shadows and focus rings are CSS variables (light and dark) in `styles.css`; the
shared React pieces live in `src/ui.tsx` (Button, IconButton with tooltip, Menu, PageHeader,
EmptyState, Tabs, SeverityIcon). Menus, tooltips and dialogs use Radix primitives for keyboard and
screen-reader behaviour; icons come from lucide (tree-shaken, MIT). Colour is never the only signal
(icons differ in shape, overlays carry text badges), and the axe checks in CI hold every screen to
WCAG 2.1 AA in both themes.

## D-39 Menus are non-modal
Radix menus default to modal, which disables pointer events on the page. Opening a dialog from a menu
item could then leave the page unclickable. Menus are non-modal; dialogs remain modal.

## D-40 Unreadable files are never rewritten
The persister remembers files that failed to load (bad YAML, Git conflict markers) and neither
rewrites nor deletes them until a later load reads them cleanly. Previously the next autosave
removed them, losing the user's merge in progress.
