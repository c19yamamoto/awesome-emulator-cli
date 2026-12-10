#!/usr/bin/env bash
set -euo pipefail

: "${PR_NUMBER:?PR_NUMBER is required}"
: "${REPOSITORY:?REPOSITORY is required}"

trusted_author="$(gh api user --jq .login)"
pr_fields="title,body,files,commits,headRefName,headRefOid,baseRefName,isDraft,isCrossRepository,author"

is_eligible() {
  local pull_request
  pull_request="$(gh pr view "$PR_NUMBER" --repo "$REPOSITORY" --json "$pr_fields")"
  printf '%s' "$pull_request" \
    | TRUSTED_PR_AUTHOR="$trusted_author" node .github/scripts/auto-merge-emulator-pr.ts
}

if [[ "$(is_eligible)" != "true" ]]; then
  echo "PR #$PR_NUMBER does not match the emulator automation criteria; leaving it open."
  exit 0
fi

# Re-read immediately before requesting auto-merge so an updated PR is checked again.
if [[ "$(is_eligible)" != "true" ]]; then
  echo "PR #$PR_NUMBER changed while being checked; leaving it open."
  exit 0
fi

gh pr merge "$PR_NUMBER" --repo "$REPOSITORY" --auto --squash
