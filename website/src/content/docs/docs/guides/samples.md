---
title: Industry samples
description: Seven ready-made workspaces, each modelled once and shown in C4, ArchiMate, DDD and TOGAF.
---

Start a workspace from a sample under **Workspace → New workspace → Template**, or:

```bash
vastitecture new <folder> --sample <id>
```

Each sample models one fictional organisation and includes a system landscape, context and container
views, a capability map with fit and cost for the heat map, a value stream or business process, the
regulations and goals that drive it, a DDD context map, an event storm, a Bounded Context Canvas, TOGAF
building blocks, portfolio data with a legacy system being replaced, decision records, architecture
rules and saved filters.

| Id | Industry | Organisation | What it shows |
| --- | --- | --- | --- |
| `retail` | Retail | Online Shop | Checkout, payments and a warehouse system being replaced (the first-launch sample) |
| `banking` | Banking | Northbridge Bank | Digital channels, ISO 20022 instant payments, PSD2 open banking, fraud and KYC, card data kept out of PCI DSS scope, a mainframe core being strangled |
| `insurance` | Insurance | Harbour Mutual | Pricing, brokers, a claim-to-settlement value stream, claims fraud, Solvency II, a legacy policy system replaced by SaaS |
| `healthcare` | Healthcare | Riverside Health | EHR, patient administration, labs, imaging (PACS), HL7 v2 to FHIR, patient privacy, referral to treatment |
| `manufacturing` | Manufacturing | Atlas Pumps | ERP, MES, PLM, ISA-95 levels and an IEC 62443 plant network, traceability, predictive maintenance, a move to cloud ERP |
| `telecom` | Telecommunications | Meridian Telecom | TM Forum BSS/OSS, convergent charging replacing two billing stacks after a merger, CAMARA network APIs |
| `government` | Government | Westmark Regional Government | One digital identity for every service, base registers shared through a signed data exchange layer, a life-event value stream, eligibility rules as code, a benefits mainframe replaced one benefit at a time |

The samples also drive the [ORBIT](/docs/reference/orbit/) scenarios: `vastitecture orbit simulate banking`
runs a quarter of strategy, risk and OKRs on Northbridge Bank.

To add your own industry template, use `SampleBuilder` in
[`packages/samples`](https://github.com/yadavalli1/Vastitect/tree/main/packages/samples).
