#!/bin/sh
set -eu
umask 007

: "${DATABASE_ADMIN_URL:?DATABASE_ADMIN_URL must be set}"

interval=${BACKUP_INTERVAL_SECONDS:-86400}
retention_days=${BACKUP_RETENTION_DAYS:-35}
backup_dir=/backups/plaintext
control_dir=/backups/control
status_file=/backups/status.env
operation_file=/backups/operation.env
work_dir=/var/lib/backup/work

sanitize_field() {
  printf '%s' "${1:-}" | tr '\r\n=' '   '
}

write_status() {
  result=$1
  timestamp=$2
  artifact=${3:-}
  checksum=${4:-}
  reason=${5:-}
  remote_verified=${6:-false}
  prior_success=""
  prior_restore=""
  prior_live_restore=""
  prior_live_artifact=""
  if [ -r "$status_file" ]; then
    prior_success=$(awk -F= '$1 == "LAST_SUCCESS_AT_EPOCH" { print $2 }' "$status_file")
    prior_restore=$(awk -F= '$1 == "LAST_RESTORE_TEST_AT_EPOCH" { print $2 }' "$status_file")
    prior_live_restore=$(awk -F= '$1 == "LAST_RESTORE_AT_EPOCH" { print $2 }' "$status_file")
    prior_live_artifact=$(awk -F= '$1 == "LAST_RESTORE_ARTIFACT" { print $2 }' "$status_file")
  fi
  temp_status="$status_file.tmp"
  {
    printf 'STATUS_VERSION=1\n'
    printf 'RESULT=%s\n' "$result"
    printf 'LAST_ATTEMPT_AT_EPOCH=%s\n' "$timestamp"
    if [ "$result" = success ]; then
      printf 'LAST_SUCCESS_AT_EPOCH=%s\n' "$timestamp"
    elif [ -n "$prior_success" ]; then
      printf 'LAST_SUCCESS_AT_EPOCH=%s\n' "$prior_success"
    fi
    [ -z "$prior_restore" ] || printf 'LAST_RESTORE_TEST_AT_EPOCH=%s\n' "$prior_restore"
    [ -z "$prior_live_restore" ] || printf 'LAST_RESTORE_AT_EPOCH=%s\n' "$prior_live_restore"
    [ -z "$prior_live_artifact" ] || printf 'LAST_RESTORE_ARTIFACT=%s\n' "$prior_live_artifact"
    printf 'ARTIFACT=%s\n' "$artifact"
    printf 'SHA256=%s\n' "$checksum"
    printf 'FAILURE_REASON=%s\n' "$(sanitize_field "$reason")"
    printf 'REMOTE_VERIFIED=%s\n' "$remote_verified"
  } > "$temp_status"
  chmod 0660 "$temp_status" 2>/dev/null || true
  mv -f "$temp_status" "$status_file"
}

record_live_restore_status() {
  restore_epoch=$1
  restore_artifact=$2
  temp_status="$status_file.tmp"
  if [ -r "$status_file" ]; then
    awk -F= '$1 != "LAST_RESTORE_AT_EPOCH" && $1 != "LAST_RESTORE_ARTIFACT" { print }' "$status_file" > "$temp_status"
  else
    printf 'STATUS_VERSION=1\n' > "$temp_status"
  fi
  printf 'LAST_RESTORE_AT_EPOCH=%s\n' "$(sanitize_field "$restore_epoch")" >> "$temp_status"
  printf 'LAST_RESTORE_ARTIFACT=%s\n' "$(sanitize_field "$restore_artifact")" >> "$temp_status"
  chmod 0660 "$temp_status" 2>/dev/null || true
  mv -f "$temp_status" "$status_file"
}

write_operation() {
  op_state=$1
  started_epoch=$2
  op_message=${3:-}
  op_target=${4:-}
  now_epoch=$(date +%s)
  temp_op="$operation_file.tmp"
  {
    printf 'STATE=%s\n' "$(sanitize_field "$op_state")"
    printf 'STARTED_AT_EPOCH=%s\n' "$(sanitize_field "$started_epoch")"
    printf 'UPDATED_AT_EPOCH=%s\n' "$now_epoch"
    printf 'TARGET=%s\n' "$(sanitize_field "$op_target")"
    printf 'MESSAGE=%s\n' "$(sanitize_field "$op_message")"
  } > "$temp_op"
  chmod 0660 "$temp_op" 2>/dev/null || true
  mv -f "$temp_op" "$operation_file"
}

validate_backup_basename() {
  case "${1:-}" in
    crm-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z.tar)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

ensure_permissions() {
  mkdir -p "$backup_dir" "$control_dir" "$work_dir"
  chmod 2770 "$backup_dir" "$control_dir" 2>/dev/null || true
  chmod 0660 "$status_file" "$operation_file" 2>/dev/null || true
  find "$backup_dir" -maxdepth 1 -type f -exec chmod 0660 {} + 2>/dev/null || true
}

backup_once() {
  epoch=$(date +%s)
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  workspace=$(mktemp -d "$work_dir/backup.XXXXXX")
  verify_db="crm_backup_verify_${epoch}_$$"
  base_url=${DATABASE_ADMIN_URL%/*}/postgres
  verify_url=${DATABASE_ADMIN_URL%/*}/$verify_db
  artifact="$backup_dir/crm-$stamp.tar"

  write_operation running_backup "$epoch" "Running pg_dump and temporary restore check" "$(basename "$artifact")"

  cleanup() {
    psql "$base_url" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$verify_db\"" >/dev/null 2>&1 || true
    rm -rf "$workspace"
  }
  trap cleanup EXIT HUP INT TERM

  pg_dump --format=custom --file="$workspace/database.dump" "$DATABASE_ADMIN_URL"
  tar -czf "$workspace/uploads.tar.gz" -C /data/uploads .
  psql "$base_url" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$verify_db\"" >/dev/null
  pg_restore --exit-on-error --no-owner --no-privileges -d "$verify_url" "$workspace/database.dump" >/dev/null
  table_count=$(psql "$verify_url" -v ON_ERROR_STOP=1 -Atc "select count(*) from information_schema.tables where table_schema='public'")
  [ "$table_count" -gt 0 ]
  psql "$base_url" -v ON_ERROR_STOP=1 -c "DROP DATABASE \"$verify_db\"" >/dev/null

  tar -cf "$workspace/backup.tar" -C "$workspace" database.dump uploads.tar.gz
  mkdir -p "$backup_dir"
  cp "$workspace/backup.tar" "$artifact.tmp"
  chmod 0660 "$artifact.tmp" 2>/dev/null || true
  mv -f "$artifact.tmp" "$artifact"
  checksum=$(sha256sum "$artifact" | awk '{print $1}')
  printf '%s  %s\n' "$checksum" "$(basename "$artifact")" > "$artifact.sha256"
  chmod 0660 "$artifact.sha256" 2>/dev/null || true
  remote_verified=false
  if [ -n "${BACKUP_RSYNC_TARGET:-}" ]; then
    remote_base=${BACKUP_RSYNC_TARGET%/}
    rsync -az "$artifact" "$artifact.sha256" "$remote_base/"
    remote_verified=true
  elif [ "${BACKUP_REQUIRE_OFFSITE:-false}" = true ]; then
    write_operation idle "$epoch" "Offsite rsync required but BACKUP_RSYNC_TARGET is unset" "$(basename "$artifact")"
    return 1
  fi
  find "$backup_dir" -type f -mtime "+$retention_days" -delete
  write_status success "$epoch" "$artifact" "$checksum" "" "$remote_verified"
  write_operation idle "$epoch" "Backup completed and verified ($(basename "$artifact"))" "$(basename "$artifact")"
  trap - EXIT HUP INT TERM
  cleanup
}

restore_test_once() {
  epoch=$(date +%s)
  requested_name=${1:-}
  if [ -z "$requested_name" ] && [ -r "$status_file" ]; then
    prior_artifact=$(awk -F= '$1 == "ARTIFACT" { print $2 }' "$status_file")
    requested_name=$(basename "${prior_artifact:-}")
  fi
  if [ -z "$requested_name" ]; then
    requested_name=$(find "$backup_dir" -maxdepth 1 -type f -name 'crm-*.tar' | sort -r | head -n 1 | xargs -r basename)
  fi
  if ! validate_backup_basename "$requested_name" || [ ! -r "$backup_dir/$requested_name" ]; then
    write_operation idle "$epoch" "Restore test failed: valid backup archive not found" "${requested_name:-}"
    return 1
  fi

  write_operation running_restore_test "$epoch" "Verifying $requested_name in temporary PostgreSQL database" "$requested_name"
  verify_db="crm_restore_test_${epoch}_$$"
  base_url=${DATABASE_ADMIN_URL%/*}/postgres
  verify_url=${DATABASE_ADMIN_URL%/*}/$verify_db

  cleanup_restore() {
    psql "$base_url" -v ON_ERROR_STOP=1 -c "DROP DATABASE IF EXISTS \"$verify_db\"" >/dev/null 2>&1 || true
  }
  trap cleanup_restore EXIT HUP INT TERM

  psql "$base_url" -v ON_ERROR_STOP=1 -c "CREATE DATABASE \"$verify_db\"" >/dev/null
  if /opt/backup/restore-test.sh "$backup_dir/$requested_name" "$verify_url"; then
    chmod 0660 "$status_file" 2>/dev/null || true
    write_operation idle "$epoch" "Restore test verified on $requested_name" "$requested_name"
  else
    write_operation idle "$epoch" "Restore test failed on $requested_name" "$requested_name"
    cleanup_restore
    trap - EXIT HUP INT TERM
    return 1
  fi
  trap - EXIT HUP INT TERM
  cleanup_restore
}

prune_backups_once() {
  epoch=$(date +%s)
  req_days=${1:-$retention_days}
  case "$req_days" in
    ''|*[!0-9]*) req_days=$retention_days ;;
  esac
  [ "$req_days" -ge 1 ] 2>/dev/null || req_days=$retention_days
  write_operation running_prune "$epoch" "Pruning archives older than ${req_days}d (keeping newest)" ""
  newest=$(find "$backup_dir" -maxdepth 1 -type f -name 'crm-*.tar' | sort -r | head -n 1 || true)
  newest_sha=""
  [ -z "$newest" ] || newest_sha="$newest.sha256"
  deleted=0
  for file in $(find "$backup_dir" -maxdepth 1 -type f -mtime "+$req_days" 2>/dev/null || true); do
    if [ "$file" = "$newest" ] || [ "$file" = "$newest_sha" ]; then
      continue
    fi
    rm -f "$file"
    deleted=$((deleted + 1))
  done
  write_operation idle "$epoch" "Pruned $deleted expired file(s) (> ${req_days}d retention)" ""
}

restore_live_once() {
  epoch=$(date +%s)
  requested_name=${1:-}
  restore_mode=${2:-db_only}
  take_safety=${3:-true}

  case "$restore_mode" in
    db_only|db_and_uploads) ;;
    *)
      write_operation idle "$epoch" "Live restore aborted: invalid restore mode" "$requested_name"
      return 1
      ;;
  esac

  if ! validate_backup_basename "$requested_name" || [ ! -r "$backup_dir/$requested_name" ] || [ ! -r "$backup_dir/$requested_name.sha256" ]; then
    write_operation idle "$epoch" "Live restore aborted: archive or SHA-256 file missing" "$requested_name"
    return 1
  fi

  if ! (cd "$backup_dir" && sha256sum -c "$requested_name.sha256" >/dev/null 2>&1); then
    write_operation idle "$epoch" "Live restore aborted: SHA-256 verification failed on $requested_name" "$requested_name"
    return 1
  fi

  if [ "$restore_mode" = db_and_uploads ] && [ ! -w /data/uploads ]; then
    write_operation idle "$epoch" "Live restore aborted: /data/uploads is not writable by backup user" "$requested_name"
    return 1
  fi

  if [ "$take_safety" = true ]; then
    write_operation running_restore "$epoch" "Step 1/3: Taking pre-restore safety snapshot before restoring $requested_name" "$requested_name"
    if ! ( backup_once ); then
      write_operation idle "$(date +%s)" "Live restore aborted: pre-restore safety snapshot failed" "$requested_name"
      return 1
    fi
  fi

  restore_work=$(mktemp -d "$work_dir/restore-live.XXXXXX")
  cleanup_live_restore() {
    rm -rf "$restore_work"
  }
  trap cleanup_live_restore EXIT HUP INT TERM

  write_operation running_restore "$epoch" "Extracting and validating $requested_name" "$requested_name"
  if ! tar -xf "$backup_dir/$requested_name" -C "$restore_work" || [ ! -s "$restore_work/database.dump" ]; then
    write_operation idle "$(date +%s)" "Live restore failed: database.dump missing in $requested_name" "$requested_name"
    trap - EXIT HUP INT TERM
    cleanup_live_restore
    return 1
  fi

  if ! pg_restore --list "$restore_work/database.dump" >/dev/null 2>&1; then
    write_operation idle "$(date +%s)" "Live restore failed: database.dump is corrupt" "$requested_name"
    trap - EXIT HUP INT TERM
    cleanup_live_restore
    return 1
  fi

  if [ "$restore_mode" = db_and_uploads ]; then
    if [ ! -s "$restore_work/uploads.tar.gz" ] || ! tar -tzf "$restore_work/uploads.tar.gz" >/dev/null 2>&1; then
      write_operation idle "$(date +%s)" "Live restore failed: uploads.tar.gz missing or corrupt" "$requested_name"
      trap - EXIT HUP INT TERM
      cleanup_live_restore
      return 1
    fi
  fi

  write_operation running_restore "$epoch" "Restoring PostgreSQL database from $requested_name" "$requested_name"
  db_with_query=${DATABASE_ADMIN_URL##*/}
  target_db=${db_with_query%%\?*}
  base_url=${DATABASE_ADMIN_URL%/*}/postgres
  printf '%s\n' "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = :'db' AND pid <> pg_backend_pid();" \
    | psql "$base_url" -v ON_ERROR_STOP=1 -v "db=$target_db" >/dev/null 2>&1 || true

  if ! pg_restore --exit-on-error --clean --if-exists --no-owner -d "$DATABASE_ADMIN_URL" "$restore_work/database.dump"; then
    write_operation idle "$(date +%s)" "Live PostgreSQL restore failed on $requested_name" "$requested_name"
    trap - EXIT HUP INT TERM
    cleanup_live_restore
    return 1
  fi

  if [ "$restore_mode" = db_and_uploads ]; then
    write_operation running_restore "$epoch" "Restoring uploaded files from $requested_name" "$requested_name"
    find /data/uploads -mindepth 1 -maxdepth 1 -exec rm -rf {} +
    if ! tar -xzf "$restore_work/uploads.tar.gz" -C /data/uploads; then
      write_operation idle "$(date +%s)" "Live uploads restore failed on $requested_name" "$requested_name"
      trap - EXIT HUP INT TERM
      cleanup_live_restore
      return 1
    fi
  fi

  done_epoch=$(date +%s)
  record_live_restore_status "$done_epoch" "$requested_name"
  write_operation idle "$done_epoch" "Live restore completed from $requested_name ($restore_mode)" "$requested_name"
  trap - EXIT HUP INT TERM
  cleanup_live_restore
}

ensure_permissions
if [ "${1:-}" = "--once" ]; then
  backup_once
  exit 0
fi
if [ "${1:-}" = "--restore-test" ]; then
  restore_test_once "${2:-}"
  exit $?
fi

now_epoch=$(date +%s)
write_operation idle "$now_epoch" "Backup daemon ready" ""

run_and_record_backup() {
  attempt=$(date +%s)
  if ! /opt/backup/run-backup.sh --once; then
    write_status error "$attempt" "" "" backup_failed
    write_operation idle "$attempt" "Backup attempt failed" ""
  fi
}

run_and_record_backup
next_scheduled=$(( $(date +%s) + interval ))

while :; do
  if [ -e "$control_dir/trigger-backup" ]; then
    rm -f "$control_dir/trigger-backup"
    run_and_record_backup
    next_scheduled=$(( $(date +%s) + interval ))
  elif [ -e "$control_dir/trigger-restore-test" ]; then
    target_name=$(head -n 1 "$control_dir/trigger-restore-test" 2>/dev/null | tr -d '\r\n' || true)
    rm -f "$control_dir/trigger-restore-test"
    restore_test_once "$target_name" || true
  elif [ -e "$control_dir/trigger-prune" ]; then
    prune_days=$(head -n 1 "$control_dir/trigger-prune" 2>/dev/null | tr -d '\r\n' || true)
    rm -f "$control_dir/trigger-prune"
    prune_backups_once "$prune_days" || true
  elif [ -e "$control_dir/trigger-restore" ]; then
    req_filename=$(awk -F= '$1 == "FILENAME" { print $2; exit }' "$control_dir/trigger-restore" 2>/dev/null | tr -d '\r\n' || true)
    req_mode=$(awk -F= '$1 == "MODE" { print $2; exit }' "$control_dir/trigger-restore" 2>/dev/null | tr -d '\r\n' || true)
    req_safety=$(awk -F= '$1 == "SAFETY" { print $2; exit }' "$control_dir/trigger-restore" 2>/dev/null | tr -d '\r\n' || true)
    rm -f "$control_dir/trigger-restore"
    restore_live_once "$req_filename" "${req_mode:-db_only}" "${req_safety:-true}" || true
  else
    current_epoch=$(date +%s)
    if [ "$current_epoch" -ge "$next_scheduled" ]; then
      run_and_record_backup
      next_scheduled=$(( $(date +%s) + interval ))
    fi
  fi
  sleep 5
done
