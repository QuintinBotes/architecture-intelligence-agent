---
description: "Task list for 016-deployment-and-operations"
---

# Tasks: Deployment and Operations

**Input**: [plan.md](plan.md), [spec.md](spec.md) · **Issue**: #16

**Tests**: Required where logic exists; written first.

## Phase 1: Setup

- [x] T001 Commit the golden demo packet `tests/golden/review/` from `npm run demo` (pinned Proofmesh build, store 0.20)

## Phase 2: User Story 1 - Safe release pipeline (P1) 🎯 MVP

- [x] T002 [US1] Test: licence SPDX expressions and installed packages (`tests/ops.licences.test.ts`)
- [x] T003 [US1] Implement `scripts/check-licences.ts` (allowlist, no new dependency)
- [x] T004 [US1] Extend the `check` job in `.github/workflows/ci.yml`: gitleaks 8.30.1 over full history (checksum-verified), `npm audit --omit=dev --audit-level=high`, licence allowlist, CycloneDX SBOM artifact, `diff -r tests/golden/review build/review`; pin all actions by commit SHA
- [x] T005 [US1] Add the `container` job: build, non-root check, read-only networkless demo diffed against the golden
- [x] T006 [US1] Verify locally that the secret scan fails on a fake AWS key (exit 1) and passes on the repository history

## Phase 3: User Story 2 - Hardened runtime (P1)

- [x] T007 [US2] Multi-stage `Dockerfile`: Proofmesh via `scripts/install-proofmesh.sh`, `npm ci --omit=dev`, distroless Node 24 runtime pinned by digest, user `nonroot`, writes only to `/tmp` and `/data`; `.dockerignore`
- [x] T008 [US2] Verify `docker run --read-only --tmpfs /tmp --network none --cap-drop ALL` produces a packet byte-identical to the golden
- [x] T009 [US2] `compose.yaml` + `deploy/postgres-init.sh`: one-shot `migrate` as `archintel_owner`, `worker` and `review` as `archintel_svc` (member of `archintel_app`), `internal` network (egress denied), passwords via `PGPASSWORD`; verify the pilot packet equals the golden

## Phase 4: User Story 3 - Observability, restore and capacity (P2)

- [x] T010 [US3] Test: counters, histogram, ID-shaped error codes not used as labels, canary and evidence text absent from metrics and logs, log keys within `AUDIT_FIELDS` (`tests/ops.metrics.test.ts`)
- [x] T011 [US3] Implement `src/ops/metrics.ts` (`timed`, `countFallback`, `metricsText`, `logLine`); wrap `reviewPacket` and `queryEvidence`; count authorization-changed recomputes as fallbacks
- [x] T012 [US3] Test: restore drill into an isolated directory and a separate database keeps schema version, corpus, run, audit and forced RLS (`tests/ops.backup.test.ts`)
- [x] T013 [US3] Implement `scripts/backup.ts` (backup/restore local and Postgres, `drill` → `build/restore-drill.json`)
- [x] T014 [US3] Implement `scripts/load.ts` (10 clients, 100 mixed tasks → `build/load-report.json`); fix the `database is locked` failures it found in `src/ledger/sqlite.ts` (`busy_timeout`, `BEGIN IMMEDIATE` for the open-time migration)
- [x] T015 [US3] Runbooks in `docs/runbooks/` (source outage, stalled backfill, deletion/access incident, provider degradation, backup/restore) using real commands

## Phase 5: Polish

- [x] T016 [P] README "Deploy" section; `docs/traceability.md` R9 row
- [ ] T017 Release-candidate gates (sealed eval suite, security sign-off record): needs features 013 and a named release owner
- [ ] T018 Dashboard (freshness, revocation queue, cost, eval status): needs the HTTP server (015) to serve `metricsText()` and a monitoring stack chosen by the platform owner
- [ ] T019 Live pilot: blocked on a named service owner and escalation rota

## Dependencies

T001 blocks T004/T005/T008. T010 blocks T011; T012 blocks T013. Revocation replay on restore
depends on feature 004's tombstone log (manual list until then).
