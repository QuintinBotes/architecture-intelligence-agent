# ADR-004 | Lexical and relationship retrieval before vectors or a graph database

**Status:** Proposed; reversible storage/query default. Search lead owns experiments.

**Context and drivers:** Exact service IDs and source spans matter; paraphrased decisions and impact paths need different retrieval strategies. More stores increase purge and authorization burden.

**Alternatives and evidence:** Compare direct file search, indexed lexical, vector-only, lexical+vector fusion, and graph traversal. PostgreSQL documents full-text parsing/ranking/indexing ([text search](https://www.postgresql.org/docs/current/textsearch.html)); source parsers expose structure, not semantics ([Tree-sitter](https://tree-sitter.github.io/tree-sitter/)).

**Decision and rationale:** Direct scan for M1, then PostgreSQL lexical retrieval plus relational typed edges. Exact fields and static parsing for symbols/contracts; SQL joins for bounded paths. Vectors are candidates for paraphrase, not proof; a graph store solves neither evidence quality nor access by itself.

**Consequences:** Simpler restore, deletion and isolation; weaker paraphrase recall and limited deep traversal. Benchmark authorized hybrid retrieval with reciprocal-rank fusion and compare storage, egress, purge latency and query budgets.

**Verification and revisit:** T10: adopt hybrid only for ≥5 percentage-point improvement in held-out paraphrase recall@10, no exact-ID or trust regression and acceptable cost. Evaluate a graph store only if frequent useful queries require >2 hops or indexed joins miss p95 at 10× corpus; require measured advantage (target 2× lower path latency), semantic equivalence, restore and revocation tests.
