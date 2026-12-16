# Production image of the web app + the HTTPS front door (A11). Build context = repository root.
# Stage 1 builds the static app (vite build + bundle budget). Stage 2 is Caddy: it serves the app,
# sends the security headers (same values as web/vite.config.ts SECURITY_HEADERS), gets and renews
# the Let's Encrypt certificates on its own, and forwards /v1 to the API (one origin for the browser).
# The Mosaid staff dashboard (plan 2026-11-20-admin-dashboard D4) is built in the same stage, to its own
# folder (web/dist-admin -> /srv/admin), served on ADMIN_DOMAIN only.
# Base images: pinned (version + digest). docker-compose.prod.yml passes the same values as build
# args (x-image-* at its top = the one place to bump; docs/deploy/README.md "Images de base").
ARG NODE_IMAGE=public.ecr.aws/docker/library/node:24.22.3-bookworm-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530
ARG CADDY_IMAGE=public.ecr.aws/docker/library/caddy:2.11.9@sha256:ba5419d52b77fc3e52d78418342ed27f009d9d36dbae790d12a5dfbbde1b4ab7

FROM ${NODE_IMAGE} AS build
WORKDIR /srv
COPY contract/package.json contract/package-lock.json contract/
RUN cd contract && npm ci --omit=dev --no-audit --no-fund
COPY web/package.json web/package-lock.json web/
RUN cd web && npm ci --no-audit --no-fund
COPY contract/src contract/src
COPY web/ web/
# "Nous contacter" WhatsApp number (web/.env.example). Left as the token = the button is hidden.
ARG VITE_CONTACT_WHATSAPP=__MOSAID_CONTACT_WHATSAPP__
ENV VITE_CONTACT_WHATSAPP=${VITE_CONTACT_WHATSAPP}
RUN cd web && npm run build
# The admin dashboard: its own entry (admin.html), its own folder; build:admin also checks that no admin
# code leaked into the app bundle (tools/no-admin-in-app.mjs).
RUN cd web && npm run build:admin
# W5-7 Customer portal: its own entry (portal.html), its own folder; build:portal verifies zero internal routes/ops.
RUN cd web && npm run build:portal

FROM ${CADDY_IMAGE}
COPY deploy/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /srv/web/dist /srv/www
COPY --from=build /srv/web/dist-admin /srv/admin
COPY --from=build /srv/web/dist-portal /srv/portal
# ADMIN_ALLOW_IPS (commas) -> ADMIN_CADDY_ALLOW (spaces, or everyone when empty) for the Caddyfile.
COPY --chmod=755 deploy/caddy/env.sh /usr/local/bin/mosaid-caddy-env
# The public site (SITE_DOMAIN): landing/ as it is, no build step (tools/, README, .ref/ left out by
# web.Dockerfile.dockerignore).
COPY landing/ /srv/site
# Not root: uid 1000 owns Caddy's data (certificates) and config folders; a fresh named volume takes
# this owner. Binding 80/443 as non-root: sysctl net.ipv4.ip_unprivileged_port_start=0 (compose).
RUN mkdir -p /data/caddy /config/caddy && chown -R 1000:1000 /data /config
USER 1000:1000
# ENTRYPOINT resets the base image's CMD: restated as it is in the caddy image.
ENTRYPOINT ["/usr/local/bin/mosaid-caddy-env"]
CMD ["caddy", "run", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile"]
# Admin API (localhost:2019 inside the container) answers the health check.
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:2019/config/ || exit 1
