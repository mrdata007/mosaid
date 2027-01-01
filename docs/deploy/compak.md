# COMPAK behind Mosaid's front door

COMPAK is a separate app (own repository, containers, database) on the same server. Mosaid's Caddy holds ports 80
and 443, so it also receives `app.compak.ma`, makes its HTTPS certificate and passes every request to the container
`compak-front`, port 80, over the Docker network `compak_front`. Nothing else is shared.

## Before this goes live

1. **DNS**: `app.compak.ma` has an A record to this server (`dig +short app.compak.ma`). Without it the certificate
   fails and Caddy keeps retrying. The Mosaid sites are not affected.
2. **Only `compak-front` is on the network.** COMPAK's other containers (API, database, ...) stay on COMPAK's own
   networks. Docker gives each container its compose service name on every network it joins, so a COMPAK service called
   `api` on `compak_front` would **receive Mosaid's own API traffic** (tested: Docker answers with that one). The names
   `api`, `admin-api-edge` and `n8n` must never exist on this network. Check:

       docker network inspect compak_front --format '{{range .Containers}}{{println .Name}}{{end}}'
       docker inspect <compak-front container> --format '{{json .NetworkSettings.Networks.compak_front.Aliases}}'

   The first lists COMPAK's front container (and Mosaid's `web` once live), nothing else. The second has `compak-front`
   and none of the three names above.
3. Best made without internet access: `docker network create --internal compak_front` (what `mosaid.sh` does). With
   internet access, Docker makes it `web`'s way out instead of Mosaid's own `edge` network; that works too.
4. COMPAK's compose file declares the network `external: true` too, and its front service is named (or aliased)
   `compak-front` and listens on port 80 in plain HTTP.

## What happens when something is missing

| Missing | Result |
|---|---|
| `compak-front` stopped or never started | 502 on `app.compak.ma` only |
| DNS record | no certificate, so no `app.compak.ma`; the Mosaid sites are fine |
| network `compak_front` | `deploy/mosaid.sh up` and `restart` create it, empty. Compose alone would refuse to start all of Mosaid |

Never delete the network while Mosaid's `web` is stopped: `web` could then only start again through
`deploy/mosaid.sh restart`. A test machine sets `COMPAK_DOMAIN` to a `.localhost` name, so it never asks for the real
certificate.
