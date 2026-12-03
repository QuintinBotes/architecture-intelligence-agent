# ADR-005 | Native read adapters, polling first, reconciliation always

**Status:** Proposed; source-owner approval required before granting live scopes.

**Context and drivers:** Need pinned evidence and coverage across sources with different version, permission and deletion semantics.

**Alternatives and evidence:** Manual exports are simplest; universal search/MCP offers interactive discovery; source APIs expose native page revisions and pagination, with Cloud and Data Center differences ([Cloud v2](https://developer.atlassian.com/cloud/confluence/rest/v2/intro/), [Data Center](https://developer.atlassian.com/server/confluence/confluence-rest-api-examples/)); the official MCP also offers writes ([Rovo](https://developer.atlassian.com/cloud/rovo-mcp/)).

**Decision and rationale:** Use fixtures/approved exports first, separate read-only Cloud and Git adapters next. Poll with overlap and reconcile. Webhooks alone may be lost and do not establish completeness. A brokered MCP reader is optional, not the ingestion ledger.

**Consequences:** More connector maintenance and quota usage; transparent version and coverage behavior. An export without a live authority needs an approved homogeneous scope or cannot be shared.

**Verification and revisit:** T01/T09/T12 plus real read-only tenant tests. Add event hints when quotas or measured lag exceed target; prioritize Data Center or different host only if inventory supports it.
