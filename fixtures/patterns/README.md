# Pattern fixtures (T08)

`<card id>/<case>.json`: structural facts (entities and claims as the authorized view holds them)
plus the expected detection. `kind` is one of positive, misleading-negative, insufficient, hybrid,
unseen-naming (all five are required before a detect gate leaves `disabled`) or unknown.
`expect.hypotheses` entries are `<state> <scope> <status>`, sorted. Held-out evaluation cases go
in `<card id>/heldout/` and are never used while developing a detector; none exist yet.

`packs/<namespace>/*.yaml`: custom pack cards for loader tests (valid and deliberately invalid).
