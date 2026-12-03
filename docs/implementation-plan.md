# Implementation plan and investment gates

Deliver one complete evidence-to-decision workflow before building a search platform. Sequence by testable exits, not calendar promises. Every live-data milestone depends on explicit source, identity and privacy approval.

| Milestone / owner | Build and dependencies | Exit, artifact and go/no-go |
|---|---|---|
| M0 Decision framing / sponsor + research lead | No dependencies. Select two teams, one decision type, corpus allowlist and manual control. Inventory installed search/catalog tools and distinguish pending approvals from engineering choices. | Named reviewers and sample questions; manual baseline protocol and buying scorecard. May proceed to synthetic M1 while approvals remain pending. |
| M1 Offline evidence-to-gap slice / implementation lead | New or existing repo; synthetic-only. Default Python 3.11+ standard library, CLI, local inert Git fixture and wiki export, simulated ACL authority. No DB server/model/live credentials. | One command generates current/target views, gap ledger, proposal and Proposed ADR. Checkout discrepancy, no unsupported runtime claim, restricted evidence absent, replay identical, revocation effective. Unit + CLI tests, documented demo. Stop here on first Claude run. |
| M2 Trustworthy evidence core / backend + security | M1. Add PostgreSQL, source/revision/span/claim schemas, policy broker, worker checkpointing, lineage purge, two-principal/tenant fixtures, identity mappings, authorized lexical/edge queries, optional approved-homogeneous exports. | T01–T04, T06–T07, T09, T11–T13 pass for implemented ports; isolated restore and direct-index bypass review pass. No live sources until IAM signs gate. |
| M3 Narrow live pilot connectors / source owners | M2; read-only GitHub and Confluence Cloud grants, approved test tenancy. Test one repo and one space first; then measure workload. Add catalog/APIs/deployment parsers and limited Python syntax facts. | Demonstrate pinned revision replay, inherited restrictions, removal during query, missed change recovery, edit/move/delete and documented unsupported inputs for both sources. Expand only within signed allowlist. |
| M4 Decision quality and pattern pilot / architecture lead | M2 plus fixture data; live evaluation requires M3. Adjudicate gold corpus, compare five starter patterns by enabled capability; implement impact, constraints, options and local drafts. Add optional bounded Claude endpoint only after egress decision. | All applicable product/eval gates including no-model fallback and irrelevant-pattern abstention; signed reviewer rubric. Publish actual D/E/R coverage, not planned support. |
| M5 Operational pilot and adoption decision / SRE + sponsor | M3/M4, retention terms, cap, escalation rota. Optional thin Claude plugin calls same typed service. Run manual/incumbent comparison and restore, load and deletion drills. | 20 paired reviews, latency/cost and data-handling report, T14 if adapter enabled, policy and requirements matrix signed. Proceed, buy more components, or stop. |
| M6 Conditional extensions / roadmap owner | Only after M5 results. Prioritize native MediaWiki or Data Center by actual demand; evaluate hybrid search, deeper graph, specialized packs, runtime snapshot sources or additional languages separately. | One extension at a time; per-source scope, stability, licensing and trust proof. No roadmap item has permission to enable external writes. |

## First coding milestone in exact terms

`python -m archintel demo --principal reviewer --out build/review` is the proposed standalone interface. Provide a synthetic local Git repository with a pinned commit whose Python file uses a literal synchronous endpoint, a wiki export with version 7 asynchronous target, an independently restricted note and an intentionally missing runtime artifact. Use `ast` to extract only literal syntactic evidence; do not import the file. Read only inert blobs. Source history may be built deterministically from test-owned fixture bytes. The fake ACL authority must support revoking access between retrieval and render.

Emit `baseline.mmd`, `target.mmd`, `gaps.json`, `proposal.md`, `adr-proposed.md`, `citations.json`, `manifest.json`; use deterministic order, pinned fixture clock, normalized newlines and a stable input digest. Test both authorized and restricted principals, repeated runs, missing runtime, revocation and no external network actions. Show exact command outputs and document unsupported features. The initial demo is not evidence that real-source permissions work.

## Risks, experiments and stop conditions

| Risk | Cheapest discriminating experiment / owner | Decision |
|---|---|---|
| Source cannot prove historical visibility | Nested page + removed group + old revision; IAM tests two real delegated identities | Disable shared historical replay if unverifiable |
| Static signals overstate deployment | Held-out cases with dynamic dispatch, unused code, stale manifest and nonproduction trace; service owner labels truth | Reduce supported claims, add approved runtime source only if needed |
| Corpus incomplete or target identity ambiguous | Replay renamed/split entities, missing pages and multiple target drafts; architect checks status and confidence | Require human mapping and explicit baseline eligibility |
| Hybrid retrieval/graph overbuild | T10 on lexical plus typed paths vs alternatives at 1×/10×; search lead | Apply ADR-004 triggers, otherwise defer |
| Procurement or model policy blocks rollout | Procurement compares incumbent contract, endpoint, region, cap and export terms | Template-only, buy existing component or stop; do not silently switch provider |
| Revocation or deletion leaks through derived state | T07/T12/T13 and restore from pre-delete backup; security lead | Any unauthorized disclosure blocks release |
| Service costs more than manual review | Human time study plus fully loaded costs over expected frequency; sponsor | Reduce scope or abandon rather than chase adoption |

Defer web UI, shared SaaS, autonomous research crews, marketplace plugins with ambient privileges, universal file parsing, production probes, embeddings by default, graph database, connector-side writes and compliance scores. “Not tested” is a valid result; shipping untested support is not.
