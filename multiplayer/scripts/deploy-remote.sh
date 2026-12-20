#!/usr/bin/env bash
set -euo pipefail

DEPLOY_HOST="${DEPLOY_HOST:-mb@192.168.0.195}"
REMOTE_REPO_DIR="${REMOTE_REPO_DIR:-~/vizzerdrix}"
SERVICE_NAME="${SERVICE_NAME:-vizzerdrix.service}"

if [[ "${1:-}" == "--status" ]]; then
    ssh "$DEPLOY_HOST" "cd $REMOTE_REPO_DIR && git log -n 1 --oneline && systemctl --user status $SERVICE_NAME --no-pager"
    exit 0
fi

echo "==> Deploying origin/main to ${DEPLOY_HOST}:${REMOTE_REPO_DIR}..."

ssh "$DEPLOY_HOST" bash -s -- "$REMOTE_REPO_DIR" "$SERVICE_NAME" << 'EOF'
set -euo pipefail
REPO_DIR="${1/#\~/$HOME}"
SVC_NAME="$2"

export NVM_DIR="$HOME/.nvm"
if [ -s "$NVM_DIR/nvm.sh" ]; then
    . "$NVM_DIR/nvm.sh"
fi

cd "$REPO_DIR"
git checkout -- multiplayer/public/tailwind.css 2>/dev/null || true
git fetch origin main
git pull --ff-only origin main

cd multiplayer
npm install --no-audit --no-fund
npm run build:full

systemctl --user restart "$SVC_NAME"
sleep 1
systemctl --user is-active --quiet "$SVC_NAME"
echo "==> Deployed $(git rev-parse --short HEAD) and restarted $SVC_NAME successfully!"
systemctl --user status "$SVC_NAME" --no-pager | head -n 12
EOF
