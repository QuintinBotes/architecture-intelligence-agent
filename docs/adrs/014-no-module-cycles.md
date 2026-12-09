---
id: ADR-014
status: accepted
---
# ADR-014 | No import cycles between top-level modules

Accepted by the owner on 2026-12-09 (#161). The one cycle known at acceptance, between `src/ledger` and `src/purge`, was removed in #164 by moving the tombstone log into the ledger. The target date stays as recorded.

## Decision

Rule L-4 (MUST): Each `src/*` is free of import cycles.
Target date: 2027-Q1.

## Consequences

Each module can be understood, tested and replaced on its own. Shared code moves to the module both depend on, not into either of them.
