#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p "$HOME/.yatte"
if [ ! -f "$HOME/.yatte/.env" ]; then
  umask 077
  printf 'YATTE_API_TOKEN=%s\nYATTE_ADDON_TOKEN=%s\n' "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" > "$HOME/.yatte/.env"
fi
if ! grep -q '^YATTE_ADDON_TOKEN=' "$HOME/.yatte/.env"; then
  umask 077
  printf 'YATTE_ADDON_TOKEN=%s\n' "$(od -An -N32 -tx1 /dev/urandom | tr -d ' \n')" >> "$HOME/.yatte/.env"
fi
set -a
. "$HOME/.yatte/.env"
set +a
export YATTE_HOST="${YATTE_HOST:-127.0.0.1}"
export YATTE_DOWNLOAD_DIR="${YATTE_DOWNLOAD_DIR:-$HOME/storage/downloads/Yatte Media Server}"
export YATTE_STATE_DIR="${YATTE_STATE_DIR:-$HOME/.yatte/aria2}"
exec npm start
