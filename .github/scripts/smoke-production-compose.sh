#!/usr/bin/env bash
# Boots docker-compose.production.yml as shipped, with throwaway secrets: builds
# the Keycloak image, starts it with `start --optimized` against PostgreSQL,
# waits for Keycloak's own health check, then asserts on the master realm
# (its login theme set to `unstyled`, which a deployment does per realm):
#   - a JSON client (Accept: application/json) gets a json-login-v1 page, and
#   - a browser navigation to the login page is handed to the SPA with a 303
#     (the SPA's path is UNSTYLED_LOGIN_UI_URL=/login).
# The stack is removed, with its volumes, on exit.
#
# The project name and the loopback port can be pinned, for a shared host:
#   PRODUCTION_SMOKE_PROJECT=n268 PRODUCTION_SMOKE_PORT=29280 smoke-production-compose.sh
#
# Needs docker compose, curl, jq and openssl.
set -euo pipefail

for tool in docker curl jq openssl; do
  command -v "${tool}" > /dev/null || { echo "smoke-production-compose.sh needs ${tool}" >&2; exit 1; }
done

root="$(cd "$(dirname "$0")/../.." && pwd)"
compose="${root}/docker-compose.production.yml"
project="${PRODUCTION_SMOKE_PROJECT:-unstyled-production-smoke}"
port="${PRODUCTION_SMOKE_PORT:-18090}"
origin=https://auth.example.test
work="$(mktemp -d)"

# The file's own header says which env files a deployment passes.
dc() { docker compose -f "${compose}" -p "${project}" --env-file "${root}/.env" --env-file "${work}/production.env" "$@"; }

cleanup() {
  dc down -v --remove-orphans > /dev/null 2>&1 || true
  rm -rf "${work}"
}
trap cleanup EXIT

fail() {
  echo "::error::$1" >&2
  dc ps >&2 || true
  dc logs --no-color --tail 60 >&2 || true
  exit 1
}

{
  echo "UNSTYLED_PUBLIC_ORIGIN=${origin}"
  echo "UNSTYLED_DB_PASSWORD=$(openssl rand -hex 16)"
  echo "UNSTYLED_BOOTSTRAP_ADMIN_USERNAME=smoke-admin"
  echo "UNSTYLED_BOOTSTRAP_ADMIN_PASSWORD=$(openssl rand -hex 16)"
  echo "UNSTYLED_LOGIN_UI_URL=/login"
  echo "UNSTYLED_KEYCLOAK_PORT=${port}"
} > "${work}/production.env"

dc up -d --build --wait --wait-timeout 300 || fail "docker-compose.production.yml did not come up healthy (start --optimized with PostgreSQL)"
echo "Keycloak is healthy on the production Compose file"

# The health check is what --wait trusted: ask the management port directly.
ready="$(dc exec -T keycloak sh -c 'exec 3<>/dev/tcp/localhost/9000 && echo -e "GET /health/ready HTTP/1.1\\r\\nHost: localhost\\r\\nConnection: close\\r\\n\\r\\n" >&3 && head -n1 <&3' | tr -d '\r')" \
  || fail "could not read /health/ready on the management port"
[[ "${ready}" == *' 200 '* ]] || fail "/health/ready did not answer 200 after --wait: ${ready}"
echo "/health/ready answers 200"

# A deployment sets the login theme per realm; the master realm stands in.
# shellcheck disable=SC2016  # the container's shell expands these
timeout 120 docker compose -f "${compose}" -p "${project}" --env-file "${root}/.env" --env-file "${work}/production.env" exec -T keycloak sh -c '/opt/keycloak/bin/kcadm.sh config credentials --server http://localhost:8080 \
  --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME" --password "$KC_BOOTSTRAP_ADMIN_PASSWORD" \
  && /opt/keycloak/bin/kcadm.sh update realms/master -s loginTheme=unstyled' > /dev/null \
  || fail "could not set the master realm's login theme to unstyled"

# account-console is a public client that requires PKCE; any S256 challenge will do.
auth="http://127.0.0.1:${port}/realms/master/protocol/openid-connect/auth?client_id=account-console&response_type=code&scope=openid&code_challenge=E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM&code_challenge_method=S256&redirect_uri=${origin}/realms/master/account/"

# A stock Keycloak, or a provider that did not register, answers with HTML.
type="$(curl -sS --connect-timeout 5 --max-time 20 -o "${work}/login.out" -w '%{content_type}' -H 'Accept: application/json' "${auth}")" \
  || fail "curl to the login endpoint failed"
if [[ "${type}" == application/json* ]] && jq -e 'type == "object" and has("handoff") and .contractVersion == "json-login-v1"' "${work}/login.out" > /dev/null; then
  echo "login page is JSON (json-login-v1)"
else
  head -c 400 "${work}/login.out" >&2; echo >&2
  fail "login page is not json-login-v1 JSON with a handoff (content-type '${type}')"
fi

# A browser is handed to the SPA: Keycloak's own 302s lead up to the 303.
url="${auth}"
for _ in 1 2 3 4 5; do
  out="$(curl -sS --connect-timeout 5 --max-time 20 -o /dev/null -b "${work}/jar" -c "${work}/jar" -H 'Accept: text/html' \
    -H 'Sec-Fetch-Mode: navigate' -w '%{http_code} %{redirect_url}' "${url}")" \
    || fail "curl to the login endpoint failed"
  status="${out%% *}"
  location="${out#* }"
  if [ "${status}" != 302 ] || [ -z "${location}" ]; then break; fi
  url="${location}"
done
if [ "${status}" = 303 ] && [[ "${location}" == */login\?flow=* ]]; then
  echo "browser GET is a 303 hand-off to the SPA"
else
  fail "browser GET is ${status} (${location:-no Location}), not a 303 hand-off to /login?flow="
fi
