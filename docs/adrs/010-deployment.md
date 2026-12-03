# ADR-010 | One tenant-private deployment and a modular application

**Status:** Proposed; reversible fixture default, explicit platform/security approval for live topology.

**Context and drivers:** Small pilot team, modest assumed corpus, private source material and limited on-call capacity. Isolation mistakes outweigh utilization savings.

**Alternatives and evidence:** A local CLI only, tenant-private application plus worker, or shared multi-tenant microservices. [SEI ATAM](https://sei.cmu.edu/library/architecture-tradeoff-analysis-method-collection/) motivates evaluating tradeoffs; [PostgreSQL row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html) supplies an additional control, not a complete tenancy design.

**Decision and rationale:** CLI only for M1; use one tenant-private service, one worker and private stores for pilot. Local CLI alone cannot centrally govern shared access; multi-tenant microservices impose operational and isolation complexity before demand is known.

**Consequences:** Straightforward rollback, separate worker scaling and small failure surface; higher per-tenant overhead, and app and worker share a schema failure domain.

**Verification and revisit:** Load at pilot and 10× scale; restore into isolation and demonstrate deny-before-reopen. Reconsider split services or shared infrastructure only with demand, operational owner, approved threat model and measured bottleneck.
