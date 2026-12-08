#!/usr/bin/env bash
# Run Playwright e2e for the checkout this script lives in, serialized across all worktrees on this machine.
# The e2e servers use fixed ports (5173, 5174, 8787, 8788, 4466, 4599, 4010) with reuseExistingServer, so two checkouts testing at
# once would silently test each other's builds. This takes a machine-wide lock, frees the ports, runs, and frees them again.
# Usage: scripts/e2e-locked.sh [playwright args...]   e.g. scripts/e2e-locked.sh e2e/linux.spec.ts --project=desktop
set -uo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
free_ports() { for p in 5173 5174 8787 8788 4466 4599 4010; do fuser -k -TERM "$p/tcp" >/dev/null 2>&1 || true; done; sleep 1; }
exec 9>/tmp/omniforge-e2e.lock
echo "[e2e-locked] waiting for the e2e lock…" >&2
flock 9
echo "[e2e-locked] running in $ROOT" >&2
free_ports
cd "$ROOT/apps/web" && npx playwright test --trace off "$@"; code=$?
free_ports
exit $code
