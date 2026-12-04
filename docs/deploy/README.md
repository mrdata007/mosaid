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
7. ### Registre hors site des numéros émis / Off-site issued-number register

Le minuteur `mosaid-issue-register.timer` publie chaque minute un instantané cumulé des séries
sur la boîte `BACKUP_REMOTE`, sous `issued-number-register/v1/`. Chaque génération garde ses deux
dernières révisions de suivi. Les terminaux de reprise sont conservés séparément. Activez une boîte
qui publie un objet complet par renommage ou copie côté serveur, comme une boîte SFTP sur un même
système de fichiers ou un stockage objet S3. Le registre est chiffré et authentifié avec une clé
dérivée de `FILES_MASTER_KEY`. Gardez cette clé avec les autres clés de reprise dans les copies
scellées d’Ali. Les journaux et alertes indiquent le résultat de la livraison sans dévoiler les séries.
Chaque objet chiffré peut atteindre 64 Mio. Au-delà, le service signale l’échec de publication
et conserve le dernier registre vérifié. L’émission locale continue et la reprise reste bloquée
jusqu’à la vérification d’un registre complet.

L’installation neuve démarre le minuteur. Sur un déploiement existant, après la migration et la
reconstruction de l’image `ops`, exécutez depuis la racine du dépôt sur le serveur.

```bash
MOSAID_DIR="$(pwd -P)"
for unit in mosaid-issue-register.service mosaid-issue-register.timer; do
  sed "s|@MOSAID_DIR@|$MOSAID_DIR|g" "deploy/systemd/$unit" | sudo tee "/etc/systemd/system/$unit" >/dev/null
done
sudo systemctl daemon-reload
sudo systemctl enable --now mosaid-issue-register.timer
sudo deploy/mosaid.sh issue-register publish
sudo deploy/mosaid.sh backup
```

Consultez `journalctl -u mosaid-issue-register` et l’horodatage UTC de la dernière livraison vérifiée
dans `/backup/issue-register.last-ok` (volume `backups`). L’émission continue si la boîte est indisponible.
Le minuteur réessaie et la prochaine publication repart de l’état cumulé de la base. L’alerte de
transfert utilise les canaux existants. Après une coupure prolongée, vérifiez la nouvelle livraison.
Le premier instantané crée le suivi de la génération. Les publications suivantes préservent les
preuves déjà livrées. Une révision plus élevée de la source ne suffit pas si ses séries sont en retard.
Tant qu’aucun numéro n’a été émis, le départ configuré d’une série de factures ou d’avoirs peut
être changé ou retiré. Le registre conserve ensuite le plancher des numéros émis.
La suppression administrative d’une copie de test enregistrée conserve son retrait dans le
registre. Les séries des sociétés actives, y compris les autres copies de test, restent suivies.

### Réouverture de la numérotation / Resuming issuance after a restore

La restauration garde les opérations de numérotation bloquées même quand les contrôles de la base et
du Drive réussissent. La reprise exige un dump qui contient déjà le registre de la génération
actuelle ou d’une génération antérieure attestée dans la même filiation. Après activation du registre
ou changement de génération, créez une nouvelle sauvegarde et vérifiez sa publication. Chaque
restauration crée un nouveau défi, y compris à partir du même dump.

1. Sur la cible restaurée et migrée, demandez le défi. Gardez le fichier dans le dossier d’incident
   accessible au lead et transférez-le à l’administrateur de la source par un canal de confiance.

   ```bash
   umask 077
   sudo deploy/mosaid.sh issue-register target > target.json
   sudo deploy/mosaid.sh issue-register progress < target.json
   ```

   `progress` authentifie la dernière révision de suivi disponible pour la génération du dump et
   affiche son numéro de révision. Pour un dump d’une génération antérieure, le suivi se rapporte à
   cette génération. Il peut aussi être en retard sur sa dernière émission.

2. Sur la dernière source autorisée de cette filiation, retirez le trafic et confirmez que ses données
   couvrent les dernières émissions, même si le dump provient d’une génération antérieure. Exécutez la
   commande suivante sur cette source avec le défi reçu, la clé de fichiers d’origine et la même boîte
   hors site. Tant que la source est active, vérifiez d’abord la publication de son suivi. `seal`
   vérifie que les preuves de la source couvrent le suivi authentifié de sa génération. Il retire
   définitivement à la source le droit d’émettre et publie un scellé de retrait qui associe cette
   génération à un seul défi, puis le terminal de reprise. Gardez la base et les journaux pour la
   reprise. Si le transfert échoue, réessayez avec le même `target.json` sur la même source.
   Après la publication confirmée, arrêtez le minuteur sur la source retirée.

   ```bash
   sudo deploy/mosaid.sh issue-register publish
   sudo deploy/mosaid.sh issue-register seal < target.json
   ```

3. Sur la cible, lisez le terminal authentifié de la boîte. La base vérifie la filiation du dernier
   émetteur, la place de la génération du dump dans son historique, le nouveau défi et les séries
   attendues avant d’appliquer les planchers et de lever le blocage dans une transaction.
   La commande compare aussi le terminal au scellé de retrait et au dernier suivi authentifié de
   la génération source. Une preuve manquante, corrompue ou contradictoire laisse la cible bloquée.
   Récupérez et vérifiez les objets d’origine avant de réessayer. Le terminal peut être relu et
   appliqué de nouveau à cette même cible après une interruption de la commande.

   ```bash
   sudo deploy/mosaid.sh issue-register resume
   sudo deploy/mosaid.sh issue-register publish
   sudo deploy/mosaid.sh backup
   ```

   Si `resume` renvoie `numbering_register_delete_retired_test_company`, la cible contient encore
   une copie de test retirée dont la commande indique l’UUID. Dans une session privée sur la cible
   bloquée, vérifiez cet UUID dans `app.test_companies` et confirmez que le nom se termine par
   `(copie test)`. Utilisez ensuite `deploy/mosaid.sh delete-test-company "$VERIFIED_TEST_COMPANY_ID"`
   sur cette cible et relancez `resume`. Si la commande renvoie
   `numbering_register_retired_identity_conflict`, laissez la cible bloquée et faites vérifier
   l’identité par le lead.

#### Perte complète du serveur source / Complete loss of the source server

1. Laissez la cible bloquée. Identifiez le dernier émetteur et l’heure de sa mise hors service.
   Récupérez son volume PostgreSQL d’origine ou reconstituez ce volume à partir de sa sauvegarde
   physique et des WAL complets jusqu’à l’arrêt, sur la bonne timeline. Conservez les originaux
   et empêchez tout autre exemplaire de la source de recevoir du trafic ou d’émettre. Utilisez
   la même version majeure PostgreSQL pour le rejeu. La sauvegarde logique de la cible et
   le registre de suivi servent à l’enquête, tandis que la reprise s’appuie sur le dernier émetteur
   reconstitué avec sa provenance.
2. Depuis le dépôt, ouvrez un shell administrateur sur une machine isolée. Préparez le volume
   `mosaid-writer-recovery_pgdata` avec le `PGDATA` reconstitué et un fichier d’environnement
   privé avec les identifiants de base de la source, sa clé de fichiers et la même boîte hors site.
   Ces commandes démarrent uniquement la base. Terminez le rejeu prévu avant de vérifier le
   registre. Le réseau d’administration Compose doit être distinct de celui d’une éventuelle cible
   sur la même machine.

   ```bash
   export MOSAID_PROJECT=mosaid-writer-recovery
   export MOSAID_ENV_FILE=/etc/mosaid/writer-recovery.env
   dc=(docker compose -p "$MOSAID_PROJECT" --env-file "$MOSAID_ENV_FILE" -f deploy/docker-compose.prod.yml)
   docker volume inspect "${MOSAID_PROJECT}_pgdata" >/dev/null || exit 1
   "${dc[@]}" --profile ops build ops
   "${dc[@]}" up -d --wait db
   "${dc[@]}" --profile ops run --rm --no-deps -T ops bash -s <<'BASH'
   PGOPTIONS='-c default_transaction_read_only=on' psql -X -v ON_ERROR_STOP=1 "$DATABASE_ADMIN_URL" <<'SQL'
   SELECT NOT pg_is_in_recovery() AS replay_finished, pg_last_wal_replay_lsn() AS last_replayed_lsn,
          to_regnamespace('numbering_recovery_hold') IS NULL AS target_hold_absent;
   SELECT to_regclass('numbering_register.writer') IS NOT NULL AS register_installed \gset
   \if :register_installed
   SELECT lineage, generation, ancestors, lineage_from_backup, sealed_register IS NOT NULL AS sealed
     FROM numbering_register.writer WHERE singleton;
   \else
   \echo 'Registre absent. Suivez la procédure pour une archive antérieure à 1267.'
   \endif
   SQL
   BASH
   ```

3. Faites vérifier séparément par le lead et le responsable des écritures la continuité de la
   timeline et la couverture jusqu’à la dernière émission, y compris pendant chaque coupure du
   transfert. Confrontez les écritures aux pièces dans chaque société et série (factures et avoirs
   transmis, reçus, journaux, registres bancaires, impressions et réservations de chèques ou LCN,
   pièces de chantier). Consignez les preuves, l’heure de fin et les écarts résolus dans le dossier
   privé. `replay_finished` confirme que PostgreSQL a quitté son mode de reprise. Seuls les WAL et
   les pièces vérifiés établissent que le rejeu couvre la période manquante.
4. Avec `replay_finished`, `target_hold_absent` et `lineage_from_backup` à vrai et `sealed` à faux,
   vérifiez que `lineage` correspond à `target.json` et que la génération du dump correspond à
   `generation` ou figure dans `ancestors`. Sur une correspondance confirmée,
   exécutez `deploy/mosaid.sh issue-register publish`, puis la commande `seal < target.json` de
   l’étape 2 de la procédure précédente sur cette source isolée. Exécutez `resume` sur la cible.
   Si la source est déjà scellée pour le même défi, réessayez `seal` avec ce fichier de défi et
   la même cible. Pour un autre défi, retrouvez soit la cible couverte par le terminal existant,
   soit le dernier émetteur qui a pris sa relève. Une copie datant d’avant le retrait de la source
   scellée ne peut pas servir d’émetteur de remplacement.

**Archive créée avant la migration 1267 ou hors de la filiation de l’émetteur.** Une archive
antérieure à 1267 reste bloquée après le chargement et l’erreur
`numbering_register_backup_has_no_active_lineage` indique qu’elle ne peut pas demander de défi.
Une archive hors de la filiation prouvée du dernier émetteur reste également bloquée.
Si le dernier émetteur a été reconstitué et vérifié selon les étapes ci-dessus, utilisez un dump
postérieur à 1267 créé sur cet émetteur. S’il tournait encore avant 1267 au moment de son arrêt,
appliquez les migrations sur cet émetteur physique isolé avant de créer le dump, avec
`deploy/mosaid.sh roles`, `"${dc[@]}" build migrate`, puis `"${dc[@]}" run --rm --no-deps -T migrate`.
Récupérez également les fichiers Drive correspondant à l’état de la source dans le volume
`mosaid-writer-recovery_files`, lancez `deploy/mosaid.sh backup` et vérifiez la nouvelle paire sur
la boîte. Donnez le nom exact de ce nouveau dump dans `RESTORE_DUMP` lors de la restauration vers
un autre projet cible. Générez son défi, puis suivez `seal` et `resume`. Le dump transmet à la
cible l’identité créée sur la source physique vérifiée.

Si le rapprochement d’un ancien dump détecte des sociétés, contrats ou comptes manquants, gardez
la cible bloquée et utilisez un dump compatible plus récent issu de la source vérifiée.

Si une série, une génération ou la dernière émission reste incertaine, la cible reste bloquée.
Les seules révisions de suivi, même récentes, et des pièces qui laissent des trous dans la
période hors ligne ne permettent pas de sceller une reprise. La sauvegarde nocturne décrite ici
produit un dump logique. La reprise physique exige donc les disques d’origine ou une sauvegarde
physique et des WAL conservés séparément. Sans source reconstituée dont la provenance et les
émissions sont vérifiées, cette procédure ne peut pas rouvrir la numérotation.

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
