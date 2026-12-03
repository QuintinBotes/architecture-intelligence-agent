# Proposal draft: Did checkout adopt the asynchronous settlement decision?

> Status: **Draft for human review.** Generated from authorized evidence by deterministic templates; it decides nothing.

- As of: 2026-12-03T00:00:00Z
- Requester: 96d50e0270ff (pseudonymous), policy epoch 1
- Baseline: Source baseline at commit B
- Target: Approved ADR-7 target

Legend: observed = seen in a source revision; declared = stated in a document or configuration; inferred = derived from cited premises; proposed = possible future choice.

## Gap ledger

| Row | Class | Baseline | Target | Verdict and next action |
|---|---|---|---|---|
| checkout → settlement | changed | synchronous HTTP call inferred from source; production use unknown. [E3][E4] | asynchronous event via SettlementRequested per approved target. [E2][E5] | Candidate change in interaction, not proven noncompliance: source shows a synchronous HTTP call, the approved target specifies asynchronous event. Target date 2027-Q1 not yet due. Next: Ask the release owner to map the deployed artifact to a commit and supply an approved runtime sample for this path. |
| Settlement.v1 route POST v1/settle | unresolved-omission | Declared in the Settlement.v1 contract at the baseline revision. [E1] | Not mentioned; no retirement decision. [no evidence] | Unresolved omission. Do not recommend removal until compatibility and observed consumers are checked. Next: Check consumers of this route with an approved runtime sample and the API owner. |
| checkout ownership | open-question | Unknown in visible evidence. [no evidence] | No owner specified in the target. [no evidence] | Open question: no owner in visible evidence does not mean the component is unowned. Next: Ask the platform reviewer to name the owner; no team is invented. |
| settlement ownership | open-question | Unknown in visible evidence. [no evidence] | No owner specified in the target. [no evidence] | Open question: no owner in visible evidence does not mean the component is unowned. Next: Ask the platform reviewer to name the owner; no team is invented. |

## Impact: who may be affected if the subject changes

Subject: Settlement.v1.

- checkout → Settlement.v1 (owner of checkout: unknown in visible evidence) [E1][E4]

- Coverage is limited to evidence visible to the requester, within 2 hops.
- Static and declared evidence; runtime consumers are not observed.

## Options

Conditional: no option is preferred until the missing constraints are supplied.

Missing constraints to request:
- loss and duplication tolerance for checkout to settlement messages
- checkout latency budget
- on-call capacity to operate a broker

### No change: keep the current checkout to settlement interaction and revise the target

Keep the current interaction; amend the target if its risk is acceptable.

- Benefits: No migration work or new infrastructure
- Costs and risks: Whatever the target was meant to fix about checkout and settlement remains
- Prerequisites: Decision owners accept the current risk
- Discriminating validation: Measure checkout failures attributable to settlement

### Bounded synchronous call from checkout to settlement with fallback

Keep a synchronous call; add deadlines and a circuit breaker with a defined degraded path.

- Benefits: Bounded resource holding; Downstream stops work for abandoned requests; Stops cascading failure
- Costs and risks: Wrongly tuned values cause spurious failures; Deadline header propagation and per-hop budget; Thresholds need tuning
- Prerequisites: A degraded checkout behavior the business accepts
- Discriminating validation: Fault-inject settlement latency and outage in the team's own test environment
- Catalog descriptions (describe capability only, not a recommendation): unknot/resilience.timeout-deadline-propagation@1.0.0, unknot/resilience.circuit-breaker@1.0.0

### Publish SettlementRequested from checkout through a transactional outbox

checkout records the event with its state change and publishes it; settlement consumes idempotently.

- Benefits: Producers unaware of consumers; Add consumers without producer changes; At-least-once publish with no dual write
- Costs and risks: Hidden dependencies; harder impact analysis; Topic governance and consumer registry; Relay lag and duplicates
- Prerequisites: An owned broker and on-call for it; Idempotent consumption in settlement; Approved loss and duplication budget
- Discriminating validation: Test redelivery and duplicate handling in the team's release process; Measure backlog recovery after a settlement outage
- Catalog descriptions (describe capability only, not a recommendation): unknot/messaging.publish-subscribe@1.0.0, unknot/distributed.transactional-outbox@1.0.0, unknot/distributed.idempotent-consumer@1.0.0

## Assumptions

- Entity identities rest on the reviewed mapping recorded in the manifest.
- The target is read as written; its approval status is shown, not inferred.

## Limitations and coverage

- No runtime observation source is connected: deployed behavior and production traffic are unknown.
- Deployment manifests are declared intent; no mapping from deployed image to source commit is in visible evidence.
- Static evidence is source-only: a code path may be unused, dead or behind configuration.
- Generated by deterministic templates; no model was used.

## Next observation

- Ask the release owner to map the deployed artifact to a commit and supply an approved runtime sample for this path.
- Check consumers of this route with an approved runtime sample and the API owner.
- Ask the platform reviewer to name the owner; no team is invented.

## Rollback criteria for any migration

- Any increase in lost or duplicated messages beyond the approved budget.
- Recovery after a dependency outage exceeds the agreed time.

## Evidence

- [E1] git-a shop:settlement/openapi.yaml @ fc595af33cf4c8876cb6c5ad7a69d5c4773b29f8 lines 7-12, quote sha256:d1dfee46cf853e5972a840e09d087a4934c7d2e2f6a5a083cc6f8c695073adfd
- [E2] wiki-a 81 @ 7 lines 15-15 section "Decision", quote sha256:563f9a7d76836c3244924446bdab39ab1b7fc30cb7187e3ded3bbcaa0585877c
- [E3] git-a shop:settlement/app.py @ fc595af33cf4c8876cb6c5ad7a69d5c4773b29f8 lines 8-10, quote sha256:69961074b6f44b844f8928900dc978d84e1a7d037f69e50763375de959af4b6a
- [E4] git-a shop:checkout/pay.py @ fc595af33cf4c8876cb6c5ad7a69d5c4773b29f8 lines 10-14, quote sha256:aac641a8fda0c49c76a99b9073b4131e43b89949168b831eefa5a212c185a01b
- [E5] wiki-a 81 @ 7 lines 16-16 section "Decision", quote sha256:d8f0c7ac7799290292f55ed8945280138dcdebac1e562e461494b38f0c5f8fa8
