---
title: AI assistant
description: The optional in-app assistant, and how it differs from external agents.
---

There are two ways AI works with Vastitecture. Both propose changes as a diff you review.

## External agents (skill, CLI and MCP)

Your own coding or chat agent (Claude Code, Codex, Cursor, Gemini CLI, Claude Desktop) writes a
**model spec** and applies it with the `vastitecture` CLI or MCP server. Nothing in the app needs to be
switched on. This is the recommended way to build large models from a repository or a design document.
See [AI agents](/docs/reference/agents/).

## The in-app assistant

The assistant is **off by default**. Switch it on in Settings and point it at any OpenAI-compatible
endpoint: a local model through Ollama or LiteLLM, or a hosted provider. It can:

- draft a model from a description;
- suggest relationships;
- explain a view;
- review the model for gaps and inconsistencies;
- answer questions about the model in a chat beside the canvas, make changes on request and draft
  decision records.

Every change arrives in the review dialog as a diff, and one undo reverts all of it. With the assistant
off, the app makes no network calls.
