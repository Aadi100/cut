#!/usr/bin/env bash
# Radixyn Cut deploy helper. Run it as your normal user from anywhere; it calls sudo only where needed.
#   ./deploy/deploy.sh                 install / update and restart
#   ./deploy/deploy.sh nginx <domain>  add ONE new nginx site for <domain> (tests first, undoes itself on failure)
#   ./deploy/deploy.sh logs | status | restart | rollback
# Port: PORT=8021 ./deploy/deploy.sh   (remembered in .deploy-port; default 8020)
set -euo pipefail

APP=radixyn-cut
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
RUN_USER="$(id -un)"
BRANCH="${BRANCH:-main}"
MEMMAX="${MEMMAX:-2G}"
UNIT="/etc/systemd/system/${APP}.service"

if [ "$(id -u)" -eq 0 ]; then
  echo "Run this as your normal user, not root or with sudo. It uses sudo itself when needed." >&2
  exit 1
fi
cd "$DIR"

if [ -n "${PORT:-}" ]; then echo "$PORT" > .deploy-port; fi
PORT="$(cat .deploy-port 2>/dev/null || echo 8020)"

say() { printf '\n== %s\n' "$*"; }

install_packages() {
  say "System packages"
  local missing=()
  for p in git curl ffmpeg python3-venv python3-pip openssl; do
    dpkg -s "$p" >/dev/null 2>&1 || missing+=("$p")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    echo "Installing: ${missing[*]}"
    sudo apt-get update -qq
    sudo apt-get install -y "${missing[@]}"
  else
    echo "all present"
  fi
}

make_env() {
  if [ ! -f .env ]; then
    cp deploy/env.example .env
    chmod 600 .env
    local key
    key="$(openssl rand -hex 32)"
    sed -i "s/^RADIXYN_SECRET=CHANGE_ME$/RADIXYN_SECRET=${key}/" .env
    echo
    echo ".env created (mode 600) with a fresh RADIXYN_SECRET."
    echo "Edit it now:  nano $DIR/.env"
    echo "Set RCUT_MONGO_URI, RCUT_PUBLIC_URL and RCUT_ADMIN_EMAILS, then run ./deploy/deploy.sh again."
    exit 0
  fi
  chmod 600 .env
  if grep -q '^RADIXYN_SECRET=CHANGE_ME' .env || ! grep -q '^RADIXYN_SECRET=.\+' .env; then
    echo "RADIXYN_SECRET in .env is empty or still CHANGE_ME. Set it (openssl rand -hex 32) and re-run." >&2
    exit 1
  fi
  if grep -q '^RCUT_OPEN_SERVER=1' .env; then
    echo "RCUT_OPEN_SERVER=1 means no sign-in. Not allowed on a public server; set it to 0." >&2
    exit 1
  fi
}

update_code() {
  say "Code"
  git rev-parse HEAD > .deploy-prev 2>/dev/null || true
  git checkout -q "$BRANCH"
  git pull --ff-only
  echo "now at $(git rev-parse --short HEAD)"
}

install_deps() {
  say "Python environment"
  [ -d .venv ] || python3 -m venv .venv
  .venv/bin/pip install -q --upgrade pip
  .venv/bin/pip install -q -r requirements.txt
}

install_unit() {
  say "systemd unit (port $PORT, user $RUN_USER)"
  local tmp
  tmp="$(mktemp)"
  sed -e "s|__DIR__|$DIR|g" -e "s|__USER__|$RUN_USER|g" -e "s|__PORT__|$PORT|g" -e "s|__MEMMAX__|$MEMMAX|g" \
    deploy/radixyn-cut.service > "$tmp"
  sudo install -m 644 "$tmp" "$UNIT"
  rm -f "$tmp"
  sudo systemctl daemon-reload
  sudo systemctl enable "$APP" >/dev/null
  sudo systemctl restart "$APP"
}

health() {
  say "Health check"
  for _ in $(seq 1 20); do
    if body="$(curl -fsS "http://127.0.0.1:${PORT}/api/info" 2>/dev/null)"; then
      echo "OK: $body"
      case "$body" in *'"open":true'*) echo "WARNING: server is in open mode (no sign-in)";; esac
      code="$(curl -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:${PORT}/docs")"
      echo "/docs -> $code (should be 404)"
      return 0
    fi
    sleep 1
  done
  echo "No answer on port $PORT. Last log lines:" >&2
  sudo journalctl -u "$APP" -n 30 --no-pager >&2 || true
  return 1
}

deploy() {
  install_packages
  make_env
  update_code
  install_deps
  install_unit
  health
}

nginx_site() {
  local domain="${1:-}"
  if [ -z "$domain" ]; then echo "usage: $0 nginx <domain>" >&2; exit 1; fi
  case "$domain" in *[!a-zA-Z0-9.-]*) echo "bad domain" >&2; exit 1;; esac
  command -v nginx >/dev/null || { echo "nginx is not installed. Install it first, or tell me and we use another proxy." >&2; exit 1; }
  local name="${APP}-${domain}"
  local avail="/etc/nginx/sites-available/${name}"
  local enabled="/etc/nginx/sites-enabled/${name}"
  if [ -e "$avail" ] || [ -e "$enabled" ]; then
    echo "$avail already exists. Not overwriting. Remove it yourself if you want to redo it." >&2
    exit 1
  fi
  local tmp
  tmp="$(mktemp)"
  sed -e "s|__DOMAIN__|$domain|g" -e "s|__PORT__|$PORT|g" deploy/nginx-site.conf > "$tmp"
  sudo install -m 644 "$tmp" "$avail"
  rm -f "$tmp"
  sudo ln -s "$avail" "$enabled"
  if sudo nginx -t; then
    sudo systemctl reload nginx
    echo "Site $name enabled. Next: DNS A record for $domain, then: sudo certbot --nginx -d $domain"
  else
    echo "nginx -t failed. Undoing my change." >&2
    sudo rm -f "$enabled" "$avail"
    sudo nginx -t || true
    exit 1
  fi
}

rollback() {
  [ -s .deploy-prev ] || { echo "No previous version recorded." >&2; exit 1; }
  local prev
  prev="$(cat .deploy-prev)"
  say "Rolling back to ${prev:0:8}"
  git checkout -q --detach "$prev"
  install_deps
  install_unit
  health
  echo "Now on a fixed older version. To go forward again run: ./deploy/deploy.sh"
}

case "${1:-deploy}" in
  deploy)   deploy ;;
  nginx)    nginx_site "${2:-}" ;;
  logs)     sudo journalctl -u "$APP" -n 100 -f ;;
  status)   sudo systemctl status "$APP" --no-pager; health ;;
  restart)  sudo systemctl restart "$APP"; health ;;
  rollback) rollback ;;
  *) echo "usage: $0 [deploy|nginx <domain>|logs|status|restart|rollback]" >&2; exit 1 ;;
esac
