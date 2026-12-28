#!/usr/bin/env bash
# Prints the newest stable Keycloak release in a major line (default 26), or
# of every major with `any`, that has both its Maven artifacts (the provider
# compiles against them) and its quay.io image (the e2e stack builds on it).
# Pre-releases (26.1.0-rc1, nightlies, anything not plain MAJOR.MINOR.PATCH)
# are skipped.
#
#   resolve-latest-keycloak.sh [major|any]
set -euo pipefail

major="${1:-26}"
line="${major}.x"
case "${major}" in
  any) major="[0-9]+"; line="any major" ;;
  *[!0-9]*) echo "usage: resolve-latest-keycloak.sh [major|any]" >&2; exit 2 ;;
esac
metadata_url="https://repo1.maven.org/maven2/org/keycloak/keycloak-services/maven-metadata.xml"

candidates="$(
  curl -fsS --retry 4 --retry-delay 3 "$metadata_url" \
    | sed -n 's|.*<version>\([^<]*\)</version>.*|\1|p' \
    | { grep -E "^${major}\.[0-9]+\.[0-9]+$" || true; } \
    | sort -t. -k1,1nr -k2,2nr -k3,3nr
)"
[ -n "$candidates" ] || { echo "No stable ${line} release found in ${metadata_url}" >&2; exit 1; }

# Maven Central can list a release before its image is pushed; take the
# newest one that is already on quay.io. (A grep that matches nothing exits 1,
# which set -e and pipefail would turn into an abort, so the greps above and
# below tolerate it and the checks after them report the empty result.)
for version in $candidates; do
  count="$(
    curl -fsS --retry 4 --retry-delay 3 \
      "https://quay.io/api/v1/repository/keycloak/keycloak/tag/?specificTag=${version}&onlyActiveTags=true" \
      | { grep -o '"name"' || true; } | wc -l
  )"
  if [ "$count" -gt 0 ]; then
    echo "$version"
    exit 0
  fi
  echo "Skipping ${version}: no quay.io image yet" >&2
done
echo "No ${line} release has a quay.io image" >&2
exit 1
