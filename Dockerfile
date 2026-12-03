# One versioned image for the query and worker roles (FR-001, ADR-010). Runs as non-root with a
# read-only root filesystem: writes go only to /tmp (tmpfs) and /data (mounted volume).
# The runtime stage is distroless (no shell, no package manager). It carries git and coreutils
# `env` only because the worker step builds the fixture repository and launches Proofmesh.
ARG NODE_BUILD=node:24-bookworm-slim@sha256:f3690d9da7fcdea20facb2f14f08cbd0f6e442164d8b4bae44f11e850597b48f
ARG NODE_RUNTIME=gcr.io/distroless/nodejs24-debian12:nonroot@sha256:14d42e2511532589a7c7e01a753667a74fcc96266e137e8125006b87b0c32d0a

# Proofmesh, built from its pinned commit by the same installer CI uses (ADR-011). The C++
# toolchain is for its native sqlite module and stays in this stage.
FROM ${NODE_BUILD} AS proofmesh
RUN apt-get update -qq && apt-get install -qq -y --no-install-recommends git ca-certificates python3 make g++ >/dev/null && rm -rf /var/lib/apt/lists/*
RUN corepack enable
COPY scripts/install-proofmesh.sh /src/install-proofmesh.sh
RUN PROOFMESH_DIR=/build/proofmesh /src/install-proofmesh.sh \
 && cd /build/proofmesh && pnpm --filter proofmesh deploy --prod --legacy /opt/proofmesh
# git and its two non-libc libraries, copied into the shell-less runtime.
RUN mkdir -p /rootfs/usr/bin /rootfs/lib /data \
 && cp /usr/bin/git /usr/bin/env /rootfs/usr/bin/ \
 && cp $(ldd /usr/bin/git | awk '/libpcre2-8|libz\./ {print $3}') /rootfs/lib/

FROM ${NODE_BUILD} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

FROM ${NODE_RUNTIME}
COPY --from=proofmesh /rootfs/ /
COPY --from=proofmesh /opt/proofmesh /opt/proofmesh
# Owned by the runtime user so a fresh named volume mounted here is writable.
COPY --from=proofmesh --chown=nonroot:nonroot /data /data
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY src ./src
COPY catalog ./catalog
COPY fixtures ./fixtures
COPY vendor ./vendor
ENV NODE_ENV=production \
    PATH=/nodejs/bin:/usr/bin:/bin \
    LD_LIBRARY_PATH=/lib \
    HOME=/tmp \
    TMPDIR=/tmp \
    ARCHINTEL_PROOFMESH=/opt/proofmesh/bin/proofmesh.mjs
USER nonroot
VOLUME ["/data"]
ENTRYPOINT ["/nodejs/bin/node", "/app/src/cli.ts"]
CMD ["demo", "--principal", "reviewer", "--out", "/data/review"]
