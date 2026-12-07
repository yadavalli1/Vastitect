---
title: Quick start
description: Open a sample, model a system, check it and export a view.
---

This walk-through uses the desktop app and the command line side by side. Each step works on its own.

## 1. Start from a sample

In the app choose **Workspace → New workspace → Template** and pick an industry, or from the command line:

```bash
vastitecture samples                         # retail, banking, insurance, healthcare, ...
vastitecture new ./bank --sample banking
```

Open the folder in the app. You get a system landscape, C4 context and container views, an ArchiMate
capability map with a heat map, a DDD context map and event storm, and TOGAF building blocks, all
drawn from one model.

## 2. Change the model in one place

Rename a system on the C4 container view. Open the ArchiMate application view or the inventory table:
the name has changed there too, because both show the same element.

Draw a connector between two boxes. The connector offers only the relationship types the notation
allows, likeliest first. The **Problems** panel validates as you edit and offers quick fixes.

## 3. Let an agent add to it

Install the skill and ask your agent for something specific:

```bash
vastitecture skill install
```

> Add a card disputes service to `./bank`: a container in Digital Banking that reads card
> transactions from Kafka and calls the card processor's chargeback API. Add it to the container view.

The agent writes a model spec, dry-runs it, fixes anything `apply` reports and applies it. The new
elements appear in the open app. See [AI agents](/docs/reference/agents/).

## 4. Check and diff

```bash
vastitecture check ./bank                    # validation and architecture rules
git diff                                     # small, sorted YAML files
```

Add rules such as "every system has an owner" or "no dependencies on retiring systems" to
`vastitecture.yaml` and enforce them in CI. See [Command line and CI](/docs/reference/cli/).

## 5. Export

```bash
vastitecture formats
vastitecture export ./bank --format mermaid-c4 --view "Digital Banking – containers"
```

The app also exports SVG, PNG, PDF, a static HTML site and Markdown docs.
