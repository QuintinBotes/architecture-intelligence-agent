#!/usr/bin/env sh
# Install Proofmesh at the commit this product is tested against (ADR-011). Proofmesh is not on a
# package registry yet (QuintinBotes/proofmesh#891), so it is built from a pinned clone.
# Requires git, Node 22.18+ and pnpm 10 (corepack enable). Needs network access to clone and install.
# Builds the TypeScript and syntax adapters. PROOFMESH_ADAPTERS=csharp also builds the C# adapter, which
# needs the .NET 10 SDK; without it C# files are read at the syntax tier only (adapter_unavailable:csharp).
set -eu
PIN="${PROOFMESH_COMMIT:-11f6d8ea04474d48ab253760df00195891030492}"
REPO="${PROOFMESH_REPO:-https://github.com/QuintinBotes/proofmesh.git}"
DEST="${PROOFMESH_DIR:-$(cd "$(dirname "$0")/.." && pwd)/.tools/proofmesh}"

CSHARP=
for a in $(echo "${PROOFMESH_ADAPTERS:-}" | tr ',' ' '); do
  [ "$a" = csharp ] || { echo "PROOFMESH_ADAPTERS: unknown adapter '$a' (supported: csharp)" >&2; exit 1; }
  CSHARP=1
done
# A C# adapter built at an earlier pin would run against the new core, so it is rebuilt too.
[ -f "$DEST/adapters/csharp/bin/Release/net10.0/Proofmesh.Adapter.CSharp.dll" ] && CSHARP=1
if [ -n "$CSHARP" ] && ! { command -v dotnet >/dev/null 2>&1 && dotnet --list-sdks | grep -q '^10\.'; }; then
  echo "The C# adapter needs the .NET 10 SDK: dotnet is not on PATH, or 'dotnet --list-sdks' lists no 10.x SDK." >&2
  echo "Install it from https://dotnet.microsoft.com/download/dotnet/10.0 and run again, or unset PROOFMESH_ADAPTERS." >&2
  exit 1
fi

if [ ! -d "$DEST/.git" ]; then
  git clone --filter=blob:none --no-checkout "$REPO" "$DEST"
fi
git -C "$DEST" fetch --quiet origin "$PIN" || true
git -C "$DEST" -c advice.detachedHead=false checkout --quiet "$PIN"
(cd "$DEST" && pnpm install --frozen-lockfile \
  && pnpm --filter @proofmesh/adapter-typescript build && pnpm --filter @proofmesh/adapter-syntax build \
  && pnpm --filter proofmesh build)
if [ -n "$CSHARP" ]; then (cd "$DEST" && node scripts/build-csharp.mjs); fi
echo "Proofmesh $(git -C "$DEST" rev-parse --short HEAD) built${CSHARP:+ with the C# adapter}."
echo "Use it with: export ARCHINTEL_PROOFMESH=$DEST/packages/proofmesh/bin/proofmesh.mjs"
