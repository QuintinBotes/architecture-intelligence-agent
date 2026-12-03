# Product specification: evidence to architecture review

The unit of value is a decision a human can review, not a document the system can generate. Pilot hypothesis: assembling a cross-source architecture review consumes significant reviewer time; frequency and present effort are unknown. Measure them on the first ten manual reviews before investing in broad ingestion.

## Intended users, decisions and artifacts

| Workflow and reviewer | Example question | Output and boundary of the answer |
|---|---|---|
| Current state; service owner and SRE | What runs checkout in production today? | Context/container view and inventory by environment. A manifest at commit A declares replicas; only an approved inventory or trace for production at time T supports an observed deployment or call. Without it: “configured, deployment unverified.” |
| Intent versus implementation; architect | Did checkout adopt the asynchronous settlement decision? | Compare two pinned snapshots for the same scope. A target ADR says publish an event; a code span shows a synchronous HTTP call. Report an implementation discrepancy candidate, not that production violated the ADR. |
| Blast radius; change owner | Who may be affected if `Settlement.v1` is removed? | Traverse authorized `consumes`, `exposes` and `owned_by` edges. List supported paths with scope, inferred clients separately, and unknown ownership. A hidden dependency must not affect output, counts or hints. |
| Options; engineering manager and on-call team | Must checkout survive settlement downtime with a small on-call team? | Compare no change, bounded synchronous fallback, and queue + outbox. State availability versus operational burden, duplicate handling, cost drivers and proof needed. If loss tolerance or latency budget is unknown, give conditional options rather than a winner. |
| Review packet; architecture council | Draft a proposal and ADR for the change | Local Markdown proposal, Proposed ADR, matched current/target views, gap ledger, alternatives, assumptions, verification and rollback criteria. A human accepts, rejects or requests evidence outside the product. |

## Evidence vocabulary

**Observed** means directly evidenced at its stated level: a source line or parsed declaration is observed in a repository revision; an observed runtime event additionally needs an environment, time and runtime source. **Declared** means someone states a design, requirement, ownership or desired configuration. **Inferred** means reasoning from cited premises; include the inference rule, counterevidence and uncertainty. **Proposed** means a possible future choice, not historical fact. Record claim kind independently of state (`current`, `target`, `transition`), approval status, environment, effective date and capture time. An accepted historical ADR can declare a target that never shipped.

## Worked review packet: synthetic checkout case

Inputs: `W1` approved ADR v7 §Decision requires asynchronous settlement for production by 2027-Q1; `C1` checkout commit A lines 12–16 calls settlement synchronously; `D1` manifest commit B selects image digest X; no mapping from A to X and no production telemetry. Reviewer selects “production baseline at 2026-12-03 versus approved Q1 target.” Output:

| Row | Baseline | Target | Verdict and next action |
|---|---|---|---|
| Checkout → settlement | Direct synchronous call observed in source `C1`, production use unknown; `D1` is only deployment intent. | Publish event per `W1`. | Candidate change in interaction, not noncompliance. Ask release owner to map image X to commit and provide an approved runtime sample. Deadline not yet due. |
| Consumer ownership | Unknown in visible evidence. | No owner specified in `W1`. | Open question, not “unowned.” Ask platform reviewer; no invented team. |
| Legacy direct route | Present in source `C1`. | Omitted, but no retirement decision. | Unresolved omission. Do not recommend removal until compatibility and observed consumers are checked. |

Draft options: keep synchronous and revise the proposed objective; introduce a queue with explicit replay/idempotency; or phase traffic behind a compatibility boundary. Proposed verification for the queue: approve a loss/duplication budget, test redelivery in the team’s own release process and measure backlog recovery. The agent drafts these steps; it never runs the target code. Sequence work as evidence collection → contract/ownership agreement → controlled migration proposal → retirement decision. Do not estimate savings, dates or incident reduction without inputs.

## Scope and acceptance

| ID / priority | Given / when | Then |
|---|---|---|
| R1 P0 | A scoped corpus and identity are selected; an adapter syncs twice | Same revision loads once; incomplete enumeration stays partial and ACL failures do not expose content. |
| R2 P0 | A user asks what runs today without runtime evidence | Cite the static span, label its limits and abstain on deployed behavior. |
| R3 P0 | Comparable pinned baseline and target disagree or use different aliases | Preserve both sides with source status; require review for ambiguous entity matches. |
| R4 P0 | A proposed removal has visible downstream consumers | Return evidence-linked directed paths and owned teams where known, within an explicit hop limit. |
| R5 P0 | A reviewer supplies constraints, or omits a critical one | Compare the simplest option and at least one credible alternative; show tradeoffs, assumptions and discriminating experiment, or request missing constraints. |
| R6 P0 | A reviewer requests a packet | Produce local editable views, gap table, proposal and Proposed ADR; every factual proposition resolves to accessible evidence. No external writes. |
| R7 P0 | Principal changes, source becomes inaccessible or file contains instructions | Deny before model/output, suppress indirect leakage, and treat content solely as evidence. |
| R8 P0 | Unknown, hybrid or custom architecture is provided | Preserve structural facts independently of catalog match; abstain or show coexisting hypotheses, not a forced label. |
| R9 P0 | Source or provider is degraded | Return a bounded partial answer or safe failure, traceable without private text in logs. |
| R10 P1 | Baseline is stable but paraphrase recall is poor | Benchmark alternative retrieval before enabling it; no weakening of R7. |
| R11 P1 | Two teams need reusable Claude access | A thin read-only client calls the same gated service; no alternate direct index access. |

**Non-goals:** no external creation/publishing, PR/issue edits, merges, infrastructure changes, source execution, discovery scans of running systems, organization-wide compliance certification, automated pattern enforcement or unreviewed approvals. Runtime evidence is an approved imported observation, never agent-collected active probing. Broad code-language and source support are extension goals, not v1 guarantees.

## Pilot outcomes and decision rights

Target, not measured: median reviewer time to a usable packet at least 30% below the manual baseline on 20 paired tasks, with no increase in materially incorrect conclusions. Record reviewer edits and rejection reasons, time to first useful citation, answerable-query completion and weekly repeat use over four pilot weeks. No adoption threshold overrides trust gates. Product owns value measurement, source owners own scope, architects approve decisions, and security can stop the pilot.
