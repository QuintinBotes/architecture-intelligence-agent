---
id: ADR-013
status: accepted
---
# ADR-013 | This repository's own layering

Accepted by the owner on 2026-12-09 (#161). Checked in CI by `archintel check --repo . --adr-dir docs/adrs` (ADR-012) with a ratchet (#147): existing findings are reported, and only a new one fails a pull request.

## Context

The interfaces must reach data only through the typed service, and the extractors must stay independent of the workflows that use them. A trial check found the ledger importing the audit log and the ingest types. That is tolerated for now, and the SHOULD rule below tracks it.

## Decision

Rule L-1 (MUST): `src/interfaces/**` does not import `src/ledger/**`.
Rule L-2 (MUST): `src/extract/**` does not import `src/workflows/**`.
Rule L-3 (SHOULD): `src/ledger/**` may only import `src/model.ts`, `src/util.ts` and `src/purge/**`.

## Consequences

An HTTP or MCP change cannot bypass the service's authorization by opening the ledger directly. Extractors can be tested and reused without the workflows.
