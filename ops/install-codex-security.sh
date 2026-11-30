#!/bin/bash
# Install trusted helpers after this source has been checked, committed, pushed.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export HOME=/root
test "$(id -u)" -eq 0
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
test -z "$(git -C "$repo" status --porcelain)"
test "$(git -C "$repo" rev-parse HEAD)" = "$(git -C "$repo" ls-remote origin refs/heads/main | cut -f1)"
install -d -o root -g root -m 0755 /usr/local/libexec
install -o root -g root -m 0644 "$repo/ops/activate-release.py" /usr/local/libexec/homeos-activate-release.py
install -o root -g root -m 0644 "$repo/scripts/smoke-release.mjs" /usr/local/libexec/homeos-smoke-release.mjs
install -o root -g root -m 0644 "$repo/ops/check-security-boot.py" /usr/local/libexec/homeos-check-security-boot.py
for name in homeos-deploy.service homeos-deploy.path homeos-security-boot.service; do
    install -o root -g root -m 0644 "$repo/ops/$name" "/etc/systemd/system/$name"
done
systemctl daemon-reload
systemctl enable --now homeos-deploy.path
systemctl enable homeos-security-boot.service
echo 'Limited deployment installer and boot verification installed. Live terminal configuration unchanged.'
