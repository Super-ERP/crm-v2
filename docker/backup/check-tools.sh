#!/bin/sh

set -eu

uid=$(id -u)
if [ "$uid" -ne 10001 ]; then
  echo "backup runtime must run as uid 10001, got: $uid" >&2
  exit 1
fi

postgres_version=$(pg_dump --version)
case "$postgres_version" in
  *" 17."*) ;;
  *)
    echo "expected PostgreSQL 17 pg_dump, got: $postgres_version" >&2
    exit 1
    ;;
esac

rsync_version=$(rsync --version | sed -n '1p')
case "$rsync_version" in
  *"version 3.5.2"*) ;;
  *)
    echo "expected rsync 3.5.2, got: $rsync_version" >&2
    exit 1
    ;;
esac

ssh_version=$(ssh -V 2>&1)
case "$ssh_version" in
  *"OpenSSH_10.2"*) ;;
  *)
    echo "expected OpenSSH 10.2, got: $ssh_version" >&2
    exit 1
    ;;
esac

pg_restore --version >/dev/null
command -v tar sha256sum >/dev/null

postgres_semver=${postgres_version##* }
rsync_semver=$(printf '%s\n' "$rsync_version" | awk '{ print $3 }')
ssh_semver=$(printf '%s\n' "$ssh_version" | sed 's/^OpenSSH_//; s/[ ,].*$//')

printf 'uid=%s postgresql=%s rsync=%s openssh=%s\n' \
  "$uid" "$postgres_semver" "$rsync_semver" "$ssh_semver"
