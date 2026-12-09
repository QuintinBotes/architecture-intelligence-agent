# Architecture decision register

Every decision is Proposed. “Default” authorizes no live use; it means Claude can use the proposal for the synthetic implementation. “Approval” is a gate for the named owners, not something an implementation agent can self-approve. Records follow the rationale and confirmation approach of [MADR](https://adr.github.io/madr/decisions/adr-template.html).

| ADR | Decision | Class / accountable reviewer |
|---|---|---|
| [001](001-assemble.md) | Assemble the evidence layer | Default for prototype; sponsor/procurement for investment |
| [002](002-workflow.md) | Bounded workflow, optional Claude adapter | Default; platform lead |
| [003](003-evidence.md) | Evidence ledger and gap semantics | Default; architecture council |
| [004](004-retrieval.md) | Relational, lexical and bounded-edge retrieval first | Default; search lead |
| [005](005-connectors.md) | Source-native read adapters and reconciliation | Approval for credentials/scope; source owners |
| [006](006-authorization.md) | Fail-closed delegated authorization | Approval; IAM/security |
| [007](007-model-and-retention.md) | No private provider egress by default; bounded retention | Approval; security, privacy, procurement |
| [008](008-views.md) | Derived editable views and local drafts | Default for synthetic; export approval by data owner |
| [009](009-catalog.md) | Open-world pattern packs | Default; catalog steward |
| [010](010-deployment.md) | Tenant-private modular deployment | Default for synthetic; platform/security approval for pilot |
| [011](011-toolchain-and-reuse.md) | TypeScript/Node toolchain; Proofmesh code facts; Unknot cards | Default; owner-chosen 2026-12-03, platform lead confirms |
| [012](012-local-single-user-mode.md) | Local single-user mode for `check`: a built-in one-principal authority over one checkout (#131) | Owner-accepted 2026-12-09, built; IAM/security review before shared use |
| [013](013-own-layering.md) | This repository's layering: interfaces never import the ledger, extractors never import workflows, the ledger's allowed imports, who may open the ledger, and the ledger's packages (#161, #209) | Owner-accepted 2026-12-09; checked in CI |
| [014](014-no-module-cycles.md) | No import cycles between top-level `src/*` modules, target 2027-Q1 (#161) | Owner-accepted 2026-12-09; checked in CI |
| [015](015-plugin-stop-hook.md) | An opt-in Stop hook in the Claude Code plugin: check uncommitted edits against HEAD before Claude stops (#203) | Owner-accepted 2026-12-09 |
