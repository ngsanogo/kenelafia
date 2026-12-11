# syntax=docker/dockerfile:1.27.1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e
#
# postgres:18.7-alpine + pgBackRest for archive_command (tool must live in server image).
# Configs mounted: postgresql.conf, pgbackrest.conf. Pinned manifest index digest; bump tag+digest together.
FROM postgres:18.7-alpine3.24@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71 AS prod

# Replace Go gosu with su-exec (same CLI, no Trivy gobinary noise). Whiteout gosu, symlink from sbin (PATH order).
# hadolint ignore=DL3018
RUN apk upgrade --no-cache \
 && apk add --no-cache pgbackrest su-exec \
 && rm -f /usr/local/bin/gosu \
 && mkdir -p /usr/local/sbin \
 && ln -s /sbin/su-exec /usr/local/sbin/gosu \
 && mkdir -p /var/lib/pgbackrest \
 && chown postgres:postgres /var/lib/pgbackrest

# PITR restore runs on postgres service (rw pgdata); also shipped in backup image for drills.
COPY --chmod=755 infra/scripts/pgbackrest-restore.sh /usr/local/bin/pgbackrest-restore.sh

# The licence and the third-party notices travel with the image; NOTICE names the texts under
# LICENSES/ that its rows require.
COPY LICENSE NOTICE THIRD_PARTY_NOTICES.md /usr/share/licenses/kenelafia/
COPY LICENSES /usr/share/licenses/kenelafia/LICENSES
LABEL org.opencontainers.image.title="kenelafia/postgres" \
      org.opencontainers.image.description="Kéné Lafia facility database — PostgreSQL 18 + pgBackRest continuous WAL archiving (PITR)" \
      org.opencontainers.image.vendor="Kéné Lafia" \
      org.opencontainers.image.source="https://github.com/ngsanogo/kenelafia" \
      org.opencontainers.image.licenses="MIT"

HEALTHCHECK --interval=10s --timeout=5s --start-period=20s --retries=10 \
  CMD ["sh", "-c", "pg_isready -U \"${POSTGRES_USER:-kenelafia}\" -d \"${POSTGRES_DB:-kenelafia}\" || exit 1"]
