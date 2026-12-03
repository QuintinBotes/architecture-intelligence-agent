# Support matrix: architecture artifacts

What feature 009 reads today, through whom, and what is waiting on an upstream fix. Markdown decision
records are parsed here (md1, `src/extract/adr.ts`); every other artifact is extracted by Proofmesh
(ADR-011, constitution VII) and only imported here. No artifact is templated, evaluated, planned,
fetched or executed. Each "blocked" row has a watch test that fails when the upstream fix ships.

Checked against Proofmesh 0.1.0, store formats 0.19 (installed `dist`) and 0.20 (`75319ada` build).

| Artifact / construct | Status | How | Evidence anchor | Test |
|---|---|---|---|---|
| ADR frontmatter `status` | Supported | md1: declared `status` claim on `decision:<id>` | frontmatter line | `tests/artifacts.adr.test.ts` |
| ADR `supersedes`, `superseded-by`, `supersedes-version` | Supported | md1: declared claims; an accepted record's link removes the superseded target | frontmatter line | `tests/artifacts.adr.test.ts` |
| ADR target snapshots | Supported | only `accepted` and not superseded; conflicting accepted records all kept | — | `tests/artifacts.adr.test.ts` |
| ADR decision statements | Supported (md1 grammar) | declared target-state claims with their `approval` label; unmatched sentences counted, page `partial` | heading + line | `tests/m1.test.ts` |
| ADR supersession across worker batches | Supported | applied over the whole ledger corpus when it is loaded (`loadIngest`); stored snapshot rows stay immutable | — | `tests/worker.ledger.test.ts` |
| ADRs as Markdown in Git | Not supported | md1 reads wiki exports only | — | — |
| OpenAPI operations | Supported for mapped files | Proofmesh `endpoint` symbols → declared `exposes` for the API a reviewed mapping names | byte and line range (no JSON pointer) | `tests/m1.test.ts` |
| OpenAPI operations without a mapping | Blocked: [proofmesh#903](https://github.com/QuintinBotes/proofmesh/issues/903) | needs catalog API facts to name the API | — | `tests/proofmesh-contract.test.ts` |
| OpenAPI remote or relative `$ref` | Blocked: [proofmesh#926](https://github.com/QuintinBotes/proofmesh/issues/926) | not fetched (correct) but not reported; operations look complete | — | `tests/artifacts.ingest.test.ts` |
| Kubernetes workload image digest | Supported | Proofmesh `workload` + `k8s_image` → declared deployment intent (`attrs.intent = deployment`), never observed | byte and line range | `tests/artifacts.ingest.test.ts`, `tests/m1.test.ts` |
| Kubernetes namespace → environment | Blocked: [proofmesh#927](https://github.com/QuintinBotes/proofmesh/issues/927) | env stays `source-only` | — | `tests/artifacts.ingest.test.ts` |
| Templated manifests (Helm `{{ }}`) | Blocked: [proofmesh#924](https://github.com/QuintinBotes/proofmesh/issues/924) | no workload and no reason recorded; not reported partial yet | — | `tests/artifacts.ingest.test.ts` |
| Malformed manifests | Blocked: [proofmesh#925](https://github.com/QuintinBotes/proofmesh/issues/925) | Kubernetes YAML reads as indexed; a `failed` disposition is already mapped to `malformed` | — | `tests/artifacts.ingest.test.ts` |
| Terraform literal resources | Extracted, not imported | Proofmesh `resource` symbols with block ranges; claims not in this PR | HCL block range | — |
| Terraform remote module | Partial | unresolved `depends_on` → `external-module` coverage; never fetched | — | `tests/artifacts.ingest.test.ts` |
| Terraform variable references | Partial | unresolved reference → `unresolved-reference` coverage | — | — |
| Oversize files (>1 MiB) | Partial | Proofmesh `max_file_bytes` → `oversize`; Git reader skips the blob | — | `tests/artifacts.ingest.test.ts` |
| Vendored code | Excluded | Proofmesh `vendored:*` → `vendored`; no facts | — | `tests/artifacts.ingest.test.ts` |
| Files with no adapter | Partial | Proofmesh `unsupported` → `unsupported` | — | `tests/artifacts.ingest.test.ts` |
| Non-UTF-8 files and archives | Excluded | Git reader limitation "not UTF-8 text" | — | — |
| Backstage catalog components, owners, `providesApis` | Blocked: [proofmesh#903](https://github.com/QuintinBotes/proofmesh/issues/903) | reviewed `mappings.json` stands in; SC-001 open | — | `tests/proofmesh-contract.test.ts` |
| Duplicate catalog names | Blocked: [proofmesh#903](https://github.com/QuintinBotes/proofmesh/issues/903) | — | — | — |
| HTTP call target host | Blocked: [proofmesh#902](https://github.com/QuintinBotes/proofmesh/issues/902) | route contract match, reported inferred | — | `tests/proofmesh-contract.test.ts` |

Coverage reason classes appear as ingest limitations `path@commit: partial coverage (class: detail)`,
where `detail` is Proofmesh's own disposition detail or unresolved name, and the revision is marked
`partial`.
