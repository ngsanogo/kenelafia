# syntax=docker/dockerfile:1.27.1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e
#
# Backup sidecar: pgBackRest base backups + encrypted attachment mirror (S3 API).
# Scripts baked in; pgbackrest.conf mounted SSOT with postgres. Default: crond; `once` → backup-all.sh.
# Runs as postgres (uid 70) so pgBackRest repo ownership matches archive-push.
#
# Pinned manifest index digest (multi-arch); bump tag and digest together.
FROM postgres:18.7-alpine3.24@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71 AS prod

# apk upgrade then add tools; no gosu (sidecar runs as postgres). DL3018 ignored: pins fight upgrade.
# hadolint ignore=DL3018
RUN apk upgrade --no-cache \
 && apk add --no-cache pgbackrest gnupg rclone \
 && rm -f /usr/local/bin/gosu \
 && mkdir -p /backups /status /var/lib/pgbackrest \
 && chown postgres:postgres /backups /status /var/lib/pgbackrest

COPY infra/scripts/pg-backup.sh /usr/local/bin/pg-backup.sh
COPY infra/scripts/pg-restore.sh /usr/local/bin/pg-restore.sh
COPY infra/scripts/pgbackrest-backup.sh /usr/local/bin/pgbackrest-backup.sh
COPY infra/scripts/pgbackrest-restore.sh /usr/local/bin/pgbackrest-restore.sh
COPY infra/scripts/attachments-backup.sh /usr/local/bin/attachments-backup.sh
COPY infra/scripts/backup-files.sh /usr/local/bin/backup-files.sh
COPY infra/scripts/backup-all.sh /usr/local/bin/backup-all.sh
COPY infra/scripts/lib/actions.sh /usr/local/bin/lib/actions.sh
COPY infra/scripts/attachments-restore.sh /usr/local/bin/attachments-restore.sh
COPY infra/backup/entrypoint.sh /usr/local/bin/backup-entrypoint.sh
RUN chmod 755 /usr/local/bin/pg-backup.sh /usr/local/bin/pg-restore.sh \
      /usr/local/bin/pgbackrest-backup.sh /usr/local/bin/pgbackrest-restore.sh \
      /usr/local/bin/attachments-backup.sh /usr/local/bin/backup-files.sh \
      /usr/local/bin/attachments-restore.sh \
      /usr/local/bin/backup-all.sh /usr/local/bin/backup-entrypoint.sh

ENTRYPOINT ["/usr/local/bin/backup-entrypoint.sh"]
CMD []

# The licence and the third-party notices travel with the image; NOTICE names the texts under
# LICENSES/ that its rows require.
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /usr/share/licenses/kenelafia/
COPY LICENSES /usr/share/licenses/kenelafia/LICENSES
LABEL org.opencontainers.image.title="kenelafia/backup" \
      org.opencontainers.image.description="Kéné Lafia backup sidecar — pgBackRest base backups + encrypted object-store mirror" \
      org.opencontainers.image.vendor="Kéné Lafia" \
      org.opencontainers.image.source="https://github.com/ngsanogo/kenelafia" \
      org.opencontainers.image.licenses="MIT"

# uid 70 is `postgres` in this image. Compose already starts the sidecar as 70:70;
# naming it here keeps a bare `docker run` from starting as root. The install
# steps above still run as root, as they must.
USER 70:70

HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 \
  CMD ["pgrep", "crond"]
