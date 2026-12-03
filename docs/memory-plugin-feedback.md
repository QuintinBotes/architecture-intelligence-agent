# Memory plugin feedback log

Findings from using the memory plugin (installed 0.8.0; repository `main` at 0.10.0) while building this product. Each is filed in the memory repository with a reproduction.

| # | Issue | Finding | Effect here |
|---|---|---|---|
| MEM-1 | [#190](https://github.com/QuintinBotes/memory/issues/190) | `memory_search` without `repository` answers "No memory item matches." when no tenant is bound, hiding that only the person file was searched. | Easy to conclude nothing is known. |
| MEM-2 | [#191](https://github.com/QuintinBotes/memory/issues/191) | A checkout with no origin remote can't hold repository items, and can't search another repository of a bound tenant. | This repo has no remote yet: ADR-011 and the Proofmesh decisions cannot be stored as repository memory. Person-scope proposal `m-cf0340b90d` awaits review. |
| MEM-3 | [#192](https://github.com/QuintinBotes/memory/issues/192) | Newest tag is v0.8.0 while `main` is 0.10.0; `memory doctor` (#141) is unreachable for plugin users. | Could not run `doctor` to confirm the diagnosis above. |

Working as intended: tenant resolution fails closed without a matching remote; person-scope proposals are accepted and stay inactive until approved.

Once this repository has an origin remote matched by a tenant pattern, propose ADR-011 and the Proofmesh/Unknot reuse decisions as repository `decision` items.
