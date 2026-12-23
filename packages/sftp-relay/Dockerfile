# The SFTP relay's image (packages/sftp-relay), built from the repository root:
#
#   docker build -f packages/sftp-relay/Dockerfile -t alcove-sftp-relay .
#
# Base pinned to node:26-alpine's multi-arch index digest in both stages, the
# digest the default image pins (Dockerfile); the docker ecosystem entry for
# /packages/sftp-relay in .github/dependabot.yml raises a bump of this copy.
FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb AS builder
ENV NPM_CONFIG_UPDATE_NOTIFIER=false

WORKDIR /build

# The lockfile-exact install of the workspaces the bundle reads: the WebSocket
# service, the packages it imports, and the relay with its build tools. The root .npmrc puts the
# install-script policy in force here as in CI.
COPY .npmrc package.json package-lock.json ./
COPY packages/crypto-primitives/package.json packages/crypto-primitives/
COPY packages/errors/package.json packages/errors/
COPY packages/untrusted-text/package.json packages/untrusted-text/
COPY packages/websocket-service/package.json packages/websocket-service/
COPY packages/sftp-relay/package.json packages/sftp-relay/
COPY lib lib
RUN --mount=type=cache,target=/root/.npm \
  npm ci -w packages/crypto-primitives -w packages/errors -w packages/untrusted-text -w packages/sftp-relay

COPY tsconfig.base.json tsconfig.library.json tsconfig.json ./
# The relay's build configuration, and the plugin that heads each chunk of the
# relay build with the license text of each package the chunk inlines.
COPY scripts/lib/bundleNotices.mjs scripts/lib/serviceBundle.mjs scripts/lib/transpileTypeScript.mjs scripts/lib/
COPY packages/crypto-primitives/src packages/crypto-primitives/src/
COPY packages/errors/src packages/errors/src/
COPY packages/untrusted-text/src packages/untrusted-text/src/
COPY packages/websocket-service/src packages/websocket-service/src/
COPY packages/sftp-relay/rollup.config.mjs packages/sftp-relay/
COPY packages/sftp-relay/src packages/sftp-relay/src/
RUN npm run build -w packages/sftp-relay

FROM node:26-alpine@sha256:454d0b047f8c94058fee4e5c4c05c6ff84eb61989321c334cbb6f343f295a9eb

LABEL org.opencontainers.image.source="https://github.com/georgetown-mdi/alcove" \
      org.opencontainers.image.description="Alcove SFTP relay: forwards each WebSocket from an allowed browser origin to one SFTP server" \
      org.opencontainers.image.licenses="Apache-2.0"

# The relay runs node alone, so the package managers the base bundles are
# taken out, as the default image takes them out (Dockerfile).
RUN rm -rf \
  /usr/local/lib/node_modules/npm \
  /usr/local/lib/node_modules/corepack \
  /usr/local/bin/npm \
  /usr/local/bin/npx \
  /usr/local/bin/corepack \
  /usr/local/bin/yarn \
  /usr/local/bin/yarnpkg \
  /opt/yarn-v*

# One file, every module it runs bundled in (rollup.config.mjs), root-owned so
# the account below cannot rewrite it.
WORKDIR /app
COPY --from=builder /build/packages/sftp-relay/dist/sftp-relay.mjs /app/sftp-relay.mjs

USER node

# It binds every interface inside the container; which host interfaces reach
# it is the `-p` publish binding's choice (docs/DEPLOYMENT.md). The operator
# adds `--target` and `--allowed-origin` to the run.
EXPOSE 8080
ENTRYPOINT ["node", "/app/sftp-relay.mjs", "--host", "0.0.0.0", "--port", "8080"]
