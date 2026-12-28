#!/usr/bin/env bash
# Lints docker-compose.production.yml against production.env.example:
#   - every UNSTYLED_* variable the Compose file reads is documented in the
#     env example (set, or commented out with its default), and every one the
#     example sets or documents is read by the Compose file, so neither drifts;
#   - `docker compose config` accepts the file: the YAML parses, and every
#     required variable (${VAR:?...}) is set once the example's blanks are
#     filled with throwaway values;
#   - both Compose files' Keycloak healthcheck requires a 200 status line.
# Needs docker compose, and starts nothing.
#
#   check-production-compose.sh
set -euo pipefail

root="$(cd "$(dirname "$0")/../.." && pwd)"
compose="${root}/docker-compose.production.yml"
example="${root}/production.env.example"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

fail() { echo "::error::$1" >&2; exit 1; }

command -v docker > /dev/null || fail "check-production-compose.sh needs docker"

# Names only: the first token after ${ or after a commented-out assignment.
read_names() { sort -u; }
# shellcheck disable=SC2016  # the ${ is literal: it is what the pattern looks for
in_compose="$({ grep -o '\${UNSTYLED_[A-Z0-9_]*' "${compose}" || true; } | sed 's/^\${//' | read_names)"
in_example="$(sed -n 's/^#\{0,1\} \{0,1\}\(UNSTYLED_[A-Z0-9_]*\)=.*/\1/p' "${example}" | read_names)"
[ -n "${in_compose}" ] || fail "found no UNSTYLED_* variable in ${compose##*/}: the check is reading the wrong thing"

missing="$(comm -23 <(echo "${in_compose}") <(echo "${in_example}"))"
extra="$(comm -13 <(echo "${in_compose}") <(echo "${in_example}"))"
[ -z "${missing}" ] || fail "${compose##*/} reads variables that ${example##*/} does not document: $(echo "${missing}" | paste -sd' ' -)"
[ -z "${extra}" ] || fail "${example##*/} documents variables that ${compose##*/} does not read: $(echo "${extra}" | paste -sd' ' -)"

# Keycloak is healthy only when /health/ready answers 200; a check that greps
# the body would pass on a 503 whose per-check entries read "UP".
for f in compose/docker-compose.yml docker-compose.production.yml; do
  grep -q "head -n1 <&3 | grep -q ' 200 '" "${root}/${f}" \
    || fail "${f}: the Keycloak healthcheck must require a 200 status line from /health/ready"
done

# Blank assignments get a throwaway value; the origin must look like one.
sed -e 's/^UNSTYLED_PUBLIC_ORIGIN=$/UNSTYLED_PUBLIC_ORIGIN=https:\/\/auth.example.test/' \
    -e 's/^\(UNSTYLED_[A-Z0-9_]*\)=$/\1=lint-placeholder/' "${example}" > "${work}/production.env"

# The same two env files the Compose file's header tells a deployment to pass.
docker compose -f "${compose}" -p unstyled-lint \
  --env-file "${root}/.env" --env-file "${work}/production.env" config --quiet \
  || fail "docker compose config rejects ${compose##*/} with ${example##*/}"

echo "${compose##*/} and ${example##*/} agree on $(echo "${in_compose}" | wc -l | tr -d ' ') variables, and docker compose config accepts them"
