# ADR-006 | Source-verified authorization before inference and release

**Status:** Proposed; explicit IAM and security approval required for real identities.

**Context and drivers:** A crawler may read more than a reviewer. Aggregates, hidden graph nodes and derived claims can reveal information even when snippets are filtered.

**Alternatives and evidence:** One index for all, mirror source ACLs on a timer, or protect candidate selection and confirm access using delegated source authority. [NIST SP 800-207](https://www.nist.gov/publications/zero-trust-architecture) rejects implicit network trust; [Confluence page APIs](https://developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/) require page and space visibility.

**Decision and rationale:** Isolate tenants, restrict candidates, live-check the requesting principal for each indispensable revision/purpose and recheck before release. Mirrors improve discovery but cannot be sole positive authority; after-generation filtering is too late.

**Consequences:** Higher tail latency, less availability during outages, possible source-check race. Deny when live or historical permissions cannot be proven. Downloaded copies cannot be recalled.

**Verification and revisit:** Noninterference, mid-request revoke, restored backup and source outage tests. Only substitute a delegated authorization service that demonstrates equivalent semantics; if the residual race is unacceptable, disable the source rather than weaken policy.
