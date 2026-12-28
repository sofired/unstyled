#!/usr/bin/env bash
# Load-tests the built provider JARs. For each unstyled-keycloak-<minor> module:
# the main JAR and the sources JAR list META-INF/LICENSE and META-INF/NOTICE;
# then a vanilla Keycloak of that module's release (quay.io/keycloak/keycloak)
# is built the way a deployment builds it, with the JAR in
# /opt/keycloak/providers and `kc.sh build`, and started with
# `start --optimized` on a realm whose loginTheme is `unstyled`. That is the
# registration canary: it asserts, on that Keycloak,
#   - a JSON client (Accept: application/json) gets a json-login-v1 page, and
#   - a browser navigation to the login page is handed to the SPA with a 303
#     (the SPA's path is UNSTYLED_LOGIN_UI_URL=/login, as in the Compose stack),
#   - a browser GET of the action-token path is answered with a 303 to the SPA
#     whose flow is the path of the action-token endpoint (no scheme, no host,
#     and the same with a spoofed Host and X-Forwarded-Host), and with one
#     Cache-Control line holding the filters' value (ActionTokenRequestFilter),
#   - a prompt=none authorization request that asks for JSON is answered with
#     200, no Location, a {"redirect"} that is an error=login_required URL, one
#     Cache-Control line holding the filters' value and Pragma: no-cache
#     (TerminalResponseFilter),
#   - a JAR added after the build makes `start --optimized` refuse to start,
#     with Keycloak's own message that a provider JAR changed since the build.
# A provider class that registers under start-dev (which builds at startup)
# but not in a build step fails the first four; the two JAX-RS filters are bare
# @Provider classes, so only the third and fourth prove they registered.
#
# Runs on random free host ports (loopback only), so it can run next to a
# Compose stack. To pin the port and name the containers and images, for a
# shared host (the prefix is lowercased, as Docker image names require):
#   SMOKE_HOST_PORT=29081 SMOKE_NAME_PREFIX=smoke smoke-provider-jars.sh ...
#
# Build the JARs first: (cd keycloak && ./gradlew jar sourcesJar -PreleaseVersion=<version>)
#
#   smoke-provider-jars.sh <version> [minor ...]
#
# With no minors it tests every module. Needs docker, curl, unzip and jq.
set -euo pipefail

for tool in docker curl unzip jq; do
  command -v "${tool}" >/dev/null || { echo "smoke-provider-jars.sh needs ${tool}" >&2; exit 1; }
done

version="${1:?usage: smoke-provider-jars.sh <version> [minor ...]}"
shift
root="$(cd "$(dirname "$0")/../.." && pwd)"
work="$(mktemp -d)"
prefix="${SMOKE_NAME_PREFIX:-unstyled-smoke}"
prefix="${prefix,,}"
# Empty: Docker picks a free port.
host_port="${SMOKE_HOST_PORT:-}"
# What a browser navigation to the login page must be answered with.
handoff_status=303
# The Cache-Control the two filters write (Translations.NO_STORE). Keycloak's
# own line on the action-token path is `no-store, must-revalidate, max-age=0`,
# and on a prompt=none redirect it is this same value, so there Pragma tells
# the filter's response from Keycloak's.
filter_cache='no-store, no-cache, must-revalidate'
# The path the action-token hand-off carries as its flow.
token_flow_prefix=/realms/smoke/login-actions/action-token
# Keycloak's refusal of a provider JAR added after `kc.sh build`.
late_message='was updated since the last build'
# Containers and images this run created, removed on exit (by name, never by a pattern).
containers=()
images=()
cleanup() {
  local item
  for item in ${containers[@]+"${containers[@]}"}; do docker rm -f "${item}" > /dev/null 2>&1 || true; done
  for item in ${images[@]+"${images[@]}"}; do docker rmi -f "${item}" > /dev/null 2>&1 || true; done
  rm -rf "${work}"
}
trap cleanup EXIT

fail() {
  echo "::error::$1" >&2
  [ -z "${2:-}" ] || docker logs "$2" 2>&1 | tail -n 40 >&2
  exit 1
}

# Follows a browser navigation (Accept: text/html, cookies kept) until a
# response has no Location, or five hops. Prints the last status and Location.
browser_get() {
  local url="$1" out status location
  rm -f "${work}/jar"
  for _ in 1 2 3 4 5; do
    out="$(curl -sS --connect-timeout 5 --max-time 20 -o /dev/null -b "${work}/jar" -c "${work}/jar" -H 'Accept: text/html' \
      -H 'Sec-Fetch-Mode: navigate' -w '%{http_code} %{redirect_url}' "${url}")"
    status="${out%% *}"
    location="${out#* }"
    # The hand-off is the answer; Keycloak's own 302s lead up to it.
    if [ "${status}" != 302 ] || [ -z "${location}" ]; then break; fi
    url="${location}"
  done
  echo "${status} ${location}"
}

# The values of a header in a `curl -D` dump, one per line, whatever the case
# of its name. A merged header would hide a second line, so lines are read raw:
# two lines of a header give two lines here.
header_values() { { grep -i "^$2:" "$1" || true; } | tr -d '\r' | sed 's/^[^:]*: *//'; }

if [ "$#" -gt 0 ]; then
  modules=()
  for minor in "$@"; do modules+=("${root}/keycloak/providers/unstyled-keycloak-${minor}"); done
else
  modules=("${root}"/keycloak/providers/unstyled-keycloak-*/)
fi

# Keycloak imports a file only when it's named <realm>-realm.json.
cat > "${work}/smoke-realm.json" <<'JSON'
{
  "realm": "smoke",
  "enabled": true,
  "loginTheme": "unstyled",
  "sslRequired": "none",
  "clients": [
    {
      "clientId": "smoke-client",
      "enabled": true,
      "publicClient": true,
      "standardFlowEnabled": true,
      "redirectUris": ["http://localhost/*"]
    }
  ]
}
JSON
chmod 644 "${work}/smoke-realm.json"

for module in "${modules[@]}"; do
  module="${module%/}"
  id="$(basename "${module}")"
  keycloak="$(sed -n 's/.*keycloakVersion = "\(.*\)".*/\1/p' "${module}/build.gradle.kts")"
  test -n "${keycloak}" || { echo "::error::no keycloakVersion in ${module}/build.gradle.kts" >&2; exit 1; }
  jar="${module}/build/libs/${id}-${version}.jar"

  for file in "${jar}" "${module}/build/libs/${id}-${version}-sources.jar"; do
    test -f "${file}" || { echo "::error::${file} was not built" >&2; exit 1; }
    for entry in META-INF/LICENSE META-INF/NOTICE; do
      unzip -l "${file}" "${entry}" > /dev/null || { echo "::error::${file} lacks ${entry}" >&2; exit 1; }
    done
    echo "${file##*/}: LICENSE and NOTICE present"
  done

  # Build the way a deployment does: the JAR in providers/, then kc.sh build
  # (keycloak/Dockerfile). `start --optimized` below then runs on that build,
  # not on start-dev's build at startup.
  rm -rf "${work}/image"
  mkdir "${work}/image"
  cp "${jar}" "${work}/image/provider.jar"
  cat > "${work}/image/Dockerfile" <<DOCKERFILE
FROM quay.io/keycloak/keycloak:${keycloak}
COPY --chown=keycloak:root provider.jar /opt/keycloak/providers/login-json.jar
RUN /opt/keycloak/bin/kc.sh build
DOCKERFILE
  # Pull first, so a cold pull doesn't use up the readiness wait below.
  docker pull -q "quay.io/keycloak/keycloak:${keycloak}" > /dev/null
  image="${prefix}-kc-${id#unstyled-keycloak-}-$$"
  images+=("${image}")
  docker build -t "${image}" "${work}/image" > "${work}/build.log" 2>&1 \
    || { tail -n 60 "${work}/build.log" >&2; fail "kc.sh build failed for Keycloak ${keycloak} with ${jar##*/}"; }
  echo "Keycloak ${keycloak} + ${jar##*/}: kc.sh build done"

  name="${prefix}-kc-${id#unstyled-keycloak-}-$$"
  containers+=("${name}")
  docker run -d --name "${name}" -p "127.0.0.1:${host_port}:8080" \
    -v "${work}/smoke-realm.json:/opt/keycloak/data/import/smoke-realm.json:ro" \
    -e KC_HTTP_ENABLED=true -e KC_HOSTNAME_STRICT=false -e UNSTYLED_LOGIN_UI_URL=/login \
    "${image}" start --optimized --import-realm > /dev/null
  port="$(docker port "${name}" 8080/tcp | head -n 1 | sed 's/.*://')"
  base="http://127.0.0.1:${port}/realms/smoke"
  auth="${base}/protocol/openid-connect/auth?client_id=smoke-client&response_type=code&scope=openid&redirect_uri=http://localhost/cb"

  ready=0
  for _ in $(seq 1 90); do
    if curl -fsS --connect-timeout 5 --max-time 20 "${base}/.well-known/openid-configuration" > /dev/null 2>&1; then ready=1; break; fi
    [ "$(docker inspect -f '{{.State.Running}}' "${name}")" = "true" ] || break
    sleep 2
  done
  [ "${ready}" = 1 ] || fail "Keycloak ${keycloak} with ${jar##*/} did not come up with the smoke realm (start --optimized)" "${name}"

  # A stock Keycloak, or a provider that did not register, answers with HTML.
  type="$(curl -sS --connect-timeout 5 --max-time 20 -o "${work}/login.out" -w '%{content_type}' -H 'Accept: application/json' "${auth}")"
  if [[ "${type}" == application/json* ]] && jq -e 'type == "object" and has("handoff") and .contractVersion == "json-login-v1"' "${work}/login.out" > /dev/null; then
    echo "Keycloak ${keycloak} + ${jar##*/}: login page is JSON (json-login-v1)"
  else
    head -c 400 "${work}/login.out" >&2; echo >&2
    fail "Keycloak ${keycloak} + ${jar##*/}: login page is not json-login-v1 JSON with a handoff (content-type '${type}')" "${name}"
  fi

  # A browser is handed to the SPA, with the path only.
  result="$(browser_get "${auth}")"
  status="${result%% *}"
  location="${result#* }"
  if [ "${status}" = "${handoff_status}" ] && [[ "${location}" == */login\?flow=* ]]; then
    echo "Keycloak ${keycloak} + ${jar##*/}: browser GET is a ${status} hand-off to the SPA"
  else
    fail "Keycloak ${keycloak} + ${jar##*/}: browser GET is ${status} (${location:-no Location}), not a ${handoff_status} hand-off to /login?flow=" "${name}"
  fi

  # The action-token filter answers a browser before Keycloak looks at the key,
  # so any key will do: a 303 to the SPA, never cached. Its flow is the endpoint's
  # path only, whatever Host the request names.
  tokens="${base}/login-actions/action-token?key=x"
  curl -sS --connect-timeout 5 --max-time 20 -o /dev/null -D "${work}/token.head" -H 'Accept: text/html' "${tokens}" \
    || fail "Keycloak ${keycloak} + ${jar##*/}: GET of the action-token path failed" "${name}"
  curl -sS --connect-timeout 5 --max-time 20 -o /dev/null -D "${work}/spoof.head" -H 'Accept: text/html' \
    -H 'Host: spoof-host.example' -H 'X-Forwarded-Host: spoof-forwarded.example' "${tokens}" \
    || fail "Keycloak ${keycloak} + ${jar##*/}: GET of the action-token path with a spoofed Host failed" "${name}"
  token_status="$(sed -n '1s/^HTTP[^ ]* \([0-9]*\).*/\1/p' "${work}/token.head")"
  token_location="$(header_values "${work}/token.head" location | head -n 1)"
  spoof_location="$(header_values "${work}/spoof.head" location | head -n 1)"
  token_flow="${token_location#/login?flow=}"
  # The flow is percent-encoded in the Location; decode it to read its path.
  token_flow="$(printf '%b' "${token_flow//%/\\x}")"
  token_cache="$(header_values "${work}/token.head" cache-control)"
  if [ "${token_status}" = "${handoff_status}" ] && [[ "${token_location}" == /login\?flow=* ]] \
    && [[ "${token_flow}" == "${token_flow_prefix}"* ]] && [ "${spoof_location}" = "${token_location}" ] \
    && [ "${token_cache}" = "${filter_cache}" ]; then
    echo "Keycloak ${keycloak} + ${jar##*/}: action-token GET is a ${token_status} hand-off with flow ${token_flow}, the same under a spoofed Host, Cache-Control '${token_cache}'"
  else
    cat "${work}/token.head" "${work}/spoof.head" >&2
    fail "Keycloak ${keycloak} + ${jar##*/}: action-token GET is ${token_status:-no status} (${token_location:-no Location}, spoofed Host: ${spoof_location:-no Location}, Cache-Control '${token_cache}'), expected a ${handoff_status} to /login?flow=${token_flow_prefix} that ignores Host, with exactly one Cache-Control line '${filter_cache}'" "${name}"
  fi
  # Keycloak's own answer on that path, to show the filter's line is not Keycloak's.
  curl -sS --connect-timeout 5 --max-time 20 -o /dev/null -D "${work}/token-own.head" -H 'Accept: application/json' "${tokens}" \
    || : > "${work}/token-own.head"
  echo "Keycloak ${keycloak}: its own Cache-Control on the action-token path is '$(header_values "${work}/token-own.head" cache-control)'"

  # prompt=none with no session ends in an error redirect to the client, which
  # a JSON client gets as {"redirect"} in a 200 with no Location, never cached.
  # Keycloak's own redirect carries the same Cache-Control but no Pragma.
  curl -sS --connect-timeout 5 --max-time 20 -o "${work}/none.out" -D "${work}/none.head" -H 'Accept: application/json' "${auth}&prompt=none" \
    || fail "Keycloak ${keycloak} + ${jar##*/}: prompt=none request failed" "${name}"
  none_status="$(sed -n '1s/^HTTP[^ ]* \([0-9]*\).*/\1/p' "${work}/none.head")"
  none_cache="$(header_values "${work}/none.head" cache-control)"
  none_pragma="$(header_values "${work}/none.head" pragma)"
  none_location="$(header_values "${work}/none.head" location)"
  if [ "${none_status}" = 200 ] && [ -z "${none_location}" ] \
    && jq -e '.redirect | type == "string" and contains("error=login_required")' "${work}/none.out" > /dev/null \
    && [ "${none_cache}" = "${filter_cache}" ] && [ "${none_pragma}" = 'no-cache' ]; then
    echo "Keycloak ${keycloak} + ${jar##*/}: prompt=none is a 200 {redirect} with error=login_required, no Location, Cache-Control '${none_cache}', Pragma '${none_pragma}'"
  else
    cat "${work}/none.head" >&2; head -c 400 "${work}/none.out" >&2; echo >&2
    fail "Keycloak ${keycloak} + ${jar##*/}: prompt=none is ${none_status:-no status} (Location '${none_location}', Cache-Control '${none_cache}', Pragma '${none_pragma}'), expected 200 without Location, a redirect string with error=login_required, one Cache-Control line '${filter_cache}' and Pragma no-cache" "${name}"
  fi
  curl -sS --connect-timeout 5 --max-time 20 -o /dev/null -D "${work}/none-own.head" -H 'Accept: text/html' "${auth}&prompt=none" \
    || fail "Keycloak ${keycloak} + ${jar##*/}: HTML prompt=none request failed" "${name}"
  echo "Keycloak ${keycloak}: its own prompt=none redirect has Cache-Control '$(header_values "${work}/none-own.head" cache-control)' and Pragma '$(header_values "${work}/none-own.head" pragma)'"
  docker rm -f "${name}" > /dev/null

  # A provider JAR added after the build is a change `start --optimized` must
  # refuse, not load unregistered. The sources JAR is a second JAR with no
  # classes in it; mounted as a read-only file, with no port and no realm, so
  # Keycloak can only refuse or hang (timeout). The refusal is Keycloak's own
  # message in the log, and an exit that is not a refusal at all (the timeout
  # 124, Docker's own 125-127, a kill 137) fails the script.
  late="${prefix}-late-${id#unstyled-keycloak-}-$$"
  containers+=("${late}")
  code=0
  timeout 180 docker run --name "${late}" \
    -v "${module}/build/libs/${id}-${version}-sources.jar:/opt/keycloak/providers/late.jar:ro" \
    -e KC_HTTP_ENABLED=true -e KC_HOSTNAME_STRICT=false \
    "${image}" start --optimized > "${work}/late.log" 2>&1 || code=$?
  if [ "${code}" -eq 0 ] || { [ "${code}" -ge 124 ] && [ "${code}" -le 127 ]; } || [ "${code}" -eq 137 ]; then
    tail -n 20 "${work}/late.log" >&2
    fail "Keycloak ${keycloak}: start --optimized with a JAR added after the build exited ${code}, expected a refusal"
  fi
  if ! grep -qF "${late_message}" "${work}/late.log"; then
    tail -n 20 "${work}/late.log" >&2
    fail "Keycloak ${keycloak}: start --optimized with a JAR added after the build exited ${code} without Keycloak's '${late_message}' message"
  fi
  echo "Keycloak ${keycloak}: start --optimized refused a JAR added after the build (exit ${code}: $(grep -F "${late_message}" "${work}/late.log" | head -n 1))"
  docker rm -f "${late}" > /dev/null
  docker rmi -f "${image}" > /dev/null
done
