#!/usr/bin/env bash
# Reproduce the catalog's "verified" capability evidence end to end, at the versions catalog.json pins.
# Needs network, Docker, Node.js 24+, npm, pnpm, jq and Google Chrome (Lighthouse), and the
# market-research skill installed in this checkout. Not part of CI. The synthetic-monitoring step probes
# the live https://meabeclick.com, so a site change or outage fails that step without a catalog fault.
# The payments step buys a test subscription in the Polar sandbox organization that owns the token.
# Usage: POLAR_ACCESS_TOKEN=<sandbox token> bash tests/integration/capabilities.sh [WORK_DIR]
set -euo pipefail

kit="$(cd "$(dirname "$0")/../.." && pwd)"
catalog="$kit/skills/capabilities/catalog.json"
work="${1:-$(mktemp -d)}"
mkdir -p "$work"
work="$(cd "$work" && pwd)"
pg=nixkit-validate-pg mail=nixkit-validate-mail
gt_pg=nixkit-validate-glitchtip-pg gt_net=nixkit-validate-glitchtip
pg_port=55433 smtp_port=51026 mail_port=58026 app_port=4174 gt_port=58000 error_port=4176
postgres_image=postgres:17-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73
glitchtip_postgres_image=postgres:18-alpine@sha256:0115267ab5a509022df9319c77be365cef335adb71556c75f60f5360ee247e71
meabeclick_commit=03f382072ed19901a1d9c71d327cea0943d767b8
preview_pid="" app_pid="" gt="" listen_pid="" webhook_log="" product=""
# Kept out of the environment, so only the payments step talks to Polar.
polar_token="${POLAR_ACCESS_TOKEN:?set it to a Polar sandbox token}"
unset POLAR_ACCESS_TOKEN

# The pinned version or install command of a cataloged tool, so the checks cannot drift from the claims.
tool() { jq -er --arg name "$1" --arg field "$2" 'first(.capabilities[].tools[] | select(.name == $name) | .[$field])' "$catalog"; }
v() { tool "$1" version; }
installed() { npm ls "$1" --depth=0 --json | jq -r --arg p "$1" '.dependencies[$p].version'; }
# Fail unless the app resolved an npm package at the cataloged version.
npm_pinned() { test "$(installed "$1")" = "$(v "$1")"; }
# The same for a package that a cataloged tool's install line pins next to it: TOOL PACKAGE.
companion_pinned() { test "$2@$(installed "$2")" = "$(tool "$1" install | tr ' ' '\n' | grep "^$2@")"; }
browser="npx --yes agent-browser@$(v agent-browser)"
polar() { POLAR_ACCESS_TOKEN="$polar_token" POLAR_ENVIRONMENT=sandbox "$polar_cli" "$@"; }

# Preflight: fail before the long run when a prerequisite is missing.
for command in docker node npm pnpm jq curl git python3 openssl; do
  command -v "$command" >/dev/null || { echo "missing prerequisite: $command" >&2; exit 1; }
done
[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 24 ] || { echo "Node.js 24 or newer is required" >&2; exit 1; }
docker info >/dev/null 2>&1 || { echo "Docker is not running" >&2; exit 1; }
scripts="$kit/.agents/skills/market-research/scripts"
[ -d "$scripts" ] || { echo "market-research is not installed: run ./install.sh --skills --skill market-research --apply first" >&2; exit 1; }
polar_cli="$(npx --yes "--package=@polar-sh/cli@$(v "Polar CLI")" -c 'command -v polar')"
polar products list --json >/dev/null || { echo "POLAR_ACCESS_TOKEN is not a working Polar sandbox token" >&2; exit 1; }

cleanup() {
  [ -n "$preview_pid" ] && kill "$preview_pid" 2>/dev/null || true
  [ -n "$app_pid" ] && kill "$app_pid" 2>/dev/null || true
  [ -n "$listen_pid" ] && kill "$listen_pid" 2>/dev/null || true
  rm -f "$webhook_log"
  [ -z "$product" ] || polar products update "$product" --is-archived --confirm >/dev/null || echo "archive Polar sandbox product $product by hand" >&2
  $browser close >/dev/null 2>&1 || true
  docker rm -fv "$pg" "$mail" "$gt_pg" $gt >/dev/null 2>&1 || true
  docker network rm "$gt_net" >/dev/null 2>&1 || true
}
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }
psql_app() { docker exec "$pg" psql -U postgres -d app -Atc "$1"; }

step "Services: Postgres 17, Mailpit $(v Mailpit)"
cleanup
docker run -d --name "$pg" -e POSTGRES_PASSWORD=localonly -e POSTGRES_DB=app -p "$pg_port:5432" "$postgres_image" >/dev/null
docker run -d --name "$mail" -p "$smtp_port:1025" -p "$mail_port:8025" "axllent/mailpit:v$(v Mailpit)" >/dev/null
until docker exec "$pg" pg_isready -U postgres -d app >/dev/null 2>&1; do sleep 1; done

step "saas-starter and auth-onboarding: sv $(v sv) with Drizzle, Better Auth, Playwright and adapter-node"
cd "$work"
rm -rf app
# Run the catalog's own lines, as `capability.mjs install launch-saas` prints them.
# The sv line scaffolds the app and leaves the shell in it; the npm pins hold sv's range-resolved add-ons.
export npm_config_yes=true
line="$(tool sv usage)"; eval "$line"
for name in better-auth @playwright/test drizzle-kit @polar-sh/better-auth nodemailer; do line="$(tool "$name" install)"; eval "$line"; done
npm_pinned better-auth
npm_pinned @playwright/test
npm_pinned drizzle-kit
npm_pinned @polar-sh/better-auth
npm_pinned nodemailer
companion_pinned drizzle-kit drizzle-orm
companion_pinned @polar-sh/better-auth @polar-sh/sdk
companion_pinned @polar-sh/better-auth zod
cat > .env <<EOF
DATABASE_URL="postgres://postgres:localonly@localhost:$pg_port/app"
ORIGIN="http://localhost:$app_port"
BETTER_AUTH_SECRET="$(openssl rand -base64 32)"
EOF
cp "$kit/tests/integration/fixtures/auth.ts" "$kit/tests/integration/fixtures/billing.ts" src/lib/server/
cp "$kit/tests/integration/fixtures/billing.schema.ts" src/lib/server/db/
echo "export * from './billing.schema';" >> src/lib/server/db/schema.ts
cp "$kit/tests/integration/fixtures/auth-flow.e2e.ts" src/routes/auth-flow.e2e.ts
# The sed and the agent-browser selectors below target the sv 1.7.1 templates and Better Auth demo pages.
sed -i.bak "s/port: 4173/port: $app_port/; s/npm run preview'/npm run preview -- --port $app_port'/" playwright.config.ts

step "database-migrations: drizzle-kit generate and migrate"
# npm install prunes SvelteKit's generated node_modules/$app/tsconfig, which the auth CLI needs.
npx svelte-kit sync
npm run auth:schema
npm run db:generate
npm run db:migrate
test "$(psql_app "select count(*) from drizzle.__drizzle_migrations")" = 1

step "critical-flow-tests: Playwright sign-up, sign-in and refused password"
npx playwright install chromium
SMTP_URL="smtp://localhost:$smtp_port" npx playwright test --reporter=line

step "payments: a Polar $(v @polar-sh/better-auth) sandbox subscription opens and closes a gated route"
mkdir -p src/routes/pro
cp "$kit/tests/integration/fixtures/pro-route.server.ts" src/routes/pro/+server.ts
cp "$kit/tests/integration/fixtures/payments-flow.e2e.ts" src/routes/payments-flow.e2e.ts
created="$(polar products create --json --name "NixKit validate" --recurring-interval month \
  --prices '[{"amount_type":"fixed","price_amount":1900,"price_currency":"usd"},{"amount_type":"fixed","price_amount":6900,"price_currency":"ils"}]')"
product="$(jq -er .id <<<"$created")"
jq -e '[.prices[].price_currency] | sort == ["ils", "usd"]' <<<"$created" >/dev/null
webhook_secret="$(polar webhook listen --print-secret)"
# Outside WORK_DIR, because the log shows the webhook secret.
webhook_log="$(mktemp)"
# Not through polar(), because killing the shell that runs a function would leave the listener running.
POLAR_ACCESS_TOKEN="$polar_token" POLAR_ENVIRONMENT=sandbox "$polar_cli" webhook listen \
  "http://localhost:$app_port/api/auth/polar/webhooks" >"$webhook_log" 2>&1 &
listen_pid=$!
for _ in $(seq 30); do grep -q Connected "$webhook_log" && break; sleep 1; done
grep -q Connected "$webhook_log"
POLAR_ACCESS_TOKEN="$polar_token" POLAR_WEBHOOK_SECRET="$webhook_secret" POLAR_PRODUCT_ID="$product" \
  SMTP_URL="smtp://localhost:$smtp_port" npx playwright test payments-flow --reporter=line
kill "$listen_pid"; listen_pid=""

step "transactional-email and browser-acceptance: verification mail through nodemailer to Mailpit, driven by agent-browser"
# Start vite directly, not through npm, so cleanup stops the process that holds the port.
SMTP_URL="smtp://localhost:$smtp_port" node node_modules/vite/bin/vite.js preview --port "$app_port" >preview.log 2>&1 &
preview_pid=$!
until curl -sf "localhost:$app_port" >/dev/null; do sleep 1; done
email="verify-$(date +%s)@example.test"
$browser open "http://localhost:$app_port/demo/better-auth/login"
$browser fill 'input[name=email]' "$email"
$browser fill 'input[name=password]' "verification passphrase"
$browser fill 'input[name=name]' "Verify Me"
$browser find role button click --name Register
$browser wait --text "Hi, Verify Me!"
$browser set viewport 390 844
$browser screenshot "$work/acceptance-phone.png"
sleep 2
message="$(curl -s "localhost:$mail_port/api/v1/search?query=to:$email" | jq -r '.messages[0].ID')"
link="$(curl -s "localhost:$mail_port/api/v1/message/$message" | jq -r .Text | grep -o 'http[^ ]*')"
test "$(psql_app "select email_verified from \"user\" where email='$email'")" = f
$browser open "$link"
sleep 2
test "$(psql_app "select email_verified from \"user\" where email='$email'")" = t
echo "email verified through the mailed link"

step "database-migrations: restic $(v restic) backup, refused failed dump, restore"
docker exec "$pg" apk add -q curl
docker exec "$pg" sh -euc "$(tool restic install)"
docker exec "$pg" restic version | grep -q "^restic $(v restic) "
docker exec -e RESTIC_PASSWORD=localonly "$pg" sh -euc '
  restic -r /tmp/repo init -q
  restic -r /tmp/repo backup -q --stdin-from-command --stdin-filename app.dump -- pg_dump -U postgres -Fc app
  if restic -r /tmp/repo backup -q --stdin-from-command --stdin-filename app.dump -- pg_dump -U postgres -Fc missing; then
    echo "a failed dump was saved" >&2; exit 1
  fi
  test "$(restic -r /tmp/repo snapshots --json | grep -o "\"id\"" | wc -l)" -eq 1
  createdb -U postgres restored
  restic -r /tmp/repo dump latest app.dump | pg_restore -U postgres -d restored --no-owner
  test "$(psql -U postgres -d restored -Atc "select count(*) from \"user\"")" -ge 2'
echo "restored users and refused the failed dump"

step "security-audit: gitleaks $(v gitleaks), Semgrep $(v Semgrep), OSV-Scanner $(v OSV-Scanner)"
git init -q && git add -A && git -c user.name=validate -c user.email=validate@example.test commit -qm init
# Run the catalog's own usage lines, so a changed catalog command is what gets exercised.
# Capture each line first: a failed lookup inside eval "$(...)" would be ignored by set -e.
line="$(tool gitleaks usage)"; eval "$line"
line="$(tool Semgrep usage)"; eval "$line"
line="$(tool OSV-Scanner usage)"
# Exit 1 means vulnerabilities were found; any other failure is a scanner error. The starter is expected
# to report exactly the esbuild dev-server advisory that drizzle-kit pulls in.
osv=0
eval "$line" || osv=$?
[ "$osv" -le 1 ] || exit "$osv"
test "$(jq -r '[.results[].packages[].vulnerabilities[].id] | unique | join(",")' osv.json)" = GHSA-67mh-4wv8-2f99
echo "OSV-Scanner found only the expected esbuild advisory"

step "seo: Lighthouse $(v Lighthouse) against the starter"
URL="http://localhost:$app_port/"
line="$(tool Lighthouse usage)"; eval "$line"
jq -r '"seo=\(.categories.seo.score) performance=\(.categories.performance.score)"' lighthouse.json
# The bare starter scores SEO 0.82 (no title or meta description); fail on a broken run, not on that gap.
jq -e '.categories.seo.score >= 0.8 and .categories.performance.score >= 0.9' lighthouse.json >/dev/null

dotenvx="npx --yes @dotenvx/dotenvx@$(v dotenvx)"
step "deployment: dotenvx $(v dotenvx) encrypts and decrypts an environment file"
printf 'API_TOKEN="not-a-real-token"\n' > .env.production
$dotenvx encrypt -f .env.production
test "$($dotenvx run -q -f .env.production -- node -p 'process.env.API_TOKEN')" = not-a-real-token
mv .env.keys "$work/env.keys"
without_key="$($dotenvx run -q -f .env.production -- node -p 'process.env.API_TOKEN' 2>/dev/null)"
case "$without_key" in encrypted:*) ;; *) echo "decrypted without the key" >&2; exit 1 ;; esac
echo "decrypts only with the key"

step "error-tracking: @sentry/sveltekit $(v @sentry/sveltekit) reports a server error to GlitchTip $(v GlitchTip)"
# After the scanners and Lighthouse, so the SDK changes neither the audited lockfile nor the measured build.
docker network create "$gt_net" >/dev/null
docker run -d --name "$gt_pg" --network "$gt_net" -e POSTGRES_PASSWORD=localonly -e POSTGRES_DB=glitchtip \
  "$glitchtip_postgres_image" -c max_locks_per_transaction=512 >/dev/null
# Over TCP, so the check skips the socket-only server the image runs during initialization.
for _ in $(seq 60); do docker exec "$gt_pg" pg_isready -h 127.0.0.1 -U postgres -d glitchtip >/dev/null 2>&1 && break; sleep 1; done
docker exec "$gt_pg" pg_isready -h 127.0.0.1 -U postgres -d glitchtip >/dev/null
DATABASE_URL="postgres://postgres:localonly@$gt_pg:5432/glitchtip" GLITCHTIP_SECRET_KEY="$(openssl rand -hex 32)"
GLITCHTIP_DOMAIN="http://localhost:$gt_port" GLITCHTIP_PORT="$gt_port"
DEFAULT_FROM_EMAIL=glitchtip@example.test EMAIL_URL=consolemail://
# The catalog's own line, joined to the network that reaches its Postgres.
line="$(tool GlitchTip usage)"
gt="$(eval "${line/docker run -d/docker run -d --network $gt_net}")"
for _ in $(seq 120); do curl -sf "localhost:$gt_port/api/0/" >/dev/null && break; sleep 1; done
curl -sf "localhost:$gt_port/api/0/" >/dev/null
docker exec -e DJANGO_SUPERUSER_EMAIL=admin@example.test -e DJANGO_SUPERUSER_PASSWORD="$(openssl rand -hex 16)" \
  "$gt" ./manage.py createsuperuser --noinput >/dev/null
# GlitchTip allows sign-up while it has no user; the catalog line closes it once the first one exists.
curl -sf "localhost:$gt_port/api/settings/" | jq -e '.enableUserRegistration == false' >/dev/null
# A throwaway API token from Django's shell stands in for a person creating the project in the UI.
token="$(docker exec "$gt" ./manage.py shell -c '
from apps.users.models import User
from apps.api_tokens.models import APIToken
token = APIToken.objects.create(user=User.objects.get(email="admin@example.test"), label="validate")
token.add_permissions(["org:admin", "team:admin", "project:admin", "event:read"])
print(token.token)' 2>/dev/null | tail -1)"
gt_api() { curl -s --fail-with-body -H "Authorization: Bearer $token" -H 'Content-Type: application/json' "$@"; }
gt_api -X POST "localhost:$gt_port/api/0/organizations/" -d '{"name":"validate"}' >/dev/null
gt_api -X POST "localhost:$gt_port/api/0/organizations/validate/teams/" -d '{"slug":"app"}' >/dev/null
gt_api -X POST "localhost:$gt_port/api/0/teams/validate/app/projects/" -d '{"name":"app","platform":"javascript-sveltekit"}' >/dev/null
dsn="$(gt_api "localhost:$gt_port/api/0/projects/validate/app/keys/" | jq -er '.[0].dsn.public')"
issues() { gt_api "localhost:$gt_port/api/0/projects/validate/app/issues/"; }

cd "$work/app"
line="$(tool @sentry/sveltekit install)"; eval "$line"
npm_pinned @sentry/sveltekit
cp "$kit/tests/integration/fixtures/instrumentation.server.ts" src/instrumentation.server.ts
cp "$kit/tests/integration/fixtures/hooks.server.ts" src/hooks.server.ts
mkdir -p src/routes/error-check
cp "$kit/tests/integration/fixtures/error-route.server.ts" src/routes/error-check/+server.ts
npm run build >build.log 2>&1
# Start the built server with the given environment and request the failing route; stop_app ends it.
fail_once() {
  env "$@" PORT="$error_port" ORIGIN="http://localhost:$error_port" node --env-file=.env build >>error-app.log 2>&1 &
  app_pid=$!
  for _ in $(seq 30); do curl -s -o /dev/null "localhost:$error_port" && break; sleep 1; done
  test "$(curl -s -o /dev/null -w '%{http_code}' "localhost:$error_port/error-check")" = 500
}
stop_app() { kill "$app_pid"; wait "$app_pid" 2>/dev/null || true; app_pid=""; }
# Total events across the project's issues.
events() { issues | jq '[.[].count | tonumber] | add // 0'; }
fail_once SENTRY_DSN="$dsn"
# Keep the app up until the event arrives, so its send is not cut short, and time the arrival.
sent=$SECONDS
while [ "$(events)" != 1 ] && [ $((SECONDS - sent)) -lt 60 ]; do sleep 1; done
latency=$((SECONDS - sent))
stop_app
test "$(events)" = 1
issue="$(issues | jq -er '.[] | select(.title == "Error: nixkit error-tracking check") | .id')"
gt_api "localhost:$gt_port/api/0/issues/$issue/events/latest/" | jq -e --arg url "http://localhost:$error_port/error-check" '
  ([.tags[] | select(.key == "environment") | .value] == ["production"])
  and ([.entries[] | select(.type == "request") | .data.url] == [$url])
  and ([.entries[] | select(.type == "exception") | .data.values[0].stacktrace.frames[-1]
        | select(.filename == "app:///src/routes/error-check/+server.ts" and .function == "GET")] | length == 1)' >/dev/null
# Without a DSN the same failure must add no event, against a backend that just proved it ingests one.
# Wait three times the measured arrival time, and at least 30 seconds, before concluding nothing came.
fail_once SENTRY_DSN=
sleep $((latency * 3 > 30 ? latency * 3 : 30))
stop_app
test "$(events)" = 1
echo "GlitchTip recorded the route error with its frame; nothing was sent without a DSN"

step "saas-starter: next-forge $(v next-forge) scaffold and workspace tests"
cd "$work"
rm -rf nf
npx --yes "next-forge@$(v next-forge)" init --name nf --package-manager pnpm --disable-git
(cd nf && pnpm turbo run test)

step "market-research and customer-discovery: bundled sizing and sample-size scripts"
python3 -I "$scripts/market_sizer.py" --sample --method both --output json | grep -q 'TRIANGULATION'
python3 -I "$scripts/sample_size_planner.py" --population 20000 --confidence 0.95 --moe 0.05 --output json | grep -q '"n_with_fpc": 377'
echo "sizer flags divergence; planner returns 377"

step "synthetic-monitoring: MeaBeclick's public monitor against production and Supercheck $(v "Supercheck CLI") validation"
rm -rf meabeclick
git init -q meabeclick
git -C meabeclick fetch -q --depth 1 https://github.com/its-nix/meabeclick "$meabeclick_commit"
git -C meabeclick checkout -q FETCH_HEAD
mkdir -p app/monitor
cp meabeclick/monitoring/supercheck/public.pw.ts meabeclick/monitoring/supercheck/playwright.config.mjs app/monitor/
(cd app && npx playwright test --config monitor/playwright.config.mjs --reporter=line)
(cd meabeclick && npx --yes "--package=@supercheck/cli@$(v "Supercheck CLI")" supercheck config validate --offline)

step "All verified capability checks passed. Evidence: $work"
