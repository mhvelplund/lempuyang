#!/usr/bin/env bash
# Usage: dbus-run-session -- scripts/with-secret-service.sh <command...>
set -euo pipefail
folder=$(mktemp -d)
trap 'rm -rf "$folder"' EXIT
# XDG_DATA_HOME is set for the daemon only, so the developer's own keyring is never touched.
printf 'test\n' | XDG_DATA_HOME="$folder" gnome-keyring-daemon --unlock --components=secrets >/dev/null
"$@"
