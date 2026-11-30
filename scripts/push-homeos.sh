#!/bin/bash
set -euo pipefail
cd "$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
test -z "$(git status --porcelain)" || { echo "Workspace has uncommitted changes. Ask Codex to commit them before pushing." >&2; exit 1; }
git push origin main
