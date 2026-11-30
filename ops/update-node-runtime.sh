#!/bin/bash
# Install the patched Node 22 runtime without replacing Ubuntu-owned files.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo 'Run this installer as root.' >&2; exit 1; fi
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
version=22.23.5
archive="node-v$version-linux-x64.tar.xz"
expected=cdeb8670a0c81f51b4dc4ac61919f9b1ad917b304bf8221eb939570663d240f8
temporary=$(mktemp -d)
trap 'rm -rf -- "$temporary"' EXIT
if [ "$#" -gt 0 ]; then
    cp -- "$1" "$temporary/$archive"
else
    curl --fail --silent --show-error --location --proto '=https' --max-time 120 "https://nodejs.org/dist/v$version/$archive" --output "$temporary/$archive"
fi
printf '%s  %s\n' "$expected" "$temporary/$archive" | sha256sum --check --status
tar -xJf "$temporary/$archive" -C "$temporary" --no-same-owner
test "$("$temporary/node-v$version-linux-x64/bin/node" --version)" = "v$version"
install -d -m 0755 /usr/local/lib/nodejs
if [ ! -e "/usr/local/lib/nodejs/node-v$version-linux-x64" ]; then
    mv "$temporary/node-v$version-linux-x64" /usr/local/lib/nodejs/
fi
ln -sfn "/usr/local/lib/nodejs/node-v$version-linux-x64/bin/node" /usr/local/bin/node
for service in homeos homeos-codex-terminal homeos-codex-worker; do
    case "$service" in
        homeos) entry=/srv/homeos/apps/api/dist/server.js ;;
        homeos-codex-terminal) entry=/srv/homeos/apps/api/dist/codexTerminalBridge.js ;;
        homeos-codex-worker)
            if [ "$(systemctl show homeos-codex-worker.service -p User --value)" = homeos-dev ]; then
                entry=/var/lib/homeos-dev/homeos/scripts/codex-worker.mjs
            else
                entry=/root/homeos/scripts/codex-worker.mjs
            fi ;;
    esac
    install -d -m 0755 "/etc/systemd/system/$service.service.d"
    printf '[Service]\nExecStart=\nExecStart=/usr/local/bin/node %s\n' "$entry" > "/etc/systemd/system/$service.service.d/10-node-runtime.conf"
    chmod 0644 "/etc/systemd/system/$service.service.d/10-node-runtime.conf"
done
systemctl daemon-reload
/usr/local/bin/node --version
echo 'Runtime installed. Restart application services or deploy to activate it.'
