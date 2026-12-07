---
title: Import and export
description: Bring in what you already have, and publish to wherever your readers are.
---

Importers never change the model directly. They produce a diff you review and apply as one undoable
change, so you can import the same source again later and see only what changed.

## Import

- ArchiMate Model Exchange File Format and Archi `.archimate` files
- Structurizr DSL and JSON
- Context Mapper CML
- Mermaid (C4 and flowchart) and C4-PlantUML
- draw.io
- CSV and Excel
- From other EA tools: LeanIX, Ardoq and Sparx Enterprise Architect (XMI)

## Export

Everything above except Archi, plus:

- **Images and documents:** SVG, PNG and PDF
- **A static HTML site** of the whole workspace
- **Markdown docs** for a wiki or a docs folder

From the command line:

```bash
vastitecture formats
vastitecture export ./ws --format structurizr-dsl --out ./out
vastitecture export ./ws --format mermaid-c4 --view "Online Shop – containers"
```

## Diagrams as code

Text formats that round-trip (YAML, Structurizr DSL, Context Mapper CML, Mermaid C4) open in a split view
beside the canvas. Edit either side and the other follows.
