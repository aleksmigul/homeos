#!/bin/bash
# Final administrator step, after a successful release and unprivileged preflight.
# Existing running processes retain their settings until the approved reboot.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export HOME=/root
test "$(id -u)" -eq 0
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
test -z "$(git -C "$repo" status --porcelain)"
test "$(git -C "$repo" rev-parse HEAD)" = "$(git -C "$repo" ls-remote origin refs/heads/main | cut -f1)"
for name in homeos-codex-terminal.service homeos-codex-worker.service; do
    install -o root -g root -m 0644 "$repo/ops/$name" "/etc/systemd/system/$name"
done
install -d -m 0755 /etc/systemd/system/homeos.service.d
install -o root -g root -m 0644 "$repo/ops/homeos-api-codex.conf" /etc/systemd/system/homeos.service.d/20-codex-socket.conf
# This override previously referred to the root checkout. The new worker unit
# supplies its unprivileged workspace and the same patched Node runtime itself.
rm -f /etc/systemd/system/homeos-codex-worker.service.d/10-node-runtime.conf
systemctl daemon-reload
systemctl enable homeos-codex-terminal.service homeos-codex-worker.timer
echo 'Restricted services configured for the next boot. Reboot separately after final checks.'
