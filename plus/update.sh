#!/bin/sh
# Brings this machine to GitHub's main. Run every 10 minutes by the timer that
# `sh plus/update.sh install` sets up; `sh plus/update.sh now` updates even
# when nothing changed. Tabellar++ servers are made anew only when their image changed.
set -e
cd "$(dirname "$0")/.."

if [ "$1" = install ]; then
  cat > /etc/systemd/system/tabellar-update.service <<EOF
[Unit]
Description=Bring Tabellar+ up to date
[Service]
Type=oneshot
ExecStart=/bin/sh $(pwd)/plus/update.sh
EOF
  cat > /etc/systemd/system/tabellar-update.timer <<EOF
[Unit]
Description=Bring Tabellar+ up to date every 10 minutes
[Timer]
OnBootSec=2min
OnUnitActiveSec=10min
[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now tabellar-update.timer
  exit 0
fi

# One at a time: the timer and a hand-run `now` may meet.
exec 9>/run/tabellar-update.lock
flock -n 9 || exit 0

git fetch -q origin main
if [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/main)" ] && [ "$1" != now ]; then exit 0; fi
git reset -q --hard origin/main
echo "Updating to $(git log --oneline -1)"

was=$(docker image inspect -f '{{.Id}}' tabellar-hosted 2>/dev/null || true)
docker build -q --target hosted -t tabellar-hosted . >/dev/null
cd plus
docker compose up -d --build --remove-orphans
if [ "$(docker image inspect -f '{{.Id}}' tabellar-hosted)" != "$was" ]; then
  sleep 5
  docker compose exec -T plus node plus/server.ts update tabellar-hosted
fi
docker image prune -f >/dev/null
