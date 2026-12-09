# Recipes: using archintel from other tools

archintel is a checker other tools call, not a reviewer of its own. Each recipe uses only commands and tools this repository ships: `archintel check` (SARIF, `--format facts`, `--format rules`) and the read-only MCP server. Configuration syntax of the other tools is theirs; see their documentation.

All recipes assume a ledger the operator has synced (`archintel worker run`) and a requester token (`--token` and `--jwks`). `--principal` is for fixtures and tests only.

## A CI gate with code-scanning results

Run `check` after sync and upload the SARIF. A rule whose target date has passed and that the source breaks fails the job (exit 1); a rule not yet due is a warning; anything undecidable is a `review` result, never a pass.

```yaml
# .github/workflows/architecture.yml (sketch: the sync step depends on your connectors file)
- run: archintel check --ledger "$LEDGER" --authority authority.json --token token.jwt --jwks jwks.json --out archintel.sarif
# Code scanning ignores SARIF `kind`, `baselineState` and `suppressions`, so upload only open failures.
- if: always()
  run: jq '.runs[0].results |= map(select(.kind == "fail" and .baselineState != "absent" and ((.suppressions // []) | length) == 0))' archintel.sarif > code-scanning.sarif
- if: always()
  uses: github/codeql-action/upload-sarif@v4
  with: { sarif_file: code-scanning.sarif, category: archintel }
```

Code scanning uses only the result properties [GitHub lists](https://docs.github.com/en/code-security/code-scanning/integrating-with-code-scanning/sarif-support-for-code-scanning). Uploaded unfiltered, every passing rule, every `review` result, every violation since fixed (`absent`) and every waived one would become an alert. Keep the full SARIF as the ratchet baseline and upload the filtered copy. This repository does both: `scripts/architecture-check.sh`, and a separate `code-scanning` job in CI. Only that job may write security events, and it runs no project code.

On a codebase that already breaks some rules, gate only on new violations. Keep the main branch's SARIF as an artifact and pass it to the pull request's run: `--baseline-sarif main.sarif --fail-on new`. Known violations stay visible as `unchanged`, fixed ones show as `absent`, and only a new or changed due MUST failure blocks the merge. With local mode there is no stored artifact to keep: check the merge base in a second worktree with the same directory name, so both runs name the same `local/<repo>`. This repository does exactly that in [`scripts/architecture-check.sh`](../scripts/architecture-check.sh).

Reviewers, human or a review bot reading code-scanning alerts, then see each result on its line, with the decision record as a related location. They do not need to work out the architecture again.

## Rules that coding agents load by themselves

```sh
archintel check --ledger "$LEDGER" --authority authority.json --token token.jwt --jwks jwks.json \
  --format rules --out .claude/rules/archintel
```

Each rule becomes a `.claude/rules/archintel/*.md` file with `paths:` frontmatter. Claude Code loads it when a matching file is read or edited, so an agent sees the rule and whether it holds, is aspirational or is unverifiable on the baseline, without asking. Commit the directory, or regenerate it in the job that prepares an agent's workspace. archintel replaces the whole directory and refuses one it did not create, so hand-written rules elsewhere in `.claude/rules/` are never touched. The plugin in `integrations/claude-code/` adds the MCP tools and a skill on what each status means.

## An agent workspace or factory

- **Context:** register `archintel mcp` as an MCP server in the workspace's tool gateway. Each agent's token is the principal for every call, so an agent sees only the evidence its requester may see. The tools are read-only: `queryEvidence`, `impactPaths`, `compareSnapshots`, `draftPacket`, `resolveCitation`, and `checkRules {path}` for the rules that govern a file before an agent edits it.
- **Gate:** run `archintel check` as a static gate on the agent's branch: exit 1 blocks.
- **Guidance:** put the rendered `.claude/rules/archintel/` into the workspace before the agent starts.

This is how swarm-code-factory can use it: the MCP server as a tool source behind its gateway, and `check` as one of its policy gates.

## A coding agent checks its edit before committing

An agent that has edited files can check them without committing, and see only what its edit broke:

```sh
archintel check --repo . --proofmesh-data /tmp/pm --out /tmp/head.sarif     # the rules at HEAD, as they stand
archintel check --repo . --worktree --proofmesh-data /tmp/pm --baseline-sarif /tmp/head.sarif --fail-on new
```

The second run checks the working tree, new untracked files included, as a commit archintel makes on HEAD. Nothing in the checkout changes ([ADR-012](adrs/012-local-single-user-mode.md), #200). Sharing `--proofmesh-data` lets the second run index only the edit (#205). It exits 1 only for a due MUST failure the edit introduced or changed. A violation already at HEAD is `unchanged` and does not block the agent. The stderr line `against the baseline run, N new …` is the summary to read back. Files ignored by `.gitignore` or by the user's own ignore file are never checked. In Claude Code, the plugin's opt-in Stop hook runs this for you ([ADR-015](adrs/015-plugin-stop-hook.md)).

## A refactoring proof obligation

A refactor must not break a rule that held before it. Compare the facts before and after the change:

```sh
archintel check … --format facts --out before.json   # on the base commit's sync
archintel check … --format facts --out after.json    # on the candidate's sync
jq -n --slurpfile b before.json --slurpfile a after.json '
  [$b[0][] | select(.status == "pass") | .ruleId] - [$a[0][] | select(.status == "pass") | .ruleId]'
```

An empty list means every rule that passed still passes. Any rule ID listed is a regression, and the slice is not proven. A rule that becomes `unknown` is listed too: unknown is never a pass. An Unknot slice can use this comparison as a proof obligation.

## A scorecard

`--format facts` writes one record per rule: `{ruleId, rule, status: pass|fail|unknown, due, evidence, baseline, asOf}`. Map `status` to the scorecard's check result and keep `unknown` apart from `pass`. A missing or unreadable source must show up as unknown, never as compliant. The evidence handles resolve through `resolveCitation` for anyone allowed to read them.
