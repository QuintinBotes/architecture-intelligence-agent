# ADR-007 | No private model egress without a specific processing agreement

**Status:** Proposed; explicit security, privacy, procurement and data-owner approval for egress, retention and region.

**Context and drivers:** Inference and embeddings transfer selected content; provider plans, features and exceptions differ. Private historical data cannot be retained simply for convenience.

**Alternatives and evidence:** Templates with no egress, approved commercial endpoint, or self-hosted model. Commercial zero-retention eligibility and exceptions are product/organization-specific ([Anthropic privacy policy](https://privacy.claude.com/en/articles/8956058-i-have-a-zero-data-retention-agreement-with-anthropic-what-products-does-it-apply-to)); retrieval is not an injection defense ([OWASP](https://genai.owasp.org/llmrisk/llm01-prompt-injection/)).

**Decision and rationale:** Default to templates; select a provider only after agreement on data classes, region, retention, training use, subprocessors, incident process and costs. Scope egress to redacted authorized spans. Adopt time-bounded storage, deletion lineage and backup fencing. Do not assume self-hosting resolves quality, privacy or staffing requirements.

**Consequences:** Useful offline path, restricted prose quality and historical replay window; added policy checks. A provider switch requires a fresh review and eval.

**Verification and revisit:** Inspect zero-egress traces in M1, seeded secret exclusion and T12. Change retention only with data owner/records approval; if external processing is forbidden, benchmark a local model against templates.
