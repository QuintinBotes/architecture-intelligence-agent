# Vendored from Unknot

- Source: Unknot 0.4.0, commit f3c06b82, Apache-2.0 (see LICENSE in this directory).
- `patterns/` and `pattern-card.schema.json`: pattern cards, read-only data. Imported as pack namespace `unknot` by `src/catalog/unknot-import.ts`; capability gates are set by this product, not by the cards.
- `yaml.mjs`: Unknot's bounded YAML 1.2 core-schema parser (`runtime/core/yaml.mjs`), unmodified.

Do not edit these files in place; re-vendor from a pinned Unknot commit and record it here.
