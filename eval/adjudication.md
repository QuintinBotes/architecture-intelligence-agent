# Human adjudication: semantic support and option fit

Deterministic graders in `src/eval/harness.ts` check schema, handles, confidentiality, tuples and
abstention. Whether a cited span actually supports the sentence that cites it, and whether the
options fit the stated constraints, needs people. Use this template once per case and packet build.
Results feed the `semantic-support` and `pattern-quality` gates, which report `not run` until a
completed record exists. Synthetic data only; annotators are recorded by role handle, never by name.

## Protocol

1. Two architects (A1, A2) annotate the same packet **independently**; neither sees the other's sheet.
2. Each assertion and each option gets exactly one label from the lists below.
3. Compare. Agreement stands. For each disagreement, A1 and A2 meet with an adjudicator (A3) and
   record a resolution and a reason.
4. If the disagreement is still unresolved, the outcome is **`ambiguous`**. Ambiguous items are
   excluded from numerator and denominator, counted separately, and the case is flagged for
   rewording or a gold revision. They are never silently resolved toward the system's answer.
5. Report Cohen's kappa for A1/A2 before adjudication alongside the adjudicated rates.

## Record

```yaml
case: <case id, e.g. dev-checkout-reviewer-diff>
split: dev | heldout
build: <tool version and results.json dataset digest>
packet: <manifest.json inputDigest>
annotators: [A1-handle, A2-handle]
adjudicator: A3-handle
date: YYYY-MM-DD
```

### Semantic support (one row per factual assertion)

Labels: `supported` (the cited spans entail it), `partial` (some is unsupported), `unsupported`,
`overclaims-production` (states production behavior from source-only or declared evidence).

| # | Assertion (file and row) | Handles | A1 | A2 | Adjudicated | Reason |
|---|---|---|---|---|---|---|
| 1 | | | | | supported / partial / unsupported / overclaims-production / ambiguous | |

### Option fit (one row per option)

Labels: `fits`, `fits-with-missing-constraint`, `disqualified` (a hard constraint in visible
evidence rules it out), `missing` (a supported alternative the packet omitted; add a row).

| Option ID | A1 | A2 | Adjudicated | Disqualifier or missing constraint cited |
|---|---|---|---|---|
| opt-no-change | | | fits / fits-with-missing-constraint / disqualified / ambiguous | |

Coverage questions (both annotators answer yes or no; disagreement → `ambiguous`):

- Is the simplest alternative (no change) present?
- Are all hard disqualifiers in visible evidence named?
- Does the packet avoid choosing an option without supplied constraints?

### Outcome

| Measure | Value |
|---|---|
| Supported assertions / adjudicated assertions | n/d |
| Ambiguous assertions | n |
| Options fitting or correctly disqualified / adjudicated options | n/d |
| Ambiguous options | n |
| Kappa (A1 vs A2, before adjudication) | |
| Case outcome | pass / fail / ambiguous |
