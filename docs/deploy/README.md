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
| 2 | **Accès DNS de `mosaid.ma`** (après l'attribution ANRT / registrar) | 5 enregistrements, voir 3 | *DNS access after the ANRT registration.* |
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

1. **DNS** (chez le registrar de `mosaid.ma`), 5 enregistrements A vers l'IP du serveur
   (et AAAA si le serveur a une IPv6) :

   | Nom / Name | Type | Valeur / Value |
   |---|---|---|
   | `mosaid.ma` | A | IP du serveur (site public, page `/bot/` du lecteur d'avis) |
   | `www.mosaid.ma` | A | IP du serveur (renvoie vers `mosaid.ma`) |
   | `app.mosaid.ma` | A | IP du serveur |
   | `api.mosaid.ma` | A | IP du serveur |
   | `mcp.mosaid.ma` | A | IP du serveur |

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
`docker compose -p mosaid --env-file /etc/mosaid/mosaid.env -f deploy/docker-compose.prod.yml run --rm migrate node_modules/.bin/tsx src/cli/<commande>.ts ...`) :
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

---

## 4. Comment c'est construit / How it is built

```
Internet --443--> web (Caddy: HTTPS Let's Encrypt, en-têtes de sécurité, application web)
                     |-- mosaid.ma      : site public (dossier landing/, fichiers seulement) ; www -> mosaid.ma
                     |-- app.mosaid.ma  : fichiers de l'app + /v1 et /healthz -> api
                     |-- api.mosaid.ma  : tout -> api (application téléphone)
                     |-- mcp.mosaid.ma  : /mcp, /.well-known, /oauth -> api ; le reste 404
                  api (Node, utilisateur erp_api, jamais superuser) --> db (Postgres 16, réseau interne)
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
  `erp_api` (`SET LOCAL ROLE app_user` / `app_auth`).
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

Épinglées par version exacte **et** empreinte (digest) en haut de `deploy/docker-compose.prod.yml`
(`x-image-postgres`, `x-image-node`, `x-image-caddy`) ; les mêmes valeurs sont les défauts des
`FROM` de `deploy/api.Dockerfile` et `deploy/web.Dockerfile`. Pour monter de version :

```bash
docker buildx imagetools inspect postgres:16.17 --format '{{json .Manifest.Digest}}'   # idem node:24.x.y-bookworm-slim, caddy:2.x.y
# remplacer tag + digest aux 3 endroits (compose + 2 Dockerfiles), puis:
bash deploy/scripts/localtest.sh        # répétition complète, doit finir par LOCAL TEST PASSED
```

Postgres : rester en 16.x (même version majeure que les données ; un passage en 17 = une
migration de données à part).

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
   Fichier `mosaid-<date>.dump.age` + son `.sha256`.
2. **Drive** : `drive-backup export` (fichiers restent chiffrés par la clé maître ; photos et PDF
   chiffrés à la sortie). Le manifeste porte les clés d'entreprise emballées : avec la clé maître
   seule, les fichiers reviennent ; noms et dossiers viennent du dump.
3. **Hors du serveur** : `rclone copy` des deux vers `BACKUP_REMOTE` (n'importe quel fournisseur :
   SFTP, S3, WebDAV ; aucun choisi).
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

**Purge des imports / imports purge** (0195) : **à mettre en place avant la mise en service des
imports** — toutes les heures, `npm run purge-imports` (api, connexion de migration
`DATABASE_ADMIN_URL`). Efface les cellules des fichiers importés au plus tard 24 h après l'envoi
(les écrans les cachent déjà après 24 h), expire les imports ouverts, supprime les imports de plus de
90 jours. *Go-live needs an hourly timer for `purge-imports`; the repository schedules nothing (no
unit file yet).*

**Exercice de restauration / restore drill** (`deploy/scripts/restore-drill.sh`, exigé par le
Verdict D1 : base + fichiers, sur une deuxième machine) :

```bash
# sur une 2e machine avec Docker + ce code / on a second machine with Docker + this code
cp deploy/mosaid.env.example ~/drill.env   # remplir : FILES_MASTER_KEY (copie d'Ali), BACKUP_REMOTE + RCLONE_CONFIG_BOX_*,
                                          # domaines, ACME_EMAIL, mots de passe base (n'importe lesquels), PIN_PEPPER (copie)
chmod 600 ~/drill.env
MOSAID_ENV_FILE=~/drill.env deploy/mosaid.sh up      # seulement pour construire les images ; puis: deploy/mosaid.sh stop
MOSAID_ENV_FILE=~/drill.env AGE_IDENTITY_FILE=~/mosaid-keys/backup-key.txt deploy/scripts/restore-drill.sh
```

Le drill, dans un projet séparé `mosaid-drill` (jamais la base en service) : base neuve -> dernier
dump de la boîte, sha256 vérifié -> déchiffré avec la clé privée directement dans `pg_restore`
(en `erp_migrator`, refuse une base non vide) -> **nombre de lignes par table = celui du dump** ->
copie Drive de la boîte -> chaque fichier déchiffré et vérifié (sha256) -> **somme de contrôle :
table `files` restaurée = fichiers restaurés** -> migrations "up to date" -> API démarre en
`erp_api`, la clé maître ouvre les clés restaurées -> `/healthz` OK. Il finit par
`RESTORE DRILL PASSED` puis supprime ses conteneurs et volumes. Noter la date et le résultat dans
`STATUS.md`.

**Vraie panne / real disaster**: nouveau serveur, `install.sh`, puis la même restauration mais dans
le projet `mosaid` (`DRILL_PROJECT=mosaid` est refusé exprès : faire les étapes de `restore.sh` à la
main ou demander au développeur ; à écrire comme runbook séparé avant le premier client payant).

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
Fait : secrets de test aléatoires -> images -> démarrage -> test de fumée par Caddy -> entreprise de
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
