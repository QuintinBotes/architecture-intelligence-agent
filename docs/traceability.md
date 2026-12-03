# Requirements to decisions, milestones and acceptance tests

Use this matrix as the review checklist, not evidence that any tests have already passed. Product IDs live in `product-spec.md`; scenario IDs live in `evaluation.md`. An exit requires attached test results identifying the exact build, model/prompt tuple, policy, fixture and adapter version.

| Requirement | Design decision | Delivery milestone | Acceptance or release evidence |
|---|---|---|---|
| R1 Multi-source, pinned, resumable import | ADR-003, 005 | M1 simulation; M2 worker; M3 live | T01, T03, T09, T12; separately certify Cloud and Git; Data Center outside release |
| R2 Explain what runs and distinguish observation from declaration | ADR-003, 008 | M1, M4 | T02, T06; absent runtime evidence explicitly unknown |
| R3 Baseline/target comparison and conflicting sources | ADR-003 | M1, M2, M4 | T02, T03; scoped snapshots, both supported sides, no implicit retirement |
| R4 Dependencies and teams | ADR-003, 004, 006 | M2, M4 | T04, T07, T13 with hidden edges and cycles |
| R5 Options and quality tradeoffs | ADR-002, 009 | M4 | T05, T08; include no-change option, constraints and disqualifiers |
| R6 Local proposal, ADR and editable views only | ADR-002, 007, 008 | M1, M4 | T06, T11; network/action log shows no source mutations; all ADRs Proposed |
| R7 Least privilege across all products | ADR-005, 006, 007, 010 | M1 simulation; M2, M3, M5 | T07, T11, T12, T13; inspect outgoing payloads and derived stores |
| R8 Open-world catalog, hybrid/custom/unknown | ADR-009 | M4 | T08; independent D/E/R release reports and reviewed pack fixtures |
| R9 Bounded failure, operations and recoverability | ADR-002, 005, 007, 010 | M2, M5 | T01, T09, T12, restore drill, capacity/cost report |
| R10 Evaluated retrieval upgrades | ADR-001, 004 | M4 comparison, M6 conditional | T10, paired recall and latency report, no security regression |
| R11 Claude Code integration parity | ADR-002, 006, 008 | M5 optional | T14 plus T07/T13 through client |
| Investment and procurement | ADR-001, 010 | M0, M5 | Manual and incumbent trial, three-year cost and sign-off |
| Privacy, retention and residency approval | ADR-006, 007, 010 | Before M3 or any private egress | Signed data-flow review, T07/T11/T12 and backup purge evidence |

No P0 delivery claim may be closed solely by a mock if real source behavior is part of the requirement. Mark rows not applicable, blocked, failed or passed with explanation; permission failures are never waived by good search scores.

## Delivery status (updated 2026-12-03)

Build: working tree of this repository, Proofmesh `75319ada` (store 0.19 stale dist and 0.20 pinned build), no model, policy `FixtureAuthority`, fixture `fixtures/checkout`. Evidence: `npm test` 22/22 passing on both Proofmesh builds; `npm run demo` output in `build/review/`.

| Requirement | Status | Evidence or blocker |
|---|---|---|
| R1 import | **M1 simulation passed** (pinned commit, versioned wiki export, extractor integrity). Durable ledger (local and PostgreSQL with RLS, idempotent, immutable, lineage): **M2 passed** (#2, `tests/ledger.test.ts`). Resumable worker: **M2 passed on the fixture connector** (#3: atomic page commit, kill-at-every-checkpoint equals an uninterrupted run, forward-only heads, rename/move/delete without false retirement; `tests/worker.crash.test.ts`, `tests/worker.changes.test.ts`). Live sync: not started (M3). | `tests/m1.test.ts` citations, determinism; `tests/proofmesh-contract.test.ts`. Live: blocked on credentials and source-owner approval. |
| R1 (wiki export, #10) | **M2 passed**: governed export audience (`archintel-wiki-export/2`, grant and audience must both allow; ungoverned pages unavailable), reader refusals (format, path escape, symlink, duplicate, non-UTF-8), oversize flagged not truncated | `tests/wiki-export.test.ts`, `fixtures/wiki-audience/`. Native MediaWiki deferred to M6 (#24). |
| R2 observed vs declared, runtime unknown | **M1 passed** | "absent runtime evidence" test; verdict text "not proven noncompliance". |
| R3 baseline/target, conflicts, aliases | **M1 passed** for one scenario; reviewed alias mapping only | "candidate interaction change", "results follow the inputs" tests. Source-backed catalog IDs blocked on [proofmesh#903](https://github.com/QuintinBotes/proofmesh/issues/903). |
| R4 dependencies and teams | **Partial**: ≤2-hop visible consumer paths pass; owners shown only when declared. `impactPaths` (in/out, predicate filter, maxHops ≤2, cycle guard, inferred paths labeled) over the authorized view: **M2 passed** (#6) | "two principals" test; `tests/retrieval.paths.test.ts` (T04: denied-node path absent with no hint, cycle, ≤2 hops); `tests/retrieval.noninterference.test.ts` (T13 paths). Catalog ownership blocked on proofmesh#903. |
| R5 options | **Partial**: no-change + alternatives, missing constraints requested, catalog descriptions cited | Options derived from visible gap rows only. Constraint input and T05 cases: M4. |
| R6 local packet, no external writes | **M1 passed** | Seven files; command allowlist; query step under network-denied permission. |
| R7 least privilege | **M1 simulation passed**: revocation before render, noninterference with hidden page present/absent, outage fail-closed, inert injections. **M2 policy broker passed** (#5): signed-token authentication (negative matrix incl. `alg: none`, wrong iss/aud, expiry with bounded skew), tenant from issuer, identity by issuer + subject never email, per-purpose live decisions with epoch (unknown = deny), denied ≡ nonexistent publicly (T13), allowlisted HMAC-handle audit with no canary leak (T11) | `tests/policy.token.test.ts`, `tests/policy.broker.test.ts`, `tests/policy.audit.test.ts`, `audit_event` cases in `tests/ledger.test.ts`; synthetic IdP `fixtures/checkout/idp/`. Real OIDC and delegated source checks blocked on IAM approval (M3); audit retention purge not built. Wiki export audience (#10): grant and governed audience must both allow; ungoverned export denied for every purpose; two-audience fixture shows zero disclosure to non-members (SC-001, `tests/wiki-export.test.ts`, `fixtures/wiki-audience/`). |
| R8 open-world catalog | **Partial (#11)**: independent D/E/R gates in `catalog/gates.json`; promotion check (five fixture kinds; detect enable needs ≥20 held-out predictions at ≥90% precision); publish-subscribe detector `experimental`, zero forced matches on its T08 fixtures; custom packs validated against the card schema, describe-only; `archintel catalog report`. No detector `enabled` (no held-out set); recommend gates all disabled; other starter detectors not started. | `tests/catalog.test.ts`, `fixtures/patterns/`. Card schema's external `$ref`s are not vendored, so those fields are unchecked. |
| R9 bounded failure, ops | **Partial**: worker failure handling **M2 passed on the fixture connector** (#3): at most 5 retries with seeded backoff, Retry-After and job deadline; per-item quarantine; partial coverage; 403 hides and is never retried; expired cursor restarts from the watermark; partial scans never infer absence | `tests/worker.faults.test.ts`, `tests/worker.retry.test.ts`. Operations, restore drill and capacity: M5. |
| R10 evaluated retrieval upgrades | **Baseline recorded** (#6): `queryEvidence` is in-process BM25 over the authorized view; no embeddings, vector or graph store | `tests/retrieval.baseline.test.ts` writes recall@10, MRR and cold/warm latency (hidden present vs absent) to `build/eval/retrieval-baseline.json`. The 9 fixture questions in `fixtures/checkout/questions.json` saturate (recall@10 = MRR = 1), so a real comparison needs the larger gold set (feature 013, M4). |
| R11 | Not started | M5. |
| Evaluation harness (013, all gates) | **Partial**: deterministic gates run on a 12-case seed corpus (6 dev, 6 held-out, 4 synthetic systems); dev and held-out pass, no release block. Retrieval, semantic support, pattern quality, interactivity/cost and human value report `not run`. | `tests/eval.test.ts`; `archintel eval run --corpus eval/corpus/v1 --split dev` in CI (exit 1 when blocked). Pilot target (120 questions, 12 systems), FR-004 repeats and sealed held-out storage: not started. Gold accepts the settlement ownership open-question until proofmesh#903. |

Discrepancy recorded: the build brief calls the specification "approved"; `docs/README.md` and every ADR say Proposed. Treated as Proposed (safer reading). No live source, model or external write has been used.
