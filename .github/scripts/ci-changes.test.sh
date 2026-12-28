#!/usr/bin/env bash
# Tests ci-changes.sh on small repositories, cloned as shallowly as CI checks out.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ci-changes.sh"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT
origin="${work}/origin"
zero=0000000000000000000000000000000000000000
failed=0
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

g() { git -C "${origin}" "$@"; }

# commit <path...>: one commit that changes each path, or an empty one.
commit() {
  local path
  for path in "$@"; do
    mkdir -p "$(dirname "${origin}/${path}")"
    echo "a changed line" >> "${origin}/${path}"
  done
  g add --all
  g commit --quiet --allow-empty --message change
}

# Starts a case: main with two commits.
fresh() {
  rm -rf "${origin}"
  git init --quiet --initial-branch=main "${origin}"
  commit first.txt
  commit second.txt
}

# decide <event> [ref]: runs the script on a checkout of main and prints its
# outputs. BASE_SHA and BEFORE come from the caller.
decide() {
  rm -rf "${work}/checkout" "${work}/output"
  git clone --quiet --depth 2 "file://${origin}" "${work}/checkout"
  (cd "${work}/checkout" && EVENT="$1" REF="${2:-refs/heads/main}" BASE_SHA="${BASE_SHA:-}" BEFORE="${BEFORE:-}" \
    GITHUB_OUTPUT="${work}/output" "${script}" > "${work}/log" 2>&1) || { local code=$?; cat "${work}/log" >&2; echo "exit ${code}"; return; }
  paste -sd' ' "${work}/output"
}

# push <path...>: the outputs when a push to main changes the paths.
push() {
  fresh
  local before
  before="$(g rev-parse HEAD)"
  commit "$@"
  BEFORE="${before}" decide push
}

# pull_request <path...>: the outputs for a pull request that changes the
# paths, merged into a base that has moved on since.
pull_request() {
  fresh
  g switch --quiet --create change
  commit "$@"
  g switch --quiet main
  commit keycloak/on-the-base.java
  g merge --quiet --no-ff --message merge change
  decide pull_request refs/pull/1/merge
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

run="e2e=true smoke=false"
skip="e2e=false smoke=false"
smoke="e2e=false smoke=true"

for path in docs/integrator-guide.md docs/image.png CHANGELOG.md packages/client/README.md .serena/project.yml .gitignore \
  .github/dependabot.yml .github/scripts/npm-publish.sh .github/workflows/release.yml .github/workflows/keycloak-latest.yml \
  .github/workflows/e2e-on-demand.yml .github/workflows/notify-issue.yml .github/workflows/keycloak-patches.yml \
  docker-compose.production.yml production.env.example; do
  check "a push that changes ${path} skips e2e" "${skip}" "$(push "${path}")"
done

for path in keycloak/providers/login-json/src/main/java/Provider.java keycloak/buildSrc/build.gradle.kts keycloak/build.gradle.kts \
  .env compose/docker-compose.yml .github/workflows/ci.yml .github/workflows/e2e.yml .github/scripts/ci-changes.sh \
  .github/scripts/ci-changes.test.sh .github/scripts/ci-result.sh packages/contract/schema/json-login-v1.schema.json packages/client/src/client.ts \
  examples/react-login/src/main.tsx e2e/mfa.spec.ts package-lock.json a-new-path/file.txt; do
  check "a push that changes ${path} runs e2e" "${run}" "$(push "${path}")"
done

check "one path that needs e2e among others that don't" "${run}" "$(push CHANGELOG.md e2e/mfa.spec.ts docs/production.md)"

for path in keycloak/providers/login-json/src/main/java/Provider.java .github/scripts/smoke-provider-jars.sh \
  .github/scripts/ci-changes.sh .github/workflows/ci.yml; do
  check "a pull request that changes ${path} runs smoke only" "${smoke}" "$(pull_request "${path}")"
done
check "a pull request runs neither for another path, whatever its base changed" "${skip}" "$(pull_request e2e/mfa.spec.ts)"
check "a pull request that changes another script runs neither" "${skip}" "$(pull_request .github/scripts/npm-publish.sh)"
check "a pull request with no changes runs smoke" "${smoke}" "$(pull_request)"

fresh
commit keycloak/Provider.java
commit CHANGELOG.md
check "a push counts every commit since main's previous tip" "${run}" "$(BEFORE="$(g rev-parse HEAD~2)" decide push)"
check "a push with no previous tip counts its last commit" "${skip}" "$(BEFORE="${zero}" decide push)"
check "a push whose previous tip is gone counts its last commit" "${skip}" \
  "$(BEFORE=1111111111111111111111111111111111111111 decide push)"
check "a merge group counts every commit since its base" "${smoke}" "$(BASE_SHA="$(g rev-parse HEAD~2)" decide merge_group)"
check "a merge group leaves out the groups ahead of it" "${skip}" "$(BASE_SHA="$(g rev-parse HEAD~1)" decide merge_group)"
check "a push to another branch runs neither" "${skip}" "$(BEFORE="$(g rev-parse HEAD~2)" decide push refs/heads/feature/x)"
check "any other event runs neither" "${skip}" "$(decide workflow_dispatch)"

check "a push with no changes runs e2e" "${run}" "$(push)"

fresh
commit e2e/notes.txt
before="$(g rev-parse HEAD)"
mkdir "${origin}/docs"
g mv e2e/notes.txt docs/notes.txt
commit
check "a file moved onto the skip list counts under its old path" "${run}" "$(BEFORE="${before}" decide push)"

exit "${failed}"
