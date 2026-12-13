#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  echo 'The bundled Codex runtime must be staged on Linux x86_64.' >&2
  exit 1
fi

cd "$(dirname "$0")/.."
version=0.150.0
asset=codex-package-x86_64-unknown-linux-musl.tar.gz
sha256=2d27b8569ca760eeb2bf21fa12bd31f59ac42b81617b340cf8958e9b38d743d5
stage=build/codex-linux-x64
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT

curl -fsSL --retry 3 "https://github.com/openai/codex/releases/download/rust-v${version}/${asset}" -o "$tmp/$asset"
printf '%s  %s\n' "$sha256" "$tmp/$asset" | sha256sum --check
mkdir "$tmp/runtime"
tar -xzf "$tmp/$asset" -C "$tmp/runtime"
curl -fsSL --retry 3 "https://raw.githubusercontent.com/openai/codex/rust-v${version}/LICENSE" -o "$tmp/runtime/LICENSE"
test -x "$tmp/runtime/bin/codex"
"$tmp/runtime/bin/codex" --version
rm -rf -- "$stage"
mv "$tmp/runtime" "$stage"
