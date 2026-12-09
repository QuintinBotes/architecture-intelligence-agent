#!/usr/bin/env bash
# This repository checked against its own accepted decision records (ADR-013, ADR-014; #161) by local
# single-user mode (ADR-012). Given a base ref, the merge base is checked first and only violations new
# since then fail (ratchet, #147); with no base, or no records at the base, every due MUST failure fails.
set -euo pipefail
export ARCHINTEL_PROOFMESH="${ARCHINTEL_PROOFMESH:-$PWD/.tools/proofmesh/packages/proofmesh/bin/proofmesh.mjs}"
out=build/architecture
mkdir -p "$out"
ratchet=()
if [ -n "${1:-}" ]; then
  # The base checkout keeps this directory's name, so both runs name the same local/<repo> scope.
  tmp="$(mktemp -d)"
  base="$tmp/$(basename "$PWD")"
  git worktree add -q --detach "$base" "$(git merge-base HEAD "$1")"
  # The same installed packages, so a package import resolves (or not) the same way in both runs.
  [ -d node_modules ] && ln -s "$PWD/node_modules" "$base/node_modules"
  node src/cli.ts check --repo "$base" --adr-dir docs/adrs --out "$out/base.sarif" 2>"$out/base.log" || true
  git worktree remove --force "$base" && rm -rf "$tmp"
  if [ -s "$out/base.sarif" ]; then ratchet=(--baseline-sarif "$out/base.sarif" --fail-on new); else echo "architecture-check: no baseline at the merge base ($(tail -1 "$out/base.log")); every due MUST failure fails"; fi
fi
status=0
node src/cli.ts check --repo . --adr-dir docs/adrs ${ratchet[@]+"${ratchet[@]}"} --out "$out/archintel.sarif" || status=$?
# Code scanning reads only a few SARIF result properties; kind, baselineState and suppressions are not among them.
# So upload only open failures, never a passing rule, a fixed violation or a waived one.
if [ -s "$out/archintel.sarif" ]; then
  jq '.runs[0].results |= map(select(.kind == "fail" and .baselineState != "absent" and ((.suppressions // []) | length) == 0))' \
    "$out/archintel.sarif" > "$out/code-scanning.sarif"
fi
exit "$status"
