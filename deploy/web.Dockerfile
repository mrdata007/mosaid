# Production image of the web app + the HTTPS front door (A11). Build context = repository root.
# Stage 1 builds the static app (vite build + bundle budget). Stage 2 is Caddy: it serves the app,
# sends the security headers (same values as web/vite.config.ts SECURITY_HEADERS), gets and renews
# the Let's Encrypt certificates on its own, and forwards /v1 to the API (one origin for the browser).
FROM node:24-bookworm-slim AS build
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

FROM caddy:2
COPY deploy/caddy/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /srv/web/dist /srv/www
# Admin API (localhost:2019 inside the container) answers the health check.
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1:2019/config/ || exit 1
