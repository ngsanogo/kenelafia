# syntax=docker/dockerfile:1.27.1@sha256:4edf897a3ffa55b89f906fc8cc78afdb3f1834cc9c7083565e611a8a7d5fe99e
# dbt-core + dbt-postgres for the analytic OMOP models, non-root.
#
# Packages are hash-pinned (requirements.txt from requirements.in) and installed with
# --require-hashes. Base is the same Python digest the other Python tooling here uses.
ARG PYTHON_IMAGE=python:3.14.10-slim-trixie@sha256:3cabfd7d7aaf394e6040e79fa1eec6ca1c52b74ed9188650472695d9a9326999

FROM ${PYTHON_IMAGE} AS build
ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1
COPY requirements.txt build-constraints.txt /src/
# Two hash-checked steps. dbt-core-experimental-parser is an sdist whose build backend fetches its
# platform wheel and checks it against hashes inside the (hash-pinned) sdist; that backend imports
# `packaging`, so install packaging first from this hashed pin, then the sdist with
# --no-build-isolation (no unpinned isolated env). Nothing is compiled.
RUN python -m venv /opt/dbt \
 && /opt/dbt/bin/pip install --require-hashes --no-deps -r /src/build-constraints.txt \
 && /opt/dbt/bin/pip install --require-hashes --no-deps --no-build-isolation -r /src/requirements.txt

FROM ${PYTHON_IMAGE}
# Project dir must be writable by the dbt user: dbt writes target/ and logs/ beside the project,
# and exits 2 silently if it cannot.
RUN useradd --create-home --uid 10001 --shell /usr/sbin/nologin dbt \
 && install -d -o 10001 -g 10001 /usr/app/dbt
COPY --from=build /opt/dbt /opt/dbt
WORKDIR /usr/app/dbt
COPY --chown=10001:10001 dbt_project.yml profiles.yml ./
COPY --chown=10001:10001 macros ./macros
COPY --chown=10001:10001 models ./models
ENV PATH="/opt/dbt/bin:$PATH" \
    DBT_PROFILES_DIR=/usr/app/dbt \
    DBT_SEND_ANONYMOUS_USAGE_STATS=false \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1
# Numeric uid (DL3066): matches useradd above; checkable without the image's /etc/passwd.
USER 10001:10001
ENTRYPOINT ["dbt"]
