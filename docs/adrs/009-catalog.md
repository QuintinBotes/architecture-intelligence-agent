# ADR-009 | Open-world pattern records with independent capability gates

**Status:** Proposed; reversible pack format until v1 freeze. Catalog steward approves individual promotions.

**Context and drivers:** Hybrid architectures cross decomposition, code, deployment and operating-model boundaries. A forced single label distorts evidence.

**Alternatives and evidence:** Fixed exhaustive enum; unrestricted model labels; curated extensible vocabulary. [Azure styles](https://learn.microsoft.com/en-us/azure/architecture/guide/architecture-styles/) explicitly describes a non-exhaustive list; [Cockburn](https://alistair.cockburn.us/hexagonal-architecture/) and [Martin](https://blog.cleancoder.com/uncle-bob/2012/08/13/the-clean-architecture.html) show related boundary designs with different descriptions.

**Decision and rationale:** Version namespaced records, support aliases and disputed relations, distinguish description/detection/recommendation, accept unknowns, and require negative fixtures. An enum freezes scope; uncurated labels cannot substantiate recommendations.

**Consequences:** Deliberately modest validated coverage, ongoing stewardship and false-negative risk. Uncatalogued facts still appear in the evidence graph.

**Verification and revisit:** T08 adds a custom pack without core changes and compares a hybrid against a near miss. Add new typed facts only when an important family cannot be expressed; never enable a detector on name similarity alone.
