# Architecture Intelligence Agent

A deterministic architecture rule checker with citations; no model runs by default. It reads the rules your decision records declare, checks them against code facts extracted by [Proofmesh](https://github.com/QuintinBotes/proofmesh), and says for each rule whether the source keeps it, breaks it or cannot show either, citing the line that says so.

It is read-only and permission-aware. It turns pinned source evidence into review packets (current and target views, a gap ledger, a proposal and a Proposed ADR) where every factual statement resolves to an authorized evidence span. Design: [`docs/`](docs/README.md). Toolchain and reuse: [ADR-011](docs/adrs/011-toolchain-and-reuse.md).

Status: **M1 (offline evidence-to-gap slice) passes.** Later milestones are in progress; see [traceability](docs/traceability.md). Nothing here is approved for live data.

## Quickstart (synthetic data, no network at query time)

Requires Node 22.18+, git, pnpm 10.

```sh
npm ci
./scripts/install-proofmesh.sh            # pinned code-fact extractor, built from source
                                          # PROOFMESH_ADAPTERS=csharp also builds the C# adapter (.NET 10 SDK)
export ARCHINTEL_PROOFMESH=$PWD/.tools/proofmesh/packages/proofmesh/bin/proofmesh.mjs
npm run demo                              # writes build/review/
npm test                                  # M1 acceptance + Proofmesh contract tests
node src/cli.ts eval run --corpus eval/corpus/v1 --split dev --out build/eval-report   # release gates on the gold corpus
```

`npm run demo` builds a deterministic synthetic Git repository and wiki export from `fixtures/checkout`, extracts facts with Proofmesh (no execution of analyzed code), and writes, for principal `reviewer`:

| File | Contents |
|---|---|
| `baseline.mmd`, `target.mmd` | Paired Mermaid views; every edge names its evidence class and handles |
| `gaps.json` | Gap rows, impact paths and every claim with premises |
| `citations.json` | Evidence handles → source, pinned revision, selector, quote digest |
| `proposal.md`, `adr-proposed.md` | Draft proposal and MADR-style Proposed ADR; per-file limitations are grouped by reason (count and three example paths) |
| `limitations.json` | Every limitation of the run, ungrouped |
| `manifest.json` | Versions, input digest, file digests, export notice |

Try `--principal sre` (sees a restricted note) or `--principal guest` (no export right: nothing is written).

Split worker and query steps: `node src/cli.ts ingest-fixture --ledger l.json`, then `node src/cli.ts review --ledger l.json --authority fixtures/checkout/authority.json --principal reviewer --out out/`, or search authorized evidence with `node src/cli.ts query --ledger l.json --authority fixtures/checkout/authority.json --principal reviewer --concern "settlement interaction"` (query steps spawn nothing; the review step spawns nothing and runs under Node's network-denied permission model in tests).
The query step also accepts a signed token instead of a fixture principal name: `--token <file> --jwks fixtures/checkout/idp/jwks.json` (synthetic test-only IdP, see `fixtures/checkout/idp/README.md`).

## Interfaces

The CLI, a local HTTP API and a read-only MCP server all call one typed service (`src/service.ts`) with six gated operations: `queryEvidence`, `impactPaths`, `compareSnapshots`, `draftPacket`, `resolveCitation` and `checkRules` (each rule's baseline status, optionally only those governing one path, #152). Each takes a bearer token, which the service verifies before it reads input or opens the ledger; the principal and tenant come from that token, and a request naming a `principal` or `tenant` is refused. Every answer carries `schemaVersion`, `requestId`, `asOf`, `coverage` and `partial`.

```sh
TOKEN=$(node fixtures/checkout/idp/idp.ts sub-0001)        # TEST-ONLY synthetic IdP
node src/cli.ts serve --ledger l --authority fixtures/checkout/authority.json --jwks fixtures/checkout/idp/jwks.json --port 7410
curl -s -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"concern":"settlement"}' http://127.0.0.1:7410/v1/queryEvidence
echo "$TOKEN" > token.jwt
node src/cli.ts mcp --ledger l --authority fixtures/checkout/authority.json --jwks fixtures/checkout/idp/jwks.json --token-file token.jwt
```

HTTP binds 127.0.0.1 only, takes JSON bodies up to 64 KiB, answers within 10 s (else `503` with `Retry-After`), sends no CORS headers, and gives one error shape, `{"error":{"code","message"}}`; a hidden and a nonexistent item get the same answer, and a `BAD_REQUEST` (HTTP or MCP) names the first invalid request field and why, never its value. The MCP server speaks JSON-RPC 2.0 over stdio (`initialize`, `tools/list`, `tools/call`), with one read-only tool per operation; its principal is the token given at start, re-verified on every call. Operator functions (`migrate`, `ingest-fixture`, sync) have no route or tool. The Claude Code plugin in [`integrations/claude-code/`](integrations/claude-code/README.md) starts `archintel mcp`. With `ARCHINTEL_STOP_HOOK=1` it also checks uncommitted edits against HEAD before Claude stops ([ADR-015](docs/adrs/015-plugin-stop-hook.md)).

## Check in CI

`archintel check` compares every rule in the run's target with its baseline on the requester's authorized view and writes SARIF 2.1.0 (stdout, or `--out <file>`) that code-scanning upload and reviewdog can read. Each gap row is one result citing the source line and the decision record behind it:

| Gap row | SARIF | Exit |
|---|---|---|
| `changed`, `added-to-target`, MUST (the default), target due or undated | `kind: fail`, `level: error` | 1 |
| the same, target date not yet due, or a SHOULD rule | `kind: fail`, `level: warning` | 0 |
| the same, a MAY rule | `kind: fail`, `level: note` | 0 |
| the same, covered by an accepted waiver before its review date | `level` as above, with an accepted `suppression` | 0 |
| `retained`, `explicitly-retired` | `kind: pass` | 0 |
| `not-comparable`, `unresolved-omission`, `disputed`, `open-question` | `kind: review`, never a pass | 0 |

A decision sentence may carry a stable ID and severity, `Rule SET-1 (MUST): checkout publishes SettlementRequested.`; the ID is the SARIF `ruleId`. An accepted record may waive it for some paths, in one sentence: `Waives SET-1 for checkout/** until 2027-06-30, owned by team-checkout: the queue client ships in Q2.` After its review date the waiver has expired and the failure counts again. A waiver that matches no failing result, or names a rule no record states, is a `review` result: a stale exception would hide the next real one.

Rule forms md2 reads: interactions (`checkout publishes SettlementRequested`, `calls`, `consumes`, `no longer calls`), ownership (`is owned by`), configuration (`Each apps/*/package.json declares federation.name`, `<path> shares react with singleton and eager`) and imports: `apps/web/** does not import libs/db/**` (optionally `… except type-only imports`), `domain/** does not import packages express and typeorm` and its allowlist `domain/** may only import packages zod and node:*` (a declared package by name, subpaths included; `*` is one segment, as in `@nestjs/*` or `node:*`), `src/** does not import dev dependencies` (a package the nearest package.json declaring it lists only under `devDependencies`, #216), `apps/admin/** may only import libs/ui/** and libs/log/**`, `libs/db/** is imported only by libs/db-client/**`, `apps/** does not reach libs/db/**` (through any number of imports), `Each libs/* is imported only through its index.ts`, `Each apps/* is independent`, `Layers, top to bottom: apps/**, domain/**, libs/**`, and `Each pkgs/* is free of import cycles`. Any import rule may end with `, ignoring **/test/** and **/*.spec.ts`: a matching file takes no part in that rule, as importer, target or step of a walk (#214). An import rule fails once per importing file and target, citing each import's line. The target is a module, a layer or the rule's object (#178). It holds only over files whose imports Proofmesh read in full; any other matching file is `review`. The [support matrix](docs/support-matrix-artifacts.md) lists the details.

Try it on your own repository, with decision records in `docs/adr/`:

```sh
archintel check --repo . [--adr-dir docs/adr] [--mappings mappings.json] [--format sarif|facts|rules] [--out <file|dir>]
```

This is local single-user mode ([ADR-012](docs/adrs/012-local-single-user-mode.md)):
- It checks the checkout's HEAD commit against its own accepted records, as the only principal, through the same authorized path as a governed run.
- It needs no token and no network. The ledger is temporary and deleted afterwards, and nothing is served.
- Uncommitted changes are reported, not checked. With `--worktree` they are checked too, as a commit archintel makes on HEAD without touching the checkout, labelled `<repo>@<HEAD>+worktree` (#200). `--proofmesh-data <dir>` keeps Proofmesh's index in a directory you own, so a second run on the checkout indexes only what changed (#205).
- The SARIF names `local/<repo>` and the commit, so a local result cannot pass for a governed one.
- It refuses a shared ledger.

Decision records may live in the repository next to the code. Name the directory as the scenario's target, `"target": {"instance": "<baseline instance>", "page": "<repo>:docs/adr", "version": "<baseline ref>"}`. Every accepted record in it at that commit is then part of the target, under the repository's own grant.

To start from what already holds, draft rules from the import graph (#191):

```sh
archintel suggest --repo . --modules 'src/*' [--out docs/adr/015-draft.md]
```

It writes a `status: proposed` decision record. Its Decision section lists the rules that hold at HEAD: `Each src/* is free of import cycles`, `Each src/* is independent`, `src/** does not import dev dependencies` (#216), and for each module `src/<m>/** is imported only by …` and `src/<m>/** may only import packages …` (the packages it uses today, built-ins as `node:*`, #209). Importers outside the modules are named by their top-level directory, such as `tests/**`. Each sentence is read by md2 and checked by the same code `check` uses, and kept only when every row passes. A candidate that a cycle breaks, or that a file read only in part leaves open, is listed under "Not suggested" with the reason. A draft is no rule: it says what is, not what should be. Keep the sentences that state a decision, add IDs and severities, and accept the record.

To adopt rules on a codebase that already breaks some, ratchet: `--baseline-sarif previous.sarif --fail-on new`. Each result gets a SARIF `baselineState` against the previous run of the same source and target (`new`, `unchanged`, `updated`, or `absent` for a violation since fixed). Only a new or changed due MUST failure exits 1. Results are matched by a fingerprint of the rule and the row's subject (`archintel/v2`), never by line numbers. A baseline written before #178 has only `archintel/v1` fingerprints and is refused; run check on the baseline again.

A rule's SARIF `help`, and its rules file, carry the decision record's Consequences section, so a reviewer sees why the rule exists.

Each rule also gets a baseline status: `holds` (every row passes), `aspirational` (the source breaks it, so it states a target, not the code), `waived` (it breaks only where a live waiver allows) or `unverifiable` (some file could not be decided). Two more outputs carry it:

- `--format facts`: one JSON fact per rule for a scorecard, `pass`, `fail` or `unknown` (never counted as a pass), with its evidence handles.
- `--format rules --out .claude/rules/archintel`: one path-scoped Claude Code rules file per rule, with `paths:` from the rule's glob or the directories of the code it cites, the rule as the decision record states it, its status and the cited lines. A rule with no path is left out, never written without `paths`. The directory is replaced as a whole and must be one `archintel` created.

```sh
node src/cli.ts check --ledger l --authority fixtures/checkout/authority.json --principal reviewer --out archintel.sarif
node src/cli.ts check --ledger l --authority fixtures/checkout/authority.json --principal reviewer --format rules --out .claude/rules/archintel
```

Recipes for CI, coding agents, an agent factory, refactoring proofs and scorecards: [`docs/recipes.md`](docs/recipes.md).

## Dogfooding

Proofmesh and the memory plugin are used here and their gaps are fixed upstream, not worked around: [Proofmesh feedback](docs/proofmesh-feedback.md), [memory feedback](docs/memory-plugin-feedback.md). Unknot pattern cards are vendored read-only in `vendor/unknot`. archintel checks this repository against its own layering, [ADR-013](docs/adrs/013-own-layering.md) and [ADR-014](docs/adrs/014-no-module-cycles.md), in CI. Only new violations fail a pull request.

## Evidence ledger

Ingestion writes to a durable ledger, and every query reads from it. There are two modes with the same schema and behavior:

- **Local**: `--ledger <dir>`. One `node:sqlite` file per tenant; used by the demo and the tests.
- **Server**: `--ledger postgres://…`. PostgreSQL with forced row-level security. Tables are owned by the migration role. The application role (`archintel_app`) can only `SELECT` and `INSERT`, plus `UPDATE` on mutable markers; it cannot `DELETE`.

```sh
node src/cli.ts migrate --admin-url postgres://owner@db/archintel                  # release step, owning role
node src/cli.ts ingest-fixture --ledger postgres://app@db/archintel                # worker step
node src/cli.ts review --ledger postgres://app@db/archintel --authority fixtures/checkout/authority.json --principal reviewer --out build/review
```

Revisions, spans and claims are immutable, and writes are idempotent. Every claim records its lineage. Set `ARCHINTEL_PG_URL` to a scratch database's superuser URL to run the server-mode tests locally; CI always runs them.

## Ingestion worker

The worker syncs one source scope through the connector port (`src/connectors/port.ts`) into the ledger. M2 runs it against the fixture connector (the synthetic Git repository and wiki export as a change feed); live connectors are features 007 and 008.

```sh
node src/cli.ts worker run --ledger build/ledger --scope git-a                     # backfill, then an incremental pass
node src/cli.ts worker run --ledger build/ledger --scope wiki-a --phase reconcile  # full scoped scan
```

- Each page commits its rows, lineage, item heads, job state and cursor in one ledger transaction. If the worker is killed it resumes from the stored cursor, and replaying a page changes nothing.
- A head only moves forward: an older revision arriving late is stored as history and never replaces a newer one.
- Transient errors (429, timeout) are retried at most 5 times. Retries use exponential backoff with seeded jitter, honor Retry-After and stop at the job deadline. An item that still fails is quarantined on its own (handle and error class only), and coverage is published as `partial` with the reason.
- A 403 is never retried. The item is hidden, not marked deleted. Revocations and deletes in a page are committed before any content in that page is read.
- An expired cursor restarts from the last durable watermark (less a 2-minute overlap).
- Reconciliation hides items missing from a **complete** scan pending confirmation. A partial or truncated scan never hides or deletes anything. Only an authoritative delete marks an item deleted.
- A wiki rename keeps the page's identity. A Git rename becomes a `proposed` link for review. A page that moves to another scope is hidden until a fresh permission decision, because its stored parent is immutable.

Worker state lives in the ledger tables `job`, `quarantine` and `coverage`.

## Deploy

One image serves the worker and query steps (ADR-010). It is distroless (no shell), runs as `nonroot`, and works with a read-only root filesystem: it writes only to `/tmp` and `/data`. Proofmesh is built inside it from the pinned commit.

```sh
docker build -t archintel .
docker run --rm --read-only --tmpfs /tmp --network none --cap-drop ALL -v archintel-data:/data archintel   # demo packet → /data/review
```

Local pilot with PostgreSQL (synthetic fixture only). A one-shot `migrate` service holds the owning role. The `worker` and `review` services log in as `archintel_svc`, a member of the non-owner `archintel_app` role. All services sit on an `internal` network with no egress:

```sh
export POSTGRES_PASSWORD=… ARCHINTEL_OWNER_PASSWORD=… ARCHINTEL_APP_PASSWORD=…
docker compose up --build
```

Operations: [runbooks](docs/runbooks/README.md), backups and the restore drill (`node scripts/backup.ts drill`), the load test (`node scripts/load.ts`, writes `build/load-report.json`), and process metrics for the HTTP server (`metricsText()` in `src/ops/metrics.ts`). CI also runs a secret scan, a dependency audit, a licence allowlist and an SBOM. It diffs the demo packet against `tests/golden/review/`. After an intentional output change, regenerate the golden with `npm run demo && rm -rf tests/golden/review && cp -R build/review tests/golden/review`. No live deployment exists: a named service owner and an escalation rota are prerequisites.

## Release report

Requirement status is generated from the test run, not edited by hand. [`docs/requirements.json`](docs/requirements.json) maps each requirement row of [`docs/traceability.md`](docs/traceability.md) to the test files (optionally narrowed by a test-name pattern) that evidence it, with its evidence ceiling and its open blockers, each with an owner and a link. The generator reads Node's JUnit test output:

```sh
npm run test:report            # the full suite, also writing build/test-results.xml
npm run demo                   # optional: records the demo packet's versions in the report
node scripts/release-report.ts # → build/release-report.md and build/release-report.json
```

Each row is **failed** if any of its tests failed, **blocked** or **not started** if none passed, **partial** if it has a blocker, a `mock-only` or `partial` ceiling, a skipped test or an evidence file with no tests, and **passed** otherwise. A row built only against recorded or synthetic responses (`mock-only`) never passes. A failure in a permission row (R7, privacy) fails the release whatever else passed. Sign-offs show `not recorded` until a human adds the record link to the map. The report names the commit, Node version, pinned Proofmesh commit, fixture and corpus digests and the demo packet's versions. CI's `check` job uploads it as the `release-report` artifact and adds it to the job summary. To close a blocker, remove it from the map in a reviewed change.

## Tracking

Each feature has a [Spec Kit](https://github.com/github/spec-kit) directory under `specs/NNN-name/` and GitHub issue #NNN, grouped by milestone (M1–M6). The project principles are in [`.specify/memory/constitution.md`](.specify/memory/constitution.md). M2 features (#2–#6) have `plan.md` and `tasks.md`; the other features have `spec.md` and a requirements checklist. Issues labeled `blocked` are waiting on credentials, approvals or an upstream fix, and stay unverified until it arrives.
