# syntax=docker/dockerfile:1.27.1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e
# Applies the official OHDSI CDM 5.4 PostgreSQL DDL to one site's analytic schema.
# DDL is fetched and verified at build time (pin.env, ddl.sha256): a running container never
# downloads, and a changed upstream file fails the build. Base is the product's PostgreSQL client
# by the same digest.

FROM postgres:18.7-alpine3.24@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71 AS fetch
# DL3018: Alpine package versions float with the digest-pinned base; curl is build-stage only
# (same as infra/postgres and infra/backup).
# hadolint ignore=DL3018
RUN apk add --no-cache curl
COPY pin.env ddl.sha256 fetch-ddl.sh /src/
RUN sh /src/fetch-ddl.sh /ddl

FROM postgres:18.7-alpine3.24@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71
WORKDIR /omop
COPY --from=fetch /ddl ./ddl
COPY apply-ddl.sh reader-role.sql ./
# The DDL is the OHDSI CommonDataModel's, under the Apache License 2.0, which asks for its text to
# travel with every copy (NOTICE). `licenses` is the repository's LICENSES/ folder, given to the
# build by analytics/docker-compose.yml. DL3022: a named build context, not a stage of this file.
# hadolint ignore=DL3022
COPY --from=licenses Apache-2.0.txt /usr/share/licenses/ohdsi-commondatamodel/
# 70 is the postgres user of this Alpine image: psql needs no root; nothing here writes.
# Numeric so a runtime can check without reading /etc/passwd (DL3066).
USER 70:70
ENTRYPOINT ["sh", "/omop/apply-ddl.sh"]
