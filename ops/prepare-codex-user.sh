#!/bin/bash
# One-time, administrator-run preparation. Does not switch the live terminal.
set -euo pipefail
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export HOME=/root
test "$(id -u)" -eq 0
repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
stamp=$(date -u +%Y%m%dT%H%M%SZ)
backup="/var/backups/homeos/before-codex-user-$stamp"
install -d -m 0700 "$backup"
tar -czf "$backup/config.tar.gz" /etc/systemd/system /etc/homeos.env /etc/ssh 2>/dev/null
cp -a "$repo/.git/config" "$backup/git-config"
systemctl stop homeos-codex-worker.timer
for attempt in $(seq 1 60); do
    state=$(systemctl show homeos-codex-worker.service -p MainPID --value)
    if [ "$state" = 0 ]; then break; fi
    sleep 1
done
test "$(systemctl show homeos-codex-worker.service -p MainPID --value)" = 0
systemctl start homeos-backup.service
getent group homeos-terminal >/dev/null || groupadd --system homeos-terminal
id homeos-dev >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/homeos-dev --shell /bin/bash --user-group homeos-dev
chmod 0700 /var/lib/homeos-dev
install -d -o homeos-dev -g homeos-dev -m 0700 /var/lib/homeos-dev/.codex /var/lib/homeos-dev/.ssh
install -d -o homeos-dev -g homeos-dev -m 0755 /var/lib/homeos-dev/homeos
if [ ! -f /var/lib/homeos-dev/.codex/auth.json ]; then
    rsync -a --safe-links --exclude=/packages --exclude=/.tmp --exclude=/tmp --exclude=/cache --exclude=/app-server-daemon --exclude=/app-server-control --exclude=/thread-writer-locks --exclude='*.sqlite*' --exclude='*.lock' /root/.codex/ /var/lib/homeos-dev/.codex/
    python3 - <<'PY'
import sqlite3
from pathlib import Path
old=Path('/root/.codex');new=Path('/var/lib/homeos-dev/.codex')
for source in old.glob('*.sqlite'):
    origin=sqlite3.connect(f'file:{source}?mode=ro',uri=True,timeout=30)
    target=sqlite3.connect(new/source.name)
    origin.backup(target)
    if target.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='threads'").fetchone():
        columns={row[1] for row in target.execute('PRAGMA table_info(threads)')}
        if 'rollout_path' in columns:
            target.execute('UPDATE threads SET rollout_path=replace(rollout_path,?,?)',(str(old)+'/',str(new)+'/'))
        if 'cwd' in columns:
            target.execute('UPDATE threads SET cwd=? WHERE cwd=?',('/var/lib/homeos-dev/homeos','/root/homeos'))
    target.commit();target.close();origin.close()
p=new/'config.toml';text=p.read_text()
if '[projects."/var/lib/homeos-dev/homeos"]' not in text:
    p.write_text(text+'\n[projects."/var/lib/homeos-dev/homeos"]\ntrust_level = "trusted"\n')
PY
    chown -hR homeos-dev:homeos-dev /var/lib/homeos-dev/.codex
    chmod 0600 /var/lib/homeos-dev/.codex/auth.json /var/lib/homeos-dev/.codex/config.toml
fi
install -m 0755 "$(readlink -f /root/.local/bin/codex)" /usr/local/bin/codex
bundle=$(dirname -- "$(readlink -f /root/.local/bin/codex)")
for companion in codex-code-mode-host codex-exec-server; do
    test -f "$bundle/$companion"
    install -m 0755 "$bundle/$companion" "/usr/local/bin/$companion"
done
for name in homeos_github homeos_github.pub known_hosts; do
    install -o homeos-dev -g homeos-dev -m 0600 "/root/.ssh/$name" "/var/lib/homeos-dev/.ssh/$name"
done
git config --global --add safe.directory "$repo"
git -C "$repo" config core.sshCommand 'ssh -i /var/lib/homeos-dev/.ssh/homeos_github -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes'
# Detach package-store hard links before granting checkout ownership. Otherwise
# changing an inode's owner could also expose a file in root's package cache.
python3 - "$repo" <<'PY'
import os,shutil,stat,sys,tempfile
from pathlib import Path
count=0
for directory,_,names in os.walk(sys.argv[1],followlinks=False):
    for name in names:
        p=Path(directory)/name;s=p.lstat()
        if stat.S_ISREG(s.st_mode) and s.st_nlink>1:
            fd,tmp=tempfile.mkstemp(prefix='.detach-',dir=directory);os.close(fd)
            try:shutil.copy2(p,tmp);os.replace(tmp,p)
            finally:Path(tmp).unlink(missing_ok=True)
            count+=1
print('Detached shared checkout inodes:',count)
PY
chown -hR homeos-dev:homeos-dev "$repo"
install -d -o root -g root -m 0755 /var/lib/homeos-deploy
install -d -o homeos-dev -g homeos-dev -m 0700 /var/lib/homeos-deploy/incoming /var/lib/homeos-deploy/requests
python3 - <<'PY'
from pathlib import Path
lines=[s for s in Path('/etc/homeos.env').read_text().splitlines() if s.startswith('CODEX_WORKER_TOKEN=')]
if len(lines)!=1:raise SystemExit('Expected one worker token')
p=Path('/etc/homeos-worker.env');p.write_text(lines[0]+'\n');p.chmod(0o600)
PY
echo "Restricted account prepared. Existing terminal remains active. Configuration backup: $backup"
