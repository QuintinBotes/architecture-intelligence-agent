# Claude Code handoff | Architecture Intelligence Agent

Put the included `docs/` directory at the root of your chosen repository. Open Claude Code there and paste the start prompt. The goal describes the eventual product; the first session is deliberately limited to M1. Do not use any existing private data, account or credential to demonstrate the system.

## Product goal

Build a read-only Architecture Intelligence Agent that lets engineering teams reconstruct current architecture, compare it to declared or proposed targets, assess dependencies, and review options and ADRs. Every material factual claim must be traceable to authorized evidence at a known revision and scope. No pattern label, document, or model can bypass that requirement.

## Paste-ready start prompt

```text
Act as the principal implementer for this repository. Implement only M1, the offline
evidence-to-gap vertical slice of the Architecture Intelligence Agent. Do not build
the production system, re-plan the whole roadmap, or stop after writing a plan.

Read docs/README.md, recommendation.md, product-spec.md, architecture.md,
ingestion-spec.md, data-and-api-contracts.md, security-and-privacy.md,
pattern-catalog.md, evaluation.md, implementation-plan.md and traceability.md
under docs/. Read docs/adrs/README.md and the linked decisions; consult the
diagrams, research and operations docs for boundaries. All ADRs are Proposed.
If docs conflict, choose the safer read-only, least-disclosure interpretation,
record the discrepancy and ask only if it blocks synthetic work.

Inspect the existing worktree without disturbing unrelated changes. Print a short
implementation sequence, then implement and test it. Use the existing compatible
toolchain if present; for an empty repo use Python 3.11+ standard library and
unittest. No network calls, external models, source credentials, production
connectors, dependency downloads or publication. Never import or execute the code
being analyzed. Use only newly created synthetic fixtures in the demo.

Implement `python -m archintel demo --principal reviewer --out build/review`.
Create a deterministic synthetic Git commit containing a literal synchronous
checkout-to-settlement call, a versioned wiki export whose approved target ADR
says publish asynchronously, a restricted note visible to a second test persona,
and deliberately no runtime observation. Read inert Git blobs; use syntax parsing
for source facts, not execution. Bind reviewer permissions to a fake source
authority outside the evidence; include a test that revokes a grant mid-request.

Produce baseline.mmd, target.mmd, gaps.json, proposal.md, adr-proposed.md,
citations.json and manifest.json. Label static code evidence as source-only;
report a candidate implementation gap and unknown production behavior, not a
proven production violation. Keep both revisions and locators, include limitations,
a no-change alternative, and the next observation needed. Restricted evidence must
not change the unauthorized user's visible names, counts, graph or explanations.
Do not overwrite unrelated output directories; fail safely on unauthorized export.

Run `python -m unittest discover -s tests -v` and the demo. Test pinned revision
and line/section resolution, repeated runs with byte-identical outputs, conflict
preservation, absent runtime, two principals, revocation before rendering, no
hidden-item existence leakage, inert input and no external actions. Use deterministic
templates; do not hardcode the expected gap independent of fixture input. Change
the synthetic source or target in a test and show that the result changes.

Stop when M1 passes or a real blocker is demonstrated. Report files changed,
commands and results, one example finding with evidence, unsupported cases,
and the M2 approval boundary. Do not push commits, open PRs, deploy, publish,
enable a model, mark ADRs Accepted, or claim any live integration was tested.
```

## What to inspect before continuing

Open the generated ADR and follow both citations back to fixture bytes. Check that the diagram says what is configured or observed in code, not what ran in production. Run the restricted user and revocation tests; a renamed file, plausible summary or attractive diagram must never be treated as stronger evidence than the source.
