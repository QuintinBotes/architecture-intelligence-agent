---
name: architecture-rules
description: Use when changing code in a repository that has archintel rules (files under .claude/rules/archintel/) or when asked whether a change keeps the architecture decisions. Explains what each rule status means, how to check a change against the decision records with the archintel MCP tools or `archintel check`, and how to cite a rule.
---

# Architecture rules from archintel

archintel checks the rules that decision records (ADRs) declare against the code, with a citation for every verdict. It runs no model.

## Rules that load on their own

`archintel check --format rules --out .claude/rules/archintel` writes one rules file per rule, scoped by `paths:` to the code it governs, so Claude Code loads it when you read or edit a matching file. Each file states the rule as the decision record does, its status on the baseline and the cited source lines. Never edit these files by hand: regenerate them.

| Status | Meaning | What to do |
|---|---|---|
| holds | The baseline source keeps the rule | Keep it that way; a change that breaks it needs a new decision record |
| aspirational | The baseline source breaks the rule: it states a target, not the code as it is | Do not copy the current code's pattern as if it were the rule; move toward the target only when the task asks |
| unverifiable | Some file it covers could not be checked | Do not assume the code follows it; say so when it matters |

## Before you finish a change under a governed path

1. If the `archintel` MCP server is connected, call `checkRules` with each path you changed for the rules that govern it and their status. Then call `compareSnapshots` for the component, or `queryEvidence` for the concern, and read the cited spans.
2. Or run `archintel check` (SARIF) and read the results for the files you touched. Exit 1 means a rule whose target date has passed is broken.
3. In your summary, name each rule you relied on by its decision record and line. A row that is `review` or `not-comparable` is unknown, never a pass: say it is unchecked.

## Writing a rule

When you propose a decision record, write each rule as one sentence md2 reads, under a `## Decision` heading. Give it an ID and a severity, and optionally a target date. Any other wording is counted as uninterpreted and checks nothing. Run `archintel check --repo . --worktree` to see that it was read, and to check your own edits before you commit them. To start from rules that already hold, run `archintel suggest --repo . --modules 'src/*'`: it drafts a proposed record. Offer its sentences to the person as facts about the code today, not as decisions; only they accept a rule.

```text
Rule SET-1 (MUST): checkout calls settlement.
`apps/web/**` does not import `libs/db/**`.
`apps/report/**` does not import `libs/db/**` except type-only imports.
`domain/**` does not import packages `express` and `typeorm`.
`domain/**` may only import packages `zod` and `node:*`.
`src/**` does not import dev dependencies, ignoring `**/*.spec.ts`.
`apps/admin/**` may only import `libs/ui/**` and `libs/log/**`.
`libs/db/**` is imported only by `libs/db-client/**`.
`apps/**` does not reach `libs/db/**`.
Each `libs/*` is imported only through its `index.ts`.
Each `apps/*` is independent.
Each `packages/*` is free of import cycles, ignoring `**/test/**` and `**/*.spec.ts`.
Each `pkgs/*` is free of import cycles.
Layers, top to bottom: `apps/**`, `domain/**` and `libs/**`.
Each `apps/*/package.json` declares `federation.name`.
Target date: 2027-Q1.
```

`MUST` fails CI once the target date has passed. `SHOULD` and `MAY` only warn.

The rules and statuses come from evidence the current user may read; archintel never shows what they may not. Do not try to work around a `NOT_FOUND` or `PARTIAL` answer.
