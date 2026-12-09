# Conformance tools compared

Researched 2026-12-09; second pass the same day for inbound, entry-point and transitive rules. Question: what do established architecture conformance checkers offer that `archintel check` does not? Only public documentation was used. archintel's difference stays the same: its rules come from decision records, each with its evidence and grants. Inline configuration is not a source. The forms and workflows below are still what teams expect from a checker.

| Capability | Who has it | archintel before | Issue |
|---|---|---|---|
| Ratchet: record known violations, fail only on new ones | ArchUnit `FreezingArchRule` (a violation store; fixed violations drop out); dependency-cruiser `--ignore-known`; SARIF 2.1.0 `result.baselineState` | Every due MUST failure fails the run, so adopting a rule means fixing all legacy violations first | [#147](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/147), built |
| Allowlist, layers, independence | import-linter (protected, layers, independence contracts); dependency-cruiser (`allowed`, `$1` capture groups); ArchUnit `layeredArchitecture()` | Only `does not import` (#126) | [#148](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/148), built |
| Cycles between modules | ArchUnit `slices().beFreeOfCycles()`; import-linter acyclic siblings; dependency-cruiser `circular` | None | [#149](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/149), built |
| Stale exceptions reported | import-linter `unmatched_ignore_imports_alerting` (default: error) | A waiver that matches nothing is silent | [#150](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/150), built |
| Rules by dependency kind | dependency-cruiser `dependencyTypes` (for example `type-only`) | Kind is recorded on each import claim, but no rule can use it | [#151](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/151), built |
| Rule status for agents before an edit | (archintel-specific: factory and coding agents) | Only rendered rules files or the CLI | [#152](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/152), built |
| Guidance with a broken rule | import-linter `broken_contract_guidance` | The SARIF rule has a short description only | [#153](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/153), built |
| Inbound allowlist: who may import a module | import-linter `protected`; ArchUnit `onlyBeAccessed().byAnyPackage(...)`, `mayOnlyBeAccessedByLayers` | Only outbound forms (#126, #148) | [#166](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/166), built |
| A module's public entry point | Tach `[[interfaces]]` `expose`; import-linter `private_modules`; Nx `enforce-module-boundaries` | Any file of a module may be imported | [#167](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/167), built at file level; member-level `expose` would need member import facts from Proofmesh |
| Transitive reach | dependency-cruiser `reachable` | Direct imports only, so a ban can be routed through a third module | [#168](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/168), built |
| Ban an external package from part of the code | dependency-cruiser `forbidden` with a `node_modules/<pkg>` path; import-linter `forbidden_modules` naming a third-party package; eslint-plugin-boundaries `external`; ArchUnit `dependOnClassesThat().resideInAPackage(...)` | Only file-to-file imports were read; Proofmesh's resolved package imports were dropped | [#195](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/195), built: `<glob> does not import package <name>`; allowlist `<glob> may only import packages …` ([#207](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/207), built) |
| Production code importing a dev-only package | dependency-cruiser `not-to-dev-dep` (in its starter rules) | Package rules named packages; none knew which section of package.json declares one | [#216](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/216), built: `<glob> does not import dev dependencies`, from the `declares-key` facts of the nearest declaring package.json. On NestJS, `packages/** … ignoring **/test/**` holds over 732 files read in full; 4 files that load modules dynamically stay `review` |
| Draft rules from the code as it is | dependency-cruiser `--init` | Rules were written by hand | [#191](https://github.com/QuintinBotes/architecture-intelligence-agent/issues/191), built: `archintel suggest`, only sentences that hold, proposed for a person to accept |
| Rules from a diagram | ArchUnit `adhereToPlantUmlDiagram` | Not planned: archintel reads decision records. Its derived views (ADR-008) go the other way, from evidence to diagram | — |

Where archintel already goes further than these tools:
- A rule that cannot be decided is `review`, never a pass. The others treat "no violation found" as a pass, even for files they could not parse.
- Each result cites the decision record and the source line, within the requester's grants.
- A rule has a target date and a severity, and waivers carry an owner and a review date.

Sources: [ArchUnit user guide](https://www.archunit.org/userguide/html/000_Index.html); [import-linter contract types](https://import-linter.readthedocs.io/en/stable/contract_types/); [dependency-cruiser rules reference](https://github.com/sverweij/dependency-cruiser/blob/main/doc/rules-reference.md); [Tach interfaces](https://docs.gauge.sh/usage/interfaces); [Nx enforce module boundaries](https://nx.dev/docs/features/enforce-module-boundaries); [SARIF 2.1.0](https://docs.oasis-open.org/sarif/sarif/v2.1.0/os/sarif-v2.1.0-os.html).

## Trying it on this repository (2026-12-09)

`archintel check --repo` ran on a scratch copy of this repository's `src/` (54 TypeScript files) with a sample decision record of four import rules. It took 3.7 s.
- **Read coverage:** 51 of 54 files had their imports read in full. Node built-ins resolve. One file imports the npm package `pg` (proofmesh#1285), and two import vendor files the copy left out. Those three are reported as not comparable, never as passing.
- **Real findings:**
  - `src/ledger` and `src/purge` import each other (a cycle; removed in #164).
  - `src/ledger` imports `src/policy/audit.ts` and `src/ingest.ts`, so an allowlist of model, util and purge does not hold.
  - `src/interfaces` never imports `src/ledger`, and `src/extract` never imports `src/workflows`, over the files read in full.

The owner adopted these four rules as [ADR-013](adrs/013-own-layering.md) and [ADR-014](adrs/014-no-module-cycles.md) (#161). CI runs [`scripts/architecture-check.sh`](../scripts/architecture-check.sh) on every push. On a pull request it first checks the merge base, then fails only on a violation new since then. The base checkout links the same `node_modules`. Without that, `pg` would resolve on one side and not the other, and the two runs would disagree about which files were read in full.

A trial of the inbound form (#166) on this repository: `src/ledger/**` is imported by `src/service.ts`, the composition roots `src/cli.ts` and `src/demo.ts`, `src/purge`, `src/worker`, `scripts` and `tests`. The owner adopted it as L-5 in ADR-013. The five L-3 warnings went away when the audit event and ingest types moved into `src/model.ts`.

A trial of the transitive form (#168): `src/extract/**` does not reach `src/workflows/**`, over the files read in full. `src/interfaces/http.ts` and `mcp.ts` do reach `src/ledger/port.ts`, through `src/service.ts`, by design. So L-1 is true only of direct imports. The intent "only through the service" is the inbound form, not a transitive ban.

## Drafting rules from the graph (#191)

dependency-cruiser's `--init` writes a starter rule set, and architecture-recovery work derives module views from the import graph. `archintel suggest` does the narrower thing: it proposes only sentences that hold now, each checked by the same code as `check`. On this repository, `--modules 'src/*'` gives `Each src/* is free of import cycles` (ADR-014's L-4). It suggests no inbound allowlist, because 26 shell and Python files are read only in part for imports, and any of them could break one. Some import nothing at all; that is PM-20 (proofmesh#1306). On NestJS (`b60a70f`, `--modules 'packages/*'`, 33 s, 2.0 GB peak in Proofmesh) nothing holds. Eight packages form one import cycle, and every allowlist is left open by files such as `packages/common/utils/load-package.util.ts`, which loads packages with a dynamic `require`. Both answers are what `check` would say about the same rules.

Since #212 a cycle row also names which module edges to cut, as a greedy estimate: heaviest edges kept, the rest named with their import counts. On NestJS it names seven edges and 12 imports, nearly all from `packages/core` to the platform packages and `testing`. Most of those references are in `packages/core/test`: core's tests import the packages they test. A team would likely exempt tests from the rule; since #214 it can: `Each packages/* is free of import cycles, ignoring **/test/**`. On the same clone that rule finds a smaller cycle: five packages instead of eight (testing, platform-fastify and platform-node drop out), and four edges to cut with 6 imports instead of seven with 12. What is left comes from files outside `test/`: core imports microservices, platform-express and websockets.

## At scale: a public monorepo (2026-12-09)

`check --repo` ran on a shallow clone of NestJS (`b60a70f`, 2,830 files, 1,106 TypeScript files under `packages/`) with five trial import rules. This is how each fix moved it:

| Change | Wall time | Results | Files in `packages/common` not read in full |
|---|---|---|---|
| Proofmesh `6b7c9d89` | 88 s | 1,032 | 270 of 303 |
| Pin `a5113d91`, declared npm imports read (#174) | 58 s | 1,032 | 7 |
| A file with no imports takes no part (#176) | 58 s | 1,032 | 3 (2 are Markdown, proofmesh#1297) |
| One result per importing file and target (#178) | 58 s | 688 | 3 |
| Blobs through one `git cat-file --batch` (#181) | 31 s | 688 | 3 |
| Pin `11f6d8ea`: prose and data files have no imports (#185) | not comparable (machine under load) | 688 | 1 |

A second local run on the same checkout can reuse Proofmesh's index (`--proofmesh-data`, #205). With one file edited, the `--worktree` run after a HEAD run took 22 s (31 s CPU), against 93 s (115 s CPU) cold, under load.

Where the time and memory go now:
- **Proofmesh `index`:** 31–41 s and a 2.0 GB peak, the largest process (proofmesh#1303, answered: the sum of 17 TypeScript programs held at once; one at a time was declined upstream).
- **archintel's own process:** under 1 GB.
  - Reading the 467 MB export takes about 270 MB of JavaScript heap plus native SQLite memory.
  - The corpus is 2,827 revisions, 109k spans and 91k claims.
- **Analysis:** under 1 s of CPU.

