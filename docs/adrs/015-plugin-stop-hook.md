---
id: ADR-015
status: accepted
---
# ADR-015 | An opt-in Stop hook in the Claude Code plugin

**Status:** Accepted by the owner on 2026-12-09 (option 2). It amends spec 015 FR-004, which had "no hooks".

**Context and drivers:** Since #200, `archintel check --repo . --worktree` checks uncommitted edits without touching the checkout. Ratcheted against a run at HEAD, it reports only what an edit broke ([recipe](../recipes.md#a-coding-agent-checks-its-edit-before-committing)). A coding agent still has to remember to run it. The plugin has been a thin, read-only caller with no hooks, so nothing runs that the user did not ask for. The constraint: the plugin gains no write tool, and nothing leaves the machine.

**Alternatives:**
1. *Keep no hooks.* Agents and factories run the recipe themselves. Nothing changes, but an agent that forgets ends its turn with a broken MUST rule.
2. *An opt-in Stop hook.* `hooks/stop-check.mjs` runs only when `ARCHINTEL_STOP_HOOK=1` and the working tree differs from HEAD. It checks HEAD, then the working tree against it, and blocks the stop with a reason listing each due MUST failure the edit introduced or changed. It is silent otherwise.
3. *The same hook, on by default.* Every session with the plugin would pay 10–30 s on each turn that edited files, whether or not its user wants architecture checks.

**Decision and rationale:** Option 2. The check is the same local mode as `check --repo` (ADR-012): one principal, a temporary ledger, Proofmesh with no execution. It adds no new authority or code path. Being opt-in keeps the plugin's default behaviour as before.

**Consequences:**
- The hook reads only. It writes only its own temporary directory, which it removes.
- It never loops: with `stop_hook_active` set it lets Claude stop. Claude Code also caps consecutive blocks.
- Anything it cannot decide lets Claude stop and says nothing: no git, no accepted record under `ARCHINTEL_ADR_DIR` (default `docs/adr`), or `archintel` missing or failing. Silence is therefore not a pass. CI stays the gate.
- Uncommitted changes the user made before the session count as the edit too: the hook compares the working tree with HEAD, not with the start of the turn.
- `ARCHINTEL_BIN` names another `archintel` executable; the default is the one on `PATH`.
- Both runs share one Proofmesh data directory inside the hook's temporary directory (#205), so the second indexes only the edit. On NestJS the working-tree run fell from 93 s to 22 s (CPU 115 s to 31 s). Nothing is kept between turns.

**Verification and revisit:** Tests (`tests/worktree.test.ts`) show that the hook:
- blocks once with the rule, file and line of a violation in an untracked file;
- is silent when not opted in, when `stop_hook_active` is set, and on a clean tree.

`tests/interfaces.test.ts` pins the plugin's shape: one Stop hook, no commands or agents, no write tool. Revisit if turn latency is a complaint: then check only when files under a governed path changed.
