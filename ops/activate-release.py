#!/usr/bin/python3
"""Root-owned installer. Never execute workspace scripts or package code as root."""
import fcntl
import json
import os
from pathlib import Path
import pwd
import re
import shutil
import stat
import subprocess
import tempfile
import time
import urllib.request

QUEUE = Path('/var/lib/homeos-deploy')
SOURCE = QUEUE / 'incoming/release'
LIVE = Path('/srv/homeos/apps')
ACCOUNT = 'homeos-dev'


def run(*args, **kwargs):
    return subprocess.run(args, check=True, timeout=120, **kwargs)


def health():
    try:
        with urllib.request.urlopen('http://127.0.0.1:4000/api/health', timeout=2) as r:
            return json.load(r).get('ok') is True
    except Exception:
        return False


def freeze(root, owner_uid=0, owner_gid=0, allowed_links=None):
    # Use directory descriptors and O_NOFOLLOW: a changing input tree must never
    # make privileged chmod/chown operations follow a symlink outside the release.
    os.chown(root, owner_uid, owner_gid)
    os.chmod(root, 0o700)
    allowed_links = allowed_links or root
    for base, dirs, files, directory in os.fwalk(root, follow_symlinks=False):
        for name in files + dirs:
            info = os.stat(name, dir_fd=directory, follow_symlinks=False)
            if stat.S_ISLNK(info.st_mode):
                if os.path.isabs(os.readlink(name, dir_fd=directory)):
                    raise ValueError('Release contains an absolute symlink')
                target = (Path(base) / name).resolve(strict=True)
                if not target.is_relative_to(allowed_links):
                    raise ValueError('Release contains a symlink outside its directory')
                os.chown(name, owner_uid, owner_gid, dir_fd=directory, follow_symlinks=False)
                continue
            if not (stat.S_ISREG(info.st_mode) or stat.S_ISDIR(info.st_mode)):
                raise ValueError('Release contains a special file')
            fd = os.open(name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory)
            try:
                mode = os.fstat(fd).st_mode
                if not (stat.S_ISREG(mode) or stat.S_ISDIR(mode)):
                    raise ValueError('Release changed during validation')
                os.fchown(fd, owner_uid, owner_gid)
                os.fchmod(fd, 0o755 if stat.S_ISDIR(mode) else 0o644)
            finally:
                os.close(fd)
    os.chmod(root, 0o755)


def status(request, state, message):
    temporary = QUEUE / 'status.tmp'
    temporary.write_text(json.dumps({'id': request.get('id'), 'revision': request.get('revision'), 'state': state, 'message': message}) + '\n')
    temporary.chmod(0o644)
    temporary.replace(QUEUE / 'status.json')


def validate_request(request):
    if not isinstance(request, dict):
        raise ValueError('Invalid deployment request')
    revision = request.get('revision', '')
    identifier = request.get('id', '')
    if not isinstance(revision, str) or not isinstance(identifier, str) or not re.fullmatch(r'[0-9a-f]{40}', revision) or not re.fullmatch(r'[0-9a-f]{32}', identifier):
        raise ValueError('Invalid deployment request')
    return request


def activate(request):
    validate_request(request)
    revision = request['revision']
    # Public, fixed repository; the privileged process never uses Git credentials
    # or executes Git configuration/hooks supplied by the coding account.
    url = 'https://api.github.com/repos/aleksmigul/homeos/commits/main'
    with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'homeos-release-installer'}), timeout=20) as response:
        if json.load(response)['sha'] != revision:
            raise ValueError('Release commit must be pushed to GitHub main before activation')
    if not SOURCE.is_dir() or SOURCE.is_symlink():
        raise ValueError('No prepared release')
    stage = Path(tempfile.mkdtemp(prefix='homeos.next.', dir='/srv'))
    previous = Path('/srv/homeos/apps.previous.' + time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '.' + request['id'])
    moved = False
    activated = False
    try:
        account = pwd.getpwnam(ACCOUNT)
        os.chown(stage, account.pw_uid, account.pw_gid)
        # Copy as the unprivileged account: malicious links cannot disclose files
        # that root alone can read. Package smoke checks also run unprivileged.
        run('/usr/sbin/runuser', '-u', ACCOUNT, '--', '/bin/cp', '-a', '--', str(SOURCE) + '/.', str(stage))
        for relative in ('apps', 'apps/api', 'apps/web'):
            if (stage / relative).is_symlink() or not (stage / relative).is_dir():
                raise ValueError('Application directories must be real directories')
        for relative in ('apps/api/dist/server.js', 'apps/api/node_modules', 'apps/web/dist/index.html'):
            if not (stage / relative).exists():
                raise ValueError('Incomplete release: ' + relative)
        # Read input metadata as its owner, never through root's read permissions.
        metadata = subprocess.check_output(['/usr/sbin/runuser', '-u', ACCOUNT, '--', '/usr/bin/python3', '-c',
            'import sys;sys.stdout.buffer.write(open(sys.argv[1],"rb").read(8193))',
            str(stage / 'apps/web/dist/version.json')], timeout=10, text=True)
        version = json.loads(metadata)
        if version.get('commit') != revision:
            raise ValueError('Prepared release does not match requested commit')
        run('/usr/sbin/runuser', '-u', ACCOUNT, '--', '/usr/local/bin/node', '/usr/local/libexec/homeos-smoke-release.mjs', str(stage))
        freeze(stage, allowed_links=stage / 'apps')
        run('/usr/bin/systemctl', 'start', 'homeos-backup.service')
        run('/usr/bin/systemctl', 'stop', 'homeos.service')
        LIVE.rename(previous)
        moved = True
        (stage / 'apps').rename(LIVE)
        activated = True
        run('/usr/bin/systemctl', 'start', 'homeos.service')
        # A bootstrap migration may still have the old root bridge running. Its
        # replacement starts at the planned reboot, after this session finishes.
        bridge_user = subprocess.check_output(['/usr/bin/systemctl', 'show', 'homeos-codex-terminal.service', '-p', 'User', '--value'], text=True).strip()
        bridge_pid = subprocess.check_output(['/usr/bin/systemctl', 'show', 'homeos-codex-terminal.service', '-p', 'MainPID', '--value'], text=True).strip()
        uid = Path('/proc/' + bridge_pid + '/status')
        running_as_root = uid.exists() and re.search(r'^Uid:\s+0\s', uid.read_text(), re.M)
        if bridge_user == ACCOUNT and not running_as_root:
            run('/usr/bin/systemctl', 'try-restart', 'homeos-codex-terminal.service')
        for _ in range(30):
            if health():
                return 'Activated ' + revision + '; previous application: ' + str(previous)
            time.sleep(1)
        raise RuntimeError('Live health check failed')
    except Exception:
        if moved:
            run('/usr/bin/systemctl', 'stop', 'homeos.service')
            if activated and os.path.lexists(LIVE):
                LIVE.rename(Path(str(previous) + '.failed'))
            previous.rename(LIVE)
            run('/usr/bin/systemctl', 'start', 'homeos.service')
        raise
    finally:
        shutil.rmtree(stage, ignore_errors=True)


if __name__ == '__main__':
    with open('/run/homeos-deploy/install.lock', 'w') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        request = {}
        try:
            marker = QUEUE / 'requests/request.json'
            fd = os.open(marker, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
            try:
                info = os.fstat(fd)
                if not stat.S_ISREG(info.st_mode) or info.st_uid != pwd.getpwnam(ACCOUNT).pw_uid or info.st_size > 1024:
                    raise ValueError('Invalid request file')
                request = validate_request(json.loads(os.read(fd, 1025)))
            finally:
                os.close(fd)
                marker.unlink(missing_ok=True)
            status(request, 'running', 'Validating prepared release')
            status(request, 'completed', activate(request))
        except Exception as error:
            status(request, 'failed', str(error))
            raise
