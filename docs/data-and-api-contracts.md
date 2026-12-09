# Data and API contracts | v1 proposal

This is the normative logical contract, not production code. Internal IDs are tenant-scoped opaque strings; composite keys below specify uniqueness, not a string-concatenation algorithm. Never accept a caller-provided tenant as authorization.

## Records and invariants

| Type | Required fields and identity |
|---|---|
| Principal | `tenant, oidcIssuer, subject, sourceMappings[], policyEpoch`; issuer + immutable subject, never email as join key. |
| SourceItem | `id, tenant, instance, nativeId, kind, currentRevision?, parents[], lifecycle`; unique `(tenant,instance,nativeId)`; Git item native ID is repo ID + logical path, with moves linked separately. |
| Revision | `id, itemId, nativeRevision, capturedAt, authoredAt?, mediaType, bodyDigest, digestAlgorithm, parserVersion, classification, sourceLocator, coverage`; immutable bytes/metadata or explicit purge marker. |
| EvidenceSpan | `id, revisionId, selector, quoteDigest, sourceLocator, visibilityRef`; coordinates refer to canonical decoded source; keep raw-to-normalized mapping. Each span references exactly one revision. |
| Entity / edge | `entityId, tenant, namespace, externalKeys[], typeURI, aliases[], validity`; `edgeId, fromId, predicateURI, toId, env, validFrom?, validTo?, claimIds[]`. No ungrounded edge, dangling endpoint, cross-tenant join or unscoped inferred alias merge. |
| Claim | `id, tenant, kind, subject, predicate, object, state, env, asOf, evidenceIds[], premiseClaimIds[], limitations[], status, createdBy, extractorVersion, conflictsWith[]`; approval and implementation are different predicates. Proposal requires rationale/premises, not citations pretending it already exists. |
| Snapshot | `id, scope, state, effectiveAt, capturedAt, revisionIds[], coverageBySource, approvalRef?, policyVersion`; immutable manifest unless security deletion makes replay impossible. Mark `redacted_since_capture` without implying hidden content to unauthorized readers. |
| Gap / option | `gapId, baselineSnapshot, targetSnapshot, entityMappingRef?, classification, fromClaimIds[], toClaimIds[], unknowns[], reviewState`; `optionId, objectives[], hardConstraints[], alternatives[], tradeoffs[], assumptions[], validationPlan[], citedClaimIds[]`. |
| Provenance / packet | `derivation(inputIds[],outputId,transformVersion,runId)`; `packet(id,subjectBinding,snapshotIds[],claims[],gaps[],options[],views[],citations[],limitations[],policyEpoch,generatedAt,exportClass)`. All facts in views, labels and prose must resolve through lineage. |

Selectors: UTF-8 text with canonical LF, one-based inclusive lines; headings include occurrence index plus offsets; structured pointers cite original bytes. Evidence digests are computed, never invented by the model. Changed parser/normalization creates a new derivation. Preserve an immutable source-native locator plus an application resolver; when the upstream lacks a version-stable URL, cite page ID, revision, verified section and digest through a gated resolver rather than pretending a mutable page URL is permanent.

## Worked wire examples

Synthetic DTO projections; `x.test` is illustrative, digests and revision IDs abbreviated for legibility. Real DTOs carry full hashes and use an allowlisted resolver, not these URLs.

```json
{"sourceItem":{"id":"wiki-81","tenant":"t1","instance":"conf-a","nativeId":"81","kind":"page","parents":["space-pay"],"currentRevision":"w7","lifecycle":"active"},"revision":{"id":"w7","nativeRevision":"7","itemId":"wiki-81","capturedAt":"2026-12-03T08:00:00Z","mediaType":"text/markdown","bodyDigest":"sha256:abc…","digestAlgorithm":"sha256","parserVersion":"md1","classification":"internal","sourceLocator":"https://wiki.x.test/pages/81","coverage":"supported"},"span":{"id":"W1","revisionId":"w7","selector":{"heading":"Decision","occurrence":1,"lines":[8,10]},"quoteDigest":"sha256:def…","sourceLocator":"resolver:conf-a/81/7#Decision:1","visibilityRef":"conf-a:81@7"}}
```

```json
{"sourceItem":{"id":"file-12","tenant":"t1","instance":"git-a","nativeId":"42:checkout/pay.py","kind":"file","parents":["repo-42"],"currentRevision":"gA","lifecycle":"active"},"revision":{"id":"gA","nativeRevision":"commit-A","itemId":"file-12","capturedAt":"2026-12-03T08:01:00Z","mediaType":"text/x-python","bodyDigest":"sha256:123…","digestAlgorithm":"sha256","parserVersion":"py1","classification":"internal","sourceLocator":"https://git.x.test/acme/shop/blob/commit-A/checkout/pay.py","coverage":"supported"},"span":{"id":"C1","revisionId":"gA","selector":{"lines":[12,16]},"quoteDigest":"sha256:456…","sourceLocator":"resolver:git-a/42/commit-A/checkout/pay.py#L12-L16","visibilityRef":"git-a:42@commit-A"}}
```

Example claim: `k1 = (observed, checkout-source, contains-http-call, settlement, current, env=source-only, evidence=[C1])`. A separate inferred claim may state a possible dependency; neither entails a production event. `k2 = (declared, checkout, must-publish, SettlementRequested, target, env=production, evidence=[W1])`. Emit a candidate discrepancy referencing both claims, not a logical contradiction across unrelated scopes.

## Typed service and model ports

| Interface | Request → response | Failure contract |
|---|---|---|
| `queryEvidence` | `{concern,scope,snapshotId,query,limit≤12}` → authorized `{spanHandle,locator,kind,scope,coverage}` records | Denied and nonexistent handles indistinguishable; unavailable authority yields no content |
| `compareSnapshots` | `{baselineId,targetId,scope,mappingVersion}` → typed gap rows and visible premise IDs | `SCOPE_MISMATCH`, `PARTIAL` or `AMBIGUOUS_MAPPING` never silently coerced |
| `impactPaths` | `{entityId,predicates[],direction,maxHops≤2}` → bounded visible paths with edge supports | No hidden path discovery through count, boundary nodes or truncation flags |
| `draftPacket` | `{workflow,snapshotIds,constraints,format,exportIntent}` → packet or abstention, review-required flag | `POLICY_BLOCK`, `BUDGET`, `INSUFFICIENT_EVIDENCE`, `UNAVAILABLE`; templates on synthesis failure |
| `resolveCitation` | `{opaqueHandle,purpose}` → authorized version/span or generic unavailable | Check actual requester, source, version and purpose again; no public capability URLs |
| `checkRules` | `{path?}` → each visible rule with its baseline status, due flag, governed paths and evidence handles (#152) | Same authorized view as `archintel check`; `unverifiable` makes the answer `partial`, never a pass |
| `synthesize` (private) | `{approvedSpanHandlesAndText,claimSchemaVersion,task,constraints}` → `{assertions:[{kind,text,premises,limitations}],options[],questions[]}` | Reject extra fields, unknown IDs, unsupported observed/runtime assertions; one bounded repair then deterministic fallback |

Bounded outputs: `queryEvidence` returns at most 12 hits, unique by locator and line range (the best-scoring span; ties by span ID; a section locator such as `#Decision:1` covers several lines, each its own hit) and at most 3 per revision unless no other revision's hit is left to fill a slot (#85); its `matched` counts every authorized matching span, and `truncated` is set when the cap left out a distinct locator, so collapsed duplicates alone are not truncation; `workflow ask` and `workflow history` return at most 50 entries per list (`sourceEvidence`, `declaredIntent`, `deployedBehavior.observations`, and for history `revisions`), in their deterministic order. Each reports `matched` (authorized entries before the cap) and `truncated` per list, keyed by list name (`observations` for deployed behavior), sets `partial` when any list is truncated, and cites only the returned entries. A review packet's `proposal.md` groups per-file limitations by reason with a count and three example paths; `limitations.json`, listed with its digest in `manifest.json`, holds the full list.

CLI is first. Later local HTTP or read-only MCP maps one-to-one to these operations; sync and administrative configuration are separate operator functions, unavailable to the model. Responses include `schemaVersion`, `requestId`, `asOf`, safe `coverage`, and `partial`; principal is injected from verified auth. On a forbidden/not-found direct lookup return identical public response; internal audit distinguishes them. Timeouts use safe retry hints without granting additional scope. Stable v1 enum values are never repurposed; namespace extension types, negotiate major versions, reject unknown security-critical fields, tolerate additive output metadata. Test migrations using previous golden fixtures and rollback readers before promoting new writers.
