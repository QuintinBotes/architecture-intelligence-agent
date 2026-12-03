# Proofmesh feedback log

Findings from using Proofmesh as the code-fact extractor (ADR-011). Extraction gaps are fixed in Proofmesh, not worked around here; requirements that depend on them stay blocked until the issue closes. Each finding is filed in the Proofmesh repository with a reproduction.

Build under test: Proofmesh `0.1.0+513dd69` (`--version`), built by `scripts/install-proofmesh.sh` at `513dd6975be3`: store format 0.21, export 0.2, Node 26.13.1, macOS. PM-1 to PM-11 were found at `75319ada`.

| # | Issue | Finding | Blocks here |
|---|---|---|---|
| PM-1 | [#902](https://github.com/QuintinBotes/proofmesh/issues/902) | Literal HTTP URLs lose host and leading slash; same-route services make the contract match `ambiguous` (correctly) although the URL names the target. | **Fixed** at `513dd697`: the call keeps `url_host`; same-route services resolve only through a Compose service named like the host (`narrowed_by`), else stay ambiguous, and the inferred interaction says which (`tests/ingest.http-host.test.ts`). |
| PM-7 | [#903](https://github.com/QuintinBotes/proofmesh/issues/903) | Backstage `catalog-info.yaml` indexed but yields no component, API, owner or `providesApis` facts. | **Fixed** at `513dd697`: catalog `owned_by` and `provides` are declared claims; duplicate names need review (009 T013, T015). Code attribution to components still uses the reviewed mapping (PM-12). |
| PM-3, PM-6 | [#904](https://github.com/QuintinBotes/proofmesh/issues/904) | No documented export with full evidence; CSV drops end line, bytes, digest, origin; snapshot export requires reading internal store tables. | **Fixed** at `513dd697`: the export layout and reading its store are documented (FR9777); `export --format facts` carries full evidence. Importer reads store 0.21 only and refuses others (contract test). |
| PM-4 | [#905](https://github.com/QuintinBotes/proofmesh/issues/905) | Snapshot export manifest carries the OS user name and wall-clock time; not reproducible. | **Fixed** at `513dd697`. Nothing here; importer ignores `origin`. |
| PM-5 | [#906](https://github.com/QuintinBotes/proofmesh/issues/906) | `--version` does not identify the build; linked clone runs stale `dist` silently. Related #126. | **Fixed** at `513dd697`: `--version` prints `0.1.0+<commit>`. Still pinned by commit: no release yet (#126). |
| PM-2 | [#907](https://github.com/QuintinBotes/proofmesh/issues/907) | `export --format csv --out out.csv` creates a directory. | **Fixed** at `513dd697`. Nothing. |
| PM-8 | [#924](https://github.com/QuintinBotes/proofmesh/issues/924) | A templated Helm/Kubernetes manifest is indexed with no workload and no reason. | Reporting templated constructs as partial (009 US3 AS2). |
| PM-9 | [#925](https://github.com/QuintinBotes/proofmesh/issues/925) | A malformed Kubernetes manifest reads as indexed with syntax complete, not `invalid_yaml`. | Quarantining malformed manifests (009 edge case). |
| PM-10 | [#926](https://github.com/QuintinBotes/proofmesh/issues/926) | OpenAPI remote and relative-file `$ref` are not recorded; operations read as complete. | **Fixed** at `513dd697`: each external `$ref` is `external-ref` partial coverage, never fetched (009 T008). |
| PM-11 | [#927](https://github.com/QuintinBotes/proofmesh/issues/927) | Kubernetes workload facts omit `metadata.namespace`. | Environment of declared deployment intent (009 US2 AS3). |
| PM-12 | [#940](https://github.com/QuintinBotes/proofmesh/issues/940) | Backstage `metadata.title` is not recorded, so a catalog entry cannot be found by its display name (`Settlement.v1`). | SC-001: catalog evidence in place of the reviewed component and API mapping (009 T014). |

Observed working as intended: `--rev` indexes a commit without reading the working tree; `analysis_mode` is `no_execution`; evidence carries line and byte ranges plus blob sha256 and extractor version; OpenAPI paths and Flask routes are linked by `contract_match`; k8s Deployment image digests are captured; colliding routes are reported `ambiguous` with candidates rather than guessed.

Related open upstream issues to watch: #891 (install without a clone), #126 (tag a release). Closed at the pin: #887 (credentials redacted in Proofmesh's captured copy; this product reads blobs itself and still redacts at intake), #899 (Node floor 22.14; this product requires 22.18+).
