#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GITHUB_SHA:?GITHUB_SHA is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"

if [[ "${GITHUB_REF:-}" != "refs/heads/main" ]]; then
  echo "::error::Production changes must run from main."
  exit 1
fi

# Self-hosted runners do not include the gh CLI. Pass the token on stdin so that
# it does not appear in the process list.
current_main=$(curl --fail --silent --show-error --header @- \
  "https://api.github.com/repos/$GITHUB_REPOSITORY/commits/main" \
  <<<"Authorization: Bearer $GH_TOKEN" | jq --raw-output .sha)
if [[ "$current_main" != "$GITHUB_SHA" ]]; then
  echo "::error::This run is no longer the current main commit. Refusing stale production changes."
  exit 1
fi
