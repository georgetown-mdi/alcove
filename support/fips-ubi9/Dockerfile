# The base image CI builds the Red Hat UBI 9 FIPS image on, with the recipe in
# support/fips-base/: Red Hat's minimal Node.js 26 image. Nothing builds this
# file. scripts/fips-base-smoke.mjs and
# scripts/generate-os-package-attribution.mjs read the pin from it, and
# Dependabot's block for this folder moves it. The recipe's own base is an
# argument with no usable default, so that folder has no pin to move.
FROM registry.access.redhat.com/ubi9/nodejs-26-minimal@sha256:c03e19c5bc61080430d6e59dc930c849cc5651c9c4f1ff2374c4bee0fec0784d
