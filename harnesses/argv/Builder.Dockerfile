FROM node@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d
# Reviewed distribution dependencies only. Repository code is absent here.
RUN apt-get update && apt-get install -y --no-install-recommends build-essential pkg-config cmake autoconf automake libtool bison flex libonig-dev && rm -rf /var/lib/apt/lists/*
ENV HOME=/tmp TMPDIR=/tmp
USER 65534:65534
