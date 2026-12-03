# ADR-002 | Deterministic workflow with bounded synthesis

**Status:** Proposed; reversible implementation default. Platform lead owns confirmation.

**Context and drivers:** Access, replay, latency and testability matter more than agent autonomy. Some questions benefit from prose synthesis, but classification and access decisions must be independently testable.

**Alternatives and evidence:** Compare templates only, fixed workflow plus model, and autonomous/multi-agent planning. Anthropic distinguishes workflows from agents and favors simple composable designs when sufficient ([engineering guidance](https://www.anthropic.com/engineering/building-effective-agents)); Claude Code supports optional packaging as a [plugin](https://code.claude.com/docs/en/plugins).

**Decision and rationale:** Ship the template path first; add tool-free bounded synthesis behind the same schema; use Claude Code as a thin caller, not the policy engine. Templates alone limit tradeoff explanations; autonomous searches multiply nondeterministic calls and enlarge the permission surface without a demonstrated need.

**Consequences:** Predictable budgets, plausible but constrained answers, and deliberate abstention on novel workflows. Adding workflows needs explicit code.

**Verification and revisit:** Compare templates against bounded generation on the held-out option tasks, cost and p95. Consider a constrained planner only if important multi-step questions repeatedly fail, and a prototype improves them without weakening trust or budgets.
