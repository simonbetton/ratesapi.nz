#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
: "${GITHUB_SHA:?GITHUB_SHA is required}"
: "${GH_TOKEN:?GH_TOKEN is required}"

if [[ "${GITHUB_REF:-}" != "refs/heads/main" ]]; then
  echo "::error::Production rate publication must run from main."
  exit 1
fi

# Deployment and scraping both start on push. Wait up to 15 minutes for the
# matching deployment; an older successful deploy cannot admit a new schema.
for ((attempt = 1; attempt <= 30; attempt++)); do
  deployment_status=$(curl --fail --silent --show-error --header @- \
    "https://api.github.com/repos/$GITHUB_REPOSITORY/actions/workflows/deploy.yml/runs?branch=main&head_sha=$GITHUB_SHA&per_page=1" \
    <<<"Authorization: Bearer $GH_TOKEN" |
    jq --raw-output '.workflow_runs[0] | if . == null then "missing" elif .status == "completed" then .conclusion else .status end')

  case "$deployment_status" in
    success)
      bash "$(dirname "$0")/assert-current-main.sh"
      echo "Deployment succeeded for $GITHUB_SHA; publication may proceed."
      exit 0
      ;;
    missing|queued|in_progress|pending|waiting|requested)
      echo "Waiting for deployment of $GITHUB_SHA ($deployment_status, attempt $attempt/30)."
      sleep 30
      ;;
    *)
      echo "::error::Deployment of $GITHUB_SHA did not succeed ($deployment_status). No rates will be published."
      exit 1
      ;;
  esac
done

echo "::error::Timed out waiting for deployment of $GITHUB_SHA. No rates will be published."
exit 1
