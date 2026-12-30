# Layers a released Alcove -fips image onto a FIPS base image your agency has
# approved, and leaves that base's FIPS module as it is:
#   docker build --build-arg BASE_IMAGE=<your base image> -t alcove:fips support/fips-base
# `podman build` takes the same arguments.
# The base needs a glibc userland, dnf or microdnf, and its vendor's FIPS
# provider at /usr/lib64/ossl-modules/fips.so.
# docs/RUNNING_THE_CONTAINER.md, "Building on
# your agency's FIPS base image", is the guide.

# Required. The default is a name no registry can serve, so a build that leaves
# the argument out fails on a name saying which argument to pass.
ARG BASE_IMAGE=base-image.invalid/not-set:pass--build-arg-BASE_IMAGE
ARG ALCOVE_IMAGE=docker.io/gumdi/alcove:latest-fips

FROM ${ALCOVE_IMAGE} AS alcove

# The scripts the RUN lines below mount. They are not mounted from the build
# context: on RHEL 9.9 with SELinux enforcing, `podman build` could not read a
# script mounted that way.
FROM scratch AS scripts
COPY read-module.sh layer.sh clear-setuid.mjs /

# Reads which module the base has. The openssl command it may install stays in
# this stage.
FROM ${BASE_IMAGE} AS module
USER root
RUN --mount=type=bind,from=scripts,source=/read-module.sh,target=/tmp/read-module.sh \
  sh /tmp/read-module.sh /out/fips-module.env

FROM ${BASE_IMAGE}
USER root
COPY --from=module /out/fips-module.env /etc/alcove/fips-module.env
COPY --from=alcove /etc/alcove/fips-only.cnf /etc/alcove/fips-only.cnf
COPY --from=alcove /app /app
RUN --mount=type=bind,from=alcove,source=/opt/node,target=/tmp/alcove-node \
  --mount=type=bind,from=scripts,source=/layer.sh,target=/tmp/layer.sh \
  --mount=type=bind,from=scripts,source=/clear-setuid.mjs,target=/tmp/clear-setuid.mjs \
  sh /tmp/layer.sh

# As Dockerfile.fips sets them, but for the Node folder layer.sh fills. They
# follow layer.sh because dnf does not run under the fips-only configuration.
ENV PATH=/opt/alcove-node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
ENV VITE_DEPLOYMENT_PROFILE=console
ENV HOST=0.0.0.0
ENV JOB_CLI_BINARY=/app/apps/cli/dist/index.js
ENV OPENSSL_CONF=/etc/alcove/fips-only.cnf
ENV OPENSSL_MODULES=/usr/lib64/ossl-modules
ENV HOME=/home/node
ENV ALCOVE_SIGNING_DIR=/run/signing
EXPOSE 3000
USER 1000:1000
WORKDIR /work
ENTRYPOINT ["/app/docker-entrypoint-fips.sh"]
CMD []
