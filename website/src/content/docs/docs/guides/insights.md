---
title: Insights and analysis
description: Fact sheets, heat maps, roadmaps, impact and cost on the same model as the diagrams.
---

Because diagrams and inventory share one model, analysis works on what you drew.

- **Fact sheets and catalogs** of every element with owner, lifecycle, criticality, fit, cost and data
  classification, editable as a table and exportable to CSV or Excel.
- **Capability heat maps** coloured by functional fit, technical fit or cost.
- **Lifecycle roadmaps** and **as-is / to-be plateaus** from lifecycle dates, with the dependencies a
  migration breaks.
- **Impact analysis:** "what breaks if we retire X", with the affected elements highlighted on every
  view.
- **Dependency hotspots, cycles and single points of failure.**
- **Where classified data flows**, following relationships from restricted and confidential stores.
- **Monthly cloud cost** rolled up through the model from AWS, Azure or Google Cloud billing exports.
- **What changed** since a commit or another copy of the workspace, marked on the diagrams.
- **Decision records** (ADRs) as Markdown files linked to the elements they decide about.
- **Review comments** on elements, stored one file each so they travel through Git.

For a pull-request view of the same information, run `vastitecture diff` in CI. See
[Command line and CI](/docs/reference/cli/).
