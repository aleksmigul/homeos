#!/bin/bash
set -euo pipefail
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo"
export CI=true
if [ "$(id -un)" != homeos-dev ]; then
    echo 'Deploy as homeos-dev. The root-owned installer activates the prepared release.' >&2
    exit 1
fi
exec 9> /var/lib/homeos-dev/deploy.lock
flock -n 9 || { echo 'Another deployment is already running.' >&2; exit 1; }
test -z "$(git status --porcelain)" || { echo 'Commit and push all release changes before deploying.' >&2; exit 1; }
revision=$(git rev-parse HEAD)
test "$revision" = "$(git ls-remote origin refs/heads/main | cut -f1)" || { echo 'Push this release to GitHub main before deploying.' >&2; exit 1; }
export TMPDIR="$repo/.release/tmp"
mkdir -p "$TMPDIR"
pnpm install --frozen-lockfile --prod=false
pnpm check
pnpm build
prepared=$(mktemp -d "$repo/.release/deploy.XXXXXX")
trap 'rm -rf -- "$prepared"' EXIT
install -d "$prepared/apps/web"
pnpm --filter @homeos/api deploy --prod --legacy "$prepared/apps/api"
# pnpm legacy deployment leaves an unused workspace self-link pointing outside
# the portable release. Keep the installer's escaping/dangling-link checks strict.
self_link="$prepared/apps/api/node_modules/.pnpm/node_modules/@homeos/api"
if [ -L "$self_link" ]; then rm -- "$self_link"; fi
cp -a apps/web/dist "$prepared/apps/web/dist"
node scripts/smoke-release.mjs "$prepared"
incoming=/var/lib/homeos-deploy/incoming
rm -rf -- "$incoming/release.next"
cp -a "$prepared" "$incoming/release.next"
rm -rf -- "$incoming/release"
mv "$incoming/release.next" "$incoming/release"
request=$(node -e 'process.stdout.write(require("crypto").randomBytes(16).toString("hex"))')
node -e 'require("fs").writeFileSync(process.argv[1],JSON.stringify({id:process.argv[2],revision:process.argv[3]}),{mode:0o600})' /var/lib/homeos-deploy/requests/request.next "$request" "$revision"
mv /var/lib/homeos-deploy/requests/request.next /var/lib/homeos-deploy/requests/request.json
for attempt in $(seq 1 300); do
    result=$(node -e 'try{const s=JSON.parse(require("fs").readFileSync("/var/lib/homeos-deploy/status.json"));if(s.id===process.argv[1]&&s.state!=="running"){console.log(s.message);process.exit(s.state==="completed"?0:1)}process.exit(2)}catch{process.exit(2)}' "$request") && { echo "$result"; exit 0; } || code=$?
    if [ "$code" -eq 1 ]; then echo "$result" >&2; exit 1; fi
    sleep 1
done
echo 'Timed out waiting for activation. Inspect homeos-deploy.service.' >&2
exit 1
