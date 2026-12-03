# syntax=docker/dockerfile:1.17@sha256:38387523653efa0039f8e1c89bb74a30504e76ee9f565e25c9a09841f9427b05

ARG ALPINE_IMAGE=alpine:3.23@sha256:fd791d74b68913cbb027c6546007b3f0d3bc45125f797758156952bc2d6daf40

FROM ${ALPINE_IMAGE}

ARG POSTGRESQL_CLIENT_VERSION=17.12-r0
ARG CA_CERTIFICATES_VERSION=20261020-r0
ARG LIBPQ_VERSION=18.7-r0
ARG LIBCRYPTO3_VERSION=3.5.10-r0
ARG LIBSSL3_VERSION=3.5.10-r0
ARG BUSYBOX_VERSION=1.37.0-r31
ARG LIBNCURSESW_VERSION=6.5_p20251123-r0
ARG LZ4_LIBS_VERSION=1.10.0-r0
ARG NCURSES_TERMINFO_BASE_VERSION=6.5_p20251123-r0
ARG POSTGRESQL_COMMON_VERSION=1.2-r2
ARG READLINE_VERSION=8.3.1-r0
ARG RSYNC_VERSION=3.5.2-r1
ARG OPENSSH_CLIENT_VERSION=10.2_p1-r1
ARG TZDATA_VERSION=2026f-r0
ARG ZSTD_LIBS_VERSION=1.6.0-r1
ARG MUSL_VERSION=1.2.5-r24
ARG ZLIB_VERSION=1.4-r0

RUN apk add --no-cache \
      "musl=${MUSL_VERSION}" \
      "musl-utils=${MUSL_VERSION}" \
      "zlib=${ZLIB_VERSION}" \
      "ca-certificates=${CA_CERTIFICATES_VERSION}" \
      "libncursesw=${LIBNCURSESW_VERSION}" \
      "libpq=${LIBPQ_VERSION}" \
      "libcrypto3=${LIBCRYPTO3_VERSION}" \
      "libssl3=${LIBSSL3_VERSION}" \
      "lz4-libs=${LZ4_LIBS_VERSION}" \
      "ncurses-terminfo-base=${NCURSES_TERMINFO_BASE_VERSION}" \
      "postgresql-common=${POSTGRESQL_COMMON_VERSION}" \
      "postgresql17-client=${POSTGRESQL_CLIENT_VERSION}" \
      "readline=${READLINE_VERSION}" \
      "rsync=${RSYNC_VERSION}" \
      "openssh-client-default=${OPENSSH_CLIENT_VERSION}" \
      "tzdata=${TZDATA_VERSION}" \
      "zstd-libs=${ZSTD_LIBS_VERSION}" \
      "busybox=${BUSYBOX_VERSION}" \
      "busybox-binsh=${BUSYBOX_VERSION}" \
      "ssl_client=${BUSYBOX_VERSION}" \
    && addgroup -S -g 10001 backup \
    && adduser -S -D -H -u 10001 -G backup backup \
    && install -d -m 0755 /opt/backup \
    && install -d -m 0700 -o backup -g backup \
      /var/lib/backup \
      /var/lib/backup/.config \
      /var/lib/backup/work \
    && rm -f /sbin/apk

COPY --chmod=0555 check-tools.sh /opt/backup/check-tools.sh
COPY --chmod=0555 run-backup.sh backup-health.sh restore-test.sh /opt/backup/

ENV HOME=/var/lib/backup \
    XDG_CONFIG_HOME=/var/lib/backup/.config

LABEL org.opencontainers.image.title="Quandatics backup runtime" \
  org.opencontainers.image.description="Source-free PostgreSQL backup and SSH offsite-copy runtime" \
  org.opencontainers.image.source="https://github.com/Super-ERP/crm-v2" \
  com.quandatics.postgresql-client.version="17.12-r0" \
  com.quandatics.rsync.version="3.5.2-r1"

WORKDIR /var/lib/backup/work
USER 10001:10001
CMD ["/opt/backup/run-backup.sh"]
