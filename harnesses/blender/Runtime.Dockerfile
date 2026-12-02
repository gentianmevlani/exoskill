FROM node@sha256:de170b39439eb0e5a3444ad7d60b015614a381e10fecae2e30ec9e735122f38d
# Headless Blender 3.4.1 (Debian bookworm arm64) for isolated 3D scene creation,
# animation, Cycles CPU rendering, and .blend inspection.
RUN apt-get update && apt-get install -y --no-install-recommends blender && rm -rf /var/lib/apt/lists/*
USER 65534:65534
ENV HOME=/tmp TMPDIR=/tmp BLENDER_USER_CONFIG=/tmp/blender-cfg BLENDER_USER_SCRIPTS=/tmp/blender-scripts
