# Base pinned to node:26-alpine's multi-arch index digest (both stages) so builds
# resolve one exact image; a base bump for a node or musl patch is a deliberate
# digest update, not an automatic float. See docs/spec/CONTAINER_IMAGES.md; the
# bump procedure is in docs/spec/DEPENDENCY_PINS.md.
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS builder
ENV NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /build

COPY .npmrc package.json package-lock.json ./
COPY packages/crypto-primitives/package.json packages/crypto-primitives/
COPY packages/errors/package.json packages/errors/
COPY packages/large-collections/package.json packages/large-collections/
COPY packages/untrusted-text/package.json packages/untrusted-text/
COPY packages/relay-protocol/package.json packages/relay-protocol/
COPY packages/document-schema/package.json packages/document-schema/
COPY packages/linkage-terms/package.json packages/linkage-terms/
COPY packages/csv/package.json packages/csv/
COPY packages/connection-settings/package.json packages/connection-settings/
COPY packages/failure-causes/package.json packages/failure-causes/
COPY packages/standardization/package.json packages/standardization/
COPY packages/connection/package.json packages/connection/
COPY packages/file-sync/package.json packages/file-sync/
COPY packages/relay/package.json packages/relay/
COPY packages/webrtc/package.json packages/webrtc/
COPY packages/session/package.json packages/session/
COPY packages/psi/package.json packages/psi/
COPY packages/signing/package.json packages/signing/
COPY packages/records/package.json packages/records/
COPY packages/exchange-file/package.json packages/exchange-file/
COPY packages/consent/package.json packages/consent/
COPY packages/exchange/package.json packages/exchange/
COPY packages/peerjs-broker/package.json packages/peerjs-broker/
COPY packages/websocket-service/package.json packages/websocket-service/
COPY packages/cli-contract/package.json packages/cli-contract/
COPY packages/party-files/package.json packages/party-files/
COPY packages/console-job-api/package.json packages/console-job-api/
COPY packages/printed-run-commands/package.json packages/printed-run-commands/
COPY packages/page-serving/package.json packages/page-serving/
COPY packages/sample-data/package.json packages/sample-data/
COPY apps/cli/package.json apps/cli/
COPY apps/web/package.json apps/web/
COPY apps/console/package.json apps/console/
COPY lib lib
# npm ci resolves nothing: it installs exactly the committed lockfile (including
# each registry package's integrity hash) and fails if a manifest disagrees with
# it, so an image rebuild cannot drift from the tree CI tested. apps/web and
# apps/console are in scope with their dev deps because `vite build` and its
# plugins are devDependencies; what keeps those out of the shipped image is the
# production rebuild at the end of this stage rather than anything about this
# scope, the runtime stage taking the self-contained builds in
# apps/console/dist/ and none of this tree.
# The root .npmrc copied in above puts the install-script policy in force here as
# it is locally and in CI; what that does and does not reach is in
# docs/spec/THIRD_PARTY_CODE.md.
RUN --mount=type=cache,target=/root/.npm \
  npm ci -w packages/crypto-primitives -w packages/errors -w packages/large-collections -w packages/untrusted-text -w packages/relay-protocol -w packages/document-schema -w packages/linkage-terms -w packages/csv -w packages/connection-settings -w packages/failure-causes -w packages/standardization -w packages/connection -w packages/file-sync -w packages/relay -w packages/webrtc -w packages/session -w packages/psi -w packages/signing -w packages/records -w packages/exchange-file -w packages/consent -w packages/exchange -w packages/peerjs-broker -w packages/websocket-service -w packages/cli-contract -w packages/party-files -w packages/console-job-api -w packages/printed-run-commands -w packages/page-serving -w packages/sample-data -w apps/cli -w apps/web -w apps/console

COPY tsconfig.base.json tsconfig.library.json tsconfig.json ./
# The plugins that write the license text of each package the CLI, console server
# and browser builds inline, the module that reads from the manifests which
# packages the CLI build inlines, and its TypeScript plugin.
COPY scripts/lib/bundleNotices.mjs scripts/lib/bundleNotices.d.mts scripts/lib/cliBundle.mjs scripts/lib/cliBundle.d.mts scripts/lib/transpileTypeScript.mjs scripts/lib/
COPY packages/crypto-primitives/tsconfig.json packages/crypto-primitives/
COPY packages/crypto-primitives/src packages/crypto-primitives/src/
COPY packages/errors/tsconfig.json packages/errors/
COPY packages/errors/src packages/errors/src/
COPY packages/large-collections/tsconfig.json packages/large-collections/
COPY packages/large-collections/src packages/large-collections/src/
COPY packages/untrusted-text/tsconfig.json packages/untrusted-text/
COPY packages/untrusted-text/src packages/untrusted-text/src/
COPY packages/relay-protocol/tsconfig.json packages/relay-protocol/
COPY packages/relay-protocol/src packages/relay-protocol/src/
COPY packages/document-schema/tsconfig.json packages/document-schema/
COPY packages/document-schema/src packages/document-schema/src/
COPY packages/linkage-terms/tsconfig.json packages/linkage-terms/
COPY packages/linkage-terms/src packages/linkage-terms/src/
COPY packages/csv/tsconfig.json packages/csv/
COPY packages/csv/src packages/csv/src/
COPY packages/connection-settings/tsconfig.json packages/connection-settings/
COPY packages/connection-settings/src packages/connection-settings/src/
COPY packages/failure-causes/tsconfig.json packages/failure-causes/
COPY packages/failure-causes/src packages/failure-causes/src/
COPY packages/standardization/tsconfig.json packages/standardization/
COPY packages/standardization/src packages/standardization/src/
COPY packages/connection/tsconfig.json packages/connection/
COPY packages/connection/src packages/connection/src/
COPY packages/file-sync/tsconfig.json packages/file-sync/
COPY packages/file-sync/src packages/file-sync/src/
COPY packages/relay/tsconfig.json packages/relay/
COPY packages/relay/src packages/relay/src/
COPY packages/webrtc/tsconfig.json packages/webrtc/
COPY packages/webrtc/src packages/webrtc/src/
COPY packages/session/tsconfig.json packages/session/
COPY packages/session/src packages/session/src/
COPY packages/psi/tsconfig.json packages/psi/
COPY packages/psi/src packages/psi/src/
COPY packages/signing/tsconfig.json packages/signing/
COPY packages/signing/src packages/signing/src/
COPY packages/records/tsconfig.json packages/records/
COPY packages/records/src packages/records/src/
COPY packages/exchange-file/tsconfig.json packages/exchange-file/
COPY packages/exchange-file/src packages/exchange-file/src/
COPY packages/consent/tsconfig.json packages/consent/
COPY packages/consent/src packages/consent/src/
COPY packages/exchange/tsconfig.json packages/exchange/
COPY packages/exchange/src packages/exchange/src/
COPY packages/cli-contract/tsconfig.json packages/cli-contract/
COPY packages/cli-contract/src packages/cli-contract/src/
COPY packages/party-files/tsconfig.json packages/party-files/
COPY packages/party-files/src packages/party-files/src/
COPY packages/printed-run-commands/tsconfig.json packages/printed-run-commands/
COPY packages/printed-run-commands/src packages/printed-run-commands/src/
COPY apps/cli/tsconfig.json apps/cli/rollup.config.mjs apps/cli/
COPY apps/cli/src apps/cli/src/
# The CLI and the web build bundle the workspace packages from their source
# (file: workspace dependencies), so none has a build step.
RUN npm run build -w apps/cli

# apps/web build inputs: the console build's config, the vite config it
# takes its aliases from and the module graph guard it installs, the postcss
# and TypeScript config, the client's index.html, and the source and static
# assets vite reads. The console server's own config and source are in
# apps/console. The packages below are source-only workspaces the two import (no
# build step of their own), so their source is a build input here too.
COPY packages/peerjs-broker/tsconfig.json packages/peerjs-broker/
COPY packages/peerjs-broker/src packages/peerjs-broker/src/
COPY packages/websocket-service/tsconfig.json packages/websocket-service/
COPY packages/websocket-service/src packages/websocket-service/src/
COPY packages/console-job-api/tsconfig.json packages/console-job-api/
COPY packages/console-job-api/src packages/console-job-api/src/
COPY packages/page-serving/tsconfig.json packages/page-serving/
COPY packages/page-serving/src packages/page-serving/src/
COPY packages/sample-data/tsconfig.json packages/sample-data/
COPY packages/sample-data/src packages/sample-data/src/
COPY apps/web/vite.config.ts apps/web/vite.console.config.ts apps/web/postcss.config.cjs apps/web/tsconfig.json apps/web/index.html apps/web/
COPY apps/web/hosted/moduleGraphGuard.ts apps/web/hosted/
COPY apps/web/src apps/web/src/
COPY apps/web/public apps/web/public/
COPY apps/console/vite.config.ts apps/console/tsconfig.json apps/console/
COPY apps/console/src apps/console/src/
# The console's browser app includes NOTICE's entries for the PSI engine.
COPY NOTICE ./
# Build the console: `build:console` writes the single-page client to
# apps/console/dist/console/ and `build:console-server` the console server,
# every dependency bundled in, to apps/console/dist/console-server/, so the
# runtime stage copies only those two. Both scripts set
# VITE_DEPLOYMENT_PROFILE=console, which drops the browser-only file-assurance
# copy and routes a filedrop channel to the server-side job driver (see
# apps/web/src/utils/clientConfig.ts). The release version is baked into the
# client bundle so the `docker run` lines the console's partner accept kit
# prints name this image rather than the floating tag. It is read from the
# apps/cli manifest copied above -- the canonical release version this image is
# tagged with (docs/RELEASES.md) -- rather than taken as a build argument, which
# could disagree with it. Scoped to this RUN because it is a build input for the
# client bundle only.
#
# The read is gated rather than carried as an assignment prefix on the build
# command: a prefix gives the RUN the BUILD's exit status, so a reader that
# fails, or a manifest carrying no version, bakes an empty value and ships an
# image whose kit quietly names the floating tag instead
# (apps/web/src/bench/acceptKit.ts). `set -e` fails the layer on the reader,
# `test -n` on the empty value, and the build runs only past both.
RUN set -eu; \
  VITE_ALCOVE_VERSION="$(node -p "require('/build/apps/cli/package.json').version ?? ''")"; \
  test -n "$VITE_ALCOVE_VERSION"; \
  export VITE_ALCOVE_VERSION; \
  npm run build:console -w apps/web; \
  npm run build:console-server -w apps/console

# The runtime the runtime stage ships, staged into /runtime by
# scripts/stage-runtime.mjs, which also stages the native Windows tree: the
# same lockfile-exact resolution as above with the build's own dependencies
# left out, installed into an empty folder, and the built files the runtime
# runs beside it. Why the install takes the flags it does: that script, and
# docs/spec/CONTAINER_IMAGES.md for the measurements.
COPY scripts/stage-runtime.mjs scripts/
RUN --mount=type=cache,target=/root/.npm \
  node scripts/stage-runtime.mjs /build /runtime

FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

# Metadata the package page on ghcr.io shows. For an organization package the
# source label links and grants nothing: repository write access is set under
# the package's Manage Actions access (docs/RELEASES.md, step 8). The release
# workflow adds the same labels through docker/metadata-action.
LABEL org.opencontainers.image.source="https://github.com/georgetown-mdi/alcove" \
      org.opencontainers.image.description="Alcove: privacy-preserving record linkage over SFTP, a shared folder, or WebRTC" \
      org.opencontainers.image.licenses="Apache-2.0"

# The runtime stage resolves no npm dependency: it copies the runtime the
# builder staged, production node_modules and builds together.
# Every runtime dependency and transitive is thereby frozen to the committed
# package-lock.json -- re2js in particular runs partner-supplied transform
# regexes and must behave byte-identically on both parties or PSI keys silently
# mismatch.
#
# Exactly one OS package is fetched from the Alpine mirror while this stage
# builds, at whatever version that mirror carries: samba-client, for the Windows
# file-drop setup scripts (support/windows-network-filedrop/), which run their
# SMB probe inside this image. The networks that probe exists to diagnose are the
# ones where a container cannot reach the Alpine mirror at all, so the tool has
# to be in the image rather than fetched when the probe runs. Why it floats
# rather than being version-pinned, and what the float costs:
# docs/spec/CONTAINER_IMAGES.md, "The Docker image's dependency freeze". How a
# version the mirror has since fixed reaches the scanned image:
# docs/spec/DEPENDENCY_PINS.md, which also holds the residual npm float.
RUN apk add --no-cache samba-client

# samba-client pulls in linux-pam, whose /usr/sbin/unix_chkpwd lands setgid
# `shadow`. Neither role authenticates a Unix account, so the bit buys the image
# nothing, and taking it off makes the helper a non-boundary outright rather than
# one whose reach rests on what /etc/shadow happens to carry. image_smoke.yaml
# measures the built image's whole setuid/setgid inventory against the empty set
# this leaves, so a second bit cannot arrive unremarked; see
# docs/spec/CONTAINER_IMAGES.md.
RUN chmod g-s /usr/sbin/unix_chkpwd

# The base image's package manager, taken out of the runtime stage. Neither role
# runs npm, npx, corepack or yarn -- the entrypoint execs node directly, and the
# console server spawns the CLI entry the same way -- while the npm CLI and the
# Yarn classic install the base bundles bring a dependency tree of their own
# that the image vulnerability scan reads and that no pin in this repository
# moves. Taking it out leaves that scan two remedies, both of them this
# repository's: a system package moves with the base digest, a package under
# /app with the lockfile. `rm -rf` on a path the base does not hold is a no-op,
# so this stands whichever of these the pinned base ships; image_smoke.yaml
# asserts none of the five resolves in the built image.
RUN rm -rf \
  /usr/local/lib/node_modules/npm \
  /usr/local/lib/node_modules/corepack \
  /usr/local/bin/npm \
  /usr/local/bin/npx \
  /usr/local/bin/corepack \
  /usr/local/bin/yarn \
  /usr/local/bin/yarnpkg \
  /opt/yarn-v*

WORKDIR /app
# The runtime the builder staged: the production node_modules and the builds it
# runs. The staging fails on a link whose target it does not stage, and
# image_smoke.yaml compares the /app this copy makes with
# .github/image-app-layout/.
COPY --from=builder /runtime ./
# The attributions, among them the notice of a package the CLI loads that ships
# no license file, and the OS-package lists and source terms NOTICE points at.
COPY NOTICE NOTICE-os-packages.md NOTICE-os-packages-default.tsv NOTICE-os-packages-fips.tsv /app/

# The deployment profile the job-API gate (apps/console/src/jobs/gate.ts) reads
# from the process environment at runtime: the same `console` the build scripts
# baked into the client bundle, so the server enables the job API the client
# offers.
ENV VITE_DEPLOYMENT_PROFILE=console

# The console server binds 127.0.0.1 unless HOST says otherwise, and a
# loopback bind inside the container is unreachable through a published port.
# Which host interfaces reach the console is decided by the `-p` publish
# binding instead (docs/CONSOLE.md).
ENV HOST=0.0.0.0

# The server spawns the CLI as a subprocess; its default binary resolution walks
# up from the server module and would not find the CLI in this image layout, so
# pin it explicitly to the shipped CLI entry (see
# apps/console/src/jobs/cliDriver.ts).
ENV JOB_CLI_BINARY=/app/apps/cli/dist/index.js

# The entrypoint dispatches: `serve` starts the web console server on this port
# (apps/web default PORT=3000); any other argv runs the CLI unchanged.
EXPOSE 3000

# One script switches between the two roles: `serve` runs the web console server,
# every other argv vector runs the CLI byte-for-byte (backwards compatible with
# existing `docker run ghcr.io/georgetown-mdi/alcove <cli-args>` callers). `exec` in the script
# makes node PID 1 so it receives signals directly.
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

# Everything the container must WRITE, created and handed to the unprivileged
# account the USER below drops to. /app is deliberately not among them: it stays
# root-owned and world-readable, so the running process reads and executes its
# own code without being able to rewrite it.
#
#   /work is the default working directory, so a run with no bind mount still
#   has somewhere to write. A bind mount replaces it and carries the HOST
#   directory's ownership instead -- what an operator has to do about that is in
#   docs/RUNNING_THE_CONTAINER.md.
#
#   /run/alcove is the console's pasted-credential scratch directory
#   (apps/console/src/jobs/sftpScratch.ts). Its parent /run is root-owned, so an
#   unprivileged server cannot create it at boot -- and that boot fails closed
#   rather than starting without it.
#
# /work and the home directory belong to group 0 with the owner's permissions,
# so the CLI also runs under an arbitrary uid with gid 0, as OpenShift's
# restricted SCC starts it
# (docs/RUNNING_THE_CONTAINER.md, Kubernetes and OpenShift).
RUN mkdir -p /work /run/alcove/sftp-credentials \
  && chown -R node:node /run/alcove \
  && chmod -R 700 /run/alcove \
  && chown -R 1000:0 /work /home/node \
  && chmod -R g=u /work /home/node

# Stated rather than left to the runtime's passwd lookup, so a `~` in a path
# resolves under an account `docker run --user` names with no passwd entry.
ENV HOME=/home/node

# The folder the CLI keeps the signing identity in, in place of the home
# folder, which is lost when the container ends. The image never creates it:
# with nothing mounted there, the identity is kept beside the configuration,
# with a warning on every run (docs/RUNNING_THE_CONTAINER.md).
ENV ALCOVE_SIGNING_DIR=/run/signing

# Drop to the base image's `node` account (uid 1000, gid 1000) for both roles.
# Nothing the entrypoint dispatches to needs privilege: the CLI writes only into
# the operator's mounted working directory, and the console server binds an
# unprivileged port. Numeric, so a Kubernetes runAsNonRoot check can verify it
# without a runAsUser. Placed after every COPY and RUN above so those still
# build as root, and before the WORKDIR below so the ENTRYPOINT inherits it.
USER 1000:1000

WORKDIR /work

# --expose-gc lets the library release the single-pass linkage's transient
# allocation peak at the phase boundaries (relieveTransientMemory in
# packages/psi/src/singlePassLink.ts), lowering the receiver's peak RSS; a
# no-op for every other command. Node consumes the flag, so it does not reach
# the CLI's argv. The entrypoint script applies the PSI engine's heap ceiling
# (docs/spec/FILE_SYNC_MEMORY.md, "Memory a PSI round needs") to both roles and
# this flag to the CLI role, and dispatches `serve` to the web server, which
# starts its own CLI processes with the same flag; see docker-entrypoint.sh.
ENTRYPOINT ["/app/docker-entrypoint.sh"]
