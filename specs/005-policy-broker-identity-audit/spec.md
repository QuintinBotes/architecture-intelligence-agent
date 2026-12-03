# Feature Specification: Policy Broker, Identity Mapping and Audit Log

**Feature Branch**: `005-policy-broker-identity-audit`

**Created**: 2026-12-03

**Status**: Draft

**Milestone**: M2 · **Requirements**: R7, R9 · **Eval cases**: T07, T11, T13

**Input**: User description: "A single broker that authenticates principals, maps them to source identities, decides per purpose what each may see, and writes a private-text-free audit trail."

## User Scenarios & Testing *(mandatory)*

### User Story 1 - Verified principal, mapped identity (Priority: P1)

A request arrives with a signed token; the broker binds it to a tenant and an immutable upstream
identity, never by email, and every downstream check uses that binding.

**Why this priority**: All authorization rests on knowing who is asking.

**Independent Test**: Fixture tokens with valid, expired, wrong-audience and email-only identities.

**Acceptance Scenarios**:

1. **Given** a valid token for tenant t1, **When** a request names tenant t2 in its body, **Then** the request runs as t1 only.
2. **Given** an expired or unsigned token, **When** a request arrives, **Then** it is rejected before any query.
3. **Given** two upstream accounts sharing an email, **When** mapping runs, **Then** they are not joined.

### User Story 2 - Purpose-aware decisions (Priority: P1)

**Acceptance Scenarios**:

1. **Given** a principal allowed to retrieve but not export, **When** they request a written packet, **Then** it fails closed and writes nothing.
2. **Given** the source authority answers unknown or is offline, **When** a decision is needed, **Then** the item is denied.
3. **Given** a denied item and a nonexistent item, **When** each is requested directly, **Then** the public responses are identical; only the internal audit distinguishes them.

### User Story 3 - Audit without private text (Priority: P2)

**Acceptance Scenarios**:

1. **Given** any request, **When** audit events are written, **Then** they carry pseudonymous principal and item handles, operation, gate result, error class, timing and versions, and never questions, titles, snippets, URLs or prompts.
2. **Given** a synthetic canary secret in a source, **When** it is ingested and queried, **Then** it appears in no log or audit record.

### Edge Cases

- Group membership changes mid-request: the final check uses the live answer.
- No cached positive grant is reused across requests in the pilot.
- Clock skew on token expiry is bounded and tested.

## Requirements *(mandatory)*

- **FR-001**: The broker MUST authenticate with tenant-bound issuer, audience and subject, and validate signature and expiry.
- **FR-002**: Identity mapping MUST use issuer + immutable subject with admin-verified or delegated binding; never email alone.
- **FR-003**: Decisions MUST be per principal, item, revision and purpose (retrieve, cite, export, send-to-model) and return allow, deny or unknown with a policy epoch.
- **FR-004**: Unknown MUST be treated as deny.
- **FR-005**: The broker MUST be the only path to source authorization; ingestion, query, policy, database-owner and provider roles MUST be separate.
- **FR-006**: Audit events MUST follow the field allowlist in `docs/operations.md` and be retained 90 days by default.
- **FR-007**: Public error messages MUST never name hidden items; denied and not-found MUST be indistinguishable.

### Key Entities

- **Principal**: tenant, issuer, subject, source mappings, policy epoch.
- **Decision**: principal handle, item handle, revision, purpose, result, epoch, time.
- **Audit event**: request id, operation, gate result, error class, timings, versions.

## Success Criteria *(mandatory)*

- **SC-001**: Token fixtures: 100% of invalid tokens rejected before any query.
- **SC-002**: Denied vs nonexistent: identical public responses in all tested lookups (T13).
- **SC-003**: Canary secret absent from every log and audit record (T11).

## Assumptions

- M2 uses a fixture identity provider and the fixture authority; real OIDC and delegated source checks are signed off at the M3 IAM gate.
