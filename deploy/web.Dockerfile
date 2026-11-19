# Production image of the web app + the HTTPS front door (A11). Build context = repository root.
# Stage 1 builds the static app (vite build + bundle budget). Stage 2 is Caddy: it serves the app,
# sends the security headers (same values as web/vite.config.ts SECURITY_HEADERS), gets and renews
# the Let's Encrypt certificates on its own, and forwards /v1 to the API (one origin for the browser).
# Base images: pinned (version + digest). docker-compose.prod.yml passes the same values as build
# args (x-image-* at its top = the one place to bump; docs/deploy/README.md "Images de base").
ARG NODE_IMAGE=node:24.22.3-bookworm-slim@sha256:dc26ae92c9fb15cf6b1d63e20f0944b2efe0f115b20e00be48fb23fceb061c54
ARG CADDY_IMAGE=caddy:2.11.9@sha256:4851e54a46b206517c574821bb5cc67f170d2156041e9fbc4c9193b45e84a75b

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

FROM ${CADDY_IMAGE}
COPY deploy/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /srv/web/dist /srv/www
# The public site (SITE_DOMAIN): landing/ as it is, no build step (tools/, README, .ref/ left out by
# web.Dockerfile.dockerignore).
COPY landing/ /srv/site
# Not root: uid 1000 owns Caddy's data (certificates) and config folders; a fresh named volume takes
# this owner. Binding 80/443 as non-root: sysctl net.ipv4.ip_unprivileged_port_start=0 (compose).
RUN mkdir -p /data/caddy /config/caddy && chown -R 1000:1000 /data /config
USER 1000:1000
# Admin API (localhost:2019 inside the container) answers the health check.
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:2019/config/ || exit 1
