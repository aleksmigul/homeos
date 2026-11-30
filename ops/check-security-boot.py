#!/usr/bin/python3
"""Record post-boot health without restoring privileged developer access."""
import datetime
import http.client
import json
import os
from pathlib import Path
import pwd
import socket
import subprocess
import time
import urllib.request


def check():
    checks = {}
    try:
        with urllib.request.urlopen('http://127.0.0.1:4000/api/health', timeout=3) as r:
            checks['app'] = json.load(r).get('ok') is True
    except Exception:
        checks['app'] = False
    try:
        with urllib.request.urlopen('https://os.theannexation.fun/api/health', timeout=5) as r:
            checks['https'] = json.load(r).get('ok') is True
    except Exception:
        checks['https'] = False
    try:
        connection = http.client.HTTPConnection('localhost', timeout=3)
        connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.sock.settimeout(3)
        connection.sock.connect('/run/homeos-terminal/bridge.sock')
        connection.request('GET', '/sessions')
        response = connection.getresponse()
        checks['terminal'] = response.status == 200 and isinstance(json.load(response)['sessions'], list)
        connection.close()
    except Exception:
        checks['terminal'] = False
    for unit in ('homeos-codex-terminal.service', 'homeos-codex-worker.service'):
        user = subprocess.check_output(['systemctl', 'show', unit, '-p', 'User', '--value'], text=True).strip()
        checks[unit + '_account'] = user == 'homeos-dev'
    pid = subprocess.check_output(['systemctl', 'show', 'homeos-codex-terminal.service', '-p', 'MainPID', '--value'], text=True).strip()
    checks['terminal_process_unprivileged'] = pid != '0' and Path('/proc/' + pid).stat().st_uid == pwd.getpwnam('homeos-dev').pw_uid
    result = subprocess.run(['runuser', '-u', 'homeos-dev', '--', 'env', 'HOME=/var/lib/homeos-dev', 'CODEX_HOME=/var/lib/homeos-dev/.codex', '/usr/local/bin/codex', 'login', 'status'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=20)
    checks['codex_login'] = result.returncode == 0
    checks['kernel_updated'] = not Path('/var/run/reboot-required').exists()
    return checks


if __name__ == '__main__':
    checks = {}
    for attempt in range(10):
        try:
            checks = check()
            if all(checks.values()): break
        except Exception as error:
            checks = {'verification_error': type(error).__name__}
        time.sleep(5)
    report = {'checked_at': datetime.datetime.now(datetime.timezone.utc).isoformat(), 'kernel': os.uname().release, 'ok': bool(checks) and all(value is True for value in checks.values()), 'checks': checks}
    target = Path('/var/lib/homeos-deploy/boot-check.json')
    target.write_text(json.dumps(report, indent=2)+'\n');target.chmod(0o644)
    print(json.dumps(report))
    raise SystemExit(0 if report['ok'] else 1)
