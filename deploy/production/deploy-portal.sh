#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo 'Usage: bash deploy/production/deploy-portal.sh [--publish]'
  echo 'Builds committed HEAD in isolation and dry-runs the production portal Worker by default.'
}

publish=false
case "${1-}" in
  '') [[ $# -eq 0 ]] || { usage >&2; exit 2; } ;;
  --publish) [[ $# -eq 1 ]] || { usage >&2; exit 2; }; publish=true ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

fail() { printf '%s\n' "$*" >&2; exit 1; }
root=$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)
revision=$(git -C "$root" rev-parse --verify HEAD)
if [[ -n $(git -C "$root" status --porcelain) ]]; then
  if $publish; then
    fail 'Production publish requires a clean checkout. Commit the intended release first.'
  fi
  echo 'Working tree is dirty; the dry run uses committed HEAD only.' >&2
fi
if $publish && [[ ! ${CLOUDFLARE_ACCOUNT_ID-} =~ ^[[:xdigit:]]{32}$ ]]; then
  fail 'Set CLOUDFLARE_ACCOUNT_ID to the intended production Cloudflare account before publishing.'
fi
command -v pnpm >/dev/null || fail 'Install the repository-pinned pnpm first.'

scratch=$(mktemp -d "${TMPDIR:-/tmp}/highlite-portal-release.XXXXXXXX")
trap 'rm -rf -- "$scratch"' EXIT
git -C "$root" archive "$revision" | tar -xf - -C "$scratch"
cd "$scratch"
# The workspace prepare hook sets Git hooks. Give it a disposable local config,
# not the checkout's config (as a linked worktree would).
git init -q

unset CLOUDFLARE_ENV WRANGLER_CI_OVERRIDE_NAME
unset VITE_CONVEX_URL VITE_CONVEX_SITE_URL VITE_HIGHLITE_TRIAL_ENDPOINT
unset HIGHLITE_ALLOW_MISSING_WASM HIGHLITE_WASM_PACKAGE
export WRANGLER_SEND_METRICS=false
export CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV=false
# Load only the public values from the committed production configuration.
convex_pair=$(node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
const env = parseEnv(readFileSync('deploy/production/portal.env.example', 'utf8'));
const cloud = /^https:\/\/([a-z0-9-]+)\.convex\.cloud$/.exec(env.VITE_CONVEX_URL ?? '');
if (!cloud || env.VITE_CONVEX_SITE_URL !== `https://${cloud[1]}.convex.site`) {
  throw new Error('Expected a matching hosted Convex URL and site URL in portal.env.example');
}
const trial = /^https:\/\/[a-z0-9][a-z0-9.-]*\/compile$/.exec(env.VITE_HIGHLITE_TRIAL_ENDPOINT ?? '');
if (!trial) {
  throw new Error('Expected an exact HTTPS .../compile trial endpoint in portal.env.example');
}
console.log(env.VITE_CONVEX_URL, env.VITE_CONVEX_SITE_URL, env.VITE_HIGHLITE_TRIAL_ENDPOINT);
JS
)
read -r VITE_CONVEX_URL VITE_CONVEX_SITE_URL VITE_HIGHLITE_TRIAL_ENDPOINT <<< "$convex_pair"
export VITE_CONVEX_URL VITE_CONVEX_SITE_URL VITE_HIGHLITE_TRIAL_ENDPOINT

worker=highlite-portal
config=dist/server/wrangler.json
printf 'Building %s from %s (Convex: %s; trial: %s)\n' \
  "$worker" "$revision" "$VITE_CONVEX_URL" "$VITE_HIGHLITE_TRIAL_ENDPOINT"
pnpm install --frozen-lockfile
pnpm --filter '@highlite/sdk...' build
pnpm --filter @highlite/portal build

cd apps/portal
node --input-type=module - "$config" "$worker" <<'JS'
import { readFileSync } from 'node:fs';
const [path, expected] = process.argv.slice(2);
const config = JSON.parse(readFileSync(path, 'utf8'));
if (config.name !== expected || config.account_id || config.route || config.routes?.length) {
  throw new Error('Unexpected Worker name, account override, or routes in the generated config');
}
if (Object.keys(config.vars ?? {}).length) {
  throw new Error('Production bindings are managed outside this build; unexpected generated vars');
}
JS
[[ -s dist/client/embed/v2.js ]] || fail 'Missing production /embed/v2.js.'
[[ -s dist/client/embed/compiler-v2.wasm ]] || fail 'Missing the separate standalone compiler asset.'
[[ ! -e dist/client/embed/v1.js && ! -e dist/client/embed/v1.js.map ]] || fail 'Stale v1 embed assets in the release.'

deploy=(pnpm exec wrangler deploy --config "$config" --keep-vars --experimental-provision=false)
"${deploy[@]}" --dry-run --outdir .wrangler/dry-run
if $publish; then
  # A release updates an existing service; refuse to use this script for first-time setup.
  pnpm exec wrangler deployments list --config "$config" --json >/dev/null
  "${deploy[@]}" --message "portal ${revision:0:12}"
else
  echo 'Dry run complete. Nothing published.'
fi
