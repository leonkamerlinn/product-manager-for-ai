#!/bin/sh
# Builds PlanDesk.app, the menu bar app for the runner of this checkout:
#
#   apps/macos/scripts/bundle.sh
#   open apps/macos/build/PlanDesk.app
#
# The app is made for this Mac and this checkout. Where node and the runner are, and the PATH of
# the shell that runs this script, are written into it: the app starts the runner's own commands
# (login, add, install, uninstall, and config, set and remove for its settings window) with them,
# and an app started from the Finder has no PATH of its own to find them by. Build it again after moving the checkout or changing node.
#
# It has no Dock icon (LSUIElement) and is signed ad hoc: enough to run it where it was built.
set -eu

package=$(cd "$(dirname "$0")/.." && pwd)
checkout=$(cd "$package/../.." && pwd)
runner="$checkout/runner/index.ts"
app="$package/build/PlanDesk.app"

node=$(command -v node) || {
  echo "node is not on the PATH: the app starts the runner's commands with it." >&2
  exit 1
}
[ -f "$runner" ] || {
  echo "$runner is not there: this script belongs to a Plan desk checkout." >&2
  exit 1
}
version=$("$node" -p 'require(process.argv[1]).version' "$checkout/package.json")

cd "$package"
swift build -c release --product PlanDesk
binary="$(swift build -c release --show-bin-path)/PlanDesk"

rm -rf "$app"
mkdir -p "$app/Contents/MacOS"
cp "$binary" "$app/Contents/MacOS/PlanDesk"

info="$app/Contents/Info.plist"
plutil -create xml1 "$info"
text() { plutil -insert "$1" -string "$2" "$info"; }
text CFBundleIdentifier com.plandesk.menubar
text CFBundleName "Plan desk"
text CFBundleDisplayName "Plan desk"
text CFBundleExecutable PlanDesk
text CFBundlePackageType APPL
text CFBundleInfoDictionaryVersion 6.0
text CFBundleShortVersionString "$version"
text CFBundleVersion "$version"
text LSMinimumSystemVersion 14.0
plutil -insert LSUIElement -bool true "$info"
plutil -insert NSHighResolutionCapable -bool true "$info"
# What the app starts the runner's commands with (RunnerProgram in PlanDeskCore).
text PlanDeskNode "$node"
text PlanDeskRunnerScript "$runner"
text PlanDeskPath "$PATH"
# A runner kept somewhere else than ~/.plandesk: the app reads that folder too.
if [ -n "${PLANDESK_HOME:-}" ]; then
  text PlanDeskHome "$PLANDESK_HOME"
fi

codesign --force --sign - "$app"
echo "$app"
