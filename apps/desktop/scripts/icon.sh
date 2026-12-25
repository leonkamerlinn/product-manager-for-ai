#!/bin/sh
# Makes resources/icon.icns from resources/icon.svg, with macOS's own tools. Only needed after the
# drawing changed.
set -eu
resources=$(cd "$(dirname "$0")/../resources" && pwd)
set=$(mktemp -d)/icon.iconset
mkdir "$set"
for size in 16 32 128 256 512; do
  sips -s format png -Z "$size" "$resources/icon.svg" --out "$set/icon_${size}x${size}.png" >/dev/null
  sips -s format png -Z "$((size * 2))" "$resources/icon.svg" --out "$set/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$set" -o "$resources/icon.icns"
rm -r "$(dirname "$set")"
