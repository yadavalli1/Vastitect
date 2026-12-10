---
title: Workspace on disk
description: A folder of small, sorted YAML files that diff and merge cleanly.
---

The folder is the source of truth. Everything else (the in-memory store, the search index, layout
caches) is derived and can be rebuilt.

```
my-workspace/
  vastitecture.yaml                          settings, enabled packs, cross-notation mappings, rules
  model/elements/<pack>/<type>/<slug>.yaml   one file per element
  model/relationships.yaml                   every relationship, sorted
  views/<notation>/<slug>.yaml               placements and routes only
  adrs/0001-<title>.md                       decisions, Markdown with front matter
  comments/                                  review comments, one file each
  .vastitecture/plugins/                     workspace plugins (commit them; each needs approval)
  .vastitecture/cache/                       search index (gitignored)
```

## Why it works well in Git

- **One file per element** means two people editing different systems never conflict.
- **Sorted relationships** keep diffs small and stable.
- **Views hold only coordinates**, so moving a box never touches the model.
- **Outside edits reload**: after a `git pull`, the open canvas updates. Conflicting edits open a merge
  view.

JSON Schemas for these files are published in
[`packages/schema`](https://github.com/yadavalli1/Vastitect/tree/main/packages/schema).

## Do not hand-edit ids and coordinates

People and agents can edit the YAML, but it carries generated ids and diagram coordinates. Agents should
write a [model spec](/docs/reference/spec-format/) and let `vastitecture apply` merge it and lay out the
views.
