# The home of the BuildKit image pin that the docker/setup-buildx-action steps
# in release.yaml and image_smoke.yaml pass as an input. Nothing builds this
# file.
#
# Dependabot reads no action input, so the docker entry for
# /scripts/builder-images in .github/dependabot.yml raises a bump here, and
# scripts/dockerhub-login.test.mjs fails until the same pull request sets
# every step's input to the new digest.
FROM docker.io/moby/buildkit:v0.35.2@sha256:806a47f64ca083ba5729962932a9a5221cce2caf09948e20e671161835091f0c AS buildkit
