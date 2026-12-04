# HomeOS operations

The production application runs from `/srv/homeos`; the mutable database is
stored separately at `/var/lib/homeos/homeos.db`. Do not develop directly in
`/srv/homeos` or run the application as root.

Production configuration in `/etc/homeos.env` includes Google authentication
and the self-hosted Travel email integration: `TRAVEL_MAIL_PATH` and
`TRAVEL_INBOX_ADDRESS`. Postfix accepts the travel address on TCP port 25 and
queues messages under `/var/lib/homeos/travel-mail` for the API to import.
The alternative Resend integration uses `RESEND_API_KEY` and
`RESEND_WEBHOOK_SECRET` with `email.received` events delivered to
`https://os.theannexation.fun/api/webhooks/resend`.
See [Travel inbox setup](travel-inbox.md) for the account, DNS, configuration,
and end-to-end verification steps.

## Deploy

Coding services run as `homeos-dev`. Their workspace at
`/var/lib/homeos-dev/homeos` is a bind mount of the checkout at `/root/homeos`.
The services hide the rest of `/root`. This account has no SSH login or sudo.
Run deployment inside that development environment:

```bash
scripts/deploy-homeos.sh
```

This requires a clean checkout already pushed to GitHub main. It installs locked
dependencies, checks, builds and smoke-tests without root, then submits a release
through `/var/lib/homeos-deploy/requests`. `homeos-deploy.path` activates the fixed
root-owned installer. That installer checks the published commit, copies and
smoke-tests as `homeos-dev`, rejects escaping links and special files, strips
special permissions, takes a fresh backup, and activates the app. Root never
executes package or workspace code. Failed activation restores the previous app.
Previous app files remain under `/srv/homeos/apps.previous.*` for rollback.
`ops/deploy.sh` delegates to this workflow.

The installed helpers under `/usr/local/libexec` and the service units are outside
developer write access. Updating those requires a separate administrator action
after reviewing and pushing their source. The developer account cannot launch
arbitrary root services or use sudo.

The system configuration templates are:

- `ops/homeos.service`
- `ops/nginx-homeos.conf`
- `ops/homeos-backup.service` and `ops/homeos-backup.timer`

After changing a template, validate it and deliberately install it under `/etc`.

## Security updates

Ubuntu automatic security updates are enabled, but required reboots must also be
scheduled. Check `/var/run/reboot-required`, pending APT updates, backup freshness,
and service health during maintenance. Verify recovery access before changing SSH
authentication. Password access must not be disabled until a replacement login
has been tested.

The Ubuntu Universe Node package can lag upstream security releases. Install the
pinned, checksum-verified Node 22 security runtime with:

```bash
sudo ops/update-node-runtime.sh
```

This installs Node under `/usr/local/lib/nodejs`, keeps Ubuntu's `/usr/bin/node`
intact, and installs systemd overrides for the API and terminal bridge.
Deploy or restart those services to activate it. Future Node security updates
require updating the pinned version and official archive checksum in this script
after testing. Dependency updates must pass checks, API/web tests, and the packaged
startup smoke check, and be committed and pushed before deployment.

Coding services have no capabilities or privilege gains. The API accesses the
terminal socket through `homeos-terminal`, but cannot read the coding account's
private home. Production secrets stay in `/etc/homeos.env`. The independent
agent module API uses `HOMEOS_AGENT_TOKEN`; the previous `CODEX_WORKER_TOKEN`
name is accepted as a compatibility alias until administrator-managed API and
helper environments are updated.
SSH authentication remains unchanged until independent key access is tested.

## Backups

The backup timer creates compressed daily copies of the database and saved-item
attachments under `/var/backups/homeos` and retains 14 days. It briefly stops
the API so the `sql.js` database cannot be copied during a whole-file rewrite.
The attachments archive also includes the local travel-mail queue and original
MIME messages. Postfix is briefly stopped when running to keep that copy stable.
The **Files** exchange stores large binary contents separately in
`/var/lib/homeos/files` by default (`FILE_EXCHANGE_PATH` overrides it). Its folder
and file metadata is in the database, but exchange binary contents are deliberately
excluded from these daily backups. Copy that directory separately if those files
need backup; keep it paired with the database when restoring. This avoids holding
the app offline and keeping fourteen copies of multi-gigabyte transfers.

These local backups protect against an app
or operator mistake, but not VPS or disk loss. Sync this directory to encrypted
off-server storage.

To restore, stop HomeOS, decompress a selected backup to a temporary file, run
an integrity check, install it as `/var/lib/homeos/homeos.db` owned by
`homeos:homeos` with mode `0600`, extract the matching attachments archive under
`/var/lib/homeos`, restore uploads ownership to `homeos:homeos` and travel-mail
ownership to `homeos-mail:homeos` (directories `0770`, files `0660`), then start
HomeOS and Postfix. Keep
the current database and uploads until the restored application has been verified.

Run `scripts/deploy-homeos.sh` from the checkout or Codex Terminal. It packages the API
with all production dependencies (including the current shared workspace package),
then starts the packaged API against a temporary database and checks `/api/health`
before changing the running app. The installer checks live health after
restart and restore the previous application on failure. Previous application
files are retained for rollback. Database migrations are not automatically reverted.
Release builds explicitly install development dependencies before checking and
compiling, including when the invoking environment has `NODE_ENV=production`. Automatic pnpm
installs before scripts are disabled so checks cannot silently prune those tools.
The smoke check creates and removes its temporary database inside the release.
Run the packaged startup regression check manually with:

```bash
node scripts/smoke-release.mjs /path/to/release
```

## Retiring the queued Dev module

The old Dev interface, job endpoints, queue repository, worker executable, and
worker unit templates have been removed. Existing `/dev` browser URLs open
Codex Terminal. New databases do not create the queue table; existing historical
queue records are left untouched and are no longer used by the application.

On an existing server, an administrator must disable and remove the previously
installed timer/service and their separate environment file. After reviewing this
committed, pushed source, run from the checkout:

```bash
sudo ops/retire-codex-worker.sh
```

This also installs the updated boot check, which only requires the terminal
service. It does not restart HomeOS or Codex Terminal and preserves
`/etc/homeos.env`, including the token still used by the independent agent API.
Application deployment cannot perform this administrator maintenance;
`homeos-dev` has no service-management or installed-helper write privileges.

## Interactive Codex Terminal

The **Codex Terminal** module at `/codex-terminal` runs the installed interactive
Codex CLI in a dedicated
tmux server. xterm.js carries the actual terminal over an authenticated WebSocket;
slash commands, approvals, keyboard input and interrupts go directly to Codex.
New sessions use `/var/lib/homeos-dev/homeos` and the dedicated account's state at
`/var/lib/homeos-dev/.codex`, preserving the existing Codex login and history,
`workspace-write` sandboxing and `on-request` approvals. No approval bypass is set.
The API does not receive the Codex login credentials or run as root.

After deploying a release containing the bridge, configure it once:

```bash
sudo ops/prepare-codex-user.sh
```

Administrator setup is staged: prepare the account and backups, verify login,
Git access, tool execution, terminal creation and tests under the new sandbox,
then commit and push the release. Run `ops/install-codex-security.sh` to install
the trusted deployment/boot-check helpers, deploy as `homeos-dev`, and run
`ops/activate-codex-security.sh` to install the final service/socket settings.
Existing processes retain their old settings until the separately authorized
reboot. `homeos-security-boot.service` then checks app HTTPS, terminal access,
account permissions, login and kernel status, recording
`/var/lib/homeos-deploy/boot-check.json`. It never restores root coding access
automatically on failure.

The bridge runs as `homeos-dev:homeos-terminal`, with a protected system/root
home, no capabilities, and writable access to its own home/workspace, runtime
directory and deployment inputs. It listens only on
`/run/homeos-terminal/bridge.sock` (homeos-dev:homeos-terminal, 0660).
The installed Codex executable and matching `codex-code-mode-host` and
`codex-exec-server` companions live under `/usr/local/bin`; keep them at the same
version. The main API remains unprivileged. HTTP and WebSocket requests require the
developer account, and the WebSocket must have a matching Origin. Terminal APIs
are excluded from service-worker offline caching.

The tmux socket is separate and private to `homeos-dev`. Closing a browser or restarting the API
or bridge detaches its terminal client; it does not end Codex. The service's
`KillMode=process` and preserved runtime directory deliberately retain tmux across
bridge restarts. A host reboot ends running processes. Use **End session** to
stop a session explicitly; up to four sessions can exist. The session selector
restores the last selection on this browser. The composer and Esc, Tab, arrow,
Enter and Ctrl+C buttons support phones; direct terminal input is also available.

Scroll with a mouse wheel or swipe vertically inside the terminal. **Page up** and
**Page down** (or Shift+PageUp / Shift+PageDown with the terminal focused) browse
tmux history, including output from before reconnecting. **Back to live** or
Shift+End restores the current prompt. Input also leaves history before reaching
Codex, so replies are not consumed by tmux. Browsers attached to the same session
share tmux's history view.

For questions, use the arrow and Tab buttons to navigate, Space to toggle, and
Enter to confirm; use the composer for written replies. **Keyboard** focuses the
terminal for direct input. The composer separates paste and Enter so Codex can
submit the reply reliably, and preserves unsent text if the connection closes.
**Expand terminal** provides more room; reply controls remain beside the screen
on phones, with a compact layout when the onscreen keyboard reduces its height.

The deployment installer restarts the bridge when it runs as `homeos-dev`. Useful
checks are `systemctl status homeos-codex-terminal`,
`journalctl -u homeos-codex-terminal`, and (as root):

```bash
cat /var/lib/homeos-deploy/boot-check.json
curl --unix-socket /run/homeos-terminal/bridge.sock http://localhost/sessions
tmux -S /run/homeos-terminal/tmux.sock list-sessions
```

`apps/api/src/codexTerminal.test.ts` exercises a real isolated tmux server and PTY,
including stream forwarding, resize, Ctrl+C, reconnects, bridge replacement,
limits and access/origin checks. Browser tests in `codex-terminal.spec.ts` exercise
the module with a simulated WebSocket peer, without spending Codex tokens.
