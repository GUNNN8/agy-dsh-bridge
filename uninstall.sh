#!/usr/bin/env bash
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
if [ "$#" -gt 0 ]; then
  exec node "$SCRIPT_DIR/uninstall.mjs" "$@"
fi
node "$SCRIPT_DIR/uninstall.mjs"
printf "Also delete the DSH profile 'agy-bridge' (~/.dsh/profiles/agy-bridge)? [y/N]: "
read -r reply
case "$reply" in
  [yY]|[yY][eE][sS])
    exec node "$SCRIPT_DIR/uninstall.mjs" --remove-profile
    ;;
esac
