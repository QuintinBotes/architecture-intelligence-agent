# Pattern catalog for architectures under study

The catalog is a vocabulary and a set of testable hypotheses, not a menu the agent must choose from. Unrecognized architecture can still be modeled as entities, constraints and evidence-backed relationships. Multiple labels can apply at different scopes: a modular monolith can use ports and adapters internally, publish domain events, and run in cells.

## What “support” means

Describe (D) means explain intent, forces and tradeoffs with references. Detect (E) means report evidence consistent with a pattern, along with scope, counterexamples and uncertainty. Recommend (R) means compare it with a simpler alternative for a particular decision, check prerequisites and disqualifiers, and propose validation. D does not imply E or R. A technology name is never a sufficient detector.

Coverage below is a **design target**, not shipped functionality. `seed` means validate in the small pilot; `reference` means curate descriptions only; `later` needs new data, evaluation or expertise; `off` means no classifier or recommender is proposed. Publish a machine-readable per-record matrix of actual `disabled | experimental | enabled` statuses per capability (as implemented in `catalog/gates.json` and reported by `archintel catalog report`; a retired pattern goes back to `disabled` with a reason), pack version, tested languages/sources, reviewer and fixture IDs. All actual capabilities start disabled. No worldwide completeness or adoption claim.

| Problem / family | Examples to cover; evidence and traps | D / E / R plan |
|---|---|---|
| Decompose a system | Layered/N-tier, modular monolith, SOA, independently deployable microservices, capability-aligned boundaries. Modules do not prove separate deployment; one repository does not prove a monolith ([Azure architecture styles](https://learn.microsoft.com/en-us/azure/architecture/guide/architecture-styles/), [Richardson’s pattern language](https://microservices.io/patterns/index.html)). | Reference all; seed modular monolith; E/R later for others |
| Isolate core code | Ports and adapters is an alias for hexagonal; clean and onion are related, not identical: ask about ports, direction of dependencies, independent domain and test seams ([Cockburn](https://alistair.cockburn.us/hexagonal-architecture/), [Martin, 2012](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html), [Palermo, 2013](https://jeffreypalermo.com/2013/08/onion-architecture-part-4-after-four-years/)). Directory names alone prove none. | Hexagonal D/E seed, R later; clean/onion reference/off/off |
| Communicate and integrate | Request/reply, publish/subscribe, message routing, event-driven collaboration, orchestration/choreography, pipes and filters. Inspect publisher, channel, subscriber and contract, not just a broker dependency ([Enterprise Integration Patterns](https://www.enterpriseintegrationpatterns.com/patterns/messaging/), [Azure styles](https://learn.microsoft.com/en-us/azure/architecture/guide/architecture-styles/)). | Reference all; pub/sub D/E/R seed |
| Handle streams and concurrency | Stream processing: time/windows/watermarks versus batch; actor systems: isolated behavior, state and message delivery. Event-driven is broader than either ([Streaming Systems](https://learning.oreilly.com/library/view/streaming-systems/9781491983867/), [Akka actor model](https://doc.akka.io/libraries/akka-core/current/general/actors.html)). | Reference/later/later |
| Data and consistency | CQRS, event sourcing, transactional outbox, saga, database-per-service, shared database. Separate read/write models ≠ rebuilding state from events; a chronological audit log does not establish event sourcing ([Microsoft CQRS](https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs), [Richardson catalog](https://microservices.io/patterns/index.html)). | CQRS D/E/R seed; others reference/later/later |
| Place and operate workloads | Serverless, edge/cloud split, cell-based fault isolation, active/passive or replicated deployments. Functions, containers and Kubernetes are technologies/deployment mechanisms, not proof of an entire architectural style ([serverless event processing](https://learn.microsoft.com/en-us/azure/architecture/reference-architectures/serverless/event-processing), [LF Edge projects](https://www.lfedge.org/projects/), [AWS cell-based guidance](https://docs.aws.amazon.com/solutions/cell-based-architecture-on-aws/)). | Reference/later/later |
| Reliability and control | Circuit breaker, bulkhead, retry, backpressure, cache-aside and externalized reconciliation/control loop. Require scope, failure model, timeout/recovery behavior and operational evidence; tooling presence is weak evidence ([Azure patterns](https://learn.microsoft.com/en-us/azure/architecture/patterns/), [Kubernetes operator pattern](https://kubernetes.io/docs/concepts/extend-kubernetes/operator/)). | Reference/later/later |
| Migrate incrementally | Strangler fig, anti-corruption layer, parallel legacy/new operation. Seek a seam, responsibility transfer, routing and a retirement condition, not simply two coexisting systems ([Fowler, 2024](https://martinfowler.com/bliki/StranglerFigApplication.html), [AWS mainframe decoupling](https://docs.aws.amazon.com/prescriptive-guidance/latest/modernization-mainframe-decoupling-patterns/welcome.html)). | Strangler D/R seed, E later; others reference/later/later |
| Enterprise design and governance | Capability/ownership mapping, baseline–transition–target roadmaps and data mesh operating model. TOGAF is a framework, not a detectable runtime pattern; data mesh requires organizational evidence as well as technical evidence ([TOGAF gap analysis](https://pubs.opengroup.org/togaf-standard/adm-techniques/chap05.html), [Dehghani, data mesh principles](https://martinfowler.com/articles/data-mesh-principles.html)). | Reference/off/later with human specialist |
| Specialized trust and industrial systems | Zero trust as security architecture, industrial IoT reference architectures and constrained edge deployments. Record their quality concerns, trust boundaries or physical context rather than forcing them into a software-only diagram ([NIST SP 800-207](https://www.nist.gov/publications/zero-trust-architecture), [Industrial Internet Reference Architecture](https://www.iiconsortium.org/iira/)). | Reference/off/off pending specialist review |

Use `style` for organizing topology or constraints; `pattern` for a recurring solution in context; `tactic` for a focused quality response; `technology` for implementation evidence; also permit `framework`, `reference-architecture`, `operating-model` and namespaced alternatives. Record disputed classifications and attribution separately. Do not equate inheritance, alias, “often used with” and exclusive alternatives.

## Record contract and extension example

Pack format: UTF-8 YAML or JSON validated as data, locked by registry ID/version/digest and loaded only by an authorized catalog maintainer. Stable ID survives renaming; major version for changed meaning/signals, minor for new compatible guidance, patch for editorial changes. Required fields illustrated by this complete proposed entry:

```yaml
schemaVersion: 1
id: org.example.data/cqrs
version: 1.0.0
name: Command Query Responsibility Segregation
aliases: [CQRS]
category: data-consistency
kind: pattern
scope: service-or-bounded-context
problem: Read and change workloads have materially different requirements.
context: A named application boundary with identifiable commands and queries.
forces: [write invariants, read latency, model divergence, operator capacity]
preconditions: [distinct responsibilities justified, named owner for both models]
tradeoffs: [independent optimization, additional model maintenance, possible synchronization lag]
contraindications: [simple CRUD meets objectives, unowned projection recovery]
observableSignals:
  - {fact: distinct_read_model, role: necessary}
  - {fact: distinct_command_model, role: necessary}
counterexamples: [separate GET and POST methods over one shared model]
complements: [event-sourcing]
conflicts: []
relatedNotEquivalent: [read-replica, event-sourcing]
alternatives: [single-model-crud]
references: [https://learn.microsoft.com/en-us/azure/architecture/patterns/cqrs]
review: {status: proposed, steward: data-architecture, nextEvent: pilot-review}
capabilities: {describe: experimental, detect: disabled, recommend: disabled}
fixtures: [cqrs-separated, crud-endpoints-only, cqrs-insufficient, cqrs-simple-crud-wins]
```

In the deployed registry, unapproved packs override this illustrative `experimental` flag to `disabled`. To add a custom “regional relay” architecture, add `packs/acme/edge/regional-relay.yaml` with the same fields, namespaced ID, original owner-approved reference, distinguishing signals, a simpler direct-to-cloud alternative and an outage constraint. Add positive (routed through designated regional relay), counterexample (generic CDN proxy), insufficient (region variable only) and hybrid (relay plus streaming) fixtures. Run schema, reference, alias-collision and evaluation tests; register a pinned digest after steward review. No core changes for descriptions or combinations of existing typed facts. If detecting it requires a new signal, keep E disabled and add a separately reviewed parser extension; never execute inline rule code from a pack.

## Starter promotion cards

| Family | Positive evidence / hard negative | Recommendation discriminator |
|---|---|---|
| Modular monolith | Single deployable plus enforceable module boundaries / merely one repository | Compare simpler modularization with service extraction; favor single release only if coordination and isolation objectives permit it |
| Hexagonal | Domain-owned port and replaceable external adapter / directory named `ports` with core importing concrete DB | Detection only in pilot; unsupported language or dynamic binding returns uncertain |
| Pub/sub | Producer and independent subscriptions to a topic / work queue with competing consumers | Prefer simplest direct call unless asynchronous fan-out, delivery guarantees and operational ownership justify broker |
| CQRS | Distinct models in one bounded context / GET and POST over same model | Compare one model first; measure workload asymmetry and tolerable staleness |
| Strangler fig | Description and conditional recommendation only; coexistence alone is not detection | Compare in-place refactor and replacement; require viable routing seam, coexistence budget and retirement owner |

Maintain positive, negative, hybrid, insufficient and disqualifying cases for each enabled capability. Gold labels come from two reviewers; unresolved disagreement belongs in an abstention test, not a forced ground truth. Catalog changes cannot change observed facts or alter authorization. Quarantine failing entries individually; retain old IDs and references on historic reports.
