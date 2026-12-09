# Support matrix: architecture artifacts

What feature 009 reads today, through whom, and what is waiting on an upstream fix. Markdown decision
records are parsed here (md2, `src/extract/adr.ts`; md2 is md1 plus sequence diagrams and per-section counts, so revisions read by md1 are re-read rather than kept); every other artifact is extracted by Proofmesh
(ADR-011, constitution VII) and only imported here. No artifact is templated, evaluated, planned,
fetched or executed. A "blocked" row would have a watch test that fails when the upstream fix ships; none is blocked now.

Checked against Proofmesh `0.1.0+b969a58`, store format 0.21 (`scripts/install-proofmesh.sh` pin).

| Artifact / construct | Status | How | Evidence anchor | Test |
|---|---|---|---|---|
| ADR frontmatter `status` | Supported | md2: declared `status` claim on `decision:<id>` | frontmatter line | `tests/artifacts.adr.test.ts` |
| ADR `supersedes`, `superseded-by`, `supersedes-version` | Supported | md2: declared claims; an accepted record's link removes the superseded target | frontmatter line | `tests/artifacts.adr.test.ts` |
| ADR target snapshots | Supported | only `accepted` and not superseded; conflicting accepted records all kept | — | `tests/artifacts.adr.test.ts` |
| Scenario target that forms no target | Abstains | a readable target page that is unaccepted, declares itself superseded or has no `Decision` section (its snapshot is `current`) is no target: the packet and `workflow compare`/`options`/`migrate` say which; a denied page and an absent one get the same generic reason. A formed target with no interaction statement or configuration rule abstains with "The target states nothing this version can compare; no gaps were derived." (workflows: `SCOPE_MISMATCH` with that message), never an empty gap ledger (#69, #80) | — | `tests/packet.target-status.test.ts` |
| ADR decision statements | Supported (md2 grammar) | declared target-state claims with their `approval` label; unmatched sentences counted per section, page `partial`, and a run limitation gives the count and section | heading + line | `tests/m1.test.ts`, `tests/artifacts.md-diagram.test.ts` |
| ADR mermaid `sequenceDiagram` (fenced, in an interpreted section) | Supported (md2 grammar) | `A->>B` and `A->B` → `calls` (style `sync`), `A-)B` → `calls` (style `async-event`); `publishes` the event when B or the message is a reviewed event alias. Participants (`participant X as Label`: label, then id) must resolve to exactly one reviewed mapping; unresolved or ambiguous participants, self-arrows, dotted replies (`-->>`, `-->`, `--)`), notes and other lines are counted, never guessed. Other fenced blocks are counted per line, never read as prose | arrow line | `tests/artifacts.md-diagram.test.ts` |
| ADR configuration rules (#92) | Supported (md2 grammar); compared with Proofmesh configuration facts | "Each `<glob>/package.json` declares `<key>`" (key of one or two dot-separated segments) → declared `declares-key`; "`<path or glob>` shares `<package>` with `<setting>`[, `<setting>`][ and `<setting>`]" (settings `singleton`, `eager`, `import: false`) → declared `shares` with those attributes. Both are on `path:<glob>` (`*` one segment, `**/` any number); backticks optional; other forms are counted, never guessed. The gap ledger gives one row per matching baseline file: `retained`, `added-to-target` (read in full, absent), `changed` (a setting differs) or `not-comparable` (no facts, or unreadable). Configuration facts come from Proofmesh (`defines_config`, [proofmesh#1061](https://github.com/QuintinBotes/proofmesh/issues/1061)) and are imported as the claims `specs/018-configuration-rules/spec.md` defines, each citing its line; a file Proofmesh read in part is `not-comparable`, and one with no facts cannot show absence ([proofmesh#1068](https://github.com/QuintinBotes/proofmesh/issues/1068)) | heading + line | `tests/config-rules.test.ts` |
| ADR supersession across worker batches | Supported | applied over the whole ledger corpus when it is loaded (`loadIngest`); stored snapshot rows stay immutable | — | `tests/worker.ledger.test.ts` |
| ADRs as Markdown in Git | Not supported | md2 reads wiki exports only | — | — |
| OpenAPI operations | Supported for mapped files | Proofmesh `endpoint` symbols → declared `exposes` for the API a reviewed mapping names | byte and line range (no JSON pointer) | `tests/m1.test.ts` |
| OpenAPI operations without a reviewed mapping | Supported for cataloged APIs | the catalog API's linked `definition` file names the API whose operations it declares (SC-001) | byte and line range | `tests/artifacts.catalog.test.ts` |
| OpenAPI remote or relative `$ref` | Partial | Proofmesh unresolved `openapi_external_ref` → `external-ref` coverage, revision `partial`; never fetched | — | `tests/artifacts.ingest.test.ts` |
| Kubernetes workload image digest | Supported | Proofmesh `workload` + `k8s_image` → declared deployment intent (`attrs.intent = deployment`), never observed | byte and line range | `tests/artifacts.ingest.test.ts`, `tests/m1.test.ts` |
| Kubernetes namespace → environment | Supported | Proofmesh `k8s_image` `namespace` → `env` of the declared deployment intent; no namespace → `source-only`, stated in the limitation | byte and line range | `tests/artifacts.ingest.test.ts` |
| Templated manifests (Helm `{{ }}`) | Partial | Proofmesh detail `templated:helm` (`templated` for other `{{`) → `templated` coverage; nothing rendered, no workload | — | `tests/artifacts.ingest.test.ts` |
| Malformed manifests | Quarantined | Proofmesh `failed` with `invalid_yaml:...` → `malformed` coverage, no claims; one bad document of several is `malformed` partial and the rest keep their facts | — | `tests/artifacts.ingest.test.ts` |
| Manifests nested past the reader's limit | Partial | Proofmesh `nesting_limit:...` → `nesting-limit` coverage (valid YAML, not malformed) | — | — |
| Terraform literal resources | Supported | Proofmesh `resource` symbols → declared `resource_type` claim (subject the resource address, object its type), never planned or applied; attribute values are not read | HCL block range | `tests/artifacts.ingest.test.ts` |
| Terraform remote module | Partial | unresolved `depends_on` → `external-module` coverage; never fetched | — | `tests/artifacts.ingest.test.ts` |
| Terraform variable references | Partial | unresolved reference → `unresolved-reference` coverage | — | — |
| Oversize files (>1 MiB) | Partial | Proofmesh `max_file_bytes` → `oversize`; Git reader skips the blob | — | `tests/artifacts.ingest.test.ts` |
| Vendored code | Excluded | Proofmesh `vendored:*` → `vendored`; no facts | — | `tests/artifacts.ingest.test.ts` |
| Files with no adapter | Partial | Proofmesh `unsupported` → `unsupported` | — | `tests/artifacts.ingest.test.ts` |
| Non-UTF-8 files and archives | Excluded | Git reader limitation "not UTF-8 text" | — | — |
| Backstage `spec.owner`, `providesApis` | Supported | Proofmesh `backstage_relation` → declared `owned_by` (`team:<group>`) and `provides` on `component:<name>` / `api:<name>`; no owner → no claim, ownership stays an open question | value line and byte range | `tests/artifacts.ingest.test.ts`, `tests/proofmesh-contract.test.ts` |
| Backstage `consumesApis`, `dependsOn` | Extracted, not imported | Proofmesh records them; not imported in this PR | — | — |
| Catalog components and APIs in place of `mappings.json` (SC-001) | Supported | a Component or API no reviewed mapping names becomes one: display name `metadata.title` else `metadata.name`, both aliases; a Component's in-repository location is its code path; an API's definition file and provider come from its links. The reviewed mapping wins on a shared id; a name two entries declare maps nothing. A value holding `; ` or a quote is a JSON string in the signature and is read whole ([proofmesh#963](https://github.com/QuintinBotes/proofmesh/issues/963) fixed) | — | `tests/artifacts.catalog.test.ts`, `tests/proofmesh-contract.test.ts` |
| Duplicate catalog names | Supported | not merged: each entry's claims stay on that entry, marked review required, plus an ingest limitation | value line and byte range | `tests/artifacts.ingest.test.ts` |
| HTTP call target host | Supported | Proofmesh keeps `url_host`; same-route services resolve only through a Compose service named like the host, else ambiguous with no inferred interaction | — | `tests/ingest.http-host.test.ts`, `tests/proofmesh-contract.test.ts` |

Coverage reason classes appear as ingest limitations `path@commit: partial coverage (class: detail)`,
where `detail` is Proofmesh's own disposition detail or unresolved name, and the revision is marked
`partial`.
