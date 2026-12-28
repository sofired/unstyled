#!/usr/bin/env bash
# Prints the body of a version's section in a Keep a Changelog file: the lines
# under "## [<version>]" up to the next "## [" heading or the link references
# at the bottom. Prints nothing when the file has no such section.
#
# A release page can't resolve the changelog's relative links, so with a base
# URL (https://github.com/<owner>/<repo>/blob/<tag>) each one is printed under
# it. Links with a scheme, and links to an anchor in the changelog itself, are
# printed as they are.
#
# Usage: release-notes.sh <version> <changelog> [<base URL>]
set -euo pipefail

if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "usage: ${0##*/} <version> <changelog> [<base URL>]" >&2
  exit 2
fi

absolute_links() {
  if [ -n "$1" ]; then
    sed -E "s~\]\(([^):#]+(#[^)]*)?)\)~](${1%/}/\1)~g"
  else
    cat
  fi
}

awk -v heading="## [$1]" '
  /^## \[/ { in_section = (index($0, heading) == 1); next }
  /^\[[^]]+\]: / { in_section = 0 }
  in_section { print }
' "$2" | sed -e :a -e '/^\n*$/{$d;N;ba' -e '}' | sed '/./,$!d' | absolute_links "${3:-}"
