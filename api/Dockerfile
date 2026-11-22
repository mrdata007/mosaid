# API image. Build context = repository root (docker-compose.yml sets it):
#   docker compose build api
# Runs TypeScript directly with tsx (a runtime dependency of api/). Block E may switch to a
# compiled build; until then this is for the local stack only.
FROM node:24-bookworm-slim
WORKDIR /srv
COPY contract/package.json contract/package-lock.json contract/
RUN cd contract && npm ci --omit=dev
COPY api/package.json api/package-lock.json api/
RUN cd api && npm ci --omit=dev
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
# 0193: argon2 (passwords, up to 4 at once), scrypt (PINs) and file I/O share libuv's thread pool
# (default 4 threads): 16 keeps PIN logins and files moving while 4 password hashes run.
ENV UV_THREADPOOL_SIZE=16
USER node
WORKDIR /srv/api
EXPOSE 8080
CMD ["node_modules/.bin/tsx", "src/main.ts"]
