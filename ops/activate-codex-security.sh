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
install -o root -g root -m 0644 "$repo/ops/homeos-codex-terminal.service" /etc/systemd/system/homeos-codex-terminal.service
install -d -m 0755 /etc/systemd/system/homeos.service.d
install -o root -g root -m 0644 "$repo/ops/homeos-api-codex.conf" /etc/systemd/system/homeos.service.d/20-codex-socket.conf
systemctl daemon-reload
systemctl enable homeos-codex-terminal.service
echo 'Restricted services configured for the next boot. Reboot separately after final checks.'
