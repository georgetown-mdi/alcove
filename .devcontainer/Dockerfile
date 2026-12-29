# Development container for Alcove. Node 26 (the shipped runtime and the version
# .nvmrc, CI, and the product image pin), running as the non-root `node` user.
# It carries the OpenSSH server the native SFTP test backend spawns and the
# iptables/ipset stack the egress firewall installs at startup, so the full suite
# -- build, unit, lint, typecheck, web dev server, and both SFTP integration
# backends -- runs inside with no Docker present.
#
# The build context is the repository root (devcontainer.json), so the image can
# read package-lock.json; every COPY below names its path from that root.

# The playwright-core version the lockfile installs, which decides the Chromium
# build the browser suite launches. A stage of its own so the main stage's cache
# keys on the version alone: a lockfile change that leaves playwright where it
# was rebuilds nothing below.
FROM node:26-bookworm AS playwright-pin
COPY package-lock.json /pin/package-lock.json
COPY scripts/check-playwright-browser.mjs /pin/scripts/check-playwright-browser.mjs
COPY scripts/lib/lockfile.mjs /pin/scripts/lib/lockfile.mjs
RUN node /pin/scripts/check-playwright-browser.mjs --pinned-version /pin/package-lock.json > /playwright-version

FROM node:26-bookworm

ARG TZ
ENV TZ="$TZ"

ARG CLAUDE_CODE_VERSION=latest

# Base development tools, the OpenSSH server/client the native SFTP test backend
# spawns and keygens against, and the iptables/ipset/dns toolchain the egress
# firewall uses (aggregate collapses the GitHub CIDR list, jq parses the meta
# feed, dnsutils provides dig, iproute2 provides ip).
#
# tinyproxy-bin and netcat-openbsd belong to the second egress lane
# (init-egress-proxy.sh), which both profiles run. The binary-only
# tinyproxy-bin is installed rather than the tinyproxy metapackage over it, so
# the image gains no service unit, no default config listening on 8888, and no
# tinyproxy-owned cron job or logrotate fragment; the system user and the
# whole configuration are the script's own.
# netcat-openbsd provides the `nc` that script uses to test whether the proxy
# is listening, and the `nc` every ssh connection runs as its ProxyCommand
# (.devcontainer/ssh_config). Debian's /etc/ssh/ssh_config already includes
# ssh_config.d/*.conf.
#
# cmake builds the PSI engine (README.md beside this file, Building the engine).
RUN apt-get update && apt-get install -y --no-install-recommends \
  less \
  git \
  procps \
  sudo \
  fzf \
  zsh \
  man-db \
  unzip \
  gnupg2 \
  openssh-server \
  openssh-client \
  iptables \
  ipset \
  iproute2 \
  dnsutils \
  aggregate \
  jq \
  nano \
  vim \
  tinyproxy-bin \
  netcat-openbsd \
  cmake \
  && apt-get clean && rm -rf /var/lib/apt/lists/*

# The GitHub CLI is not in Debian's repositories; add its official signed apt
# source, then install it. (The reference devcontainer's bare `apt-get install
# gh` only works where this source is already configured.)
RUN mkdir -p -m 755 /etc/apt/keyrings \
  && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
  && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list \
  && apt-get update \
  && apt-get install -y --no-install-recommends gh \
  && apt-get clean && rm -rf /var/lib/apt/lists/*

# The Chromium build the web app's browser suites launch through Playwright,
# with the shared libraries it links against, installed from the playwright-core
# version the lockfile pins so the two match. It is baked rather than fetched at
# container creation because the download redirects to storage.googleapis.com,
# which the egress firewall refuses. Root-owned and world-readable: the node
# user launches it but cannot replace or delete it.
#
# The frictions and the layer size: .devcontainer/README.md.
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=playwright-pin /playwright-version /usr/local/share/alcove-playwright-version
RUN npx --yes "playwright-core@$(cat /usr/local/share/alcove-playwright-version)" install --with-deps chromium \
  && chmod -R a+rX "$PLAYWRIGHT_BROWSERS_PATH" \
  && rm -rf /root/.npm \
  && apt-get clean && rm -rf /var/lib/apt/lists/*

# The native sshd test backend spawns an unprivileged sshd, which still fatally
# checks for the privilege-separation directory at startup even when run as a
# normal user; create it at build time so the backend needs no root at test time
# (CI creates the same directory before its native leg).
RUN mkdir -p /run/sshd

# The PSI engine's build toolchain (engine/, README.md beside this file, Building
# the engine). bazelisk runs the Bazel release engine/.bazelversion names;
# `bazel` is the name CI's setup-bazel gives it and CONTRIBUTING.md uses. Both
# digests were computed from two independent downloads of the release asset
# (the host's curl, and curl in a container), which agreed: the release publishes
# no checksum file, so a digest is the build's re-check, not the publisher's.
# BAZELISK_VERSION is `bazelisk-version` in .github/workflows/psi_engine_build.yaml
# and moves by hand with it, with both digests.
ARG BAZELISK_VERSION=1.28.1
ARG BAZELISK_SHA256_ARM64=8ded44b58a0d9425a4178af26cf17693feac3b87bdcfef0a2a0898fcd1afc9f2
ARG BAZELISK_SHA256_AMD64=22e7d3a188699982f661cf4687137ee52d1f24fec1ec893d91a6c4d791a75de8
# default-jre-headless: the WebAssembly link runs the closure compiler's Java
# build on linux-arm64. clang-format-20: the major the engine's CI lint runs
# (psi_engine.yaml); Debian bookworm has only 14, so it comes from apt.llvm.org's
# LLVM 20 branch, whose archive key must carry this fingerprint (the key is
# fetched at build time and checked against it, the way the AWS CLI archive is).
ARG LLVM_APT_FINGERPRINT=6084F3CF814B57C1CF12EFD515CF4D18AF4F7421
RUN set -eu; \
  case "$(dpkg --print-architecture)" in \
  arm64) bazelisk_arch=arm64; bazelisk_sha="$BAZELISK_SHA256_ARM64" ;; \
  amd64) bazelisk_arch=amd64; bazelisk_sha="$BAZELISK_SHA256_AMD64" ;; \
  *) echo "unsupported architecture $(dpkg --print-architecture)"; exit 1 ;; \
  esac; \
  curl -fsSL -o /usr/local/bin/bazelisk "https://github.com/bazelbuild/bazelisk/releases/download/v$BAZELISK_VERSION/bazelisk-linux-$bazelisk_arch"; \
  echo "$bazelisk_sha  /usr/local/bin/bazelisk" | sha256sum -c -; \
  chmod 0755 /usr/local/bin/bazelisk; \
  ln -s bazelisk /usr/local/bin/bazel; \
  curl -fsSL https://apt.llvm.org/llvm-snapshot.gpg.key -o /tmp/llvm-snapshot.gpg.key; \
  gpg --batch --no-default-keyring --keyring /tmp/llvm.gpg --import /tmp/llvm-snapshot.gpg.key; \
  gpg --batch --no-default-keyring --keyring /tmp/llvm.gpg --list-keys "$LLVM_APT_FINGERPRINT" > /dev/null; \
  gpg --batch --no-default-keyring --keyring /tmp/llvm.gpg --export "$LLVM_APT_FINGERPRINT" > /etc/apt/keyrings/apt-llvm-org.gpg; \
  chmod go+r /etc/apt/keyrings/apt-llvm-org.gpg; \
  rm -rf /tmp/llvm-snapshot.gpg.key /tmp/llvm.gpg /tmp/llvm.gpg~ /root/.gnupg; \
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/apt-llvm-org.gpg] https://apt.llvm.org/bookworm/ llvm-toolchain-bookworm-20 main" > /etc/apt/sources.list.d/llvm.list; \
  apt-get update; \
  apt-get install -y --no-install-recommends default-jre-headless clang-format-20; \
  apt-get clean; rm -rf /var/lib/apt/lists/*

# The emsdk toolchain archive the engine's builds fetch from
# storage.googleapis.com, baked here because the egress proxy admits by
# hostname and admitting that name would admit every Cloud Storage bucket
# (README.md beside this file, Building the engine). Bazel finds it through the
# distdir /etc/bazel.bazelrc names, by the URL's basename and the sha256 the
# repository rule declares, so the build makes no fetch for it.
# engine/tools/fetch-toolchain.sh, for the CMake build, finds it through the link
# in the folder ENGINE_TOOLS names, by the first 12 digits of its sha256, and
# unpacks it there.
# EMSDK_VERSION and EMSDK_COMMIT are engine/MODULE.bazel's emsdk_version and the
# git_override commit, and the hash and sha256 values are also
# fetch-toolchain.sh's; scripts/emsdk-pin.test.mjs fails when they differ. The
# revision hash and both sha256 values are the 4.0.10 entry of bazel/revisions.bzl
# at that commit of github.com/emscripten-core/emsdk (sha_linux_arm64, sha_linux).
ARG EMSDK_VERSION=4.0.10
ARG EMSDK_COMMIT=62a853cd3b3134398ce85cde8bb5cbb2ef0194cb
ARG EMSDK_RELEASE_HASH=8103ffedfb0c42d231c6af6859a5a1a832260b43
ARG EMSDK_SHA256_ARM64=0679f459118d80163d0712b0abda00cbc97a90cddf1dcefa9efb1bf89f67baed
ARG EMSDK_SHA256_AMD64=0183f887b56c3f8d4b45826cb49856a3324afb66236ad3c13944c0fd2550cbbc
COPY .devcontainer/bazel.bazelrc /etc/bazel.bazelrc
RUN set -eu; \
  case "$(dpkg --print-architecture)" in \
  arm64) emsdk_archive=wasm-binaries-arm64.tar.xz; emsdk_sha="$EMSDK_SHA256_ARM64" ;; \
  amd64) emsdk_archive=wasm-binaries.tar.xz; emsdk_sha="$EMSDK_SHA256_AMD64" ;; \
  *) echo "unsupported architecture $(dpkg --print-architecture)"; exit 1 ;; \
  esac; \
  mkdir -p /usr/local/share/alcove-bazel-distdir; \
  curl -fsSL -o "/usr/local/share/alcove-bazel-distdir/$emsdk_archive" "https://storage.googleapis.com/webassembly/emscripten-releases-builds/linux/$EMSDK_RELEASE_HASH/$emsdk_archive"; \
  echo "$emsdk_sha  /usr/local/share/alcove-bazel-distdir/$emsdk_archive" | sha256sum -c -; \
  chmod -R a+rX /usr/local/share/alcove-bazel-distdir; \
  mkdir -p /usr/local/share/alcove-engine-tools; \
  ln -s "/usr/local/share/alcove-bazel-distdir/$emsdk_archive" "/usr/local/share/alcove-engine-tools/emscripten-$(printf '%.12s' "$emsdk_sha").archive"; \
  chown node:node /usr/local/share/alcove-engine-tools
ENV ENGINE_TOOLS=/usr/local/share/alcove-engine-tools

# Give the non-root node user a writable global npm prefix (so claude-code can be
# installed -- and self-update -- without root), and put its bin on PATH for login
# shells too: a Dockerfile ENV PATH is rebuilt from scratch by Debian's
# /etc/profile, which both bash and zsh login shells re-source, so the npm-global
# bin (where the `claude` launcher lives) would otherwise drop off an interactive
# terminal's PATH.
RUN mkdir -p /usr/local/share/npm-global && \
  chown -R node:node /usr/local/share/npm-global && \
  echo 'export PATH="$PATH:/usr/local/share/npm-global/bin"' > /etc/profile.d/npm-global-path.sh

# Marks the environment as a dev container for orientation/tooling.
ENV DEVCONTAINER=true

# Create the workspace and Claude config mount points owned by the node user.
# /workspace/node_modules is pre-created and owned by node so the named volume
# mounted there in devcontainer.json (which isolates Linux-built dependencies
# from the bind-mounted host tree) is writable
# by the non-root user on first creation; /home/node/.ssh likewise, mode 0700,
# for the lab key volume (README.md, Lab hosts over SSH).
RUN mkdir -p /workspace/node_modules /home/node/.claude /home/node/.ssh && \
  chmod 0700 /home/node/.ssh && \
  chown -R node:node /workspace /home/node/.claude /home/node/.ssh

WORKDIR /workspace

USER node

ENV NPM_CONFIG_PREFIX=/usr/local/share/npm-global
ENV PATH=$PATH:/usr/local/share/npm-global/bin

ENV SHELL=/bin/zsh
ENV EDITOR=vim
ENV VISUAL=vim

# Claude Code itself, so an agent session runs inside the container.
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}

# Install the two egress-lane scripts, their default-profile allowlist, and the
# ssh_config drop-in that sends every ssh connection through the lane, and
# grant the node user passwordless sudo for those two commands only, so
# devcontainer.json can apply them on start. init-firewall.sh builds the IP
# allowlist; init-egress-proxy.sh adds the hostname lane on top of it. Both
# profiles run both scripts and install the drop-in -- the allowlist is what
# differs, and the infra block below appends its own patterns to the file
# COPYed here.
COPY .devcontainer/init-firewall.sh .devcontainer/init-egress-proxy.sh /usr/local/bin/
COPY .devcontainer/egress-allowlist /usr/local/share/alcove-egress-allowlist
COPY .devcontainer/ssh_config /etc/ssh/ssh_config.d/alcove-egress-proxy.conf
USER root
RUN chmod +x /usr/local/bin/init-firewall.sh /usr/local/bin/init-egress-proxy.sh && \
  chmod 0644 /etc/ssh/ssh_config.d/alcove-egress-proxy.conf && \
  useradd --system --no-create-home --shell /usr/sbin/nologin tinyproxy && \
  { \
  echo "node ALL=(root) NOPASSWD: /usr/local/bin/init-firewall.sh"; \
  echo 'Defaults!/usr/local/bin/init-egress-proxy.sh env_keep += "ALCOVE_EGRESS_EXTRA_HOSTS"'; \
  echo "node ALL=(root) NOPASSWD: /usr/local/bin/init-egress-proxy.sh"; \
  } > /etc/sudoers.d/node-firewall && \
  chmod 0440 /etc/sudoers.d/node-firewall && \
  visudo -c -f /etc/sudoers.d/node-firewall
USER node

# Infrastructure profile, built by .devcontainer/infra/devcontainer.json with
# ALCOVE_INFRA=1: the AWS CLI, the Docker CLIENT, and the wider hostname
# allowlist the proxy lane needs for work against AWS, Cloudflare, Let's
# Encrypt, and a remote EC2 host -- destinations init-firewall.sh's IP allowlist
# cannot express (EC2 in us-west-2 alone is 169 shared-tenant prefixes).
#
# The build arg is declared HERE, below every layer the default profile uses, so
# an ALCOVE_INFRA=0 build reproduces those layers from cache unchanged. The file
# below is COPYed unconditionally -- a COPY cannot be made conditional -- to a
# staging path the RUN either folds into the installed allowlist or deletes, so
# an ALCOVE_INFRA=0 image carries no path this block introduced and its lane
# admits the default profile's hosts and nothing more.
#
# NO Docker daemon and NO socket mount, only the client, for `docker -H
# ssh://user@host` against a remote daemon. The host's Docker socket is root on
# the host, so mounting it would delete the container boundary that is layer 1
# of the security model in README.md.
COPY .devcontainer/infra/egress-allowlist /usr/local/share/alcove-egress-allowlist-infra

ARG ALCOVE_INFRA=0
# Pinned, and both digests were taken from an archive whose detached signature
# verified against the AWS CLI Team key FB5D B77F D5C1 18B8 0511  ADA8 A631
# 0ACC 4672 475C. AWS publishes no checksum file, so the signature is the
# provenance and the digest is what the build re-checks; re-verify the same way
# when bumping the version (README.md beside this file, Infrastructure profile).
# Dependabot raises the version in the aws-cli stage of
# scripts/tool-versions/Dockerfile; scripts/tool-versions.test.mjs holds
# AWSCLI_VERSION to it.
ARG AWSCLI_VERSION=2.44.6
ARG AWSCLI_SHA256_AARCH64=3bcfe314760883f68a7791f9bdb1db6adc6f389f7f3c7fb5c2f0320e383983e6
ARG AWSCLI_SHA256_X86_64=b708499fae77c88d3ba061ca06ac1b0391f2a743b5f23f1f727a78dff33b5b42

USER root
RUN set -eu; \
  if [ "$ALCOVE_INFRA" != "1" ]; then \
  rm -f /usr/local/share/alcove-egress-allowlist-infra; \
  else \
  cat /usr/local/share/alcove-egress-allowlist-infra >> /usr/local/share/alcove-egress-allowlist; \
  rm -f /usr/local/share/alcove-egress-allowlist-infra; \
  case "$(dpkg --print-architecture)" in \
  arm64) awscli_arch=aarch64; awscli_sha="$AWSCLI_SHA256_AARCH64" ;; \
  amd64) awscli_arch=x86_64; awscli_sha="$AWSCLI_SHA256_X86_64" ;; \
  *) echo "ALCOVE_INFRA: unsupported architecture $(dpkg --print-architecture)"; exit 1 ;; \
  esac; \
  curl -fsSL -o /tmp/awscliv2.zip "https://awscli.amazonaws.com/awscli-exe-linux-$awscli_arch-$AWSCLI_VERSION.zip"; \
  echo "$awscli_sha  /tmp/awscliv2.zip" | sha256sum -c -; \
  unzip -q /tmp/awscliv2.zip -d /tmp/awscliv2; \
  /tmp/awscliv2/aws/install; \
  rm -rf /tmp/awscliv2.zip /tmp/awscliv2; \
  install -m 0755 -d /etc/apt/keyrings; \
  curl -fsSL https://download.docker.com/linux/debian/gpg -o /etc/apt/keyrings/docker.asc; \
  chmod go+r /etc/apt/keyrings/docker.asc; \
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/debian $(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list; \
  apt-get update; \
  apt-get install -y --no-install-recommends docker-ce-cli; \
  apt-get clean; rm -rf /var/lib/apt/lists/*; \
  fi
USER node
