# Reuse assessment | Proofmesh, Unknot, Utopia

Assessed 2026-12-03 against `product-spec.md`, `architecture.md` and ADR-001 ("reuse installed retrieval/catalog tools when they pass tests"). Method: source reading plus read-only runs of each CLI/MCP on throwaway data. Nothing was built from, executed inside, or pushed to any assessed repository. Versions: Proofmesh 0.1.0 @ `75319ada`, Unknot 0.4.0 @ `f3c06b82`, Utopia v0.1.0 @ `1f0de34c` (all Apache-2.0).

## Verdict

None of the three supplies the trust core: per-principal, per-revision source authorization, noninterference, the observed/declared/inferred/proposed claim ledger, the baseline-vs-target gap ledger, or a Confluence connector. All three authorize at most per workspace/knowledge base. That core is built regardless, as ADR-001 anticipated. Each tool contributes a narrower part:

| Tool | Reuse | Seam | Do not use for |
|---|---|---|---|
| Proofmesh | **Code-fact extractor** at a pinned commit (`index --rev`, `no_execution` default). Evidence carries commit, path, line/byte span, sha256 blob hash, extractor version. Python literal HTTP calls, OpenAPI, Terraform, Dockerfile/Compose/k8s. | Sandboxed subprocess per tenant with its own `--data-dir`; never `repo trust`, `scip run`, `verification run` or extensions. Import its export as `observed`/`inferred` claims keyed by snapshot, commit, evidence ID and digest. | Query-time traversal or search (no access filter), authorization, storage of record. |
| Unknot | **Pattern cards** (266, schema is public API; all five starter families present) and deterministic fit semantics (`fits / contraindicated / insufficient_evidence / not_applicable`). Inert parsers (HCL, k8s manifests, OpenAPI/structured contracts, SQL, Backstage catalog, ADR, CODEOWNERS) and Mermaid C4 / Structurizr / MADR renderers as reference code. | Vendor `patterns/` read-only; importer maps cards into our pack record under namespace `unknot`, adds context/counterexamples/references/fixtures, sets `describe: experimental`, `detect`/`recommend: disabled`. Re-implement the ~80-line fit evaluator. Port parsers without the command broker. | Platform, graph store, connectors, authorization, drift. Its mapper may run `helm template`, `kustomize build` or `python3`; those paths must not be ported. |
| Utopia | **Schema design only.** Two-clock facts (valid time with precision incl. "ended, date unknown"; record time with `supersedes`/`invalidated_at`), kept-both conflict resolution, open vs typed claim layers linked to source statements, append-only audit by trigger plus revoke, per-call scoped read-only MCP, PROV-O export. | Copy patterns into our PostgreSQL schema. Optional demo sidecar per ACL-homogeneous audience fed only via its `statements` endpoint with no chat model — not the system of record. | Backbone: KB-level roles only and a shared graph (noninterference impossible), LLM-first extraction, GitHub connector unpinned and Markdown-only, no Confluence, purge leaves invalidated facts and backups have no tombstone replay. |

## Alternatives where nothing is reusable

| Gap | Choice |
|---|---|
| Authorization, noninterference | Build the policy broker (ADR-006); PostgreSQL row security as defense in depth. A relationship-based ACL store (OpenFGA, SpiceDB) may later hold the ACL projection used for candidate preselection, never as sole positive authority. |
| Confluence Cloud, GitHub, wiki export connectors | Build to connector port v1 (ADR-005). Glean or Rovo MCP stay optional delegated readers per `research.md`, not the ledger. |
| Claim, snapshot, gap ledger | Build in PostgreSQL using Utopia's temporal and conflict design. |
| Retrieval | PostgreSQL full-text plus recursive-CTE bounded edges (ADR-004). |
| Polyglot code facts beyond Proofmesh | Ingest SCIP produced by the customer's own CI; tree-sitter. |

## Consequences and risks

- Proofmesh is unpublished 0.x with frequent snapshot-format changes: pin a commit, run a contract test on its export, and keep a stdlib-only fallback path for the offline demo.
- Unknot card predicates use Unknot's metric vocabulary; without equivalent facts they evaluate to `insufficient_evidence`, which is the correct open-world behaviour but means no detection until fixtures and signals exist.
- Reusing Unknot code favours a TypeScript/Node toolchain over the Python stdlib default in `implementation-plan.md` M1. That change needs a superseding ADR before code is written.
