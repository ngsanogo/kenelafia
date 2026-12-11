#!/bin/sh
# Fetch the pinned OHDSI CDM PostgreSQL DDL into <dir> and verify every file against ddl.sha256.
# Runs at image build time (analytics/omop/Dockerfile); the running container never downloads.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=analytics/omop/pin.env
. "$here/pin.env"
out=${1:?usage: fetch-ddl.sh <output-dir>}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
archive="https://github.com/OHDSI/CommonDataModel/archive/${OMOP_CDM_COMMIT}.tar.gz"
curl -fsSL --retry 3 -o "$work/cdm.tgz" "$archive"

inner="CommonDataModel-${OMOP_CDM_COMMIT}/inst/ddl/${OMOP_CDM_DDL_VERSION}/postgresql"
tar -xzf "$work/cdm.tgz" -C "$work" "$inner"
mkdir -p "$out"
# Only the files ddl.sha256 names leave the archive.
while read -r _digest file; do
  cp "$work/$inner/$file" "$out/$file"
done < "$here/ddl.sha256"
# Archive bytes may change with forge compression; the files we apply must not.
(cd "$out" && sha256sum -c "$here/ddl.sha256")
