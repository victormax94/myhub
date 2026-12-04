#!/bin/sh
set -eu
repo="victormax94/MyHub"
asset="MyHub-x86_64.AppImage"
install_dir="${MYHUB_INSTALL_DIR:-$HOME/.local/bin}"
mkdir -p "$install_dir"
tmp="$install_dir/.myhub-download.$$"
trap 'rm -f "$tmp"' EXIT HUP INT TERM
url="https://github.com/$repo/releases/latest/download/$asset"
curl -fL --retry 3 "$url" -o "$tmp"
chmod 755 "$tmp"
mv "$tmp" "$install_dir/MyHub"
printf 'MyHub installed to %s/MyHub\n' "$install_dir"
printf 'Run it with: %s/MyHub\n' "$install_dir"
