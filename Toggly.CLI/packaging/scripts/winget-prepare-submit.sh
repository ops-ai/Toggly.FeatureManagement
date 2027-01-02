#!/usr/bin/env bash
# Prepare for wingetcreate submit against microsoft/winget-pkgs.
#
# Idempotent checks + fork sync for CI:
#   1. Skip when Opsai.TogglyCLI/<version> already exists upstream.
#   2. Skip when an open PR for that version already exists.
#   3. Otherwise sync the token owner's winget-pkgs fork with upstream
#      (hard reset) so wingetcreate submit does not fail on a stale fork.
#
# Usage:
#   winget-prepare-submit.sh <cli-version>
#
# Requires: gh, and GH_TOKEN / WINGET_CREATE_GITHUB_TOKEN / WINGET_TOKEN
# (classic PAT with public_repo belonging to the fork owner).
#
# Writes to GITHUB_OUTPUT when set:
#   skip_submit=true|false
set -euo pipefail

VERSION="${1:-}"
PACKAGE_ID="Opsai.TogglyCLI"
UPSTREAM="microsoft/winget-pkgs"
MANIFEST_PATH="manifests/o/Opsai/TogglyCLI/${VERSION}"

if [[ -z "$VERSION" ]]; then
  echo "Usage: $0 <cli-version>" >&2
  exit 2
fi

if [[ -z "${GH_TOKEN:-}${WINGET_CREATE_GITHUB_TOKEN:-}${WINGET_TOKEN:-}" ]]; then
  echo "winget-prepare-submit: set GH_TOKEN (or WINGET_CREATE_GITHUB_TOKEN / WINGET_TOKEN)" >&2
  exit 2
fi

# Prefer an explicit GH_TOKEN; otherwise map the wingetcreate env names gh understands.
export GH_TOKEN="${GH_TOKEN:-${WINGET_CREATE_GITHUB_TOKEN:-$WINGET_TOKEN}}"

write_output() {
  local key="$1"
  local value="$2"
  if [[ -n "${GITHUB_OUTPUT:-}" ]]; then
    printf '%s=%s\n' "$key" "$value" >> "$GITHUB_OUTPUT"
  fi
}

skip() {
  local reason="$1"
  echo "winget-prepare-submit: skipping submit — $reason"
  write_output skip_submit true
  exit 0
}

# 1) Version already on upstream master.
if gh api "repos/${UPSTREAM}/contents/${MANIFEST_PATH}" --silent >/dev/null 2>&1; then
  skip "${PACKAGE_ID} ${VERSION} already exists at https://github.com/${UPSTREAM}/tree/master/${MANIFEST_PATH}"
fi

# 2) Open PR already filed for this version (re-runs / duplicate submits).
open_count="$(
  gh search prs \
    --repo "$UPSTREAM" \
    --state open \
    --limit 10 \
    "${PACKAGE_ID} ${VERSION}" \
    --json number \
    --jq 'length'
)"
if [[ "${open_count:-0}" -gt 0 ]]; then
  skip "open winget-pkgs PR already exists for ${PACKAGE_ID} ${VERSION}"
fi

# 3) Sync the submitter's fork so wingetcreate does not fail with:
#    "The forked repository could not be synced with the upstream commits."
OWNER="$(gh api user --jq .login)"
FORK="${OWNER}/winget-pkgs"

if ! gh repo view "$FORK" >/dev/null 2>&1; then
  echo "winget-prepare-submit: no fork ${FORK} yet — wingetcreate will create it on submit"
  write_output skip_submit false
  exit 0
fi

echo "winget-prepare-submit: syncing ${FORK} from ${UPSTREAM} (force hard-reset of default branch)"
if ! gh repo sync "$FORK" --source "$UPSTREAM" --force; then
  {
    echo "::error::Failed to sync ${FORK} with ${UPSTREAM}."
    echo "Alexandru: the WINGET_TOKEN owner (${OWNER}) must repair the winget-pkgs fork before CLI ${VERSION} can be submitted:"
    echo "  1. Open https://github.com/${FORK}"
    echo "  2. Use Sync fork → Update branch (Discard commits if offered), OR delete the fork so the next submit recreates it"
    echo "  3. Confirm WINGET_TOKEN is a classic PAT with public_repo (fine-grained tokens are not supported by wingetcreate)"
    echo "  4. After this workflow change is on develop, manually dispatch CLI Distribute with tag cli-v${VERSION} (do not re-run the old failed release job)"
  } >&2
  exit 1
fi

echo "winget-prepare-submit: fork synced; ready to submit ${PACKAGE_ID} ${VERSION}"
write_output skip_submit false
