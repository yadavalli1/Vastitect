---
title: Discovery connectors
description: Read the architecture you already run into the model, with a diff preview.
---

Connectors are **read-only** and propose a diff you review before anything changes. Each element they
create carries an external id, so running a connector again updates what it made instead of duplicating
it, and keeps the fields you edited by hand.

| Source | What it reads |
| --- | --- |
| **API descriptions** | OpenAPI and AsyncAPI |
| **Containers and clusters** | docker-compose, Kubernetes and Helm, live Kubernetes through `kubectl` |
| **Infrastructure as code** | Terraform state or plan |
| **Developer portals** | Backstage catalog |
| **Clouds** | AWS, Google Cloud and Azure through your own `aws`, `gcloud` or `az` sign-in in the desktop app, or their saved JSON output |
| **CMDB** | ServiceNow (live Table API in the desktop app, or JSON and CSV exports), with reviewed write-back of names, descriptions and dependencies |
| **Runtime traces** | OpenTelemetry, Jaeger, Zipkin or Datadog, compared with the model to show undocumented and unused dependencies |
| **Code hosting** | GitHub organisations (CODEOWNERS become owners) and Git repositories |
| **Delivery** | Jira and Azure DevOps work items linked to the elements they change |
| **Cost** | AWS, Azure and Google Cloud billing exports, rolled up through the model by month |

Connectors that need the network only run when you start them; the app never calls out otherwise.
Secrets are kept in the operating system's keychain.

Need another source? A connector is a plugin. See [Writing plugins](/docs/reference/plugins/).
