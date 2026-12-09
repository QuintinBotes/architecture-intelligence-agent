# Architecture Intelligence Agent | design handoff

Design baseline: 2026-12-03. Status: proposed, not approved or implemented. This repository specifies a read-only architecture analyst. Its deliverable is a reviewable decision packet, not an autonomous architect.

## Read this in order

1. [One-page recommendation](recommendation.md) and [product specification](product-spec.md): who needs the product, the decisions it supports, and what good output looks like.
2. [Research and build/buy assessment](research.md): external findings, their limits, and what to test instead of assume.
3. [Agent architecture](architecture.md), [editable diagrams](diagrams/README.md), [ingestion](ingestion-spec.md), [data and API contracts](data-and-api-contracts.md), [security](security-and-privacy.md): the design of the system being built.
4. [Pattern catalog](pattern-catalog.md): the architectures the system studies. Catalog entries are not design choices for the agent.
5. [Reuse assessment](reuse-assessment.md), [decision records](adrs/README.md), [evaluation](evaluation.md), [operations](operations.md), [implementation plan](implementation-plan.md), [traceability](traceability.md): how to decide whether to proceed.
6. [Claude Code handoff](claude-code-handoff.md): goal, paste-ready start prompt, exact first milestone and stopping condition.
7. [Recipes](recipes.md): using `archintel check` and the MCP server from CI, coding agents, an agent factory, a refactoring proof and a scorecard.
8. [Conformance tools compared](research-conformance-tools.md): what established architecture checkers do that `check` did not, and the issue for each gap.

## Provisional assumptions and decision owners

| Assumption, not a fact about the organization | If wrong | Owner and closure evidence |
|---|---|---|
| One internal pilot tenant; two engineering teams, 20 reviewers, one platform engineer and two implementers | Shared SaaS needs a separate isolation review, provisioning and per-tenant keys; solo team cuts live integrations before cutting trust tests | Sponsor: nominate teams and staffed pilot owner |
| Customer-controlled private runtime; PostgreSQL available; managed containers or VMs, no cluster dependency | Air-gapped deployment needs offline packages and no hosted inference; existing platform may supply storage and job runner | Platform lead: deployment inventory and restore drill |
| OIDC identity with immutable subjects and delegated source reads possible | Disable affected sources for shared retrieval; use individually scoped sessions or approved homogeneous snapshots only | IAM and source admins: two live identities with different nested access and a successful revoke test |
| Initial corpus: 20 repos, 5,000 wiki pages, 50,000 eligible file/page revisions in first backfill; ten simultaneous users; 1,000 changed items/day | Re-size jobs, storage and quotas against measured token, byte and ACL distributions before enabling more sources | SRE: authorized metadata-only inventory and load profile |
| Confluence Cloud and GitHub first; export-only generic wiki; one primary programming language (Python) initially | Reorder adapters for Data Center, GitLab or another language. No portability promise until its contract suite passes | Source owners: inventory versions, workflows and representative fixtures |
| Spend and jurisdiction unknown; candidate Claude commercial API for optional synthesis, region and retention unapproved | Use no-model templates with no egress, or a separately evaluated local provider; adjust quality and latency gates | Security, privacy, procurement and finance: signed data-flow decision, allowed classes/regions and cost cap |
| Human reviewers own target decisions; managed workstation allowed for local drafts | If exports are prohibited, disable file output and use controlled ephemeral review only; never imply copies are revocable | Architecture lead and data owner: written review/export policy |

These are defaults for designing experiments, not authorization to use company sources. Fake identities, synthetic data and no provider calls are sufficient for the first milestone.
