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

package_version() {
  awk -v package="$1" '
    $0 == "P:" package { found = 1; next }
    found && /^V:/ { sub(/^V:/, ""); print; exit }
    /^$/ { found = 0 }
  ' /lib/apk/db/installed
}

for package_pin in \
  musl=1.2.5-r24 \
  musl-utils=1.2.5-r24 \
  zlib=1.4-r0 \
  ca-certificates=20261020-r0 \
  libpq=18.7-r0 \
  libcrypto3=3.5.10-r0 \
  libssl3=3.5.10-r0 \
  busybox=1.37.0-r31 \
  busybox-binsh=1.37.0-r31 \
  ssl_client=1.37.0-r31 \
  libncursesw=6.5_p20251123-r0 \
  lz4-libs=1.10.0-r0 \
  ncurses-terminfo-base=6.5_p20251123-r0 \
  postgresql-common=1.2-r2 \
  postgresql17-client=17.12-r0 \
  readline=8.3.1-r0 \
  rsync=3.5.2-r1 \
  openssh-client-default=10.2_p1-r1 \
  tzdata=2026f-r0 \
  zstd-libs=1.6.0-r1
do
  package=${package_pin%%=*}
  expected=${package_pin#*=}
  actual=$(package_version "$package")
  if [ "$actual" != "$expected" ]; then
    echo "expected $package $expected, got: ${actual:-missing}" >&2
    exit 1
  fi
done

postgres_semver=${postgres_version##* }
rsync_semver=$(printf '%s\n' "$rsync_version" | awk '{ print $3 }')
ssh_semver=$(printf '%s\n' "$ssh_version" | sed 's/^OpenSSH_//; s/[ ,].*$//')

printf 'uid=%s postgresql=%s rsync=%s openssh=%s packages=pinned\n' \
  "$uid" "$postgres_semver" "$rsync_semver" "$ssh_semver"
