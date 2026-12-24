#!/usr/bin/env bash
# Optional: installs ffmpeg.wasm's core (about 31 MB) for the "Compatibility mode" export, used only by
# browsers without WebCodecs. Needs npm. The core is GPL-2.0-or-later (it includes x264); it is downloaded
# here rather than shipped in the zip.
set -euo pipefail
cd "$(dirname "$0")/.."
VERSION="${FFMPEG_CORE_VERSION:-0.12.10}"
DEST="web/vendor/ffmpeg/core"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
( cd "$TMP" && npm pack --silent "@ffmpeg/core@${VERSION}" >/dev/null && tar -xzf ffmpeg-core-*.tgz )
mkdir -p "$DEST"
cp "$TMP/package/dist/esm/ffmpeg-core.js" "$TMP/package/dist/esm/ffmpeg-core.wasm" "$DEST/"
cp "$TMP/package/LICENSE"* "$DEST/" 2>/dev/null || true
echo "Installed ffmpeg.wasm core ${VERSION} into ${DEST} ($(du -sh "$DEST" | cut -f1))."
