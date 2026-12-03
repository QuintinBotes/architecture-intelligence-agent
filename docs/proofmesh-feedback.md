# Proofmesh feedback log

Findings from using Proofmesh as the code-fact extractor (ADR-011). Extraction gaps are fixed in Proofmesh, not worked around here; requirements that depend on them stay blocked until the issue closes. Each finding is filed in the Proofmesh repository with a reproduction.

Build under test: Proofmesh 0.1.0, linked from source at `75319ada` (installed `dist/` writes store format 0.19; source is at 0.20), Node 26.13.1, macOS.

| # | Issue | Finding | Blocks here |
|---|---|---|---|
| PM-1 | [#902](https://github.com/QuintinBotes/proofmesh/issues/902) | Literal HTTP URLs lose host and leading slash; same-route services make the contract match `ambiguous` (correctly) although the URL names the target. | Direct service identity of calls; today the call→service link rests on `contract_match` and is reported as inferred, ambiguous where routes collide. |
| PM-7 | [#903](https://github.com/QuintinBotes/proofmesh/issues/903) | Backstage `catalog-info.yaml` indexed but yields no component, API, owner or `providesApis` facts. | Ownership (R4 "owned teams where known"), component attribution of code, declared API provision. |
| PM-3, PM-6 | [#904](https://github.com/QuintinBotes/proofmesh/issues/904) | No documented export with full evidence; CSV drops end line, bytes, digest, origin; snapshot export requires reading internal store tables. | Importer reads the store of format 0.19 only and refuses others (contract test). |
| PM-4 | [#905](https://github.com/QuintinBotes/proofmesh/issues/905) | Snapshot export manifest carries the OS user name and wall-clock time; not reproducible. | Nothing; importer ignores `origin`. Exports must not be shared until fixed. |
| PM-5 | [#906](https://github.com/QuintinBotes/proofmesh/issues/906) | `--version` does not identify the build; linked clone runs stale `dist` silently. Related #126. | Pinning by version is impossible; pin by commit and rebuilt `dist`. |
| PM-2 | [#907](https://github.com/QuintinBotes/proofmesh/issues/907) | `export --format csv --out out.csv` creates a directory. | Nothing. |

Observed working as intended: `--rev` indexes a commit without reading the working tree; `analysis_mode` is `no_execution`; evidence carries line and byte ranges plus blob sha256 and extractor version; OpenAPI paths and Flask routes are linked by `contract_match`; k8s Deployment image digests are captured; colliding routes are reported `ambiguous` with candidates rather than guessed.

Related open upstream issues to watch: #887 (credentials returned verbatim by evidence tools: this product reads blobs itself and must redact at intake regardless), #891 (install without a clone), #899 (Node 22.13 segfault: this product requires 22.18+), #126 (tag a release).
