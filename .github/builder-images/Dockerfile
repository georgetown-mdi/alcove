# The home of the BuildKit image pin that the docker/setup-buildx-action steps
# creating a builder, in release.yaml and image_smoke.yaml, pass as an input.
# Nothing builds this file.
#
# Dependabot reads no action input, so the docker entry for
# /.github/builder-images in .github/dependabot.yml raises a bump here, and
# scripts/dockerhub-login.test.mjs fails until the same pull request sets
# each of those steps' input to the new digest.
FROM docker.io/moby/buildkit:v0.34.2@sha256:c5f8862f52499773af85bc07695b2379ef08e8002352b0df2c4864c91d78dabe AS buildkit
