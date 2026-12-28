#!/usr/bin/env bash
# Publishes the client package's tarball to npm, or with --dry-run. Both npm
# jobs in release.yml run it, so the dry run checks what a release does:
#   - npm is 11.5.1 or later (trusted publishing needs it);
#   - the tarball's sha256 is the one the npm-package job recorded;
#   - a version with a prerelease suffix gets the "next" dist-tag (npm 11
#     refuses a prerelease without one), any other npm's default, "latest";
#   - provenance is on only when PROVENANCE is "true", which a private
#     repository refuses and a public one warns about while it is off.
# A dry run always publishes with --provenance=false.
#
# Usage: npm-publish.sh publish|dry-run <tarball> <version> <sha256>
# Environment: PROVENANCE ("true" or "false"), REPO_PRIVATE ("true" or "false").
set -euo pipefail

if [ "$#" -ne 4 ] || { [ "$1" != publish ] && [ "$1" != dry-run ]; }; then
  echo "usage: ${0##*/} publish|dry-run <tarball> <version> <sha256>" >&2
  exit 2
fi
mode="$1" tarball="$2" version="$3" sha256="$4"
provenance="${PROVENANCE:-false}"
private="${REPO_PRIVATE:-true}"

npm_version="$(npm --version)"
if [ "$(printf '%s\n' 11.5.1 "${npm_version}" | sort -V | head -n1)" != 11.5.1 ]; then
  echo "::error::npm ${npm_version} predates trusted publishing (11.5.1); nothing was published to npm."
  exit 1
fi

if ! echo "${sha256}  ${tarball}" | sha256sum -c --quiet -; then
  echo "::error::${tarball} is not the tarball the npm-package job checked; nothing was published to npm."
  exit 1
fi

if [ "${provenance}" = true ] && [ "${private}" = true ]; then
  echo "::error::PROVENANCE is on, but the repository is private; npm can't sign provenance for it. Nothing was published to npm."
  exit 1
fi
if [ "${provenance}" != true ] && [ "${private}" = false ]; then
  echo "::warning::The repository is public, but PROVENANCE is off; set it to \"true\" in release.yml's npm-publish job."
fi

args=(--access public)
if [[ "${version}" == *-* ]]; then
  args+=(--tag next)
fi
if [ "${mode}" = dry-run ]; then
  args+=(--provenance=false --dry-run)
else
  args+=(--provenance="${provenance}")
fi

# The ./ makes npm read a file; dir/<name>.tgz alone is a GitHub repository to npm.
case "${tarball}" in
  /* | ./*) ;;
  *) tarball="./${tarball}" ;;
esac
echo "npm publish ${tarball} ${args[*]}"
npm publish "${tarball}" "${args[@]}"
