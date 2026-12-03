# ADR-011 | TypeScript on Node, Proofmesh for code facts, Unknot cards for the catalog

**Status:** Proposed; supersedes the toolchain default in `implementation-plan.md` M1 and `claude-code-handoff.md` (Python 3.11+ standard library). Toolchain chosen by the repository owner on 2026-12-03; platform lead confirms.

**Context and drivers:** The M1 default assumed an empty repository with nothing to reuse. `../reuse-assessment.md` found two reusable assets, both on Node: Proofmesh, a no-execution code-fact extractor whose sealed snapshots carry commit, path, line/byte span, blob sha256 and extractor version; and Unknot's pattern-card catalog (all five starter families), fit evaluator, inert artifact parsers and view renderers. Neither supplies authorization, the claim ledger or connectors.

**Alternatives:** Python stdlib as specified (rewrite Unknot's parsers, convert cards to JSON, call Proofmesh as a subprocess); TypeScript on Node 22.18+; adopt Utopia as backbone (rejected in the assessment: knowledge-base-level authorization, LLM-first extraction).

**Decision:**
- Node 22.18+ running TypeScript by type stripping (no build step), `node:test`, `node:sqlite` for the offline ledger and PostgreSQL for deployment. Runtime dependencies limited to a PostgreSQL driver; TypeScript for type checking only.
- Proofmesh is the code and IaC fact extractor, run as a subprocess at a pinned commit with a per-tenant data directory. The importer reads its documented snapshot export (manifest plus sealed store), refuses any snapshot whose `analysis_mode` is not `no_execution` or whose format version is not in the tested set, and never uses Proofmesh for query-time search or traversal. Execution features (`repo trust`, `scip run`, `verification run`, extensions) are never invoked. Defects found while building are logged in `../proofmesh-feedback.md`; nothing is filed upstream without the owner's approval.
- Unknot's `patterns/` is vendored read-only with attribution and imported as pack namespace `unknot`, with describe `experimental` and detect/recommend `disabled` until capability fixtures pass.
- Utopia contributes schema design only (two-clock facts, kept-both conflicts, append-only audit).

**Consequences:** The M1 command becomes `node src/cli.ts demo --principal reviewer --out build/review` (`npm run demo`). Proofmesh is unpublished 0.x: installation is from a pinned clone and a format change blocks ingestion until the importer is updated; the contract test makes that failure explicit instead of silent. Proofmesh discards the host part of literal HTTP URLs, so target-service identity is inferred from declared contracts, with both premises cited.

**Verification and revisit:** Proofmesh contract tests on every supported format version; M1 acceptance unchanged apart from the command. Revisit if Proofmesh is published with a stable export, or if a second language needs a different extractor.
