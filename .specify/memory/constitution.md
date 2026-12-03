# Architecture Intelligence Agent Constitution

<!--
Sync Impact Report
- Version: template → 1.0.0 (initial ratification)
- Principles added: I–VIII (all new)
- Sections added: Security and Data Constraints, Delivery Workflow and Gates, Governance
- Templates: plan-template.md Constitution Check reads these principles (no edit needed);
  spec/tasks templates unchanged.
- Deferred: none
-->

## Core Principles

### I. Read-Only Toward Every External System (NON-NEGOTIABLE)

The agent reads sources; it never writes to them. No connector, workflow, client or model may
create, edit, publish, merge, comment on or delete anything upstream, and no feature may grant
itself that capability. Outputs are local, editable files a human chooses to use. Proposed ADRs
stay `status: proposed`; a human accepts or rejects them outside the product. Source code is
analyzed as inert bytes at pinned revisions: no checkout, hooks, builds, imports or execution.

### II. Evidence First, Kinds Kept Apart

Every factual statement in any output resolves to an authorized evidence span (pinned revision,
selector, computed digest) or to premise claims that do. Claims carry their kind (observed,
declared, inferred, proposed) separately from state (current, target, transition), environment
and effective time. Source evidence never becomes a production claim without approved runtime
evidence. Conflicting sources are kept side by side; absence of evidence is reported as unknown,
never as absence of the thing.

### III. Authorize Before Anything Leaves the Broker (NON-NEGOTIABLE)

A live source authority decides, per principal and purpose (retrieve, cite, export,
send-to-model), what each request may see. Scoring, counting, traversal, synthesis and rendering
run only on the authorized view, and a claim is visible only when all of its evidence and premises
are. Authorization is rechecked immediately before output; on revocation, unknown answers or
outage the result is recomputed from still-authorized inputs or fails closed. Denied and
nonexistent look identical. Any unauthorized disclosure blocks release regardless of other scores.

### IV. No Model Egress by Default

The product works end to end with no model. Sending any span to a provider requires an approved
processor, region, purpose and classification (ADR-007) and is off until that approval exists.
A model, when enabled, receives only approved spans and opaque handles, has no tools, and its
output is validated against handles and claim rules with a deterministic fallback.

### V. Deterministic and Replayable

The same inputs, versions and clock give byte-identical outputs. Snapshots pin revisions;
manifests record input digests and every parser, rule, catalog, policy and schema version.
Ordering is stable, newlines are normalized, and IDs are derived, not random.

### VI. Test First, Against Real Behavior

Each requirement is accepted by a test that fails before the change and names the evaluation
case (T01–T14) or product requirement (R1–R11) it covers. Security properties are tested
negatively (hidden present vs absent, revoked mid-request, outage, second tenant reusing IDs).
A mock may simulate a source, but no P0 claim about real source behavior closes on a mock alone.
"Not tested" and "blocked" are valid statuses; shipping untested support is not.

### VII. Reuse Upstream, Fix Upstream

Use Proofmesh for code and IaC facts, Unknot cards for the pattern catalog and the documented
Utopia schema ideas, as ADR-011 records. When an upstream tool lacks a capability, file an issue
in that project and leave a contract test that flips when it is fixed; do not build a workaround
here. Upstream tools run read-only and with execution disabled.

### VIII. Simplicity and Bounded Work

Choose the smallest design that passes the gates: standard library before dependencies, lexical
plus bounded typed edges before vector or graph stores (ADR-004 triggers), CLI before services.
Every loop, traversal, retry and input has an explicit bound (hops ≤2, retries ≤5, text ≤1 MiB
in pilot). Deferred items are named, not half-built.

## Security and Data Constraints

- Tenant isolation is established before any query; caller-supplied tenant is never authority.
  Identities join on issuer + immutable subject, never email.
- Secrets are denied at intake; synthetic canaries must not appear in any store, log or output.
- Logs and audit events carry pseudonymous handles and error classes, never questions, snippets,
  titles, prompts or evidence bodies.
- Revoke and delete propagate through lineage to every derived store; restored backups are fenced
  until tombstones replay. Retention defaults follow `docs/security-and-privacy.md`.
- Live sources, real identities and private data require recorded approval from the source owner,
  IAM/security and the data owner before use. Missing credentials or approvals are recorded as
  blockers; blocked requirements are never marked verified.
- The public repository holds only synthetic fixtures and reserved `.test` domains: no company
  names, internal hosts, credentials or real records.

## Delivery Workflow and Gates

- Work proceeds by milestone (M1–M6 in `docs/implementation-plan.md`); each feature has a Spec Kit
  directory under `specs/` and a tracking issue.
- Every change passes typecheck, the full test suite (both supported Proofmesh builds) and the
  deterministic demo in CI before it merges to `main` through a pull request.
- `docs/traceability.md` records each requirement as passed, partial, blocked, failed or not
  started, with the exact build, fixture and versions as evidence.
- Changes to policy, connectors or egress need a security review; ADR changes need an ADR.

## Governance

This constitution supersedes conflicting practice in this repository. Amendments are made by pull
request that states the change, bumps the version (MAJOR for removed or redefined principles,
MINOR for added principles or sections, PATCH for wording) and updates dependent templates. Every
plan runs the Constitution Check; a violation is either fixed or justified in the plan's
Complexity Tracking table. Runtime guidance lives in `README.md` and `docs/`.

**Version**: 1.0.0 | **Ratified**: 2026-12-03 | **Last Amended**: 2026-12-03
