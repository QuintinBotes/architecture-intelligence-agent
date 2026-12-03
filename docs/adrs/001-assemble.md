# ADR-001 | Assemble an evidence service and reuse retrieval

**Status:** Proposed. Reversible prototype default; funding and vendor contracts need sponsor/procurement approval.

**Context and drivers:** The decision product requires revision-grounded claims, source access, repeatable comparison and low exit cost. Search and catalog infrastructure may already exist.

**Alternatives and evidence:** Manual packets need no platform; enterprise search can supply delegated retrieval ([Glean](https://docs.glean.com/administration/platform/mcp/security)); precise code navigation may use revision indexes ([Sourcegraph architecture](https://sourcegraph.com/docs/admin/architecture)); catalog ownership is declared metadata ([Backstage](https://backstage.io/docs/features/software-catalog/)). See the buyer matrix in `../research.md`.

**Decision and rationale:** Build the ledger, diff and policy contracts; reuse installed retrieval/catalog tools when they pass tests. Do not buy an entire platform for diagrams, build every connector from scratch or assume chat alone preserves revisions.

**Consequences:** Portable evidence and lower duplication, but integration and on-call responsibility remain. If reviews are rare, manual work may remain cheaper.

**Verification and revisit:** Compare 20 paired tasks, two identities, five revokes and three-year cost. Buy more if an incumbent passes all trust/fidelity gates at lower cost; stop building if manual review wins on value.
