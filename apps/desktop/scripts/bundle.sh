#!/bin/sh
# Builds "Plan desk.app", the desktop app for the runner of this checkout:
#
#   apps/desktop/scripts/bundle.sh
#   open "apps/desktop/build/Plan desk.app"
#
# The app is made for this Mac and this checkout. Where node and the runner are, and the PATH of
# the shell that runs this script, are written into it: an app started from the Finder has no PATH
# of its own, and its terminals, git and the runner's commands need one. Build it again after
# moving the checkout or changing node.
#
# It is signed ad hoc: enough to run it where it was built.
set -eu

package=$(cd "$(dirname "$0")/.." && pwd)
checkout=$(cd "$package/../.." && pwd)

command -v node >/dev/null || {
  echo "node is not on the PATH: the app starts the runner's commands with it." >&2
  exit 1
}
[ -f "$checkout/runner/index.ts" ] || {
  echo "$checkout/runner/index.ts is not there: this script belongs to a Plan desk checkout." >&2
  exit 1
}
# The window's own parts, and the web app's pages that it shows.
[ -d "$checkout/node_modules/react" ] || (cd "$checkout" && npm ci)
[ -d "$package/node_modules/electron/dist" ] || (cd "$package" && npm ci && npm run postinstall)

cd "$package"
npx electron-vite build --logLevel warn
node --disable-warning=ExperimentalWarning scripts/package.ts "$checkout"
