#!/bin/bash
# Plan desk (product-manager-for-ai) on tv-vm. Run as root (sudo /bin/bash: COS mounts /var and /tmp noexec).
#
#   install <dir>      Root's own copy of the shipped deploy/vm tree becomes /var/lib/pm/release.
#                      .github/workflows/deploy.yml uploads it with the S3 pattern of the VM's
#                      other apps (refactor-handoff specs/cs-vm-spec.md, I.8).
#   deploy <image>     Pulls <image> (by digest), replaces the pm-app container, waits for
#                      /healthz (rolls back to the previous image if it never gets healthy),
#                      then applies the Caddy site through trading's tv-deploy.sh when it changed.
#                      Prints one line on stdout: PM_DEPLOY image=<ref> previous=<ref|none> url=<url>
#   status             What runs, and the last lines of its log.
#
# How it fits the VM's contract (trading repo, deploy/vm/bin/tv-deploy.sh header; cs-vm-spec.md):
# - Caddy is trading's. This script never touches it: the site goes in through `tv-deploy.sh
#   site-apply pm`, which validates it, joins Caddy to pm-edge at 172.30.4.2 and reloads once
#   it is quiet. Restarting pm-app needs no reload: Caddy resolves pm-app at each connection.
# - pm-edge is internal (Caddy <-> pm-app only). pm-out is pm-app's own NAT bridge for egress
#   (OpenRouter). The VM-wide TV-METADATA chain already blocks the metadata server for it.
# - Secrets are read on the host with the VM's service account and handed in by an env file on
#   tmpfs, removed right after `docker create`.
# - No published ports, no global prune, own names only: pm-app, pm-edge, pm-out, /var/lib/pm, /run/pm.
# - State: /var/lib/pm/data (SQLite + uploads), owned by the image's node user (1000).
set -euo pipefail
umask 077

STATE=/var/lib/pm
RELEASE=$STATE/release
DATA=$STATE/data
RUN_DIR=/run/pm
NAME=pm-app
SITE=pm
EDGE_NET=pm-edge
EDGE_SUBNET=172.30.4.0/24
EDGE_GATEWAY=172.30.4.1
EDGE_RANGE=172.30.4.128/25
CADDY_IP=172.30.4.2
OUT_NET=pm-out
OUT_SUBNET=172.30.5.0/24
OUT_GATEWAY=172.30.5.1
PORT=8080
PUBLIC_URL=https://pm-34-7-55-228.sslip.io
REPO=europe-west4-docker.pkg.dev/project-57147346-010b-465c-a23/cloud-run-source-deploy/product-manager-for-ai
IMAGE_RE='^europe-west4-docker\.pkg\.dev/project-57147346-010b-465c-a23/cloud-run-source-deploy/product-manager-for-ai@sha256:[0-9a-f]{64}$'
TV_DEPLOY=/var/lib/tv/release/bin/tv-deploy.sh
METADATA=http://169.254.169.254/computeMetadata/v1
SECRET_MANAGER=https://secretmanager.googleapis.com/v1
# ENV name, secret name, version.
SECRETS=(
  "OPENROUTER_API_KEY openrouter-api-key latest"
  "PM_OWNER_PASSWORD pm-owner-password latest"
)
LIMITS=(
  --memory 384m --memory-swap 384m --cpus 0.5 --cpu-shares 256 --oom-score-adj 500 --pids-limit 256
  --security-opt no-new-privileges --cap-drop ALL
  --stop-timeout 15 --log-opt max-size=10m --log-opt max-file=3
  --restart unless-stopped
)
HEALTH_WAIT_S=90
SITE_WAIT_QUIET_S=600

log() { echo "[pm-deploy] $*" >&2; }
die() {
  echo "[pm-deploy] ERROR: $*" >&2
  exit 1
}
[[ $(id -u) == 0 ]] || die "run as root (sudo /bin/bash $0 ...)"

export HOME=$STATE/home # COS: /root is read-only; docker-credential-gcr writes here

lock() {
  install -d -m 0755 "$STATE"
  if ! command -v flock >/dev/null 2>&1; then
    log "warning: no flock on this host; not locking"
    return 0
  fi
  exec 9>"$STATE/deploy.lock"
  flock -w 600 9 || die "another pm-deploy is running (it holds $STATE/deploy.lock)"
}

# ------------------------------------------------------------------ install
cmd_install() { # <dir>
  local src=${1:?usage: install <dir>} state_dir bad
  [[ -f $src/bin/pm-deploy.sh && -f $src/site/$SITE.caddy && -f $src/site/$SITE/upstream ]] || die "$src is not a deploy/vm tree"
  install -d -m 0755 "$STATE"
  src=$(cd "$src" && pwd -P)
  state_dir=$(cd "$STATE" && pwd -P)
  [[ $src != "$state_dir" && $src != "$state_dir"/* ]] || die "refusing to install from $src: it is inside $state_dir"
  # Root's own copy only: nobody else can change a file between this check and the copy.
  bad=$(find "$src" \( ! -user 0 -o -perm -020 -o -perm -002 -o -type l \) -print -quit 2>/dev/null) || bad="$src (find failed)"
  [[ -z $bad ]] || die "refusing to install from $src: ${bad#"$src"/} is not root's own (owned by root, not group/other writable, not a link)"
  lock
  rm -rf "$RELEASE.new"
  cp -R "$src" "$RELEASE.new"
  chmod -R go-w "$RELEASE.new"
  rm -rf "$RELEASE.old"
  if [[ -d $RELEASE ]]; then mv "$RELEASE" "$RELEASE.old"; fi
  mv "$RELEASE.new" "$RELEASE"
  rm -rf "$src"
  log "release installed in $RELEASE"
}

# ------------------------------------------------------------------ secrets
vm_token() {
  curl -fsS --max-time 10 --retry 2 -H 'Metadata-Flavor: Google' \
    "$METADATA/instance/service-accounts/default/token" | jq -er .access_token
}
vm_project() {
  curl -fsS --max-time 10 --retry 2 -H 'Metadata-Flavor: Google' "$METADATA/project/project-id"
}
JQ_DEFS='def strip_eol: explode | until(length == 0 or (.[-1] != 10 and .[-1] != 13); .[:-1]) | implode;'
SECRET_OK_JQ="$JQ_DEFS"' (.payload.data | type) == "string" and (.payload.data | @base64d | strip_eol | (length > 0) and (explode | any(. == 0 or . == 10 or . == 13) | not))'
SECRETS_TOKEN=''
SECRETS_PROJECT=''
ENV_FILE=''
# One secret as an env-file line appended to $1. The token reaches curl on stdin (-K -), never
# on a command line; the value goes from curl through jq to the file, never into a log.
secret_line() { # <env file> <ENV> <secret> <version>
  local out status
  out=$(printf 'header = "Authorization: Bearer %s"\n' "$SECRETS_TOKEN" |
    curl -sS --max-time 10 --retry 2 -K - -w '\n%{http_code}' \
      "$SECRET_MANAGER/projects/$SECRETS_PROJECT/secrets/$3/versions/$4:access") ||
    die "[Secrets] $2 ($3:$4): no answer from Secret Manager; nothing changed"
  status=${out##*$'\n'}
  out=${out%$'\n'*}
  [[ $status == 200 ]] || die "[Secrets] $2 ($3:$4): HTTP $status (does trading-view-vm@ have secretAccessor on it?); nothing changed"
  printf '%s' "$out" | jq -e "$SECRET_OK_JQ" >/dev/null 2>&1 ||
    die "[Secrets] $2 ($3:$4): empty, or a line break or NUL inside; nothing changed"
  printf '%s' "$out" | jq -r --arg k "$2" "$JQ_DEFS"' "\($k)=\(.payload.data | @base64d | strip_eol)"' 2>/dev/null >>"$1" ||
    die "[Secrets] $2 ($3:$4): could not be written; nothing changed"
}
read_secrets() { # <env file>
  local entry env name version
  SECRETS_TOKEN=$(vm_token) || die "[Secrets] no token from the metadata server; nothing changed"
  SECRETS_PROJECT=$(vm_project) || die "[Secrets] no project id from the metadata server; nothing changed"
  [[ $SECRETS_PROJECT =~ ^[a-z][a-z0-9-]{4,61}[a-z0-9]$ ]] || die "[Secrets] the metadata server's project id is not one"
  for entry in "${SECRETS[@]}"; do
    read -r env name version <<<"$entry"
    secret_line "$1" "$env" "$name" "$version"
  done
  SECRETS_TOKEN=''
  log "[Secrets] read ${#SECRETS[@]} secrets on the host with the VM's service account"
}

# ----------------------------------------------------------------- networks
net_ensure() { # <name> <subnet> <gateway> [--internal --ip-range <r> --label tv.site=pm]
  local name=$1 subnet=$2 gateway=$3
  shift 3
  if docker network inspect "$name" >/dev/null 2>&1; then
    local have
    have=$(docker network inspect -f '{{range .IPAM.Config}}{{.Subnet}}{{end}}' "$name")
    [[ $have == "$subnet" ]] || die "the network $name exists with subnet $have, not $subnet: remove it by hand first"
  else
    docker network create --subnet "$subnet" --gateway "$gateway" "$@" "$name" >/dev/null ||
      die "could not create the network $name ($subnet): is the subnet taken by another app?"
    log "created the network $name ($subnet)"
  fi
}

# ---------------------------------------------------------------- container
healthy() {
  docker exec "$NAME" node -e "fetch('http://127.0.0.1:$PORT/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))" >/dev/null 2>&1
}

stop_current() {
  if docker container inspect "$NAME" >/dev/null 2>&1; then
    docker stop -t 15 "$NAME" >/dev/null 2>&1 || true
    docker rm "$NAME" >/dev/null
  fi
}

start_container() { # <image ref> <env file>
  stop_current
  docker create --name "$NAME" \
    --network "$EDGE_NET" \
    --env-file "$2" \
    -e PM_PUBLIC_URL="$PUBLIC_URL" \
    -e PM_HOST=0.0.0.0 \
    -e PORT="$PORT" \
    -e PM_DATA_DIR=/data \
    -v "$DATA:/data" \
    --read-only --tmpfs /tmp:rw,noexec,nosuid,size=64m \
    "${LIMITS[@]}" \
    "$1" >/dev/null
  docker network connect "$OUT_NET" "$NAME"
  docker start "$NAME" >/dev/null
}

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_WAIT_S))
  while ((SECONDS < deadline)); do
    if [[ $(docker inspect -f '{{.State.Running}}' "$NAME" 2>/dev/null) == true ]] && healthy; then return 0; fi
    sleep 2
  done
  return 1
}

# ---------------------------------------------------------------- Caddy site
site_current() { # whether Caddy already has exactly our site files
  local live=/var/lib/tv/caddy/sites
  cmp -s "$RELEASE/site/$SITE.caddy" "$live/$SITE.caddy" && cmp -s "$RELEASE/site/$SITE/upstream" "$live/$SITE/upstream"
}

site_apply() {
  if site_current; then
    log "the Caddy site $SITE is current"
    return 0
  fi
  [[ -f $TV_DEPLOY ]] || die "no $TV_DEPLOY: the trading app's release must be installed (it owns Caddy)"
  local now
  now=$((10#$(date -u +%H%M)))
  if ((now >= 2200 || now < 5)); then
    die "pm-app is deployed, but the Caddy site changed and site-apply is not run 22:00-00:05 UTC (trading's daily close). Run the workflow again after 00:05 UTC."
  fi
  log "applying the Caddy site $SITE (waits until trading is quiet, at most ${SITE_WAIT_QUIET_S}s)"
  /bin/bash "$TV_DEPLOY" site-apply "$SITE" "$RELEASE/site" --wait-quiet "$SITE_WAIT_QUIET_S" \
    --network "$EDGE_NET" --ip "$CADDY_IP" >&2 9>&- || die "site-apply failed (the lines above say why); pm-app runs, Caddy is unchanged"
}

# --------------------------------------------------------------- the commands
cmd_deploy() { # <image ref>
  local image=${1:?usage: deploy <image ref>} previous=none
  [[ $image =~ $IMAGE_RE ]] || die "not an image of this app by digest: $image"
  [[ -d $RELEASE ]] || die "no release in $RELEASE: run install first"
  lock
  install -d -m 0755 "$STATE" "$HOME"
  install -d -o 1000 -g 1000 -m 0700 "$DATA"
  install -d -m 0700 "$RUN_DIR"
  if [[ -f $STATE/active ]]; then previous=$(<"$STATE/active"); fi

  docker-credential-gcr configure-docker --registries=europe-west4-docker.pkg.dev >/dev/null
  log "pulling $image"
  docker pull -q "$image" >/dev/null

  net_ensure "$EDGE_NET" "$EDGE_SUBNET" "$EDGE_GATEWAY" --internal --ip-range "$EDGE_RANGE" --label "tv.site=$SITE"
  net_ensure "$OUT_NET" "$OUT_SUBNET" "$OUT_GATEWAY"

  ENV_FILE=$(mktemp "$RUN_DIR/env.XXXXXXXX")
  trap 'if [[ -n $ENV_FILE ]]; then rm -f "$ENV_FILE"; fi' EXIT
  read_secrets "$ENV_FILE"

  log "starting $NAME"
  start_container "$image" "$ENV_FILE"
  if ! wait_healthy; then
    log "$NAME did not get healthy in ${HEALTH_WAIT_S}s; its last log lines:"
    docker logs --tail 40 "$NAME" >&2 2>&1 || true
    if [[ $previous != none && $previous != "$image" ]]; then
      log "rolling back to $previous"
      start_container "$previous" "$ENV_FILE"
      wait_healthy || log "the previous image is not healthy either"
    fi
    die "the deploy of $image failed"
  fi
  rm -f "$ENV_FILE"
  ENV_FILE=''
  log "$NAME is healthy"

  if [[ $previous != "$image" ]]; then
    if [[ $previous != none ]]; then printf '%s\n' "$previous" >"$STATE/previous"; fi
    printf '%s\n' "$image" >"$STATE/active"
  fi

  site_apply

  # Our own old images only (never a global prune): keep the active and previous ones.
  local keep=" $image ${previous} " ref id
  while read -r ref id; do
    [[ $keep == *" $ref "* ]] || docker rmi "$id" >/dev/null 2>&1 || true
  done < <(docker images --no-trunc --format '{{.Repository}}@{{.Digest}} {{.ID}}' "$REPO" 2>/dev/null || true)

  echo "PM_DEPLOY image=$image previous=$previous url=$PUBLIC_URL"
}

cmd_status() {
  docker ps -a --filter "name=^/$NAME\$" --format '{{.Names}} {{.Image}} {{.Status}}'
  if [[ -f $STATE/active ]]; then echo "active: $(<"$STATE/active")"; fi
  if [[ -f $STATE/previous ]]; then echo "previous: $(<"$STATE/previous")"; fi
  if healthy; then echo "health: ok"; else echo "health: FAILING"; fi
  docker logs --tail 20 "$NAME" 2>&1 || true
}

case ${1:-} in
  install) shift; cmd_install "$@" ;;
  deploy) shift; cmd_deploy "$@" ;;
  status) cmd_status ;;
  *) die "usage: pm-deploy.sh install <dir> | deploy <image ref> | status" ;;
esac
