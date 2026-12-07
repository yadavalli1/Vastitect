---
title: Notations
description: ArchiMate, C4, DDD, TOGAF, ORBIT and generic shapes, all as plugins.
---

Every notation is a plugin, including the built-in ones. A notation pack is data: element types,
relationship types, viewpoints, validity rules and reports. The app draws, validates and builds the
palette from it.

| Notation | What you get |
| --- | --- |
| **ArchiMate 4** | Viewpoints, data-driven relationship validity and migration from 3.x models. |
| **C4** | All six view types: system landscape, context, container, component, dynamic and deployment. |
| **Domain-Driven Design** | Context maps with every pattern, the Bounded Context Canvas, Event Storming and the tactical model. |
| **TOGAF** | ADM phase tagging, architecture and solution building blocks, catalogs, matrices and the repository. |
| **ORBIT** | Objectives, key results, SWOT signals, risks and opportunities, indicators and treatments. See [ORBIT](/docs/reference/orbit/). |
| **Generic** | Whiteboard shapes you can later **formalise** into a typed element. |

List the full vocabulary at any time:

```bash
vastitecture types                    # every notation
vastitecture types --notation c4      # one notation
vastitecture types --format markdown  # as a table
```

:::note[ArchiMate validity table]
ArchiMate® and TOGAF® are registered trademarks of The Open Group. Vastitecture does not ship text from
The Open Group's specifications. The ArchiMate relationship validity table must be supplied from a
licensed copy of the specification (`packs/archimate/validity.json`).
:::

## Your own notation

Write a notation pack as a plugin, for example a Wardley map or your company's own capability model.
See [Writing plugins](/docs/reference/plugins/).
