#!/bin/bash
# One-time administrator cleanup for the retired queued Dev module.
# Review, commit and push this source before running it; no app or terminal restart.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then
    echo 'Run this cleanup as an administrator; homeos-dev cannot change installed services.' >&2
    exit 1
fi
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
test -z "$(git -C "$repo" status --porcelain)"
test "$(git -C "$repo" rev-parse HEAD)" = "$(git -C "$repo" ls-remote origin refs/heads/main | cut -f1)"

if systemctl cat homeos-codex-worker.timer >/dev/null 2>&1; then
    systemctl disable --now homeos-codex-worker.timer
fi
if systemctl cat homeos-codex-worker.service >/dev/null 2>&1; then
    systemctl stop homeos-codex-worker.service
fi
rm -f -- /etc/systemd/system/homeos-codex-worker.timer \
    /etc/systemd/system/homeos-codex-worker.service \
    /etc/systemd/system/homeos-codex-worker.service.d/10-node-runtime.conf \
    /etc/homeos-worker.env
if [ -d /etc/systemd/system/homeos-codex-worker.service.d ]; then
    rmdir --ignore-fail-on-non-empty /etc/systemd/system/homeos-codex-worker.service.d
fi
# The old installed boot check still expects the retired worker's account.
install -o root -g root -m 0644 "$repo/ops/check-security-boot.py" /usr/local/libexec/homeos-check-security-boot.py
systemctl daemon-reload
systemctl reset-failed homeos-codex-worker.service 2>/dev/null || true
printf '%s\n' 'Queued Dev worker retired. Codex Terminal and the HomeOS agent API are unchanged.'
