#!/usr/bin/env bash
# Tests release-notes.sh against testdata/CHANGELOG.fixture.md.
set -euo pipefail

dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="${dir}/release-notes.sh"
fixture="${dir}/testdata/CHANGELOG.fixture.md"
failed=0

check() {
  local name="$1" expected="$2" actual="$3"
  if [ "${expected}" = "${actual}" ]; then
    echo "ok   ${name}"
  else
    echo "FAIL ${name}" >&2
    diff <(echo "${expected}") <(echo "${actual}") >&2 || true
    failed=1
  fi
}

rc1=$'### Added\n\n- One.\n\n### Fixed\n\n- Two, with a [link][ref] in it.'
check "rc.1 section only, without rc.10, the next section or link references" \
  "${rc1}" "$("${script}" 0.1.0-rc.1 "${fixture}")"
check "rc.10 does not match rc.1" "- Ten." "$("${script}" 0.1.0-rc.10 "${fixture}")"
check "last dated section stops at the link references" "- Old." "$("${script}" 0.0.9 "${fixture}")"
check "unreleased heading is found by its name" "- Not released yet." "$("${script}" Unreleased "${fixture}")"
check "a version with no section prints nothing" "" "$("${script}" 0.2.0 "${fixture}")"
check "a prefix of a version prints nothing" "" "$("${script}" 0.1.0 "${fixture}")"

# Written here, not in the fixture: the Markdown link check reads the fixture.
links='- A [page](docs/a.md), an [anchor](docs/a.md#b), a
  [site](https://example.invalid/x#y) and [this file](#unreleased).'
base=https://example.invalid/blob/v0.2.0
absolute="- A [page](${base}/docs/a.md), an [anchor](${base}/docs/a.md#b), a
  [site](https://example.invalid/x#y) and [this file](#unreleased)."
check "without a base URL, links are printed as they are" "${links}" \
  "$("${script}" 0.2.0 <(printf '## [0.2.0]\n\n%s\n' "${links}"))"
check "a base URL makes relative links absolute and leaves the others" "${absolute}" \
  "$("${script}" 0.2.0 <(printf '## [0.2.0]\n\n%s\n' "${links}") "${base}")"

exit "${failed}"
