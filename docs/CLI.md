# Command line and CI

`@vastitecture/cli` checks, diffs and exports workspaces without the app. It uses the same model,
validation, notations and exporters as the desktop app, and never reaches the network.

```bash
pnpm --filter @vastitecture/cli build          # writes packages/cli/dist/vastitecture.mjs
node packages/cli/dist/vastitecture.mjs help
```

| Command | What it does |
| --- | --- |
| `check [dir]` | Validates the model and runs the architecture rules. Exit code 1 on problems at or above `--fail-on` (default `error`). `--format text\|json\|github\|markdown`, `--rules-only`. |
| `diff <base> <head>` | Summarises what changed between two copies of a workspace and which problems the change introduces or fixes. Markdown by default, ready for a pull-request comment. |
| `export [dir] --format <id>` | Writes any exporter's output (`formats` lists them). View exporters need `--view "<name>"`. Binary or multi-file formats need `--out`. |
| `formats` | Lists exporters. |
| `rules init [dir]` | Adds a starter rule set to `vastitecture.yaml`. |
| `new <dir> [--sample <id>]` | Creates a workspace in an empty folder: blank, or an industry sample. |
| `samples` | Lists the industry samples (`retail`, `banking`, `insurance`, `healthcare`, `manufacturing`, `telecom`, `government`). |
| `types [--notation <id>] [--format text\|json\|markdown]` | Lists element types, relationship types and viewpoints. |
| `show [dir] [--view <name>] [--format yaml\|json]` | Prints the model (or one view) as a model spec. |
| `apply [dir] <spec.yaml \| -> [--dry-run]` | Merges a model spec into the workspace and lays views out. Nothing is written if there are errors. |
| `mcp [dir]` | Serves the commands to AI tools over MCP (stdio). |
| `skill install [--target claude\|codex\|<folder>] [--project] [--force]` | Installs the agent skill. See [AGENTS.md](AGENTS.md). |

## Architecture rules

Rules live in `vastitecture.yaml` so they are reviewed like any other change. The app shows violations
in the Problems panel as you edit; the CLI enforces them in CI. Rules are data, not code.

```yaml
rules:
  - id: systems-have-owners
    description: Every software system has an owner
    severity: error                 # error | warning | info (default warning)
    match: { type: [c4:SoftwareSystem, archimate:ApplicationComponent] }
    require: [owner]                # owner, description, lifecycle, parent, inView, connected, adr,
                                    # property:<key>, tag:<tag>, link:<repo|runbook|adr|doc|other>
  - id: no-shared-databases
    description: Databases are only used from inside their own system
    forbid:                         # any relationship matching all of these is a violation
      to: { property: { kind: Database } }
      acrossBoundaries: true        # source and target sit under different top-level elements
  - id: no-dependencies-on-retiring
    severity: error
    forbid: { from: { lifecycle: [plan, phaseIn, active] }, to: { lifecycle: [phaseOut, endOfLife] } }
  - id: limit-fan-out
    match: { type: c4:Container }
    maxDependencies: 7              # also maxDependents
  - id: objectives-measured
    match: { type: orbit:Objective }
    minIncoming: { type: orbit:Measures, count: 1 }   # also minOutgoing: { type, to, count }
  - id: big-risks-treated
    severity: error
    match: { type: orbit:Uncertainty }
    when: [{ property: residual, op: lt, value: -12 }] # numeric conditions: lt, lte, gt, gte, eq, ne
    minIncoming: { type: orbit:Treats }
  - id: signals-fresh
    match: { type: orbit:Signal }
    maxAgeDays: { property: observedAt, days: 180 }    # a missing date is a violation too
```

A selector (`match`, `from`, `to`) can use `type` (one or a list; `c4:*` for a whole notation), `tag`,
`lifecycle`, `property`, `owner` and `name` (a case-insensitive regular expression of up to 500
characters, without lookahead, lookbehind or backreferences; it sees the first 1,000
characters of a name). `enabled: false` switches a rule off. `when` narrows `match` to elements whose numeric properties pass every
comparison (missing or non-numeric values never match). A malformed rule is reported as a problem and the others still run.

## ORBIT strategy

```
vastitecture orbit [dir] [--date YYYY-MM-DD] [--format text|json]
vastitecture orbit scenarios
vastitecture orbit simulate <scenario> [--weeks n] [--format text|json]
```

`orbit` prints each objective's confidence (pace, downside and upside), the risk and opportunity
register sorted by residual, and the ORBIT Auditor's problems; exit code 1 when one is an error.
`orbit simulate` runs a scenario quarter through the Scout, Analyst, Strategist, Tracker and Auditor and
prints every proposal and decision week by week. See [ORBIT.md](ORBIT.md).

## GitHub Actions

Save as `.github/workflows/architecture.yml` in the repository that holds your workspace (here in the
folder `architecture/`):

```yaml
name: Architecture
on: pull_request
permissions: { contents: read, pull-requests: write }
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with: { path: head }
      - uses: actions/checkout@v4
        with: { ref: "${{ github.base_ref }}", path: base }
      - uses: actions/checkout@v4
        with: { repository: yadavalli1/Vastitect, path: vastitecture }
      - uses: pnpm/action-setup@v4
        with: { version: 10 }
      - run: cd vastitecture && pnpm install --frozen-lockfile && pnpm --filter @vastitecture/cli build
      - name: Rules and validation (annotations on the pull request)
        run: node vastitecture/packages/cli/dist/vastitecture.mjs check head/architecture --format github --fail-on error
      - name: Change summary
        if: always()
        run: |
          node vastitecture/packages/cli/dist/vastitecture.mjs diff base/architecture head/architecture > summary.md || true
          cat summary.md >> "$GITHUB_STEP_SUMMARY"
          gh pr comment ${{ github.event.number }} --edit-last --body-file summary.md || gh pr comment ${{ github.event.number }} --body-file summary.md
        env: { GH_TOKEN: "${{ github.token }}", GH_REPO: "${{ github.repository }}" }
```
