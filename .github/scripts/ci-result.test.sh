#!/usr/bin/env bash
# Tests ci-result.sh over the jobs' results.
set -euo pipefail

script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/ci-result.sh"
failed=0

# check <name> <pass|fail> <VAR=value...>: the script's verdict when every job
# passed except as given.
check() {
  local name="$1" expected="$2" actual=pass
  shift 2
  env UNIT=success VERSIONS=success CHANGES=success PRODUCTION_COMPOSE=success \
    E2E=success E2E_WANTED=true SMOKE=success SMOKE_WANTED=true "$@" "${script}" > /dev/null 2>&1 || actual=fail
  if [ "${expected}" = "${actual}" ]; then
    echo "ok   ${name}"
  else
    echo "FAIL ${name}: expected ${expected}, got ${actual}" >&2
    failed=1
  fi
}

check "every job passed" pass
for job in UNIT VERSIONS CHANGES PRODUCTION_COMPOSE E2E SMOKE; do
  check "${job} failed" fail "${job}=failure"
  check "${job} was cancelled" fail "${job}=cancelled"
done
for job in UNIT VERSIONS CHANGES PRODUCTION_COMPOSE; do
  check "${job} was skipped" fail "${job}=skipped"
done
for job in E2E SMOKE; do
  check "${job} was skipped because the changes job said so" pass "${job}=skipped" "${job}_WANTED=false"
  check "${job} was skipped though the changes job wanted it" fail "${job}=skipped" "${job}_WANTED=true"
  check "${job} was skipped and the changes job said nothing" fail "${job}=skipped" "${job}_WANTED="
  check "${job} failed though the changes job didn't want it" fail "${job}=failure" "${job}_WANTED=false"
done

exit "${failed}"
