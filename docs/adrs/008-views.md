# ADR-008 | One evidence model, several editable local views

**Status:** Proposed; reversible renderer default. Data owner must approve real exports.

**Context and drivers:** Different reviewers need different levels of detail without inconsistent facts or a dependency on a proprietary diagram tool.

**Alternatives and evidence:** Use diagrams alone, implement a complete EA notation, or derive purpose-specific views. [ISO 42010:2022 abstract](https://www.iso.org/standard/74393.html) does not prescribe tools; [C4](https://c4model.com/diagrams), [arc42](https://arc42.org/overview), [MADR](https://adr.github.io/madr/decisions/adr-template.html) and [Structurizr DSL](https://docs.structurizr.com/dsl) serve different descriptive needs.

**Decision and rationale:** Produce local Markdown proposal/ADR, Mermaid and portable JSON from authorized claims. Use C4-inspired software views, optional DSL export, and domain-specific tables/views for nonsoftware concerns. Neither DSL nor drawing layout is the truth store; a universal framework implementation is unnecessary for the pilot.

**Consequences:** Some export formats lose modeling detail; report unmapped constructs. Local downloads are outside central revocation.

**Verification and revisit:** T06: render two states with stable IDs, check every edge against evidence and every export against policy. Add ArchiMate or other interchange only for a named downstream consumer and round-trip acceptance fixture.
