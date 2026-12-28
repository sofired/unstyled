#!/usr/bin/env bash
# Tests npm-publish.sh with a stub npm that records its arguments; nothing
# reaches a registry.
set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${dir}/npm-publish.sh"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
failed=0

mkdir "${work}/bin" "${work}/pkg"
cat > "${work}/bin/npm" <<'STUB'
#!/usr/bin/env bash
if [ "$1" = --version ]; then echo "${STUB_NPM_VERSION}"; exit 0; fi
echo "$*" > "${STUB_NPM_ARGS}"
STUB
chmod +x "${work}/bin/npm"
echo tarball > "${work}/pkg/client.tgz"
sha="$(sha256sum "${work}/pkg/client.tgz" | cut -d' ' -f1)"

# run <npm version> <provenance> <private> <args...>: prints the npm publish
# arguments, or "exit N" when the script fails before publishing.
run() {
  local npm_version="$1" provenance="$2" private="$3"
  shift 3
  rm -f "${work}/args"
  local status=0
  (cd "${work}" && PATH="${work}/bin:${PATH}" STUB_NPM_VERSION="${npm_version}" STUB_NPM_ARGS="${work}/args" \
    PROVENANCE="${provenance}" REPO_PRIVATE="${private}" "${script}" "$@" > /dev/null 2>&1) || status=$?
  if [ "${status}" -ne 0 ]; then echo "exit ${status}"; else cat "${work}/args"; fi
}

check() {
  local name="$1" expected="$2" actual="$3"
  if [ "${expected}" = "${actual}" ]; then
    echo "ok   ${name}"
  else
    echo "FAIL ${name}: expected '${expected}', got '${actual}'" >&2
    failed=1
  fi
}

check "a release publishes the file, not a GitHub shorthand" \
  "publish ./pkg/client.tgz --access public --provenance=false" \
  "$(run 11.5.1 false true publish pkg/client.tgz 0.2.0 "${sha}")"
check "a prerelease gets the next dist-tag" \
  "publish ./pkg/client.tgz --access public --tag next --provenance=false" \
  "$(run 11.21.3 false true publish pkg/client.tgz 0.2.0-rc.1 "${sha}")"
check "a dry run publishes with --dry-run and no provenance" \
  "publish ./pkg/client.tgz --access public --tag next --provenance=false --dry-run" \
  "$(run 12.0.0 true false dry-run pkg/client.tgz 0.2.0-rc.1 "${sha}")"
check "provenance on a public repository" \
  "publish ./pkg/client.tgz --access public --provenance=true" \
  "$(run 11.5.1 true false publish pkg/client.tgz 0.2.0 "${sha}")"
check "provenance on a private repository is refused" "exit 1" \
  "$(run 11.5.1 true true publish pkg/client.tgz 0.2.0 "${sha}")"
check "an npm older than 11.5.1 is refused" "exit 1" \
  "$(run 11.5.0 false true publish pkg/client.tgz 0.2.0 "${sha}")"
check "npm 10 is refused" "exit 1" "$(run 10.9.9 false true dry-run pkg/client.tgz 0.2.0 "${sha}")"
check "a tarball with another hash is refused" "exit 1" \
  "$(run 11.5.1 false true publish pkg/client.tgz 0.2.0 "$(printf '0%.0s' {1..64})")"
check "an unknown mode is refused" "exit 2" "$(run 11.5.1 false true release pkg/client.tgz 0.2.0 "${sha}")"

exit "${failed}"
