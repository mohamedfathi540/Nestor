#!/usr/bin/env bash
# Re-exec under bash if invoked via sh
if [ -z "${BASH_VERSION:-}" ]; then
  exec bash "$0" "$@"
fi

set -euo pipefail

# ---------------------------------------------------------------------------
# Nestor — Hybrid Background Development Environment Teardown
# Completely isolated from RxTract (never touches RxTract ports or containers)
# ---------------------------------------------------------------------------

export COMPOSE_PROJECT_NAME="nestor"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="$SCRIPT_DIR/Docker/docker-compose.dev.yml"
PROD_COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"

PID_DIR="/tmp/nestor"
LOG_DIR="/tmp/nestor/logs"
BACKEND_PID="$PID_DIR/backend.pid"
FRONTEND_PID="$PID_DIR/frontend.pid"
TUNNEL_PID="$PID_DIR/cloudflared.pid"

# Nestor-dedicated host ports (matching dev.sh)
PORT_BACKEND="${PORT_BACKEND:-8005}"
PORT_FRONTEND="${PORT_FRONTEND:-5185}"
PORT_NGINX="${PORT_NGINX:-8085}"

if [ -t 1 ]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_BLUE=$'\033[1;34m'
  C_CYAN=$'\033[0;36m'
  C_GREEN=$'\033[0;32m'
  C_YELLOW=$'\033[0;33m'
  C_DIM=$'\033[2m'
else
  C_RESET=''; C_BOLD=''; C_BLUE=''; C_CYAN=''; C_GREEN=''; C_YELLOW=''; C_DIM=''
fi

banner()  { printf "\n${C_BLUE}${C_BOLD}==> %s${C_RESET}\n" "$*"; }
step()    { printf "${C_CYAN}[STEP]${C_RESET} %s\n" "$*"; }
success() { printf "${C_GREEN}[OK]${C_RESET}   %s\n" "$*"; }
warn()    { printf "${C_YELLOW}[WARN]${C_RESET} %s\n" "$*"; }
info()    { printf "${C_DIM}[INFO]${C_RESET} %s\n" "$*"; }

stop_pid_file() {
  local pid_file="$1"
  local label="$2"
  if [ -f "$pid_file" ]; then
    local pid
    pid="$(tr -d '[:space:]' < "$pid_file" || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      info "Stopping ${label} (PID ${pid})..."
      kill "$pid" 2>/dev/null || true
      kill -- -"$pid" 2>/dev/null || true
      for _ in 1 2 3 4 5; do
        kill -0 "$pid" 2>/dev/null || break
        sleep 0.2
      done
      if kill -0 "$pid" 2>/dev/null; then
        kill -9 "$pid" 2>/dev/null || true
        kill -9 -- -"$pid" 2>/dev/null || true
      fi
      success "${label} stopped."
    else
      info "${label} PID file found, process already stopped."
    fi
    rm -f "$pid_file"
  else
    info "${label} not running (no PID file)."
  fi
}

free_nestor_port() {
  local port="$1"
  local label="$2"
  local pids=""
  if command -v lsof >/dev/null 2>&1; then
    pids="$(lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || sudo -n lsof -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  fi
  if [ -n "$pids" ]; then
    warn "Found lingering ${label} process on port ${port} (PIDs: $(echo "$pids" | tr '\n' ' ')) — terminating..."
    for p in $pids; do
      kill "$p" 2>/dev/null || sudo -n kill "$p" 2>/dev/null || true
    done
    sleep 0.4
    for p in $pids; do
      if kill -0 "$p" 2>/dev/null; then
        kill -9 "$p" 2>/dev/null || sudo -n kill -9 "$p" 2>/dev/null || true
      fi
    done
    success "Port ${port} freed."
  fi
}

banner "Stopping Nestor Hybrid Development Environment (COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME})"

step "1/4 Stopping local detached services..."
stop_pid_file "$FRONTEND_PID" "Frontend"
stop_pid_file "$BACKEND_PID" "Backend"
stop_pid_file "$TUNNEL_PID" "Cloudflare Tunnel"

step "2/4 Checking Nestor-only local ports (${PORT_BACKEND}, ${PORT_FRONTEND})..."
free_nestor_port "$PORT_BACKEND" "Nestor Backend"
free_nestor_port "$PORT_FRONTEND" "Nestor Frontend"

step "3/4 Stopping Nestor Docker containers..."
if command -v docker >/dev/null 2>&1; then
  if [ -f "$COMPOSE_FILE" ]; then
    PORT_NGINX="$PORT_NGINX" docker compose -f "$COMPOSE_FILE" down --remove-orphans 2>/dev/null || true
  fi
  if [ -f "$PROD_COMPOSE_FILE" ]; then
    # Also stop Nestor full compose stack if it was started under this project
    if [ -n "$(docker compose -f "$PROD_COMPOSE_FILE" ps -q 2>/dev/null || true)" ]; then
      docker compose -f "$PROD_COMPOSE_FILE" down --remove-orphans 2>/dev/null || true
    fi
  fi
  success "Nestor Docker containers stopped."
else
  warn "Docker CLI not found — skipped Docker teardown."
fi

step "4/4 Cleaning PID and log files in ${PID_DIR}..."
rm -rf "$LOG_DIR"
rm -f "$PID_DIR"/*.pid 2>/dev/null || true
rmdir "$PID_DIR" 2>/dev/null || true
success "Cleaned temporary files."

cat <<EOF

${C_GREEN}${C_BOLD}======================================================================
  Nestor Development Environment Stopped Cleanly
======================================================================${C_RESET}
  To start again: ./dev.sh

EOF
