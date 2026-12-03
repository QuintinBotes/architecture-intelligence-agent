---
status: proposed
date: 2026-12-03
decision-makers: architecture council (to be confirmed)
---

# checkout to settlement interaction: close or revise the gap between source and target

> Proposed ADR generated for review. It is not an approved decision and changes nothing outside this file.

## Context and problem statement

Candidate change in interaction, not proven noncompliance: source shows a synchronous HTTP call, the approved target specifies asynchronous event. Target date 2027-Q1 not yet due. [E1][E3][E4][E5]

## Decision drivers

- checkout availability when settlement is degraded
- Operational burden on the owning team
- Duplicate and lost message handling

## Considered options

- No change: keep the current checkout to settlement interaction and revise the target
- Bounded synchronous call from checkout to settlement with fallback
- Publish SettlementRequested from checkout through a transactional outbox

## Decision outcome

No option chosen. Conditional: no option is preferred until the missing constraints are supplied.

### Consequences

- No change: keep the current checkout to settlement interaction and revise the target: good, No migration work or new infrastructure; bad, Whatever the target was meant to fix about checkout and settlement remains
- Bounded synchronous call from checkout to settlement with fallback: good, Bounded resource holding; Downstream stops work for abandoned requests; Stops cascading failure; bad, Wrongly tuned values cause spurious failures; Deadline header propagation and per-hop budget; Thresholds need tuning
- Publish SettlementRequested from checkout through a transactional outbox: good, Producers unaware of consumers; Add consumers without producer changes; At-least-once publish with no dual write; bad, Hidden dependencies; harder impact analysis; Topic governance and consumer registry; Relay lag and duplicates

### Confirmation

- No change: keep the current checkout to settlement interaction and revise the target: Measure checkout failures attributable to settlement
- Bounded synchronous call from checkout to settlement with fallback: Fault-inject settlement latency and outage in the team's own test environment
- Publish SettlementRequested from checkout through a transactional outbox: Test redelivery and duplicate handling in the team's release process
- Publish SettlementRequested from checkout through a transactional outbox: Measure backlog recovery after a settlement outage

## More information

- Evidence handles resolve in citations.json; the gap ledger is in gaps.json and the proposal in proposal.md.
