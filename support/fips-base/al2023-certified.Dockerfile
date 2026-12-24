# An Amazon Linux 2023 base with the certified FIPS provider in place of the
# stock one, which is not certified. The result is a base image for the
# Dockerfile beside this one:
#   docker build --build-arg BASE_IMAGE=<your Amazon Linux 2023 image> \
#     -t al2023-certified -f support/fips-base/al2023-certified.Dockerfile support/fips-base
ARG BASE_IMAGE=public.ecr.aws/amazonlinux/amazonlinux:2023
FROM ${BASE_IMAGE}
USER root
# `swap` because the two packages install the same file (Dockerfile.fips).
RUN dnf -y swap openssl-fips-provider-latest openssl-fips-provider-certified-3.2.2-1.amzn2023 && dnf clean all
