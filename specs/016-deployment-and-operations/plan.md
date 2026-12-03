# Implementation Plan: Deployment and Operations

**Branch**: `feat/016-deployment-ops` | **Date**: 2026-12-03 | **Spec**: [spec.md](spec.md) | **Issue**: #16

## Summary

Package the existing CLI as one hardened container image for both worker and query steps, add
the PR gates `docs/operations.md` lists that CI lacks (secret scan, dependency audit, licence
allowlist, SBOM, deterministic packet diff, container build), add process-local metrics and
allowlisted structured logs on the review and query paths, backup/restore scripts with a restore
drill, runbooks, and a load test that records latency, cost and storage on the synthetic fixture.
Nothing here is a live deployment: there is no named service owner yet (spec Assumptions).

## Technical Context

**Language/Version**: TypeScript on Node ≥22.18 (image: Node 24, distroless).
**Primary Dependencies**: none new. `pg` (existing); `node:sqlite` for `VACUUM INTO` backups.
Tooling outside npm: Docker, `pg_dump`/`pg_restore` from the pinned `postgres:16-alpine` image
(a PATH client of another major version writes settings the server rejects), gitleaks CLI 8.30.1
in CI (checksum-verified).
**Storage**: unchanged ledger schema (version 1). Local backup = one self-contained `.db` per
tenant; Postgres backup = custom-format dump.
**Testing**: `node:test`. New: `tests/ops.metrics.test.ts`, `tests/ops.backup.test.ts`,
`tests/ops.licences.test.ts`; CI golden diff `tests/golden/review/` and container job.
**Target Platform**: Linux container (amd64 in CI, arm64 locally); local pilot via `compose.yaml`.
**Constraints**: non-root, read-only root filesystem (writes only to `/tmp` tmpfs and `/data`),
no shell in the runtime image, networkless demo, egress denied in the pilot network; query and
worker roles hold no owner credentials; no item/subject IDs as metric labels.
**Scale/Scope**: fixture only (8 items, 9 revisions). The 50,000-revision envelope is not tested.

## Constitution Check

| Principle | Gate | Status |
|---|---|---|
| I Read-only | Container and scripts only read sources; backups read the ledger | Pass |
| II Evidence first | Packets unchanged; golden diff guards bytes | Pass |
| III Authorize first | Metrics wrap `reviewPacket`/`queryEvidence` without changing authorization; labels carry no IDs | Pass |
| IV No egress | Demo runs with `--network none`; pilot network `internal: true`; cost report shows model $0 | Pass |
| V Deterministic | Golden packet committed; container output byte-identical to host output | Pass |
| VI Test first | Metrics canary, licence and restore-drill tests written before the modules | Pass |
| VII Reuse upstream | Proofmesh built by the pinned installer inside the image; no workaround | Pass |
| VIII Simplicity | No new npm dependency; in-memory metrics, no exporter library; scripts over services | Pass |

Security constraints: canaries asserted absent from metrics and logs; the migration role is used
only by the one-shot `migrate` service; passwords reach libpq via `PGPASSWORD`, never argv.

## Project Structure

```text
Dockerfile                    # build stages: Proofmesh (pinned installer), npm ci --omit=dev; distroless runtime
.dockerignore
compose.yaml                  # db, migrate (owner role), worker + review (app role), internal network
deploy/postgres-init.sh       # creates archintel_owner, archintel_app, archintel_svc on first boot
.github/workflows/ci.yml      # check: + secret scan, audit, licences, SBOM, golden diff; container job
src/ops/metrics.ts            # counters, histogram, Prometheus text, allowlisted log line
src/packet.ts                 # reviewPacket timed (2 lines)
src/retrieval/lexical.ts      # queryEvidence timed (2 lines)
src/ledger/sqlite.ts          # busy_timeout + BEGIN IMMEDIATE: concurrent processes (found by load test)
scripts/backup.ts             # backup/restore local and Postgres; drill → build/restore-drill.json
scripts/check-licences.ts     # licence allowlist over node_modules
scripts/load.ts               # 10 clients × 100 tasks → build/load-report.json
tests/golden/review/          # committed demo packet
tests/ops.*.test.ts
docs/runbooks/                # five runbooks + index
```

**Structure Decision**: operational code lives in `src/ops/` (runtime) and `scripts/` (operator
tools); the CLI is unchanged, so `metricsText()` is exposed as a function for the HTTP server
(feature 015) rather than a command whose fresh process would always print zeros.

## Complexity Tracking

| Violation | Why Needed | Simpler Alternative Rejected Because |
|---|---|---|
| git and coreutils `env` copied into the distroless image | The worker step builds the fixture repo with git and launches Proofmesh (`#!/usr/bin/env node`) | A Debian slim runtime would ship a shell and package manager |
