#!/usr/bin/env bash
set -euo pipefail

# Seed shared example content and one MoEngine account’s learning state.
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

node --experimental-strip-types -e '
import { EXAMPLE_KV_ENTRIES } from "./seed/example-data.ts";
import { execFileSync } from "node:child_process";

const [appName, userName] = process.argv.slice(1);
const appArgs = appName ? ["--app", appName] : [];
const userArgs = [...appArgs, "--user", userName];

for (const [key, value] of Object.entries(EXAMPLE_KV_ENTRIES)) {
  const args = key.startsWith("state/") ? userArgs : appArgs;
  const json = JSON.stringify(value);
  execFileSync("moe", ["kv", "set", ...args, key, "-"], {
    input: json,
    stdio: ["pipe", "inherit", "inherit"],
  });
  console.log(`✓ seeded ${key} (${Buffer.byteLength(json)} bytes)`);
}
' "$APP_NAME" "$USER_NAME"

echo "Done. Seeded shared content and private state for $USER_NAME."
