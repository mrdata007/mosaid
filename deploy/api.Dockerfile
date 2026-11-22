# Production images of the API (A11). Build context = repository root:
#   docker compose -f deploy/docker-compose.prod.yml build
# Two targets:
#   api  the server (and the one-shot `migrate` service). Runs TypeScript with tsx, a runtime
#        dependency of api/ (no compile step yet), as the unprivileged `node` user.
#   ops  backup / restore tools: the api code (knowledge/ included, it is under /srv) + node + pg_dump/pg_restore 16 (same major as the
#        database) + age (dump encryption) + rclone (copy to the backup box) + curl (alert hook).

# Base images: pinned (version + digest). docker-compose.prod.yml passes the same values as build
# args (x-image-* at its top = the one place to bump; docs/deploy/README.md "Images de base").
ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
ARG PG_IMAGE=postgres:16.16@sha256:dd2bf3ce2dc83a81674cf7f217fcfd8a5009a4b325dda5b843bfee82a06cff6f

# ---- api -------------------------------------------------------------------------------------
FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production
# 0193: argon2 (passwords, up to 4 at once), scrypt (PINs) and file I/O share libuv's thread pool
# (default 4 threads): 16 keeps PIN logins and files moving while 4 password hashes run.
ENV UV_THREADPOOL_SIZE=16
WORKDIR /srv
COPY contract/package.json contract/package-lock.json contract/
RUN cd contract && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY api/package.json api/package-lock.json api/
RUN cd api && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
# knowledge/: the sector packs the AI reading uses (api/src/ai imports ../../../knowledge/src, the packs
# are read from /srv/knowledge/<sector>/pack.yaml). Runtime packages only (yaml, zod).
COPY knowledge/package.json knowledge/package-lock.json knowledge/
RUN cd knowledge && npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY contract/src contract/src
COPY db/src db/src
COPY db/migrations db/migrations
COPY api/src api/src
COPY pyproject.toml .
# Worker libraries and French/Arabic OCR live in the API image. A lean development build can
# set MARCHES_LAYOUT=0; normal builds preload the table and layout models for offline requests.
ARG MARCHES_LAYOUT=1
ENV MARCHES_PYTHON=/opt/marches/bin/python DOCLING_ARTIFACTS_PATH=/opt/docling-models
RUN apt-get update && apt-get install -y --no-install-recommends python3-venv tesseract-ocr libgl1 libglib2.0-0 tesseract-ocr-fra tesseract-ocr-ara \
    && rm -rf /var/lib/apt/lists/* && python3 -m venv /opt/marches \
    && if [ "$MARCHES_LAYOUT" = 1 ]; then \
         /opt/marches/bin/pip install --no-cache-dir --no-deps --only-binary=:all: 'torch==2.15.0+cpu' 'torchvision==0.29.2+cpu' --index-url https://download.pytorch.org/whl/cpu \
         && /opt/marches/bin/pip install --no-cache-dir '.[layout]' 'torch==2.15.0+cpu' 'torchvision==0.29.2+cpu' \
         && /opt/marches/bin/python -m worker.bake_models \
         && chmod -R a+rX "$DOCLING_ARTIFACTS_PATH" \
         && HF_HUB_OFFLINE=1 /opt/marches/bin/python -m worker.bake_models --smoke; \
       else /opt/marches/bin/pip install --no-cache-dir .; fi
ENV HF_HUB_OFFLINE=1
ARG MARCHES_VECTORS=0
RUN if [ "$MARCHES_VECTORS" = 1 ]; then /opt/marches/bin/pip install --no-cache-dir '.[multilingual,vectors]'; fi
# Code + every pack folder; tests left out by api.Dockerfile.dockerignore.
COPY knowledge/ knowledge/
COPY deploy/scripts/ops /srv/deploy
# FILES_DIR and the backup staging folder: created here so a fresh named volume takes this owner.
RUN mkdir -p /data/files /backup && chown node:node /data/files /backup && chmod 700 /data/files /backup
USER node
WORKDIR /srv/api
EXPOSE 8080
CMD ["node_modules/.bin/tsx", "src/main.ts"]

# ---- ops -------------------------------------------------------------------------------------
# Based on the same postgres:16 image as the database, so pg_dump / pg_restore match the server.
FROM ${PG_IMAGE} AS ops
RUN apt-get update \
 && apt-get install -y --no-install-recommends age rclone curl ca-certificates \
 && rm -rf /var/lib/apt/lists/*
# Node from the api image (same version), and the whole /srv tree (code + node_modules + scripts).
COPY --from=api /usr/local/bin/node /usr/local/bin/node
COPY --from=api /srv /srv
# uid 1000 = `node` in the api image: both read and write the same volumes.
RUN (getent passwd 1000 >/dev/null || useradd -u 1000 -m -s /bin/bash ops) \
 && mkdir -p /data/files /backup && chown 1000:1000 /data/files /backup && chmod 700 /data/files /backup \
 && chmod 755 /srv/deploy/*.sh
ENV NODE_ENV=production HOME=/tmp
USER 1000
WORKDIR /srv/api
ENTRYPOINT []
CMD ["/srv/deploy/backup.sh"]
