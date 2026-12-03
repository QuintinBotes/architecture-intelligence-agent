# Support matrix: architecture artifacts

What feature 009 reads today, through whom, and what is waiting on an upstream fix. Markdown decision
records are parsed here (md1, `src/extract/adr.ts`); every other artifact is extracted by Proofmesh
(ADR-011, constitution VII) and only imported here. No artifact is templated, evaluated, planned,
fetched or executed. Each "blocked" row has a watch test that fails when the upstream fix ships.

Checked against Proofmesh `0.1.0+513dd69`, store format 0.21 (`scripts/install-proofmesh.sh` pin).

| Artifact / construct | Status | How | Evidence anchor | Test |
|---|---|---|---|---|
| ADR frontmatter `status` | Supported | md1: declared `status` claim on `decision:<id>` | frontmatter line | `tests/artifacts.adr.test.ts` |
| ADR `supersedes`, `superseded-by`, `supersedes-version` | Supported | md1: declared claims; an accepted record's link removes the superseded target | frontmatter line | `tests/artifacts.adr.test.ts` |
| ADR target snapshots | Supported | only `accepted` and not superseded; conflicting accepted records all kept | — | `tests/artifacts.adr.test.ts` |
| ADR decision statements | Supported (md1 grammar) | declared target-state claims with their `approval` label; unmatched sentences counted, page `partial` | heading + line | `tests/m1.test.ts` |
| ADR supersession across worker batches | Supported | applied over the whole ledger corpus when it is loaded (`loadIngest`); stored snapshot rows stay immutable | — | `tests/worker.ledger.test.ts` |
| ADRs as Markdown in Git | Not supported | md1 reads wiki exports only | — | — |
| OpenAPI operations | Supported for mapped files | Proofmesh `endpoint` symbols → declared `exposes` for the API a reviewed mapping names | byte and line range (no JSON pointer) | `tests/m1.test.ts` |
| OpenAPI operations without a mapping | Blocked: [proofmesh#940](https://github.com/QuintinBotes/proofmesh/issues/940) | Proofmesh now links a catalog API to its definition file; importing it waits for the API's display name (SC-001) | — | `tests/proofmesh-contract.test.ts` |
| OpenAPI remote or relative `$ref` | Partial | Proofmesh unresolved `openapi_external_ref` → `external-ref` coverage, revision `partial`; never fetched | — | `tests/artifacts.ingest.test.ts` |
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
| Backstage `spec.owner`, `providesApis` | Supported | Proofmesh `backstage_relation` → declared `owned_by` (`team:<group>`) and `provides` on `component:<name>` / `api:<name>`; no owner → no claim, ownership stays an open question | value line and byte range | `tests/artifacts.ingest.test.ts`, `tests/proofmesh-contract.test.ts` |
| Backstage `consumesApis`, `dependsOn`, API `definition` | Extracted, not imported | Proofmesh records them; not imported in this PR | — | — |
| Catalog components and APIs in place of `mappings.json` (SC-001) | Blocked: [proofmesh#940](https://github.com/QuintinBotes/proofmesh/issues/940) | `metadata.title` not extracted, so `Settlement.v1` cannot be named from the catalog; reviewed `mappings.json` stands in | — | `tests/proofmesh-contract.test.ts` |
| Duplicate catalog names | Supported | not merged: each entry's claims stay on that entry, marked review required, plus an ingest limitation | value line and byte range | `tests/artifacts.ingest.test.ts` |
| HTTP call target host | Supported | Proofmesh keeps `url_host`; same-route services resolve only through a Compose service named like the host, else ambiguous with no inferred interaction | — | `tests/ingest.http-host.test.ts`, `tests/proofmesh-contract.test.ts` |

Coverage reason classes appear as ingest limitations `path@commit: partial coverage (class: detail)`,
where `detail` is Proofmesh's own disposition detail or unresolved name, and the revision is marked
`partial`.
