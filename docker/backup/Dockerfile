# syntax=docker/dockerfile:1.17@sha256:38387523653efa0039f8e1c89bb74a30504e76ee9f565e25c9a09841f9427b05

ARG ALPINE_IMAGE=alpine:3.23@sha256:fd791d74b68913cbb027c6546007b3f0d3bc45125f797758156952bc2d6daf40

FROM ${ALPINE_IMAGE}

RUN apk upgrade --no-cache \
    && apk add --no-cache \
      ca-certificates \
      postgresql17-client \
      rsync \
      openssh-client-default \
      tzdata \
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
  org.opencontainers.image.source="https://github.com/Super-ERP/crm-v2"

WORKDIR /var/lib/backup/work
USER 10001:10001
CMD ["/opt/backup/run-backup.sh"]
