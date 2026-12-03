# Architecture Intelligence Agent

A read-only, permission-aware architecture analyst. It turns pinned source evidence into review packets (current and target views, a gap ledger, a proposal and a Proposed ADR) where every factual statement resolves to an authorized evidence span. Design: [`docs/`](docs/README.md). Toolchain and reuse: [ADR-011](docs/adrs/011-toolchain-and-reuse.md).

Status: **M1 (offline evidence-to-gap slice) passes.** Later milestones are in progress; see [traceability](docs/traceability.md). Nothing here is approved for live data.

## Quickstart (synthetic data, no network at query time)

Requires Node 22.18+, git, pnpm 10.

```sh
npm ci
./scripts/install-proofmesh.sh            # pinned code-fact extractor, built from source
export ARCHINTEL_PROOFMESH=$PWD/.tools/proofmesh/packages/proofmesh/bin/proofmesh.mjs
npm run demo                              # writes build/review/
npm test                                  # M1 acceptance + Proofmesh contract tests
```

`npm run demo` builds a deterministic synthetic Git repository and wiki export from `fixtures/checkout`, extracts facts with Proofmesh (no execution of analyzed code), and writes, for principal `reviewer`:

| File | Contents |
|---|---|
| `baseline.mmd`, `target.mmd` | Paired Mermaid views; every edge names its evidence class and handles |
| `gaps.json` | Gap rows, impact paths and every claim with premises |
| `citations.json` | Evidence handles → source, pinned revision, selector, quote digest |
| `proposal.md`, `adr-proposed.md` | Draft proposal and MADR-style Proposed ADR |
| `manifest.json` | Versions, input digest, file digests, export notice |

Try `--principal sre` (sees a restricted note) or `--principal guest` (no export right: nothing is written).

Split worker and query steps: `node src/cli.ts ingest-fixture --ledger l.json`, then `node src/cli.ts review --ledger l.json --authority fixtures/checkout/authority.json --principal reviewer --out out/`, or search authorized evidence with `node src/cli.ts query --ledger l.json --authority fixtures/checkout/authority.json --principal reviewer --concern "settlement interaction"` (query steps spawn nothing; the review step spawns nothing and runs under Node's network-denied permission model in tests).
The query step also accepts a signed token instead of a fixture principal name: `--token <file> --jwks fixtures/checkout/idp/jwks.json` (synthetic test-only IdP, see `fixtures/checkout/idp/README.md`).

## Dogfooding

Proofmesh and the memory plugin are used here and their gaps are fixed upstream, not worked around: [Proofmesh feedback](docs/proofmesh-feedback.md), [memory feedback](docs/memory-plugin-feedback.md). Unknot pattern cards are vendored read-only in `vendor/unknot`.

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

## Tracking

Each feature has a [Spec Kit](https://github.com/github/spec-kit) directory under `specs/NNN-name/` and GitHub issue #NNN, grouped by milestone (M1–M6). The project principles are in [`.specify/memory/constitution.md`](.specify/memory/constitution.md). M2 features (#2–#6) have `plan.md` and `tasks.md`; the other features have `spec.md` and a requirements checklist. Issues labeled `blocked` are waiting on credentials, approvals or an upstream fix, and stay unverified until it arrives.
