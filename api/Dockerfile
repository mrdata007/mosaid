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
# 0193: argon2 (passwords, up to 4 at once), scrypt (PINs) and file I/O share libuv's thread pool
# (default 4 threads): 16 keeps PIN logins and files moving while 4 password hashes run.
ENV UV_THREADPOOL_SIZE=16
USER node
WORKDIR /srv/api
EXPOSE 8080
CMD ["node_modules/.bin/tsx", "src/main.ts"]
