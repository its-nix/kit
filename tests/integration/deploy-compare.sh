#!/usr/bin/env bash
# Compare Coolify and Dokku as Kamal alternatives, each in its own throwaway Lima VM (Ubuntu 24.04,
# 2 CPUs, 2 GiB, the smallest VPS both support); both VMs run at the same time on this host. Each tool
# installs, deploys the same image, switches between two images while a probe inside the VM counts
# failed requests, and serves again after the VM restarts. Prints the measurements. A "switch" is a deploy of the other image; neither tool's own
# rollback command is used. SWITCHES (default 6) sets how many switches each tool makes. HTTPS is not exercised: Let's Encrypt cannot reach a local VM.
# Needs limactl, Docker with buildx, jq and openssl. Not part of CI.
# The test images go to the public anonymous registry ttl.sh and expire after two hours.
# Usage: bash tests/integration/deploy-compare.sh [coolify|dokku|both]
# KEEP_VMS=1 keeps the VMs; OUT_DIR=<dir> chooses where the logs and results go.
set -euo pipefail

kit="$(cd "$(dirname "$0")/../.." && pwd)"
coolify_version=4.7.10 dokku_version=0.38.34
vm_template=ubuntu-24.04 vm_cpus=2 vm_memory=2
domain=app.test
# Coolify's root user needs an email address; nothing is sent to it.
contact=deploy-test@example.com
case "${1:-both}" in both) tools="coolify dokku" ;; coolify|dokku) tools="$1" ;; *) echo "usage: $0 [coolify|dokku|both]" >&2; exit 2 ;; esac

for command in limactl docker jq openssl python3; do
  command -v "$command" >/dev/null || { echo "missing prerequisite: $command" >&2; exit 1; }
done

# The random part keeps the public ttl.sh image names unguessable.
run="nixkit-dc-$(date +%s)-$(openssl rand -hex 4)"
pids=""
# Logs and results stay after the run, so a failure can be read afterwards.
tmp="${OUT_DIR:-$(mktemp -d)}"
mkdir -p "$tmp"
cleanup() {
  status=$?
  [ -z "$pids" ] || kill $pids 2>/dev/null || true
  for tool in $tools; do
    if [ "${KEEP_VMS:-}" = 1 ]; then echo "Kept VM $run-$tool; delete it with: limactl delete -f $run-$tool" >&2
    else limactl delete -f "$run-$tool" >/dev/null 2>&1 || true; fi
  done
  echo "Logs and results: $tmp" >&2
  exit "$status"
}
trap cleanup EXIT

now() { python3 -c 'import time; print(f"{time.time():.1f}")'; }
since() { python3 -c "import time; print(f'{time.time() - $1:.1f}')"; }
log() { echo "[$tool $(date +%H:%M:%S)] $*"; }
record() { printf '%s\t%s\n' "$1" "$2" >> "$tmp/result-$tool"; log "$1 = $2"; }
# Run a shell command as root in the tool's VM.
on() { limactl shell --workdir / "$run-$tool" sudo bash -c "$1"; }
mem_mb() { on "free -m | awk '/^Mem:/ {print \$3}'"; }
disk_mb() { on "df -BM --output=used / | tail -1 | tr -dc 0-9"; }
# Wait until the app, reached through the tool's proxy by its domain, serves VERSION; print the seconds.
serves() {
  local version="$1" limit="$2" started body
  started="$(now)"
  while :; do
    body="$(on "curl -fsS --max-time 5 -H 'Host: $domain' http://127.0.0.1/" 2>/dev/null || true)"
    [ "$(jq -r '.version // empty' <<< "$body" 2>/dev/null)" != "$version" ] || { since "$started"; return; }
    [ "$(python3 -c "print(int($(since "$started")) > $limit)")" = False ] || { log "the app never served $version"; return 1; }
    sleep 1
  done
}
# Run a deploy step while the probe requests the app, and record the probe's summary as METRIC.
probed() {
  local metric="$1" version="$2" started; shift 2
  on "rm -f /root/probe-stop; nohup python3 -I /root/deploy-probe.py http://127.0.0.1/ /root/probe-stop $domain > /root/probe.json 2>&1 < /dev/null & echo \$! > /root/probe.pid"
  sleep 3
  started="$(now)"
  "$@"
  serves "$version" 300 >/dev/null
  record "$metric seconds" "$(since "$started")"
  sleep 5
  on "touch /root/probe-stop; while kill -0 \$(cat /root/probe.pid) 2>/dev/null; do sleep 0.2; done"
  local summary
  summary="$(on "cat /root/probe.json")"
  # A crashed or starved probe must fail the run, not read as zero failures.
  jq -e '.requests >= 50' <<< "$summary" >/dev/null || { log "probe output is not a usable summary: $summary"; return 1; }
  record "$metric probe" "$summary"
}

install_dokku() {
  on "wget -nv -O /root/bootstrap.sh https://dokku.com/install/v$dokku_version/bootstrap.sh \
    && DOKKU_TAG=v$dokku_version bash /root/bootstrap.sh"
}
setup_dokku() {
  on "dokku apps:create app && dokku domains:set app $domain && dokku ports:set app http:80:3000 \
    && dokku config:set --no-restart app MSG=$secret"
}
# Dokku deploys by digest, as a CI pipeline that publishes a verified digest would.
deploy_dokku() { on "dokku git:from-image app $registry-$1@$(cat "$tmp/digest-$1")"; }
installed_dokku() { on "dokku version" | grep -Fx "dokku version $dokku_version"; }

install_coolify() {
  on "curl -fsSL https://raw.githubusercontent.com/coollabsio/coolify/v$coolify_version/scripts/install.sh \
    | ROOT_USERNAME=nixkit ROOT_USER_EMAIL=$contact ROOT_USER_PASSWORD=$password AUTOUPDATE=false bash -s $coolify_version"
  for _ in $(seq 120); do on "curl -fsS localhost:8000/api/health" >/dev/null 2>&1 && return; sleep 2; done
  log "Coolify never became healthy"; return 1
}
# Call Coolify's API inside the VM: METHOD PATH [JSON]. The body travels on stdin, so no quoting can break it.
capi() { printf %s "${3:-}" | on "curl -sS --fail-with-body -X $1 -H \"Authorization: Bearer \$(cat /root/.coolify-token)\" \
  -H 'Content-Type: application/json' -H 'Accept: application/json' ${3:+--data-binary @-} http://localhost:8000/api/v1/$2"; }
setup_coolify() {
  # Coolify creates API tokens only in its UI, so enable the API and mint a root token with its console.
  on "docker exec coolify php artisan tinker --execute '\$s = \\App\\Models\\InstanceSettings::get(); \$s->is_api_enabled = true; \$s->save();
    echo \"TOKEN=\" . \\App\\Models\\User::find(0)->createToken(\"nixkit\", [\"root\"], null, 0)->plainTextToken . PHP_EOL;' \
    | sed -n 's/^TOKEN=//p' > /root/.coolify-token && test -s /root/.coolify-token"
  server="$(capi GET servers | jq -er '.[0].uuid')"
  # Validation can report the local server as already validated, so only the proxy's start decides.
  capi POST "servers/$server/validate" >/dev/null || true
  for attempt in $(seq 60); do
    on "docker ps --format '{{.Names}}' | grep -qx coolify-proxy" && break
    [ "$attempt" != 30 ] || capi POST "servers/$server/proxy/restart" >/dev/null || true
    sleep 4
  done
  on "docker ps --format '{{.Names}}' | grep -qx coolify-proxy" || { log "Coolify's proxy never started"; return 1; }
  project="$(capi POST projects '{"name":"nixkit"}' | jq -er .uuid)"
  app="$(capi POST applications/dockerimage "$(jq -nc --arg p "$project" --arg s "$server" --arg i "$registry-v1" --arg d "http://$domain" \
    '{project_uuid:$p, server_uuid:$s, environment_name:"production", name:"app", docker_registry_image_name:$i,
      docker_registry_image_tag:"2h", ports_exposes:"3000", domains:$d, health_check_enabled:true,
      health_check_path:"/health", health_check_port:"3000", instant_deploy:false}')" | jq -er .uuid)"
  capi POST "applications/$app/envs" "$(jq -nc --arg v "$secret" '{key:"MSG", value:$v}')" >/dev/null
}
deploy_coolify() {
  capi PATCH "applications/$app" "$(jq -nc --arg i "$registry-$1" '{docker_registry_image_name:$i, docker_registry_image_tag:"2h"}')" >/dev/null
  local deployment status
  deployment="$(capi POST "deploy?uuid=$app" | jq -er '.deployments[0].deployment_uuid')"
  for _ in $(seq 300); do
    status="$(capi GET "deployments/$deployment" | jq -r .status)"
    case "$status" in finished) return ;; failed|cancelled*) log "deployment $status"; return 1 ;; esac
    sleep 2
  done
  log "deployment still $status"; return 1
}
installed_coolify() { on "docker inspect coolify --format '{{.Config.Image}}'" | grep -E "/coolify:$coolify_version\$"; }

test_tool() {
  tool="$1"
  : > "$tmp/result-$tool"
  # No port forwarding to the Mac: the VMs would compete for ports 80 and 8000, and nothing needs them outside.
  limactl --log-level=warn create --tty=false --name "$run-$tool" --cpus "$vm_cpus" --memory "$vm_memory" \
    --set '.portForwards = [{"guestPortRange": [1, 65535], "ignore": true}]' "template:$vm_template"
  limactl --log-level=warn start --tty=false "$run-$tool"
  on "cloud-init status --wait" >/dev/null || true
  limactl copy "$kit/tests/integration/fixtures/deploy-probe.py" "$run-$tool:/tmp/deploy-probe.py"
  on "install -m 0644 /tmp/deploy-probe.py /root/deploy-probe.py"
  record "vm" "$vm_template, $vm_cpus CPUs, $vm_memory GiB, $(on 'uname -m')"
  record "memory before install MB" "$(mem_mb)"
  record "disk before install MB" "$(disk_mb)"
  started="$(now)"; "install_$tool"; record "install seconds" "$(since "$started")"
  version="$("installed_$tool")" || { log "the installed version is not the pinned one"; return 1; }
  record "installed version" "$version"
  sleep 30
  record "idle memory after install MB" "$(mem_mb)"
  record "disk after install MB" "$(disk_mb)"
  started="$(now)"; "setup_$tool"; "deploy_$tool" v1; serves v1 300 >/dev/null
  record "setup and first deploy seconds" "$(since "$started")"
  test "$(on "curl -fsS -H 'Host: $domain' http://127.0.0.1/" | jq -r .msg)" = "$msg_hash" \
    || { log "the MSG secret did not reach the app"; return 1; }
  record "secret reached app" yes
  record "memory with app MB" "$(mem_mb)"
  local current=v1 next switch
  for switch in $(seq "${SWITCHES:-6}"); do
    if [ "$current" = v1 ]; then next=v2; else next=v1; fi
    probed "switch $switch $current to $next" "$next" "deploy_$tool" "$next"
    current="$next"
  done
  limactl --log-level=warn stop "$run-$tool"
  started="$(now)"; limactl --log-level=warn start --tty=false "$run-$tool"; serves "$current" 600 >/dev/null
  record "serving after VM restart seconds" "$(since "$started")"
  log finished
}

echo "Run $run: building the test image"
registry="ttl.sh/$run"
for version in v1 v2; do
  docker buildx build -q --platform linux/arm64,linux/amd64 --build-arg "VERSION=$version" -t "$registry-$version:2h" --push \
    "$kit/tests/integration/fixtures/deploy-app" >/dev/null
  digest="$(docker buildx imagetools inspect "$registry-$version:2h" --format '{{json .Manifest}}' | jq -er .digest)"
  case "$digest" in sha256:*[!0-9a-f]*|sha256:) echo "unexpected digest from ttl.sh: $digest" >&2; exit 1 ;; sha256:*) ;; *) echo "unexpected digest from ttl.sh: $digest" >&2; exit 1 ;; esac
  [ "${#digest}" = 71 ] || { echo "unexpected digest from ttl.sh: $digest" >&2; exit 1; }
  printf %s "$digest" > "$tmp/digest-$version"
done
# Both values are random and live only in the throwaway VMs, so passing them as arguments there is fine.
secret="$(openssl rand -hex 16)" password="Nix-$(openssl rand -hex 12)-Kit9"
msg_hash="$(printf %s "$secret" | openssl dgst -sha256 -r | cut -c1-12)"
for tool in $tools; do
  test_tool "$tool" > "$tmp/log-$tool" 2>&1 &
  pids="$pids $!"
done
failed=0
for pid in $pids; do wait "$pid" || failed=1; done
for tool in $tools; do
  echo; echo "== $tool"
  [ "$failed" = 0 ] || { echo "-- log"; tail -40 "$tmp/log-$tool"; }
  echo "-- results"; cat "$tmp/result-$tool" 2>/dev/null || echo "(none)"
done
exit "$failed"
