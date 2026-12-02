FROM node@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d
# Only distribution build dependencies run in this network-enabled image stage.
# The repository is absent from this build context and is built later offline.
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config zlib1g-dev && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp TMPDIR=/tmp
USER 65534:65534
