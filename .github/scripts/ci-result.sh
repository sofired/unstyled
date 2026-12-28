#!/usr/bin/env bash
# Fails unless every job in CI passed, for the result job in ci.yml. UNIT,
# VERSIONS, CHANGES, E2E, SMOKE and PRODUCTION_COMPOSE are the jobs' results;
# E2E_WANTED and SMOKE_WANTED are the changes job's outputs.
set -euo pipefail

echo "unit=${UNIT} versions=${VERSIONS} changes=${CHANGES} e2e=${E2E} smoke=${SMOKE} production-compose=${PRODUCTION_COMPOSE}"
# A skipped e2e or smoke counts only when `changes` chose to skip it,
# not when it was skipped because a job it needs failed.
if [ "${UNIT}" = success ] && [ "${VERSIONS}" = success ] && [ "${CHANGES}" = success ] \
  && [ "${PRODUCTION_COMPOSE}" = success ] \
  && { [ "${E2E}" = success ] || { [ "${E2E}" = skipped ] && [ "${E2E_WANTED}" = false ]; }; } \
  && { [ "${SMOKE}" = success ] || { [ "${SMOKE}" = skipped ] && [ "${SMOKE_WANTED}" = false ]; }; }; then
  echo "Every job passed"
else
  echo "A job failed, or was skipped when it should have run" >&2
  exit 1
fi
