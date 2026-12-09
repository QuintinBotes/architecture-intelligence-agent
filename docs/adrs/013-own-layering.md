---
id: ADR-013
status: accepted
---
# ADR-013 | This repository's own layering

Accepted by the owner on 2026-12-09 (#161). Checked in CI by `archintel check --repo . --adr-dir docs/adrs` (ADR-012) with a ratchet (#147): existing findings are reported, and only a new one fails a pull request.

## Context

The interfaces must reach data only through the typed service, and the extractors must stay independent of the workflows that use them. A trial check found the ledger importing the audit log and the ingest types. The SHOULD rule below tracked that until the shared types moved into `src/model.ts`. L-5, added by the owner on 2026-12-09, names everything that may open the ledger. The interfaces and workflows reach it only through the service. L-6, added by the owner on 2026-12-09 from an `archintel suggest` draft (#209), holds the ledger to the packages it used then: Node built-ins and the PostgreSQL driver.

## Decision

Rule L-1 (MUST): `src/interfaces/**` does not import `src/ledger/**`.
Rule L-2 (MUST): `src/extract/**` does not import `src/workflows/**`.
Rule L-3 (SHOULD): `src/ledger/**` may only import `src/model.ts`, `src/util.ts` and `src/purge/**`.
Rule L-5 (MUST): `src/ledger/**` is imported only by `src/service.ts`, `src/cli.ts`, `src/demo.ts`, `src/purge/**`, `src/worker/**`, `scripts/**` and `tests/**`.
Rule L-6 (MUST): `src/ledger/**` may only import packages `node:*` and `pg`.

## Consequences

An HTTP or MCP change cannot bypass the service's authorization by opening the ledger directly. Extractors can be tested and reused without the workflows. A new runtime dependency in the ledger, such as an ORM or another driver, is a decision to record first, not a side effect of a change.
