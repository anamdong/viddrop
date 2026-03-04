#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

VERSION="$(node -p "require('./package.json').version")"

npm run package:mac:dir

mkdir -p dist/release
rm -rf dist/release/VidDrop.app
cp -R dist/mac-arm64/VidDrop.app dist/release/VidDrop.app

# Re-sign app deeply to avoid broken ad-hoc signature state in shared artifacts.
codesign --force --deep --sign - dist/release/VidDrop.app
codesign --verify --deep --strict --verbose=2 dist/release/VidDrop.app

SIGNED_ZIP="dist/VidDrop-${VERSION}-arm64-signed-mac.zip"
SIGNED_DMG="dist/VidDrop-${VERSION}-arm64-signed.dmg"

rm -f "$SIGNED_ZIP" "$SIGNED_DMG"
/usr/bin/ditto -c -k --sequesterRsrc --keepParent dist/release/VidDrop.app "$SIGNED_ZIP"
hdiutil create -volname "VidDrop" -srcfolder dist/release/VidDrop.app -ov -format UDZO "$SIGNED_DMG" >/dev/null
hdiutil verify "$SIGNED_DMG" >/dev/null
unzip -t "$SIGNED_ZIP" >/dev/null

LC_ALL=C LANG=C shasum -a 256 "$SIGNED_DMG" "$SIGNED_ZIP" > dist/SHA256SUMS.txt

echo "Created:"
echo "  $SIGNED_DMG"
echo "  $SIGNED_ZIP"
echo "  dist/SHA256SUMS.txt"
