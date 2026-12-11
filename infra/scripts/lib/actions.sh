#!/usr/bin/env bash
# Decision/effect split for ops scripts: DRY_RUN=1 logs ACTION lines; production pass-through unchanged.
# KENELAFIA_REDACT_VARS masks secret values in logs.

# shellcheck shell=bash

: "${KENELAFIA_REDACT_VARS:=BACKUP_ENCRYPT_PASSPHRASE POSTGRES_PASSWORD S3_SSE_MASTER_KEY S3_SECRET_KEY S3_ACCESS_KEY SYNC_PAYLOAD_SECRET SYNC_TOKEN_PEPPER SYNC_ENROLL_SECRET PERSON_SESSION_SECRET PLATFORM_OPERATOR_PASSWORD}"

_action_logging() {
  [[ -n "${KENELAFIA_ACTION_LOG:-}" || -n "${DRY_RUN:-}" ]]
}

_action_redact() {
  local line="$1" name val
  local -a vars
  read -ra vars <<<"${KENELAFIA_REDACT_VARS}"
  for name in "${vars[@]}"; do
    val="${!name:-}"
    if [[ -n "${val}" ]]; then
      line="${line//${val}/<redacted:${name}>}"
    fi
  done
  printf '%s\n' "${line}"
}

_action_emit() {
  if [[ -n "${KENELAFIA_ACTION_LOG:-}" ]]; then
    _action_redact "$1" >>"${KENELAFIA_ACTION_LOG}"
  else
    _action_redact "$1" >&2
  fi
}

_action_qargs() {
  local out='' a
  for a in "$@"; do out+="$(printf '%q ' "$a")"; done
  printf '%s' "${out% }"
}

run_action() {
  if _action_logging; then _action_emit "ACTION: $(_action_qargs "$@")"; fi
  [[ -n "${DRY_RUN:-}" ]] && return 0
  "$@"
}

run_action_sh() {
  if _action_logging; then _action_emit "ACTION_SH: $1"; fi
  [[ -n "${DRY_RUN:-}" ]] && return 0
  eval "$1"
}

action_note() {
  if _action_logging; then _action_emit "NOTE: $*"; fi
}
