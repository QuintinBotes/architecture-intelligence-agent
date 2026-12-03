# ADR-003 | Immutable revision-backed claims, not a diagram diff

**Status:** Proposed; schema default requiring architecture review before v1 compatibility promises.

**Context and drivers:** Declared target, source observations and runtime behavior can conflict. Reviewers need both provenance and evidence of intentional retirement.

**Alternatives and evidence:** Diff Markdown/DSL text; compare mutable inventory rows; or compare typed claims over snapshots. [W3C PROV-DM](https://www.w3.org/TR/prov-dm/) motivates derivation records; [TOGAF gap analysis](https://pubs.opengroup.org/togaf-standard/adm-techniques/chap05.html) distinguishes deliberate elimination from omission.

**Decision and rationale:** Use typed, environment- and time-scoped claims with revision spans, immutable manifests and reviewed alias mappings. Text diffs mistake layout or renames for changes; mutable rows overwrite disagreements.

**Consequences:** More schema and review effort, especially for identity resolution. Reproducibility is conditional on continued authorization and retention.

**Verification and revisit:** Replay checkout case after page edit and entity split, then delete a revision. Verify stable diff when permitted and safe unavailability after purge. Consider formal semantic interchange only when another consumer requires it.
