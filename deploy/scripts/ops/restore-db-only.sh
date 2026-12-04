#!/usr/bin/env bash
# Sourced only for an explicit database-only recovery.
remote_list() {
  local rc
  if rclone lsf "$1" --files-only --max-depth 1 > "$2"; then return 0; else rc=$?; fi
  if [[ "$rc" == 3 || "$rc" == 4 ]]; then : > "$2"; else return "$rc"; fi
}

remote_file() {
  local rc
  if rclone copyto "$1" "$2" --ignore-times --quiet; then return 0; else rc=$?; fi
  if [[ "$rc" == 3 || "$rc" == 4 ]]; then return 4; else return 1; fi
}

dump_exists() {
  grep -Fxq "$2" "$WORK/$1.names"
}

read_archive_checksum() {
  local directory="$1" name="$2" expected
  expected="$(cat "$directory/$name.sha256")" || return 1
  [[ "$expected" =~ ^[a-f0-9]{64}\ \  && "${expected:66}" == "$name" ]] || return 1
  (cd "$directory" && sha256sum --quiet -c "$name.sha256")
}

fetch_archive() {
  local remote="$1" name="$2" out="$3"
  remote_file "$remote/$name" "$out/$name" || return $?
  remote_file "$remote/$name.sha256" "$out/$name.sha256" || return $?
  if ! read_archive_checksum "$out" "$name"; then return 5; fi
}

select_db_only_target() {
  if [[ ! "${RESTORE_DUMP:-}" =~ ^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$ ]]; then
    log "DB-only restore requires an exact RESTORE_DUMP basename"
    return 1
  fi
  local existing
  existing="$(find /data/files -mindepth 1 -print -quit)" || return 1
  if [[ -n "$existing" ]]; then
    log "DB-only restore requires an empty Drive destination"
    return 1
  fi
  remote_list "$BACKUP_REMOTE/db" "$WORK/legacy.names" || { log "could not list legacy database dumps"; return 1; }
  remote_list "$BACKUP_REMOTE/db/paired" "$WORK/paired.names" || { log "could not list paired database dumps"; return 1; }
  name="$RESTORE_DUMP"
  if dump_exists legacy "$name" && dump_exists paired "$name"; then
    log "REFUSED: database dump basename exists in both backup locations: $name"
    return 1
  fi
  if dump_exists paired "$name"; then
    dump_remote="$BACKUP_REMOTE/db/paired"
  elif dump_exists legacy "$name"; then
    dump_remote="$BACKUP_REMOTE/db"
  else
    log "selected database dump is unavailable: $name"
    return 1
  fi
  fetch_archive "$dump_remote" "$name" "$WORK" || { log "could not verify selected database dump: $name"; return 1; }
  # Unlike a strict paired restore, this target has no manifest COPY preflight to drain age.
  if ! age --decrypt --identity <(identity) "$WORK/$name" >/dev/null; then
    log "could not authenticate selected database dump: $name"
    return 1
  fi
  log "WARNING: DB-only target $name; Drive can differ from the restored database"
  log "dump $name fetched, sha256 ok ($(stat -c %s "$WORK/$name") bytes)"
}

select_earlier_drive() {
  local work latest latest_pair= legacy_limit= candidate rc area marker
  source_dump=none
  if [[ -z "${FILES_MASTER_KEY:-}" ]]; then
    log "WARNING: Drive master key unavailable; database $name will be restored without Drive files"
    return 0
  fi
  latest="$WORK/previous-latest.json"
  if remote_file "$BACKUP_REMOTE/drive/manifest.json" "$latest"; then
    if latest_pair="$(manifest_dump "$latest")"; then
      if [[ -z "$latest_pair" ]]; then
        legacy_limit="$(node -e '
          const time = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).createdAt;
          if (typeof time !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(time)) process.exit(0);
          const date = new Date(time);
          if (Number.isFinite(date.getTime())) process.stdout.write("mosaid-" + date.toISOString().slice(0, 19).replace(/[-:]/g, "") + "Z.dump.age");
        ' "$latest")" || return 1
      fi
    else
      log "WARNING: latest Drive manifest is invalid and cannot supply an earlier archive"
    fi
  else
    rc=$?
    if [[ "$rc" != 4 ]]; then log "could not fetch the latest Drive manifest"; return 1; fi
  fi
  LC_ALL=C sort -ur "$WORK/legacy.names" "$WORK/paired.names" > "$WORK/candidates"
  while IFS= read -r candidate; do
    [[ "$candidate" =~ ^mosaid-[0-9]{8}T[0-9]{6}Z\.dump\.age$ && "$candidate" < "$name" ]] || continue
    if dump_exists paired "$candidate" && dump_exists legacy "$candidate"; then
      log "REFUSED: earlier dump basename exists in both backup locations: $candidate"
      return 1
    fi
    work="$WORK/earlier-source"
    if [[ -d "$work" ]]; then rm -rf -- "$work" || return 1; fi
    mkdir "$work" || return 1
    if dump_exists paired "$candidate"; then
      area="$BACKUP_REMOTE/db/paired"
      marker="$work/manifest.json"
      if remote_file "$area/$candidate.manifest.json" "$marker"; then
        if [[ "$(manifest_dump "$marker")" != "$candidate" ]]; then
          log "WARNING: earlier dated manifest name differs: $candidate"
          continue
        fi
      else
        rc=$?
        if [[ "$rc" != 4 ]]; then log "could not fetch dated Drive manifest for $candidate"; return 1; fi
        [[ "$candidate" == "$latest_pair" ]] || continue
        cp "$latest" "$marker" || return 1
      fi
    else
      area="$BACKUP_REMOTE/db"
      [[ -n "$legacy_limit" && "$legacy_limit" < "$name" && ! "$legacy_limit" < "$candidate" ]] || continue
      marker="$work/manifest.json"
      cp "$latest" "$marker" || return 1
    fi
    if fetch_archive "$area" "$candidate" "$work"; then
      if verify_archive_manifest "$work/$candidate" "$marker" "$work/blob-paths" "$work/omitted-ids"; then
        mkdir "$work/files" || return 1
        if [[ -s "$work/blob-paths" ]]; then
          if rclone copy "$BACKUP_REMOTE/drive/files" "$work/files" --files-from-raw "$work/blob-paths" --quiet; then
            :
          else
            rc=$?
            if [[ "$rc" != 3 && "$rc" != 4 ]]; then log "could not fetch earlier Drive files"; return 1; fi
          fi
        fi
        if (cd /srv/api && node_modules/.bin/tsx src/cli/drive-restore.ts --from "$work" --verify-only); then
          source_dump="$candidate"
          cp "$marker" "$manifest" || return 1
          mv "$work/files" "$WORK/drive/files" || return 1
          break
        fi
        log "WARNING: earlier Drive payload could not be verified: $candidate"
        continue
      fi
      log "WARNING: earlier manifest or source archive did not verify: $candidate"
    else
      rc=$?
      if [[ "$rc" != 4 && "$rc" != 5 ]]; then log "could not fetch earlier archive: $candidate"; return 1; fi
      log "WARNING: earlier source archive or checksum unavailable or invalid: $candidate"
    fi
  done < "$WORK/candidates"
  if [[ "$source_dump" == none ]]; then
    log "WARNING: no verifiable earlier full Drive backup for database $name"
  else
    log "WARNING: selected database $name; earlier Drive source $source_dump"
  fi
}

reserve_recovery_run() {
  local root="/backup/recovery/$name"
  mkdir -p "$root" || return 1
  recovery_run="$(mktemp -d "$root/run-XXXXXXXX")" || return 1
  log "DB-only recovery artifacts $recovery_run (incomplete until report.json is published)"
}

restore_db_only_files() {
  local key_table keys_sql out actual_sum
  key_table="$("${PSQL[@]}" -c "SELECT coalesce(to_regclass('public.company_file_keys')::text,'')")"
  keys_sql="'[]'::json"
  if [[ -n "$key_table" ]]; then
    keys_sql="(SELECT coalesce(json_agg(json_build_object('id', id, 'companyId', company_id, 'wrappedKey', wrapped_key)), '[]') FROM public.company_file_keys)"
  fi
  "${PSQL[@]}" -c "SELECT json_build_object(
    'files', (SELECT coalesce(json_agg(json_build_object('id', f.id, 'companyId', f.company_id,
      'kind', f.kind, 'mime', f.mime, 'bytes', f.bytes, 'sha256', f.sha256,
      'enc', coalesce(to_jsonb(f)->>'enc', 'none'), 'keyId', to_jsonb(f)->>'key_id')), '[]') FROM public.files f),
    'keys', $keys_sql)" > "$WORK/target-catalog.json"
  mkdir -p -m 700 /backup/recovery
  out="$(cd /srv/api && node_modules/.bin/tsx src/cli/drive-restore-db-only.ts "$name" "$source_dump" "$WORK/target-catalog.json" "$WORK/drive" /data/files "$recovery_run" "$WORK/restored-ids")"
  log "$out"
  actual_sum="$("${PSQL[@]}" -c "SELECT id::text || ' ' || sha256 FROM public.files ORDER BY id::text COLLATE \"C\"" \
    | awk 'FILENAME==ARGV[1] { include[$1]=1; next } $1 in include' "$WORK/restored-ids" - \
    | sha256sum | cut -d' ' -f1)"
  if [[ "$actual_sum" != "${out##*checksum }" ]]; then
    log "FAILED: verified subset of files differs from the restored catalog"
    return 1
  fi
  mv -- "$recovery_run/report.pending.json" "$recovery_run/report.json" || return 1
  log "checksum ok: installed Drive file subset matches the restored catalog"
  log "recovery report $recovery_run/report.json"
}
