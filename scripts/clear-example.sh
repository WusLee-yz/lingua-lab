#!/usr/bin/env bash
set -euo pipefail

# Clear shared example content and one MoEngine account’s learning state.
export PATH="$PATH:$HOME/.local/bin"

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_ROOT"

usage() {
  echo "Usage: $0 [app-name] [--user <name>]" >&2
  exit 2
}

APP_NAME=""
USER_NAME=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --user)
      [[ -z "$USER_NAME" && -n "${2:-}" && "$2" != -* && "$2" != *[[:space:]]* ]] || usage
      USER_NAME="$2"
      shift 2
      ;;
    -*|"") usage ;;
    *)
      [[ -z "$APP_NAME" ]] || usage
      APP_NAME="$1"
      shift
      ;;
  esac
done

if [[ -z "$USER_NAME" ]]; then
  pattern='^[[:blank:]]*([^[:space:]]+)[[:blank:]]+@[[:blank:]]+https?://'
  if ! identity=$(moe whoami) || [[ ! "$identity" =~ $pattern ]]; then
    echo "Cannot determine the MoEngine account. Specify --user <name>." >&2
    exit 1
  fi
  USER_NAME="${BASH_REMATCH[1]}"
fi

remove_key() {
  local key="$1" user="${2:-}" err_out status
  set -- "$key"
  if [[ -n "$user" ]]; then
    set -- --user "$user" "$@"
  fi
  if [[ -n "$APP_NAME" ]]; then
    set -- --app "$APP_NAME" "$@"
  fi

  if err_out=$(moe kv rm "$@" 2>&1); then
    echo "✓ removed $key (${user:-app})"
  else
    status=$?
    if [[ "$err_out" == *"404"* || "$err_out" == *"not found"* || "$err_out" == *"不存在"* ]]; then
      echo "- skipped $key (${user:-app}, not present)"
      return 0
    fi
    echo "✗ failed to remove $key (${user:-app}): $err_out" >&2
    exit "$status"
  fi
}

for key in content/index content/lesson/R-001 content/lesson/EP-01 content/grammar-rules; do
  remove_key "$key"
done

for key in state/progress state/vocab state/grammar; do
  remove_key "$key" "$USER_NAME"
  remove_key "$key" # Legacy app-scope state, if present.
done

echo "Done. Cleared shared example data and private state for $USER_NAME."
