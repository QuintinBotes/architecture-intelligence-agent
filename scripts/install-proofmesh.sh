#!/usr/bin/env sh
# Install Proofmesh at the commit this product is tested against (ADR-011). Proofmesh is not on a
# package registry yet (QuintinBotes/proofmesh#891), so it is built from a pinned clone.
# Requires git, Node 22.18+ and pnpm 10 (corepack enable). Needs network access to clone and install.
set -eu
PIN="${PROOFMESH_COMMIT:-513dd6975be3cb4f4c1f647465272191a6d60e54}"
REPO="${PROOFMESH_REPO:-https://github.com/QuintinBotes/proofmesh.git}"
DEST="${PROOFMESH_DIR:-$(cd "$(dirname "$0")/.." && pwd)/.tools/proofmesh}"

if [ ! -d "$DEST/.git" ]; then
  git clone --filter=blob:none --no-checkout "$REPO" "$DEST"
fi
git -C "$DEST" fetch --quiet origin "$PIN" || true
git -C "$DEST" -c advice.detachedHead=false checkout --quiet "$PIN"
# Build the TypeScript packages only; the C# adapter is not needed for this product.
(cd "$DEST" && pnpm install --frozen-lockfile \
  && pnpm --filter @proofmesh/adapter-typescript build && pnpm --filter @proofmesh/adapter-syntax build \
  && pnpm --filter proofmesh build)
echo "Proofmesh $(git -C "$DEST" rev-parse --short HEAD) built."
echo "Use it with: export ARCHINTEL_PROOFMESH=$DEST/packages/proofmesh/bin/proofmesh.mjs"
