# archintel Claude Code plugin

A thin, read-only caller of the archintel service (feature 015, ADR-002). Claude Code is not the
policy engine: every tool call goes to `archintel mcp`, which verifies the token and asks the
source authority live, exactly as `archintel review` and `archintel query` do.

## Contents

- `.claude-plugin/plugin.json`: the manifest.
- `.mcp.json`: starts `archintel mcp` over stdio.
- `hooks/`: one opt-in Stop hook ([ADR-015](../../docs/adrs/015-plugin-stop-hook.md)), below.

No slash commands or agents. One skill, `architecture-rules`, explains the rule statuses that `archintel check --format rules` writes into `.claude/rules/archintel/` (Claude Code loads those path-scoped files by itself, so no hook is needed) and how to check a change with the tools below. The server offers six tools, all read-only:
`queryEvidence`, `impactPaths`, `compareSnapshots`, `draftPacket` (returns the packet files and
writes nothing), `resolveCitation` and `checkRules` (the rules governing a path, with their status). Sync, ingestion, migration and administration are operator
commands with no tool.

## Setup

1. Put `archintel` on `PATH` (for example `npm link` in this repository).
2. Export the four values the server reads:

   | Variable | Meaning |
   |---|---|
   | `ARCHINTEL_LEDGER` | ledger directory or `postgres://` URL (query role) |
   | `ARCHINTEL_AUTHORITY` | source authority configuration (issuer, audience, tenant) |
   | `ARCHINTEL_JWKS` | the issuer's public key set |
   | `ARCHINTEL_TOKEN_FILE` | your own bearer token, readable only by you |

3. `claude --plugin-dir integrations/claude-code`.

## Opt-in: check an edit before Claude stops

Set `ARCHINTEL_STOP_HOOK=1` in the environment you start Claude Code from. When Claude ends a turn and the working tree differs from HEAD, the hook runs local mode twice, with no token and nothing shared (ADR-012): `check --repo` at HEAD, then `--worktree` against it. It needs only `archintel` on `PATH`, not the four variables above. If the edit introduced or changed a due MUST failure, the hook blocks the stop and gives Claude each rule, file and line, once (`stop_hook_active` prevents a loop). Otherwise it is silent. It is also silent when it cannot decide (no git, no accepted record, `archintel` failing), so silence is not a pass; CI stays the gate.

| Variable | Default | Meaning |
|---|---|---|
| `ARCHINTEL_STOP_HOOK` | unset (off) | `1` turns the hook on |
| `ARCHINTEL_ADR_DIR` | `docs/adr` | where the accepted decision records are |
| `ARCHINTEL_BIN` | `archintel` | the executable to run |

It adds the time of two local checks to each turn that leaves uncommitted changes: seconds on a small repository, about a minute on a large monorepo. Uncommitted changes from before the session count too.

## No ambient privileges

The server acts only as the principal in `ARCHINTEL_TOKEN_FILE`. Tool arguments cannot name a
principal or tenant (unknown fields are refused); the token is re-verified on every call, so it
stops working when it expires; an invalid token stops the server before it reads anything. It
sees what that person may see in the sources, and nothing more. With the synthetic fixture, a
token comes from `node fixtures/checkout/idp/idp.ts sub-0001` (TEST-ONLY key).
