# One-page recommendation | Build a trustworthy comparison before a general agent

Start with the decision an engineering lead actually faces: “The approved ADR says checkout should publish an event, but this commit still calls settlement directly. Is that a production gap, a planned transition, or just incomplete evidence?” A useful agent shows the two revisions, verifies who can see them, separates source behavior from deployed behavior, and states exactly what observation would settle the question.

## Build first

Deliver an offline vertical slice that takes one pinned Git fixture and one versioned wiki export and produces paired diagrams, a gap table, proposal and Proposed ADR. Preserve four kinds of statement: observed, declared, inferred and proposed. Do not require a model to generate a correct discrepancy. A reviewer should be able to reproduce every factual assertion or see why the agent abstained.

Then add a tenant-private evidence service and two read-only live adapters, one Git host and Confluence Cloud. Keep source identity, permission checks, provenance and deterministic comparison in code. Add bounded model synthesis for explanations only after it measurably improves human-reviewed packets. Reuse an existing search index, service catalog or code intelligence platform when it passes the same tests; do not rebuild one merely to provide a chat box.

## Do not build yet

Do not install an autonomous multi-agent stack, index every corporate document, train a universal pattern classifier, deploy a graph database or vector index by default, or promise every attachment or Confluence edition will work. Do not confuse broad vocabulary with verified detection. Catalog five starter families first; allow unfamiliar and hybrid architectures to remain fully describable without matching any family.

## Resolve the high-impact uncertainties

| Experiment before commitment | Decision it unlocks |
|---|---|
| Two people, two sources, one removed group: check current and old revisions, snippets, impact paths, model input and draft after revocation | Can private multi-user retrieval safely ship? If not, narrow scope or stop. |
| Conduct 20 paired reviews using manual work, existing tools and the proposed slice | Does the evidence layer save reviewer time without adding material errors? Buy or adapt the incumbent if it wins. |
| Replay source edit, rename, delete, lost event and backup restore | Do citations and purges behave correctly over time? If not, do not claim historical replay. |
| Run exact-ID, paraphrase and dependency questions at pilot and 10× scale | Is semantic retrieval or dedicated graph storage worth its operating and deletion cost? |
| Compare templates and bounded Claude synthesis on the same blinded cases | Is model egress justified by the quality gain, approved processing terms and cost? If not, keep it off. |

The assumptions that matter most are whether delegated source authorization is available; whether models and local drafts may process the chosen data classes; whether the estate is Cloud or Data Center; and whether teams will actually review enough decisions to justify operating a service. None is needed for the offline milestone. Start Claude Code with `docs/claude-code-handoff.md`; stop after M1 and review the packet before authorizing integrations.
