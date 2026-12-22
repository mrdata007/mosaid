# Mise en ligne de Mosaid / Putting Mosaid online (A11)

Tout est prêt dans le code. Rien n'est en ligne, aucun compte n'est créé, rien n'est payé.
Le jour où un serveur existe, il faut ce qui est listé en partie 1, puis une commande.

Everything is ready in the code. Nothing is online, no account exists, nothing is paid.
The day a server exists, Ali provides part 1, then one command runs the install.

---

## 1. Ce qu'Ali fournit / What Ali provides

| # | Quoi / What | Où ça va / Where it goes | Notes |
|---|---|---|---|
| 1 | **Un serveur** Ubuntu 24.04 (VPS), 2 vCPU / 4 Go RAM / 80 Go disque minimum, accès SSH root, **son adresse IP** | — | Choisi et payé par Ali. *Chosen and paid by Ali.* |
| 2 | **Accès DNS de `mosaid.ma`** (après l'attribution ANRT / registrar) | 6 enregistrements, voir 3 | *DNS access after the ANRT registration.* |
| 3 | **Une adresse e-mail** lue par Ali | `ACME_EMAIL` | Let's Encrypt y prévient avant l'expiration d'un certificat. *Certificate expiry notices.* |
| 4 | **La clé maître Drive** (`FILES_MASTER_KEY`) | fichier secret du serveur + **2 copies chez Ali** (gestionnaire de mots de passe + papier imprimé dans un lieu sûr) | Décision 3. **Clé perdue = tous les fichiers Drive perdus.** *Lost key = every Drive file lost.* |
| 5 | **La clé de sauvegarde** (paire `age`) | la partie **publique** (`age1...`) -> `AGE_RECIPIENT` sur le serveur ; la partie **privée** (`AGE-SECRET-KEY-...`) **reste chez Ali seulement** (2 copies) | Sans elle, aucune sauvegarde de la base ne peut être relue. *Without it no database backup can be read.* |
| 6 | **Une boîte de sauvegarde chez un AUTRE fournisseur** que le serveur (SFTP, S3, WebDAV...) : hôte, utilisateur, mot de passe ou clés | `BACKUP_REMOTE` + `RCLONE_CONFIG_BOX_*` | Décision 3 : copie chaque nuit ailleurs. *Nightly copy at another provider.* |
| 7 | (optionnel) une URL de webhook pour les alertes | `ALERT_WEBHOOK_URL` | Vide = pas d'alerte envoyée (seulement le journal). *Empty = no alert sent.* |
| 8 | (optionnel) le numéro WhatsApp "Nous contacter" | `VITE_CONTACT_WHATSAPP` | Vide = bouton caché. |

**Fabriquer les deux clés (4 et 5)** sur l'ordinateur d'Ali, jamais sur le serveur, jamais dans un chat :
*Make the two keys on Ali's own computer:*

```bash
docker compose -f deploy/docker-compose.prod.yml --env-file <any filled env> --profile ops build ops   # once, or after `mosaid.sh up`
deploy/scripts/make-keys.sh ~/mosaid-keys
```

Ensuite / Then: copier `files-master-key.txt` et `backup-key.txt` dans le gestionnaire de mots de passe, les imprimer, ranger le papier. Sur le serveur on met seulement la clé maître et la ligne `age1...` (publique).

**Aucun secret dans git.** Le fichier des secrets est `/etc/mosaid/mosaid.env` (root, chmod 600). Modèle : `deploy/mosaid.env.example`. *No secret in git.*

Ali garde aussi une copie de `PIN_PEPPER` (généré à l'installation) : perdu = chaque utilisateur refait son code PIN.
*Ali also keeps a copy of `PIN_PEPPER` (generated at install): lost = every user resets his PIN.*

---

## 2. Installation (une commande / one command)

Sur le serveur, en root / *on the server, as root*:

```bash
apt-get update && apt-get install -y git
git clone <repo> /opt/mosaid        # ou copier le code / or copy the code
cd /opt/mosaid
sudo deploy/install.sh
```

La première fois, le script s'arrête et liste les valeurs à remplir dans `/etc/mosaid/mosaid.env`
(`sudo nano /etc/mosaid/mosaid.env`). On les remplit, on relance `sudo deploy/install.sh`.
On peut le relancer autant de fois qu'on veut : il ne casse rien et ne remplace aucun secret.

*The first run stops and lists the values to fill in; fill them, run it again. Safe to re-run.*

Ce que fait le script / what it does: fuseau Africa/Casablanca, mises à jour de sécurité automatiques
(unattended-upgrades), pare-feu (SSH + 80 + 443 seulement) + fail2ban, fichier swap 2 Go si absent,
Docker, fichier des secrets (mots de passe base + `PIN_PEPPER` générés), contrôle DNS, services
systemd (démarrage au boot + sauvegarde chaque nuit à 02:30), construction, démarrage, test.

---

## 3. Étapes manuelles / Manual steps (dans l'ordre / in order)

1. **DNS** (chez le registrar de `mosaid.ma`), 6 enregistrements A vers l'IP du serveur
   (et AAAA si le serveur a une IPv6, **sauf pour `admin`** : voir « Tableau de bord admin », limites) :

   | Nom / Name | Type | Valeur / Value |
   |---|---|---|
   | `mosaid.ma` | A | IP du serveur (site public, page `/bot/` du lecteur d'avis) |
   | `www.mosaid.ma` | A | IP du serveur (renvoie vers `mosaid.ma`) |
   | `app.mosaid.ma` | A | IP du serveur |
   | `api.mosaid.ma` | A | IP du serveur |
   | `mcp.mosaid.ma` | A | IP du serveur |
   | `admin.mosaid.ma` | A | IP du serveur (tableau de bord Mosaid, voir « Tableau de bord admin ») |

   Attendre qu'ils répondent (`dig +short app.mosaid.ma`) **avant** l'installation : sinon Let's
   Encrypt échoue (il réessaie seul ensuite, mais avec des limites).
2. **SSH** : se connecter par clé, puis couper la connexion par mot de passe
   (`PasswordAuthentication no` dans `/etc/ssh/sshd_config.d/`, puis `systemctl reload ssh`).
   Le script ne le fait pas (risque de se fermer la porte). *Not automated: lock-out risk.*
3. **Pare-feu du fournisseur** (s'il en a un) : ouvrir 22, 80, 443 (TCP) et 443 (UDP).
   Ne jamais ouvrir 5432 ni 8080 : Postgres et l'API ne sont pas publiés.
4. **Chiffrement du disque** (Verdict D1 point 4 : condition pour garder photos et PDF en clair sur
   le disque) : activer le chiffrement du volume chez le fournisseur si l'option existe ; sinon le
   noter comme risque connu. **Décision Ali** (voir partie 7).
5. `sudo deploy/install.sh` (partie 2).
6. **Première sauvegarde tout de suite** : `sudo deploy/mosaid.sh backup` -> doit finir par
   `done, all steps ok`.
7. **Exercice de restauration** sur une deuxième machine (partie 5). Exigé avant le premier vrai
   papier dans le Drive.
8. Créer la première entreprise : voir « Nouvelle entreprise » ci-dessous (deux personnes, fiche d'accès
   de l'admin). L'ancien chemin reste : `... create-company.ts --link --name ... --owner ... --phone ...`
   (lien d'inscription du propriétaire affiché, 10 minutes).

### Nouvelle entreprise et fiches d'accès / New company and access sheets (Mosaid staff)

Commandes (dans le conteneur `migrate`, connexion admin ; le service `migrate` reçoit le **même** `PIN_PEPPER`
que l'API et `WEB_APP_URL` depuis le fichier des secrets :
`docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f deploy/docker-compose.prod.yml run --rm --no-deps migrate node_modules/.bin/tsx src/cli/<commande>.ts ...`) :
`create-company.ts --name "…" --owner "…" --owner-phone +212… --admin "…" --admin-phone +212… [--confirm]`,
`issue-credentials.ts --company <id> --user <id> [--confirm]`, `issue-credentials.ts --sleeping`.

**Procédure.** Le numéro du **propriétaire** vient du papier signé (bon de commande / demande de démo),
jamais de l'employé qui installe ; on le confirme par un appel avant de lancer la commande. Sans
`--confirm`, la commande ne fait que réafficher les deux personnes et leurs numéros : les relire, puis
relancer avec `--confirm`. L'employé reçoit un compte **admin** et la seule fiche d'accès imprimée ; le
siège du propriétaire dort (ni appareil, ni mot de passe). La fiche s'affiche une fois : la remettre en
main propre ou la lire au téléphone ; si elle part par message, jamais dans un groupe, et la personne
confirme qu'elle l'a activée (elle ne marche qu'une fois, 7 jours). **Fiche du propriétaire** : seulement
quand il la demande, après l'avoir **rappelé sur son numéro connu** (celui du papier signé), et remise à
lui seul, jamais par l'employé : `issue-credentials --company <id> --user <id du propriétaire> --confirm --confirm-phone-tail <4 derniers chiffres du numéro rappelé>`.
À sa première connexion il voit qui a un rôle admin et depuis quand. `issue-credentials --sleeping`
liste les propriétaires qui n'ont pas activé leur compte après 30 jours (rappel, rien n'est retiré).

### Publier les documents de Mosaid / Publishing Mosaid's documents (1130)

Tant qu'aucun texte n'est publié, la page d'accord à la connexion n'affiche rien, et **l'IA, les voix et les
connecteurs IA restent coupés pour toutes les entreprises** (aucun texte « ai_data » à accepter). Les brouillons
(PROJET) sont dans `docs/legal/drafts/` et ne sont **jamais** publiés tels quels.

Quand les textes définitifs d'Ali arrivent : pour chaque document et chaque langue, le **titre** (titre du bloc et
du texte complet), le **résumé** (2-3 lignes sur l'écran d'accord), le **libellé de la case**, pour `ai_data` seulement
le **texte de la fenêtre « Activer l'assistant IA ? »**, et le **texte complet** (fichier markdown). Tout cela fait
partie de la version (et de son empreinte sha256). Copier les 8 fichiers (`cgu`, `privacy`, `guidelines`, `ai_data`
× `fr`, `ar`) sur le serveur dans `/etc/mosaid/terms/` (lecture seule), puis une commande par document, **version 1**
(la suivante sera 2, etc. ; un texte publié ne se modifie jamais). Remplacer chaque `<…>` par le texte d'Ali :

```sh
cd /opt/mosaid
RUN="docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f deploy/docker-compose.prod.yml run --rm --no-deps -v /etc/mosaid/terms:/terms:ro migrate node_modules/.bin/tsx src/cli/publish-terms.ts"
$RUN --kind cgu --version 1 --required-for owner \
  --title-fr "<titre>" --summary-fr "<résumé>" --checkbox-fr "<case>" --body-fr /terms/cgu-fr.md \
  --title-ar "<عنوان>" --summary-ar "<ملخص>" --checkbox-ar "<خانة>" --body-ar /terms/cgu-ar.md
$RUN --kind privacy --version 1 --required-for member \
  --title-fr "<titre>" --summary-fr "<résumé>" --checkbox-fr "<case>" --body-fr /terms/privacy-fr.md \
  --title-ar "<عنوان>" --summary-ar "<ملخص>" --checkbox-ar "<خانة>" --body-ar /terms/privacy-ar.md
$RUN --kind guidelines --version 1 --required-for member \
  --title-fr "<titre>" --summary-fr "<résumé>" --checkbox-fr "<case>" --body-fr /terms/guidelines-fr.md \
  --title-ar "<عنوان>" --summary-ar "<ملخص>" --checkbox-ar "<خانة>" --body-ar /terms/guidelines-ar.md
$RUN --kind ai_data --version 1 --required-for owner \
  --title-fr "<titre>" --summary-fr "<résumé>" --checkbox-fr "<case>" --popup-fr "<texte de la fenêtre IA>" --body-fr /terms/ai_data-fr.md \
  --title-ar "<عنوان>" --summary-ar "<ملخص>" --checkbox-ar "<خانة>" --popup-ar "<نص النافذة>" --body-ar /terms/ai_data-ar.md
```

Sur l'écran du propriétaire, le bloc 1 « Conditions générales et confidentialité » réunit `cgu` et `privacy` : une
case (le libellé de `cgu`) enregistre deux accords. Les blocs suivants : `ai_data` (facultatif), `guidelines`.
Le personnel voit `privacy` et `guidelines`.

`owner` = le propriétaire accepte pour l'entreprise ; `member` = chaque personne. `ai_data` est toujours `owner` :
l'IA et la voix d'une entreprise s'ouvrent quand son propriétaire l'accepte (à la connexion ou dans Paramètres ›
Documents acceptés, avec son code PIN). Une nouvelle version de `ai_data` recoupe l'IA jusqu'à la nouvelle acceptation,
et les connecteurs IA (Claude / ChatGPT) peuvent alors devoir être ré-autorisés. Une version de mauvais numéro est
refusée (`terms_outdated`) ; rien n'est écrit. `--draft` n'est que pour un essai sur un serveur de test.

### Tableau de bord admin / Admin dashboard

Le tableau de bord de l'équipe Mosaid est sur `https://admin.mosaid.ma`. C'est un programme à part
(`admin-api`) avec sa propre connexion à la base (`erp_admin`). Connexion : e-mail + mot de passe
seulement (pas de deuxième facteur : choix d'Ali). *The Mosaid staff dashboard: its own program, its own
database login, e-mail + password only.*

**Ce que le tableau de bord voit et peut faire / What it sees and can do** (un compte staff volé = tout
ceci ; d'où la liste d'adresses IP ci-dessous, à activer si possible) :
- les entreprises (nom, plan, état, compteurs), le journal, la santé du serveur ; **pas** les données
  métier des clients (ventes, stock, fichiers Drive...) ;
- les **demandes de démo** du site public = données personnelles de prospects (nom, e-mail, téléphone,
  ICE...) : liste à l'écran et **export CSV** (rôle admin seulement, raison écrite, compté au journal) ;
- **afficher le téléphone d'un propriétaire** (raison écrite, chaque affichage au journal) ;
- **créer une entreprise et imprimer les fiches d'accès** (comme `create-company` / `issue-credentials`) ;
- bloquer / débloquer une entreprise, changer son plan, l'interrupteur IA.
- Pour les fiches d'accès, `admin-api` détient **`PIN_PEPPER`** (le même que l'API clients : sinon une
  fiche ne marche jamais). Une fuite depuis `admin-api` = la même exposition qu'une fuite depuis `api`.
  Vide = création d'entreprise et fiches coupées dans le tableau de bord (les commandes serveur restent).
*It also shows prospects' personal data (list + CSV export), reveals owner phones (logged, with a reason),
creates companies and prints access sheets; for that it holds PIN_PEPPER, like the customer API.*

**Les 3 étapes à la main / The 3 manual steps (Ali):**

1. **DNS** : ajouter l'enregistrement A `admin` -> IP du serveur (tableau ci-dessus). Sans lui, pas de
   certificat HTTPS pour `admin.mosaid.ma`. *Add the DNS record `admin`.*
2. **Connexion base `erp_admin`** : se fait **avant** les migrations, en superuser, avec
   `deploy/admin-login.sql`. `sudo deploy/install.sh` le fait tout seul (étape 7b) quand elle manque.
   À la main : `sudo deploy/mosaid.sh admin-login` (ne fait rien si elle existe déjà). Si on l'oublie, la
   migration 0205 s'arrête avec `app_staff_missing: run deploy/admin-login.sql` : rien n'est appliqué à
   moitié, on lance la commande et on relance. *Run before migrating; install.sh does it.*
3. **Secrets** dans `/etc/mosaid/mosaid.env` : `ADMIN_DOMAIN=admin.mosaid.ma` (déjà dans le modèle).
   `ERP_ADMIN_PASSWORD` et `STAFF_PEPPER` sont générés par `install.sh` (jamais affichés). Ali garde une
   copie de `STAFF_PEPPER` (gestionnaire de mots de passe) : perdu = chaque compte staff reçoit un nouveau
   mot de passe provisoire (`staff reset`). *ERP_ADMIN_PASSWORD and STAFF_PEPPER are generated.*

Un serveur déjà installé : `git pull`, puis `sudo deploy/install.sh` (ajoute les lignes manquantes au
fichier des secrets, crée `erp_admin`, installe le minuteur de santé, redémarre).
*An existing server: pull, then run install.sh again.*

**Créer le compte d'Ali / Create Ali's account** (sur le serveur) :

```bash
sudo deploy/mosaid.sh staff create --email <e-mail d'Ali> --name "Ali" --role admin
```

La commande affiche **une seule fois** un mot de passe provisoire (rien ne le garde). À la première
connexion sur `https://admin.mosaid.ma`, le site demande un nouveau mot de passe (12 à 128 caractères).
Les comptes staff se créent **seulement** par cette commande, jamais depuis le site.
*Shown once; the first login asks for a new password. Staff are created only by this command.*

**Mot de passe perdu / Lost password** :
`sudo deploy/mosaid.sh staff reset --email <e-mail>` -> nouveau mot de passe provisoire (affiché une fois).
Bloquer / débloquer un compte : `staff disable|enable --email <e-mail> --reason "<pourquoi>"`.
Après 5 essais faux, le compte attend 15 minutes (au plus 1 heure).

**Limiter à certaines adresses IP / IP allow-list** (désactivé par défaut) : dans
`/etc/mosaid/mosaid.env`, mettre les adresses autorisées séparées par des virgules, par exemple
`ADMIN_ALLOW_IPS=196.200.1.2,41.250.0.0/16`, puis `sudo deploy/mosaid.sh restart`. Les autres adresses
reçoivent 403 sur `admin.mosaid.ma` (Caddy le vérifie, et le programme admin une deuxième fois). Le
reste du site n'est pas touché. Attention : une adresse de box internet change souvent ; vider la ligne
pour couper la liste. *Comma-separated list, then restart; empty = off.*

**Une faute de frappe dans la liste** (`1.2.3.4/33`, une lettre, des espaces au lieu de virgules...) :
le site public, l'app, l'API et MCP **restent en ligne** ; seul `admin.mosaid.ma` refuse **tout le monde**
(403), et le journal de Caddy le dit (`sudo deploy/mosaid.sh logs web` : « ADMIN_ALLOW_IPS is not a
list... »). Le programme admin, lui, refuse de démarrer avec une liste fausse (`config_invalid:
ADMIN_ALLOW_IPS` dans `deploy/mosaid.sh logs admin-api`). Corriger la ligne, puis
`sudo deploy/mosaid.sh restart`. *A typo closes the admin site only; the rest stays up.*

**Changer le mot de passe de la base `erp_admin`** : mettre une nouvelle valeur `ERP_ADMIN_PASSWORD`
(lettres, chiffres, `_`, `-`, 24 caractères au moins), puis `sudo deploy/mosaid.sh admin-login --rotate`
et `sudo deploy/mosaid.sh restart`. Sans `--rotate`, la commande ne touche pas une connexion existante.
Le mot de passe n'arrive jamais dans le journal de Postgres : le rôle est créé sans mot de passe, puis
`ALTER ROLE ... PASSWORD` dans une session où aucun texte de requête n'est journalisé
(`log_min_error_statement = panic`, `log_statement = none`, `log_min_duration_statement = -1`, pour cette
session seulement), et la création se fait en une seule transaction.
*Rotate: new value in the env file, `admin-login --rotate`, restart. The password never reaches the
Postgres log.*

**Limites connues / Known limits:**
- **IPv6** : avec le proxy de Docker, un visiteur IPv6 peut arriver avec l'adresse de la passerelle
  Docker : tous les visiteurs IPv6 partagent alors une seule limite de débit, et une liste d'adresses
  IPv6 ne correspond jamais. Conseil : **pas d'enregistrement AAAA pour `admin`** (seulement A), ou le
  tester avant. *No AAAA record for `admin` unless tested.*
- **Réseau interne** : les autres conteneurs du réseau `backend` (dont l'API clients) peuvent joindre
  `admin-api:8081` sans passer par Caddy. Le programme admin applique quand même sa propre liste
  d'adresses et ne croit `X-Forwarded-For` que venant de Caddy (`.2`) : aucun contournement trouvé. Si
  l'API clients est jugée moins sûre, garder `ADMIN_ALLOW_IPS` rempli en production.
- La mémoire du hachage des mots de passe dans la limite de 512 Mo / 0,5 CPU de `admin-api` (création
  d'entreprise argon2id + connexions/PIN scrypt) est bornée par `UV_THREADPOOL_SIZE=4`,
  `MALLOC_ARENA_MAX=2` et `MALLOC_MMAP_THRESHOLD_=131072` pour que glibc rende les tampons au noyau
  au lieu de les retenir par thread (#525).

Comment c'est protégé / how it is protected : `admin.mosaid.ma` sert les fichiers du tableau de bord et
envoie `/admin/v1/*` au programme admin ; aucun autre nom n'y mène (`app.`, `api.`, `mcp.`, le site
public répondent 404) et `admin.` répond 404 à l'API clients (`/v1/*`). `/admin/v1/healthz` n'est jamais
ouvert de l'extérieur (seulement le contrôle de santé du conteneur). Caddy **remplace** l'en-tête
`X-Forwarded-For` par l'adresse réelle ; le programme admin ne croit cet en-tête que venant de l'adresse
fixe de Caddy sur le réseau `admin` (`172.30.81.2` ; changer `ADMIN_NET_PREFIX` seulement si cette plage
est déjà prise). Mêmes en-têtes de sécurité que l'application + `Cache-Control: no-store` +
`X-Robots-Tag: noindex`. `admin-api` : 512 Mo, lecture seule, aucun volume, aucun port publié ; il reçoit
seulement ses variables (jamais l'URL de `erp_migrator` ni celle de `erp_api` : il refuse de démarrer
avec). Santé : le minuteur `mosaid-health-beat.timer` (toutes les 15 minutes, installé par `install.sh`)
écrit l'espace disque libre, visible dans le tableau de bord.

Tests : `node --test deploy/test/admin-deploy.test.mjs deploy/test/admin-qa-stop4.test.mjs` (fichiers),
`bash deploy/test/caddy-admin.sh` (le vrai Caddyfile dans Caddy, en local, images déjà construites),
`bash deploy/test/admin-login-sql.sh` (`admin-login.sql` / `--rotate` sur un vrai Postgres 16, mot de
passe absent du journal), `deploy/mosaid.sh smoke` (T29-T31 sur le site en marche).

---

## 4. Comment c'est construit / How it is built

```
Internet --443--> web (Caddy: HTTPS Let's Encrypt, en-têtes de sécurité, application web)
                     |-- mosaid.ma      : site public (dossier landing/, fichiers seulement) ; www -> mosaid.ma
                     |-- app.mosaid.ma  : fichiers de l'app + /v1 et /healthz -> api
                     |-- api.mosaid.ma  : tout -> api (application téléphone)
                     |-- mcp.mosaid.ma  : /mcp, /.well-known, /oauth -> api ; le reste 404
                     |-- admin.mosaid.ma: fichiers du tableau de bord + /admin/v1 -> admin-api (réseau `admin`)
                  api (Node, utilisateur erp_api, jamais superuser) --> db (Postgres 16, réseau interne)
                  admin-api (même image, utilisateur erp_admin, port 8081 jamais publié) --> db
                  migrate (une fois à chaque démarrage, utilisateur erp_migrator)
                  ops (sauvegarde / restauration, à la demande)
```

- `deploy/docker-compose.prod.yml` : Postgres 16 (volume `pgdata`, **aucun port publié**), `migrate`,
  `api`, `web`, `ops`. Seul `web` publie 80/443. Réseau `backend` interne.
- **Secrets** : seulement depuis `/etc/mosaid/mosaid.env`. Une valeur obligatoire absente arrête
  `docker compose` avant tout démarrage ; l'API refuse aussi de démarrer sans `PIN_PEPPER` ou
  `FILES_MASTER_KEY`, ou si la clé maître n'ouvre pas les clés déjà enregistrées (F3).
- **Rôles base** : `postgres` (superuser) sert seulement à la création de la base au premier
  démarrage ; `erp_migrator` applique les migrations et fait les sauvegardes ; l'API tourne en
  `erp_api` (`SET LOCAL ROLE app_user` / `app_auth`) et ouvre une connexion séparée `erp_portal`
  (`SET LOCAL ROLE app_portal`, aucun droit sur les tables) pour le portail client (`portail.mosaid.ma`).
  `ERP_PORTAL_PASSWORD=` est **obligatoire** dans `/etc/mosaid/mosaid.env` : Compose l'intègre directement
  dans `PORTAL_DATABASE_URL`, donc n'utiliser que des caractères URL non réservés
  (`A-Z`, `a-z`, `0-9`, `-`, `.`, `_`, `~`), par exemple `openssl rand -hex 32` (même règle que
  `ERP_PROCUREMENT_PASSWORD`). Sur un serveur neuf (`initdb`) comme lors d'une mise à jour (`mosaid.sh up` /
  `restart` / `roles`), `deploy/portal-login.sql` crée ou met à jour `erp_portal` automatiquement quand
  `ERP_PORTAL_PASSWORD` est renseigné.
  `deploy/bootstrap.sql` donne aussi `SET ON PARAMETER "app.key_probe"` à `erp_migrator` : sans
  cela la migration 0064 (et un `pg_restore`) échoue sans superuser (trouvé par la répétition
  locale). Une base de dev créée avant : lancer cette ligne une fois en `postgres`.
- **Rôles NOLOGIN et mise à jour** : `erp_migrator` n'a pas CREATEROLE, donc une migration qui fait
  `CREATE ROLE` échoue sur une base existante (0202 `app_mailer`, 2026-11-20 : panne à la mise à jour).
  Source unique : `deploy/roles.sql` (crée les rôles NOLOGIN manquants, ré-applique
  `GRANT ... TO erp_migrator WITH ADMIN OPTION` et le `SET ON PARAMETER`). `bootstrap.sql` l'inclut
  (`\ir`) à la création de la base ; `deploy/mosaid.sh up` et `restart` (donc `install.sh` et le service
  systemd) le passent en superuser `postgres` via le conteneur `db` AVANT les migrations, à chaque fois
  (idempotent, jamais de mot de passe, jamais de rôle LOGIN). Commande seule : `sudo deploy/mosaid.sh roles`.
  **Une migration qui a besoin d'un nouveau rôle NOLOGIN : l'ajouter dans les deux listes de `roles.sql`.**
  Si les migrations échouent, `mosaid.sh up` affiche l'état des conteneurs et les dernières lignes de
  `migrate` et `api`, et `install.sh` s'arrête avec « FAILED » (relancer après correction : sans risque).
  Testé par `deploy/scripts/localtest.sh` (étape 2b : rôle ajouté après l'installation, deux passages).
- **JIT de Postgres coupé (2026-12-22)** : `db` démarre avec `postgres -c jit=off`. Le planificateur compte 1 000 lignes
  pour une fonction `app.*` qui n'en renvoie qu'une, son coût estimé grandit avec le nombre de factures, et Postgres
  compilait ~300 fonctions pour ouvrir UNE commande (4 à 17 s, 0,2 s sans). Réglé dans `docker-compose.prod.yml` et pas
  par une migration : un réglage `ALTER DATABASE` / `ALTER ROLE` n'est pas dans nos sauvegardes, un serveur restauré
  l'aurait perdu. `docker-compose.yml` et les bases de test font pareil. `deploy/mosaid.sh smoke` échoue si le JIT est
  actif pour `erp_api`. **Changer un réglage de `db` recrée son conteneur** au prochain `install.sh` / `up` : volume
  `pgdata` gardé, arrêt propre (60 s au plus), quelques secondes sans base ; l'API en place redémarre seule.
- **Qui remplace `db` (2026-12-22)** : seulement `ensure_roles` dans `deploy/mosaid.sh` (`up`, `restart`, `roles`,
  `admin-login`). Les tâches et les timers ne la démarrent, ne l'arrêtent et ne la remplacent jamais : `ops`,
  `notice-reader` et `finance-agent` n'ont pas de `depends_on`, `migrate` se lance à la main avec `--no-deps` (un
  `compose run` remplace aussi une dépendance dont les réglages ont changé, avec l'arrêt court de Docker). Elles
  attendent la base 90 s au plus, puis échouent et alertent ; une base arrêtée à la main reste donc arrêtée.
  **Si `db` ne démarre pas pendant une mise à jour** (`install.sh` s'arrête à l'étape 7b ; les données ne sont pas
  touchées et les images sont encore celles d'avant), remettre l'ancien dossier, en root :

  ```sh
  docker logs --tail 20 mosaid-db-1        # pourquoi
  OLD=$(ls -d /opt/_old/mosaid-src-before-* | sort -t- -k5n | tail -1); echo "$OLD"   # le plus récent = la version d'avant
  mv /opt/mosaid-src "/opt/_old/mosaid-src-failed-$(date +%s)" && mv "$OLD" /opt/mosaid-src
  cd /opt/mosaid-src && MOSAID_ENV_FILE=/etc/mosaid/mosaid.env bash deploy/mosaid.sh restart
  MOSAID_ENV_FILE=/etc/mosaid/mosaid.env bash deploy/mosaid.sh smoke
  ```
- **Création de société / identifiants** : `sudo deploy/mosaid.sh create-company <options>` et
  `sudo deploy/mosaid.sh issue-credentials <options>` lancent `api/src/cli/create-company.ts` /
  `issue-credentials.ts` dans le service `ops` (dossier `/srv/api`), avec le `PIN_PEPPER` du serveur (la
  fiche d'accès est hachée avec lui) et `WEB_APP_URL` (`https://` + `APP_DOMAIN`, ou `WEB_APP_URL` du
  fichier d'environnement s'il est rempli). Les options sont transmises telles quelles (`--confirm`, ...).
- **En-têtes** : mêmes valeurs que `web/vite.config.ts` `SECURITY_HEADERS` (CSP, nosniff,
  no-referrer) + HSTS. Le test `smoke.sh` compare l'en-tête réel avec `vite.config.ts`.
- **Santé** : `api` -> `GET /healthz` (base joignable + dernière migration) ; `db` -> `pg_isready` ;
  `web` -> API d'administration Caddy. `web` attend que `api` soit sain, `api` attend `migrate`.
- **Durcissement (revue sécurité A11)** : chaque service a `cap_drop: ALL` + `no-new-privileges` et
  un système de fichiers en lecture seule (tmpfs pour `/tmp`). Postgres garde seulement les 5
  capacités dont son démarrage a besoin (CHOWN, DAC_OVERRIDE, FOWNER, SETUID, SETGID). Caddy tourne
  en uid 1000, sans aucune capacité (sysctl `ip_unprivileged_port_start=0` pour 80/443).
  Limites mémoire / CPU / processus pour un serveur 4 vCPU / 8 Go (db 3 Go, api 1,5 Go, web et
  migrate 512 Mo, ops 1 Go). `ops` reçoit seulement ses variables (pas tout le fichier des secrets)
  et sort par son propre réseau `egress`, pas celui de Caddy. Le mot de passe de `pg_dump` passe par
  `PGPASSWORD`, jamais dans l'URL. `erp_migrator` n'a plus `CREATEROLE`.
- **SSH** : `install.sh` passe en connexion par clé seulement (mot de passe coupé, root par clé
  seulement) **uniquement si** une clé est déjà autorisée pour l'utilisateur qui lance le script ;
  la config est vérifiée (`sshd -t`) avant d'être appliquée.

### Images de base / Base images

PostgreSQL, Node, Caddy et Python proviennent du registre public AWS ECR.
Reprendre la version et l’empreinte de l’index multiarchitecture **du même registre**.
Pour PostgreSQL, Node et Caddy, reporter la référence dans `deploy/docker-compose.prod.yml`
et dans les arguments correspondants de `deploy/api.Dockerfile` et `deploy/web.Dockerfile`.
Pour PostgreSQL, mettre aussi à jour les services de `ci.yml` et `ledger-fiscal.yml`.
La référence Python se trouve dans `services/procurement-intelligence/Dockerfile`.

```bash
docker buildx imagetools inspect public.ecr.aws/docker/library/postgres:16.16 --format '{{json .Manifest.Digest}}'
node --test deploy/test/ci-images.test.mjs
bash deploy/scripts/localtest.sh        # répétition complète, doit finir par LOCAL TEST PASSED
```

Postgres : rester en 16.x (même version majeure que les données ; un passage en 17 = une
migration de données à part).

### Contrôle du Caddyfile / Caddyfile check

CI (job « Caddyfile validates and site headers », ~20 s) lance `bash deploy/test/caddyfile-check.sh`
(Docker seulement, utilisable à la main). Il utilise la **même image Caddy** (version + digest) que
`deploy/web.Dockerfile` (l'`ARG CADDY_IMAGE` est lu, jamais recopié) et fait deux choses :

1. `caddy validate` sur `deploy/caddy/Caddyfile` avec des valeurs factices pour chaque `{$VAR}`
   (`SITE_DOMAIN`, `APP_DOMAIN`, `API_DOMAIN`, `MCP_DOMAIN`, `ADMIN_DOMAIN`, `PORTAL_DOMAIN`,
   `ADMIN_CADDY_ALLOW`, `N8N_DOMAIN`, `N8N_CADDY_ALLOW`, `ACME_EMAIL`). Une nouvelle `{$VAR}` sans valeur par défaut fait échouer le
   test tant qu'on ne l'ajoute pas à `DUMMY_VARS` dans le script.
2. Sert le bloc `{$SITE_DOMAIN}` tel quel sur `127.0.0.1:8099` (admin off, auto_https off) devant
   `landing/` et vérifie les en-têtes : CSP identique au Caddyfile (`script-src` octet pour octet, sans
   `unsafe-inline`/`unsafe-eval`, et chaque `<script>` en ligne de `landing/*.html` couvert par un hash),
   `Cross-Origin-Resource-Policy: same-origin` sur `/` et `/img/favicon_180.png`, `cross-origin` sur
   `/img/email/*`, `X-Content-Type-Options: nosniff`.

3. Sert le site n8n (`{$N8N_DOMAIN}`) tel quel, par le vrai `env.sh`, devant un faux n8n : `/webhook/*`
   répond (`/webhook-test/*` : liste seulement), tout le reste fait 403 hors de la liste (et pour tout le monde si la liste est vide), `..` refusé,
   `X-Forwarded-For` écrasé, CSP propre à n8n conservée + la nôtre ajoutée. Détail : `docs/deploy/n8n.md`.

EN: if it fails after you edit a landing inline script, update the `sha256-` in the Caddyfile CSP; after
a Caddy version bump, the check runs on the new image by itself.

### n8n auto-hébergé / Self-hosted n8n

Service à part, muré (réseaux à lui, aucun secret Mosaid, `/webhook/*` seul public, éditeur limité à `N8N_ALLOW_IPS`,
fermé si la liste est vide), copié chaque nuit dans la sauvegarde chiffrée. Installation, premier login, mise à jour,
retour arrière, rotation de la clé, restauration : **`docs/deploy/n8n.md`**. Tests : `deploy/test/caddyfile-check.sh`
(site n8n derrière le vrai `env.sh`), `deploy/test/compose-check.sh`, `deploy/test/n8n-backup.sh`.
*EN: separate walled service; its own networks, no Mosaid secret, only `/webhook/*` public, editor limited to
`N8N_ALLOW_IPS` (closed when empty), in the nightly encrypted backup. All steps: `docs/deploy/n8n.md`.*

Commandes / commands (`deploy/mosaid.sh`, fichier des secrets par défaut `/etc/mosaid/mosaid.env`) :
`up` (construit + migre + démarre), `restart`, `stop`, `ps`, `logs [service]`, `smoke`, `backup`,
`drill`, `seed-demo` (entreprise de démo inventée, jamais sur une vraie base).

**Mettre à jour / update**: `cd /opt/mosaid && git pull && sudo deploy/mosaid.sh up`
(les migrations passent automatiquement avant que la nouvelle API démarre).

---

## 5. Sauvegardes et restauration / Backups and restore

**Chaque nuit à 02:30** (`mosaid-backup.timer` -> `deploy/scripts/ops/backup.sh`) :

1. **Base** : `pg_dump` (en `erp_migrator`) chiffré à la volée avec `age` vers la clé **publique**
   `AGE_RECIPIENT`. Le dump en clair ne touche jamais un disque. Seule la clé privée d'Ali l'ouvre.
   Le dump `mosaid-<date>.dump.age` et son `.sha256` sont conservés dans `/backup/db/` et copiés
   en premier dans `db/paired/` sur la boîte, même si la vérification du Drive échoue.
2. **Drive**. `drive-backup export-pair` lit le catalogue dans le même instantané PostgreSQL que
   `pg_dump --snapshot`. Les documents restent chiffrés. Les photos et PDF sont chiffrés à la
   copie. Le manifeste contient les clés d’entreprise enveloppées et l’empreinte de chaque fichier.
3. **Hors du serveur**. Après le dump et sa somme de contrôle, `rclone` copie les fichiers chiffrés
   et dépose `db/paired/<dump>.manifest.json` à côté du dump. La copie locale se trouve dans
   `/backup/db/<dump>.manifest.json`. Chaque manifeste daté suit la durée de conservation du dump.
   Le dernier fichier publié, `drive/manifest.json`, désigne la paire vérifiée par défaut.
   Si un fichier manque ou est corrompu, `/backup/db/<dump>.report.json` en donne l’identifiant, l’alerte
   se déclenche et le manifeste désigne toujours la paire précédente.
4. **Rétention** : dumps gardés `BACKUP_KEEP_LOCAL_DAYS` (7) jours sur le serveur,
   `BACKUP_KEEP_REMOTE_DAYS` (30) jours sur la boîte. La copie Drive n'est jamais élaguée.
5. **Alerte** si une étape échoue (export terminé avec un code différent de 0, fichiers manquants
   `missing > 0`, boîte injoignable, clé absente) : `ALERT_WEBHOOK_URL` (POST `{"text": ...}`),
   désactivé tant que vide. `ALERT_EMAIL` est un emplacement réservé (pas de serveur mail choisi).
   Toujours visible : `journalctl -u mosaid-backup`, et `/backup/last-status` dans le volume.
   En plus : `OnFailure=` sur les unités systemd (toute sortie en erreur -> alerte), un contrôle
   « homme mort » chaque matin à 08:00 (`mosaid-backup-check.timer` : alerte si la dernière bonne
   sauvegarde a plus de `BACKUP_MAX_AGE_HOURS` = 26 h, donc aussi si la nuit n'a rien lancé), et un
   battement de cœur optionnel `BACKUP_HEARTBEAT_URL` (service externe qui alerte quand les pings
   s'arrêtent, même si tout le serveur est éteint).

**Alertes sur le téléphone, application en panne, retour arrière / Phone alerts, app-down, rollback** (gate 9, 10) :

- *Ali configure / Ali sets up* (rien dans git) : installer l'application gratuite **ntfy** sur son téléphone,
  s'abonner à un sujet au nom long et aléatoire, puis le lead met `ALERT_NTFY_URL=https://ntfy.sh/<sujet>` dans
  `/etc/mosaid/mosaid.env` (ou `ALERT_WEBHOOK_URL` pour Slack etc.). Le nom du sujet est le seul secret.
  The same channel serves the failed-unit alerts, the backup dead-man check and the app-down probe.
- *Alertes de prospects / Lead alerts* : avec `ALERT_NTFY_URL`, l'API envoie une notification courte à chaque
  NOUVELLE demande de démo de mosaid.ma (« Nouvelle demande de démo : <entreprise> (<taille>) », sans téléphone,
  e-mail ni ICE ; un clic ouvre `https://admin.mosaid.ma/`). Pas d'alerte pour un doublon, un robot, un 429 ni une
  société de test (nom commençant par test, ci, qa, swarm, seed). Envoi sans attente, 3 s max : si ntfy est en
  panne, la demande est quand même enregistrée. Sur le téléphone : installer l'app **ntfy** (Android / iOS), « + »,
  saisir le nom du sujet (la partie après `https://ntfy.sh/`), serveur ntfy.sh. Après avoir changé la variable :
  `deploy/mosaid.sh` redémarre l'API (`docker compose up -d api`).
  *The admin-api container is on the internal network only: its new-company alert is coded but stays silent until it
  is given the egress network and the variable (lead's call).*
- `mosaid-appdown.timer` (toutes les 2 min, côté hôte, sans Docker) : `/healthz` des noms app et API ; après 2
  échecs de suite : UNE alerte « DOWN » par incident, puis un message « BACK » au retour.
- Test forcé, sans panne réelle : `deploy/mosaid.sh test-alert backup` (une alerte `[TEST]` backup) et
  `deploy/mosaid.sh test-alert appdown` (un message `[TEST]` DOWN puis un `[TEST]` BACK).
- Retour arrière : `deploy/mosaid.sh rollback --list | --dry-run <tag> | <tag>` : sauvegarde d'abord, anciennes images
  sur la base ACTUELLE (aucune migration défaite ni lancée), puis le même smoke test que le déploiement. `up` garde les
  images remplacées sous `prev-<date>` (les 5 dernières). Journal : `docs/reviews/rollback-drill-template.md`.
  Retour à la dernière version : `deploy/mosaid.sh restart`.
  Lancé depuis un dossier d'avant le 2026-12-22 remis en place, l'étape de sauvegarde de `rollback` (comme `restart` et
  les timers de ce dossier) recrée `db` une fois de plus, avec ses anciens réglages et l'arrêt court de Docker : faire
  d'abord `docker stop -t 60 mosaid-db-1`.
- Après la migration 1262, utilisez une image API qui accepte le champ `attendanceLabourCentimes` de
  `projects.sheet`. Une image antérieure renvoie `output_mismatch` à l’ouverture de l’onglet **Bilan**.
  *After migration 1262, use an API image that accepts `attendanceLabourCentimes` in `projects.sheet`.
  An older image returns `output_mismatch` when the project’s Bilan tab opens.*

**Purge du Drive / Drive purge** (0101) : chaque nuit à 01:30 (`mosaid-purge-drive.timer` ->
`deploy/mosaid.sh purge-drive`; essai sans rien changer : `deploy/mosaid.sh purge-drive --dry-run`).
Supprime pour de bon la corbeille après son délai, les photos (CIN + visage) d'un ouvrier refusé, la
CIN d'un ouvrier parti, les envois jamais rattachés ; jamais un papier comptable ou de marché.
*Deletes for good, by the company's keeping periods; never an accounting or tender paper.*

- **TODO (backup box):** the nightly `drive-backup export` + `rclone copy` never prune, so the backup
  box (and `/backup/drive`) still holds the bytes of purged files (encrypted with the master key).
  Before the first real ID photo: prune the backup copy of every file the purge removed (e.g. a
  manifest diff + `rclone delete`, or `rclone sync` of the Drive copy), and keep old database dumps
  only as long as the keeping periods allow.

**Purge des connecteurs IA / AI connector purge** (0098, `app.purge_oauth`) : chaque nuit à 01:50 (`mosaid-purge-oauth.timer` ->
`deploy/mosaid.sh purge-oauth [--days N]`, N >= 7, 30 par défaut). Supprime seulement des lignes mortes : demandes et codes expirés depuis plus
d'un jour, jetons morts, clients enregistrés jamais utilisés depuis N jours. Une connexion vivante n'est jamais touchée. En cas d'échec,
l'unité `OnFailure` envoie l'alerte téléphone (comme la sauvegarde) ; pas de ligne « heartbeat » pour cette tâche. Installé et activé par
`deploy/install.sh` ; sur un serveur déjà installé : relancer `install.sh` ou `systemctl enable --now mosaid-purge-oauth.timer`.
*Dead rows only; live connections are never touched. A failure alerts the phone through `mosaid-alert@`.*

**Base de prix Mosaid / weekly refresh** (`mosaid-calc-market.timer`, Sundays 03:10 -> `deploy/mosaid.sh calc-market [--days N]`, N >= 30, 90 by default): recomputes the anonymous market aggregates (a key needs 5 companies at least; test companies and companies that opted out in Paramètres are left out). A failure alerts the phone. Installed and enabled by `deploy/install.sh`; on an installed server: rerun `install.sh` or `systemctl enable --now mosaid-calc-market.timer`.

**Purge des imports / imports purge** (0195) : **à mettre en place avant la mise en service des
imports** — toutes les heures, `npm run purge-imports` (api, connexion de migration
`DATABASE_ADMIN_URL`). Efface les cellules des fichiers importés au plus tard 24 h après l'envoi
(les écrans les cachent déjà après 24 h), expire les imports ouverts, supprime les imports de plus de
90 jours. *Go-live needs an hourly timer for `purge-imports`; the repository schedules nothing (no
unit file yet).*

### Registre hors site des numéros émis / Off-site issued-number register

Toutes les cinq minutes et après chaque sauvegarde nocturne, Mosaid envoie à `BACKUP_REMOTE` le plus grand
numéro connu de chaque série de chaque société. Une série correspond à un type de document et une
année, à une famille de pièces et un marché, à un journal et un exercice, ou à un carnet de chèques
ou de LCN. Les carnets comprennent les formules réservées, imprimées, émises ou annulées. Un objet
chiffré et authentifié couvre les sociétés de cette installation. Conservez `FILES_MASTER_KEY` avec
les autres clés de reprise. Les révisions de suivi portent une heure d’observation UTC, actualisée
même quand aucun numéro n’a été émis. Le transfert vérifie l’objet relu sur la boîte.

L’émetteur continue à numéroter pendant une panne de la boîte. Un échec de publication déclenche une
alerte et le minuteur réessaie. La sauvegarde de la base déjà transférée reste disponible. La boîte
doit prendre en charge le renommage ou la copie côté serveur. La limite par objet chiffré est de
64 Mio. Une erreur de taille ou de transfert apparaît dans le journal du service.

`deploy/install.sh`, appelé par le déploiement, installe les quatre unités systemd, démarre
les deux minuteurs, lance une première publication et vérifie son état. Le contrôle indépendant
s’exécute chaque minute. À chaque passage sur l’émetteur, il dépose sur la boîte un petit
signal de vie horodaté et authentifié. Ce signal reste indépendant du transfert des numéros,
y compris quand le minuteur de publication est arrêté.

Le contrôle alerte si le minuteur de publication est arrêté ou si la dernière
observation vérifiée sur la boîte date de plus de 15 minutes. Consultez
`journalctl -u mosaid-issue-register -u mosaid-issue-register-check`.
Le test de fumée et le champ `issueRegister.status` de `/healthz` indiquent `healthy`, `stale`,
`timer_stopped`, `unverified` ou `held`. Ce dernier état désigne une cible restaurée encore
bloquée. Le contrôle de disponibilité de l’API continue de vérifier la base. Une URL de supervision
extérieure peut également être configurée dans `ISSUE_REGISTER_HEARTBEAT_URL`. Le signal de vie
sur la boîte utilise les paramètres de sauvegarde existants.

### Réouverture de la numérotation après perte de la source / Source-lost numbering recovery

Restaurez le dump choisi sur un projet isolé et une base vide. Le chargeur enregistre le nom du
projet, son usage et l’heure UTC du dump vérifié avant de valider la restauration. Le contrôle du
Drive, y compris en mode base seule, laisse la numérotation bloquée. Le propriétaire voit cet état
sur Accueil. Lors d’une vraie bascule, isolez l’ancien émetteur de tout trafic avant de rouvrir
le nouveau. Un exercice conserve ses propres volumes et son accès en lecture au registre de production.

Sur le serveur de remplacement, dans un shell d’administration, choisissez les noms réels du
projet et du fichier d’environnement de la cible. Préparez les rôles et les images comme pour une
installation neuve. Pour une reprise réelle, chargez la base sur ce projet vide avec les commandes
suivantes. Pour un exercice, utilisez `deploy/scripts/restore-drill.sh`, qui inscrit l’usage
`drill`. Les deux procédures acceptent `RESTORE_DUMP` et le mode explicite `RESTORE_DB_ONLY`
décrit plus bas.

```bash
export MOSAID_PROJECT=mosaid-reprise
export MOSAID_ENV_FILE=/etc/mosaid/reprise.env
export RESTORE_DUMP=mosaid-AAAAMMJJTHHMMSSZ.dump.age
export AGE_IDENTITY_FILE=/chemin/prive/backup-key.txt
umask 077
dc=(docker compose -p "$MOSAID_PROJECT" --env-file "$MOSAID_ENV_FILE" -f deploy/docker-compose.prod.yml)
"${dc[@]}" up -d --wait db
export AGE_IDENTITY="$(awk '/^AGE-SECRET-KEY-/{print; exit}' "$AGE_IDENTITY_FILE")"
"${dc[@]}" run --rm -T -e AGE_IDENTITY -e RESTORE_DUMP -e RESTORE_DB_ONLY \
  -e "MOSAID_OPS_PROJECT=$MOSAID_PROJECT" -e MOSAID_RESTORE_PURPOSE=recovery ops /srv/deploy/restore.sh
unset AGE_IDENTITY
"${dc[@]}" up -d --wait api
```

**Avec le registre hors site.** Sur la cible restaurée et migrée, lancez la commande suivante.
Elle affiche en UTC l’heure de publication du registre, la dernière heure d’activité connue de la
source et l’écart entre les deux. Cette dernière heure est la plus récente parmi le dump restauré,
les sauvegardes et manifestes hors site et le signal de vie indépendant. Le serveur source peut
rester indisponible.

```bash
deploy/mosaid.sh issue-register resume
```

Vérifiez ces heures et saisissez `yes` pour confirmer la réouverture. Si les données ont changé
pendant votre lecture, la commande affiche le nouveau bilan et garde la numérotation bloquée.
Pour une exécution sans terminal, relancez la commande avec `--confirm` après lecture du bilan.
Une publication antérieure au dump ou en retard de **plus de 15 minutes** sur la dernière activité
connue maintient le blocage, même avec `--confirm`. Par exemple, un registre publié à 08 h 05 pour
un dump de 08 h est périmé si le dernier signal de vie date de 11 h 05. Pour un registre
utilisable, la reprise retient le maximum
du dump et du registre pour chaque série. Si les pièces ou un carnet attestent d’émissions plus
récentes, ajoutez leurs numéros avec le fichier contrôlé.

**Avec le fichier du lead.** Utilisez ce chemin si le registre manque, est illisible ou périmé,
si les données d’activité hors site sont illisibles, ou si le dump précède l’installation du registre.
Pour un manifeste Drive de plus de 64 Mio, la commande lit l’heure dans l’en-tête produit par Mosaid.
Si elle ne reconnaît pas cet en-tête, elle demande aussi le fichier contrôlé. Générez un inventaire
propre à cette restauration dans un répertoire privé.

```bash
umask 077
deploy/mosaid.sh issue-register counters-template > counters.json
```

Rapprochez chaque ligne avec les pièces émises et les carnets physiques jusqu’à la dernière
émission. Ajoutez les séries commencées après la sauvegarde, y compris celles dont la société
ou le carnet devra être reconstitué. Saisissez le dernier numéro déjà utilisé ou indisponible.
Le prochain numéro libre se calcule à partir de cette valeur.

| Tableau dans `series` | Identité de la série | Valeur `number` |
| --- | --- | --- |
| `documents` | `company_id`, `doc_type`, `year` | Dernier numéro de la série et de l’année |
| `contracts` | `company_id`, `family`, `contract_id` | Dernier numéro des `service_orders`, `contract_amendments`, `attachements` ou `decomptes` |
| `ledger` | `company_id`, `journal`, `fiscal_start` | Dernier numéro du journal dans l’exercice |
| `physical` | `company_id`, `bank_account_id`, `kind`, `series`, `first_number`, `last_number` | Dernière formule indisponible du carnet. Les trois numéros de carnet sont des chaînes de chiffres |

Pour le carnet, transcrivez les chiffres en base dix, sans les zéros de présentation imprimés
avant le numéro. Gardez le préfixe de série dans `series`.

Conservez `version` et `target` fournis par la commande. Après les deux vérifications, le lead
passe `checkedIssuedDocuments` et `checkedPhysicalBooks` à `true`. Sans registre utilisable, le
fichier doit couvrir toutes les séries connues qui ont émis. Une valeur inférieure à un plancher
connu, un fichier incomplet ou une cible différente font échouer toute la reprise. Conservez les
pièces du rapprochement avec le fichier dans le dossier d’incident privé.

```bash
deploy/mosaid.sh issue-register resume --counters-stdin --confirm < counters.json
```

Les planchers et l’ouverture de la numérotation sont validés dans une seule transaction. Le journal
de reprise conserve pour chaque série son identité, le dernier numéro du dump, celui de reprise et
leur différence, avec le motif exact `reprise après restauration`. Il enregistre aussi l’heure
de publication du registre utilisé, si elle est connue, et la dernière activité connue de la source.
L’audit de la société présente ces données pour ses séries. Le rapprochement d’un journal comptable signale
les écritures à retrouver. Les formules de carnet couvertes par le plancher restent indisponibles.
Sur la cible de production rouverte, publiez le premier suivi et créez une nouvelle sauvegarde.

```bash
deploy/mosaid.sh issue-register publish
deploy/mosaid.sh backup
```

#### Bascule planifiée avec la source disponible / Optional sealed cutover

La source peut aussi arrêter définitivement sa propre émission pour un projet restauré désigné.
Sur la cible de reprise, produisez le document signé et transmettez-le au responsable de la source
avec le nom du projet convenu séparément.

```bash
umask 077
deploy/mosaid.sh issue-register target --for-seal > target.json
```

Sur le serveur de l’émetteur à retirer, après arrêt du trafic, vérifiez séparément les deux noms.
Dans cet exemple, le projet source est `mosaid` et le projet de remplacement est `mosaid-reprise`.

```bash
export MOSAID_PROJECT=mosaid
deploy/mosaid.sh issue-register publish
deploy/mosaid.sh issue-register seal --source-project mosaid --restored-project mosaid-reprise < target.json
```

La commande contrôle le projet effectif et la preuve de restauration signée avant de retirer
l’émetteur. Une demande d’exercice est refusée sur un serveur de production. En cas d’interruption
du transfert, répétez la commande avec le même fichier. Sur la cible de reprise nommée, terminez
par `deploy/mosaid.sh issue-register resume --sealed`, vérifiez les heures et confirmez.
Publiez ensuite le registre de la cible et sauvegardez sa base.
Pour une copie de test dont le retrait est attesté, la commande peut indiquer
`numbering_register_delete_retired_test_company`. Vérifiez en privé l’UUID dans
`app.test_companies` et le suffixe `(copie test)` avant d’utiliser la commande existante
`delete-test-company` sur cette copie et de reprendre.

**Exercice de restauration / restore drill** (`deploy/scripts/restore-drill.sh`, exigé par le
Verdict D1 : base + fichiers, sur une deuxième machine) :

```bash
# sur une 2e machine avec Docker + ce code / on a second machine with Docker + this code
cp deploy/mosaid.env.example ~/drill.env   # remplir : FILES_MASTER_KEY (copie d'Ali), BACKUP_REMOTE + RCLONE_CONFIG_BOX_*,
                                          # domaines, ACME_EMAIL, mots de passe base (n'importe lesquels), PIN_PEPPER (copie)
chmod 600 ~/drill.env
docker compose --env-file ~/drill.env -f deploy/docker-compose.prod.yml --profile ops build ops api
MOSAID_ENV_FILE=~/drill.env AGE_IDENTITY_FILE=~/mosaid-keys/backup-key.txt deploy/scripts/restore-drill.sh
```

Sur la machine d’exercice, construisez l’image `ops` avec la version du code qui a produit la
sauvegarde, ou une version qui prend en charge le même manifeste. Dans le projet séparé
`mosaid-drill`, le script lit `drive/manifest.json` et récupère le dump nommé et son `.sha256`
dans `db/paired/`. Pour un ancien manifeste sans `databaseDump`, il choisit le dernier dump
dans `db/`. Pour choisir une nuit, passez `RESTORE_DUMP=mosaid-AAAAMMJJTHHMMSSZ.dump.age` à la
commande d’exercice. Le script lit le manifeste daté de ce dump et récupère les versions de fichiers
qu’il désigne. Pour une sauvegarde antérieure aux manifestes datés, la restauration exige un
manifeste dont les fichiers et les clés correspondent aux données de l’archive. Si une version
manque ou si les empreintes diffèrent, le script s’arrête avant toute écriture dans la base cible.
Un dump seul reste utilisable pour récupérer la base.

Le script vérifie le sha256, déchiffre le dump directement dans `pg_restore` (en `erp_migrator`,
sur une base vide) puis vérifie le **nombre de lignes par table** par rapport au dump. Il poursuit avec la
copie Drive de la boîte -> chaque fichier déchiffré et vérifié (sha256) -> **somme de contrôle :
table `files` restaurée = fichiers restaurés** -> migrations "up to date" -> API démarre en
`erp_api`, la clé maître ouvre les clés restaurées -> `/healthz` OK. Il finit par
`RESTORE DRILL PASSED` puis supprime ses conteneurs et volumes. Noter la date et le résultat dans
`STATUS.md`.

### Récupération explicite de la base seule / Explicit DB-only recovery

Pour récupérer un dump sans manifeste complet, choisissez son nom exact et utilisez un projet
séparé avec une base et un volume Drive vides. Cela couvre notamment une copie de base réussie
malgré un échec Drive et les copies antérieures aux sauvegardes appariées. Le mode normal exige
toujours un manifeste compatible et refuse la restauration si ses fichiers ne sont pas vérifiables.
Choisissez un nouveau nom de projet à chaque essai, car le script recrée ses volumes au démarrage.

```bash
MOSAID_ENV_FILE=~/drill.env \
AGE_IDENTITY_FILE=~/mosaid-keys/backup-key.txt \
RESTORE_DB_ONLY=1 \
RESTORE_DUMP=mosaid-AAAAMMJJTHHMMSSZ.dump.age \
DRILL_PROJECT="mosaid-recovery-$(date -u +%Y%m%d%H%M%S)" \
DRILL_KEEP=1 \
deploy/scripts/restore-drill.sh
```

Vérifiez les **noms du dump cible et de la sauvegarde Drive antérieure** affichés. Le script
contrôle l'empreinte du dump, le déchiffrement et le nombre de lignes par table. Il prend la
sauvegarde Drive vérifiable la plus proche **strictement avant** ce dump et compare son manifeste
avec sa propre archive. Un ancien manifeste sans nom de dump doit être daté et correspondre à une
archive antérieure conservée. Un problème du fournisseur ou deux archives portant le même nom
dans `db/` et `db/paired/` interrompent la récupération.

Seuls les fichiers dont le contenu authentifié et les métadonnées correspondent à la base cible
sont réinstallés. Le script signale les identifiants manquants, illisibles, modifiés ou présents
seulement dans l'ancienne copie. Sans sauvegarde Drive antérieure vérifiable, il restaure la base
et signale chaque fichier indisponible. Le message `DB-ONLY RESTORE OK` peut donc être accompagné
d'avertissements Drive.

La numérotation reste bloquée en mode base seule, comme en mode strict. Un rapport Drive réussi
ne lève pas ce blocage. Une fois la cible migrée, suivez la procédure de réouverture du registre sur
cette même cible restaurée.

Le script affiche le chemin du rapport `/backup/recovery/<dump-cible>/run-…/report.json`. Une
tentative interrompue ne publie pas ce rapport. Les anciennes versions vérifiées
sont conservées dans une archive chiffrée sous `/backup/recovery/<dump-cible>/run-…/<dump-source>`, en
dehors du volume servi aux utilisateurs. Depuis le conteneur `ops`, utilisez
`node_modules/.bin/tsx src/cli/drive-backup.ts restore --from <archive> --file <identifiant> --to <fichier>`
pour extraire une version dans un emplacement réservé à l'opérateur. `DRILL_KEEP=1` conserve le
volume après l'exercice. Récupérez le rapport et les fichiers nécessaires avant de supprimer le
projet d'exercice.

La répétition Docker `deploy/scripts/localtest.sh` exerce les deux agencements avec un fichier
absent, un identifiant dont les octets ont changé et une sauvegarde ultérieure qui doit être écartée.
Elle vérifie les lignes de la base, le fichier inchangé via l'API et les octets de l'ancienne version.


Pour une vraie panne, suivez la procédure de reprise sur le projet de remplacement au début de cette section.

---

## 6. Répétition locale / Local rehearsal

```bash
bash deploy/scripts/localtest.sh
```

Sur n'importe quel PC avec Docker, sans rien mettre en ligne : noms `*.mosaid.localhost` (certificats
locaux de Caddy, pas de Let's Encrypt), ports libres choisis au démarrage, boîte de sauvegarde = volume local.
Les noms (projet Docker `mosaid-lt-<hash du dossier>`, projet d'exercice `...-drill`, volume de la boîte) et les
ports sont propres à chaque copie du dépôt : plusieurs sessions peuvent lancer le test en même temps, et
le nettoyage ne supprime que son propre projet et ses propres volumes. Surcharges : `MOSAID_PROJECT`,
`DRILL_PROJECT`, `MOSAID_FAKEBOX`, `HTTP_PORT`, `HTTPS_PORT`. Le script signale les autres piles `mosaid-lt*`
qui tournent (`docker compose ls`) sans y toucher.
Fait : secrets de test aléatoires -> images -> connexion `erp_admin` -> démarrage -> test de fumée par
Caddy (y compris `admin.mosaid.localhost`) -> compte staff + connexion admin par Caddy -> entreprise de
démo + une photo + un fichier Drive par la vraie API -> sauvegarde de nuit -> exercice de
restauration complet (y compris télécharger le fichier Drive depuis l'API restaurée) -> tout
supprimer.

---

## 7. Décisions ouvertes / Open decisions for Ali

1. **Chiffrement du disque** (Verdict D1 point 4) : un VPS ne peut pas chiffrer son disque système
   sans quelqu'un pour taper la phrase au redémarrage. Options : (a) volume chiffré proposé par le
   fournisseur, (b) volume LUKS pour `/var/lib/docker/volumes` déverrouillé à la main après chaque
   redémarrage (le site reste arrêté tant que ce n'est pas fait), (c) accepter le risque jusqu'au
   chiffrement des PDF et photos à l'envoi (prévu avant le premier client payant). Recommandé : (a)
   si disponible, sinon (c) pour le pilote.
2. **Fournisseur de la boîte de sauvegarde** : n'importe lequel compatible rclone, chez un autre
   fournisseur que le serveur.
3. **Canal d'alerte** : un webhook (le plus simple) ou un fournisseur e-mail (à brancher).
