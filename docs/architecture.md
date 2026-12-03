# Architecture of the agent

Build a modular application with a query process and a separately scheduled ingestion worker from the same package. It handles architecture descriptions; it does not assume the systems it studies use this design. See `diagrams/` for the six editable views and `product-spec.md` for target-system examples.

## Context, boundaries and modules

| Boundary | Responsibility | Must not do |
|---|---|---|
| CLI / optional Claude Code wrapper | Collect concern, scope, snapshot IDs and constraints; display citations; save authorized local drafts | Supply a trusted identity in user text, reach SQL, or expose a general-purpose shell to the analyzer |
| Identity + policy broker | Resolve tenant and subject, source identity, current object and historical-version access, classification and export policy; issue request-scoped handles | Treat crawl credentials, cached positive ACLs or model output as caller permission |
| Ingestion worker | Discover allowed sources, stage revisions, parse inert data, checkpoint and reconcile; maintain lineage and ACL epochs | Execute source hooks, build repositories or carry end-user model credentials |
| Evidence repository | PostgreSQL rows for revisions, spans, typed edges, claims, jobs and lineage; encrypted scoped blob storage for eligible raw bodies | Serve end users directly or share derived artifacts across tenant boundaries |
| Retrieval and comparison | Select authorized candidates; resolve entities; compare facts, targets and dated decisions; construct a bounded evidence set | Equate search rank with evidence or a missing candidate with nonexistence |
| Bounded synthesis + validator | Optional tool-free model produces typed proposals; code checks types, spans, scope and output policy; human reviews semantic support | Accept model-supplied URLs, send arbitrary content, grant writes, or certify entailment from schema validity |
| Renderer | Produce local sanitized Markdown, Mermaid and JSON; optional Structurizr export for software views | Render untrusted scripts, fetch remote includes, or publish externally |

## From evidence to a decision

1. Authenticate and bind tenant, immutable subject, concern, environment, scope and comparison dates. Pin source revision sets; keep capture time distinct from effective time. Use a coverage manifest per source/scope: complete-relative-to-principal, partial, unsupported or unavailable. Never surface hidden item counts.
2. Read authorized typed facts. Match entities first by source-backed stable service IDs, then reviewer-approved aliases scoped to tenant/environment. Names and embeddings propose candidates only. A merge, split or replacement requires a reviewed mapping with date, provenance and cardinality; never conflate two similarly named services.
3. Join normalized attributes and directed relationships on `(entity, predicate, environment, validity interval)`. Keep raw values and units; normalize only compatible values. Classify retained, changed, added-to-target, explicitly retired, unresolved omission, disputed or not comparable. Target-only means desired, not necessarily absent today. Explicit retirement requires evidence of intent, not just absence; deployed retirement requires dated runtime support. Preserve branch/target alternatives instead of averaging them.
4. Compute impact on the access-filtered subgraph (incoming consumers vs outgoing dependencies, max two hops by default). Preserve path evidence and note that coverage is limited to visible evidence regardless of whether hidden material exists. Track cycle visitation; do not infer transitive calls from ownership edges.
5. Match approved catalog descriptions and collect counterexamples; apply hard constraints before preferences. Produce an option table including status quo with availability, delivery, cost, operability, reversibility, premises and missing tests. Never fabricate numeric weights or scores; allow stakeholder-provided weights with sensitivity checks.
6. Render from a shared review-packet object. C4 context/container views answer boundary questions; a timestamped dynamic view answers a particular interaction, not universal behavior. Deployment views require environment and provenance. Use arc42-inspired concerns/constraints/risks once in the proposal; ADR links to evidence and proposal rather than copying inventories. This selective use follows [C4](https://c4model.com/diagrams), [arc42](https://arc42.org/overview), and [MADR](https://adr.github.io/madr/decisions/adr-template.html).

## Execution and extensibility

Finite flow: `authorize → retrieve → compare → optionally synthesize → validate → reauthorize → render`. Default limits: 2 model calls total including repair, 12 spans, 12,000 input tokens and 2,000 output tokens per request total, 2 graph hops, 100 candidate IDs, 25 s wall clock, 8 s per source check and 12 s per model call, all capped by remaining deadline. No automatic fallback to a different provider or broader index. If a repair would exceed limits, fall back to deterministic tables, surface gaps and do not return unvalidated prose. Synthetic/local mode never uses a model. Connector interface, parser registry, declarative pattern pack, provider interface and view adapter are independent versioned ports. No runtime loading of arbitrary connector code from ingested repositories.

## Prioritized quality scenarios

ATAM-inspired, not a formal assessment ([SEI method](https://sei.cmu.edu/library/architecture-tradeoff-analysis-method-collection/)). Targets below are pilot hypotheses, not benchmark results. Use the README workload; record hardware, versions, token mix and warm/cold state.

| Priority / scenario | Stimulus, response and provisional measure |
|---|---|
| P0 least privilege | Revoke access mid-request under ten-user load; rerun before prompt, on final output and export. Zero unauthorized disclosures in suite; if verification fails, deny even when latency rises. |
| P0 correctness | With conflicting dated ADR, code and inventory, 100% of hard cases keep claim kinds apart; at least 95% of answer assertions human-supported on adjudicated set. |
| P0 reliability | Kill worker between stage and commit, inject 429 and replay duplicate events; no partial snapshot promoted, missing eligible records or duplicate facts after reconciliation in fixture. |
| P1 freshness / throughput | Simulate 1,000 changes/day and a burst of 500; p95 content lag ≤30 minutes; backfill 50,000 bounded items in ≤12 h at agreed quotas. Report source throttle time separately; authorization never relies on this lag. |
| P1 latency | Ten concurrent users, 100 representative queries on warmed pilot dataset; authorized deterministic p95 ≤3 s, optional synthesis p95 ≤20 s, hard deadline 25 s. Split source-check latency from generation. |
| P1 recovery | Lose query node and restore database/blob set into isolation; target RPO 24 h, RTO 4 h, no service before revocation replay and live authorization checks. |
| P1 cost | Measure anonymized token and resource counters for 100 mixed requests: provisional model spend ≤0.10 USD per completed packet on average, with separately approved daily cap. Include failed calls in numerator; report infrastructure and labor separately. |
| P2 portability / modifiability | On clean VM rebuild fixture packet from pinned package and DB schema; add a custom pattern with data and tests only; implement a second wiki adapter against contract within five engineer-days as a pilot test. |

Main tradeoff: strong live checks consume source quota and restrict availability. Never relax access checks to hit freshness or latency goals; instead reduce scope, disable historical content, or integrate a proven delegated provider.
