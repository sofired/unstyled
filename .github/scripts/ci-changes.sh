#!/usr/bin/env bash
# Decides whether CI runs e2e and smoke, for the changes job in ci.yml. Writes
# e2e=<true|false> and smoke=<true|false> to $GITHUB_OUTPUT.
#
# EVENT is the event's name, REF its ref, BASE_SHA a merge group's base commit
# and BEFORE the pushed branch's previous tip. Runs in a checkout with
# fetch-depth 2.
set -euo pipefail

case "${EVENT}" in
  pull_request)
    # The checkout is the merge of the pull request into its base,
    # and its first parent is the base's tip: the difference between
    # them is what the pull request changes.
    base=$(git rev-parse HEAD^1) ;;
  merge_group)
    # The changes in this merge group: its parent commit (base_sha)
    # is the base branch tip, or the previous queued group's head,
    # so the entries ahead of it were tested by their own groups.
    git fetch --quiet --depth=1 origin "${BASE_SHA}"
    base="${BASE_SHA}" ;;
  push)
    if [ "${REF}" != refs/heads/main ]; then
      echo "e2e=false" >> "$GITHUB_OUTPUT"
      echo "smoke=false" >> "$GITHUB_OUTPUT"
      echo "${REF}: no e2e or smoke (they run on main)"
      exit 0
    fi
    # Everything the push added: from main's previous tip, or from
    # the parent commit when the push has no previous tip.
    if [ -n "${BEFORE}" ] && [ "${BEFORE}" != 0000000000000000000000000000000000000000 ] \
      && git fetch --quiet --depth=1 origin "${BEFORE}"; then
      base="${BEFORE}"
    else
      base=$(git rev-parse HEAD^1)
    fi ;;
  *)
    echo "e2e=false" >> "$GITHUB_OUTPUT"
    echo "smoke=false" >> "$GITHUB_OUTPUT"
    echo "${EVENT}: no e2e or smoke"
    exit 0 ;;
esac
files=$(git diff --name-only --no-renames "${base}" HEAD)
echo "Changed files:"
echo "${files}"
run=false
smoke=false
# An empty diff runs both: nothing is known about it.
[ -n "${files}" ] || { run=true; smoke=true; }
while IFS= read -r file; do
  # The provider build, the script that tests it, the job that runs it, and
  # the scripts that decide CI's jobs.
  case "${file}" in
    keycloak/* | .github/scripts/smoke-provider-jars.sh | .github/workflows/ci.yml | .github/scripts/ci-*) smoke=true ;;
  esac
  case "${file}" in
    # The scripts that decide which jobs run and which results count.
    .github/scripts/ci-*) run=true ;;
    # Read by nothing the e2e images or the suite use. If the e2e
    # images or the suite start using one of these, take it off the
    # list. The production-compose job reads docker-compose.production.yml
    # and production.env.example, and covers both.
    *.md | .serena/* | docs/* | .github/dependabot.yml | .github/scripts/* \
      | .github/workflows/release.yml | .github/workflows/keycloak-latest.yml \
      | .github/workflows/e2e-on-demand.yml | .github/workflows/notify-issue.yml \
      | .github/workflows/keycloak-patches.yml \
      | docker-compose.production.yml | production.env.example | .gitignore) ;;
    *) run=true ;;
  esac
done <<< "${files}"
# e2e runs on main only; smoke on pull requests and merge groups only.
if [ "${EVENT}" = push ]; then smoke=false; else run=false; fi
echo "e2e=${run} smoke=${smoke}"
echo "e2e=${run}" >> "$GITHUB_OUTPUT"
echo "smoke=${smoke}" >> "$GITHUB_OUTPUT"
