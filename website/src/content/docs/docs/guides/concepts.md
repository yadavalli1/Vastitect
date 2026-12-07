---
title: Model once, view many
description: One shared model behind every diagram, table and report.
---

Most diagramming tools store pictures. Vastitecture stores **one model** and draws views of it. A box on
a diagram is a *placement* of an element; the element itself lives once in the workspace.

## Elements, relationships and views

- An **element** has one primary type from a notation pack (`c4:Container`, `archimate:Capability`,
  `ddd:BoundedContext`), a name, a description, an owner, lifecycle dates, links, tags and typed
  properties such as criticality, fit, cost and data classification.
- A **relationship** joins two elements with a typed connection (`c4:Uses`, `archimate:Serving`,
  `ddd:CustomerSupplier`) and an optional label and technology.
- A **view** places elements and routes relationships for one notation and viewpoint. Views hold
  coordinates only; delete a view and the model is untouched.

Containment lives in the model (a container belongs to a system) while nesting lives in the view (a
node drawn inside another), so a view can show a system with or without its parts.

## Cross-notation mapping

An element can appear in notations other than its own. The workspace's mapping table says how: a C4
software system can appear as an ArchiMate application component and as a DDD bounded context. You can
override the mapping per element, and the table is plain YAML in `vastitecture.yaml`, so it is reviewed
like everything else.

## Implied relationships

When a view shows two systems but not their containers, a relationship between the containers is lifted
to an **implied** edge between the systems. Implied edges are computed, drawn distinctly and read-only,
and one click turns one into a real relationship.

## Commands, undo and review

Every change, whether you make it, an importer proposes it or an AI agent writes it, is a command that
can be undone in one step. Imports, connectors and AI changes arrive as a **diff you review** before it
is applied.

## Validation and rules

Validation runs as you edit: invalid relationships, orphans, duplicates and missing descriptions appear
in the Problems panel with quick fixes. Your own **architecture rules** (required owners, forbidden
dependencies, boundaries, fan-in and fan-out limits) live in `vastitecture.yaml` and run both in the app
and in CI. See [Command line and CI](/docs/reference/cli/#architecture-rules).
