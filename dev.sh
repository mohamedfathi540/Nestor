#!/usr/bin/env bash
# Re-exec under bash if invoked via sh
if [ -z "${BASH_VERSION:-}" ]; then
  exec bash "$0" "$@"
fi

set -euo pipefail

# ---------------------------------------------------------------------------
# Nestor — Hybrid Background Development Environment
#   Docker     : Nginx reverse proxy (nestor_nginx_dev)
#   Local Host : FastAPI backend (uvicorn --reload), static frontend server,
#                optional Cloudflare tunnel (cloudflared)
#
# Completely isolated from RxTract (slug=rxtract, ports 5436/6337/6338/8001/5777/8899)
# ---------------------------------------------------------------------------

export COMPOSE_PROJECT_NAME="nestor"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"
FRONTEND_DIR="$SCRIPT_DIR/frontend/public"
COMPOSE_FILE="$SCRIPT_DIR/Docker/docker-compose.dev.yml"
PROD_COMPOSE_FILE="$SCRIPT_DIR/docker-compose.yml"
ENV_FILE="$SCRIPT_DIR/.env"
ENV_EXAMPLE="$SCRIPT_DIR/.env.example"

PID_DIR="/tmp/nestor"
LOG_DIR="/tmp/nestor/logs"
BACKEND_PID="$PID_DIR/backend.pid"
FRONTEND_PID="$PID_DIR/frontend.pid"
TUNNEL_PID="$PID_DIR/cloudflared.pid"

# Nestor-dedicated host ports (no overlap with RxTract)
PORT_BACKEND="${PORT_BACKEND:-8005}"
PORT_FRONTEND="${PORT_FRONTEND:-5185}"
PORT_NGINX="${PORT_NGINX:-8085}"

# TODO(security): Local dev servers bind to 0.0.0.0 by default so the Dockerized
# Nginx container can reach them via host.docker.internal on Linux bridges.
# Override with DEV_BIND_HOST=127.0.0.1 when testing without Docker Nginx.
DEV_BIND_HOST="${DEV_BIND_HOST:-0.0.0.0}"

CLEANING_UP=0

# ---------------------------------------------------------------------------
# Usage / Help
# ---------------------------------------------------------------------------
show_help() {
  cat <<EOF
Usage: ./dev.sh [options]

Starts the Nestor hybrid development environment in detached background mode:
  - Docker Nginx Gateway : http://localhost:${PORT_NGINX}  (container: nestor_nginx_dev)
  - Local FastAPI Backend: http://localhost:${PORT_BACKEND} (hot-reload via uvicorn)
  - Local Frontend Server: http://localhost:${PORT_FRONTEND} (live static files)
  - Optional Cloudflared : enabled automatically if CLOUDFLARE_TUNNEL_TOKEN is set

Options:
  -h, --help    Show this help message and exit

Environment overrides:
  PORT_NGINX    Gateway port (default: ${PORT_NGINX})
  PORT_BACKEND  Backend port (default: ${PORT_BACKEND})
  PORT_FRONTEND Frontend port (default: ${PORT_FRONTEND})
  DEV_BIND_HOST Bind interface for local servers (default: ${DEV_BIND_HOST})

To stop all services:
  ./dev-stop.sh
EOF
}

case "${1:-}" in
  -h|--help)
    show_help
    exit 0
    ;;
  "")
    ;;
  *)
    echo "Unknown option: $1" >&2
    show_help >&2
    exit 1
    ;;
esac

# ---------------------------------------------------------------------------
# Styled CLI Helpers
# ---------------------------------------------------------------------------
if [ -t 1 ]; then
  C_RESET=$'\033[0m'
  C_BOLD=$'\033[1m'
  C_BLUE=$'\033[1;34m'
  C_CYAN=$'\033[0;36m'
  C_GREEN=$'\033[0;32m'
  C_YELLOW=$'\033[0;33m'
  C_RED=$'\033[0;31m'
  C_DIM=$'\033[2m'
else
  C_RESET=''; C_BOLD=''; C_BLUE=''; C_CYAN=''; C_GREEN=''; C_YELLOW=''; C_RED=''; C_DIM=''
fi

banner()  { printf "\n${C_BLUE}${C_BOLD}==> %s${C_RESET}\n" "$*"; }
step()    { printf "${C_CYAN}[STEP]${C_RESET} %s\n" "$*"; }
success() { printf "${C_GREEN}[OK]${C_RESET}   %s\n" "$*"; }
warn()    { printf "${C_YELLOW}[WARN]${C_RESET} %s\n" "$*"; }
fail()    { printf "${C_RED}[FAIL]${C_RESET} %s\n" "$*" >&2; }
info()    { printf "${C_DIM}[INFO]${C_RESET} %s\n" "$*"; }

# ---------------------------------------------------------------------------
# Process & Port Helpers (strictly scoped to Nestor PIDs and Nestor ports)
# ---------------------------------------------------------------------------
stop_pid_file() {
  local pid_file="$1"
  local label="$2"
  if [ -f "$pid_file" ]; then
    local pid
    pid="$(tr -d '[:space:]' < "$pid_file" || true)"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      info "Stopping existing ${label} (PID ${pid})..."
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
    fi
    rm -f "$pid_file"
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
    warn "Port ${port} (${label}) is occupied by PID(s): $(echo "$pids" | tr '\n' ' ') — terminating..."
    for p in $pids; do
      kill "$p" 2>/dev/null || sudo -n kill "$p" 2>/dev/null || true
    done
    sleep 0.5
    for p in $pids; do
      if kill -0 "$p" 2>/dev/null; then
        kill -9 "$p" 2>/dev/null || sudo -n kill -9 "$p" 2>/dev/null || true
      fi
    done
  fi
}

kill_previous() {
  step "Cleaning up any previous Nestor dev processes..."
  stop_pid_file "$FRONTEND_PID" "Frontend"
  stop_pid_file "$BACKEND_PID" "Backend"
  stop_pid_file "$TUNNEL_PID" "Cloudflare Tunnel"

  # Free Nestor-only local ports (never touch RxTract ports)
  free_nestor_port "$PORT_BACKEND" "Nestor Backend"
  free_nestor_port "$PORT_FRONTEND" "Nestor Frontend"

  # If Nestor's own production container is holding the Nginx gateway port, stop it cleanly
  if command -v docker >/dev/null 2>&1; then
    if [ -n "$(docker ps -q --filter 'name=^/patternnest-web$' 2>/dev/null || true)" ]; then
      warn "Stopping Nestor production stack (patternnest-web) to free port ${PORT_NGINX} for dev Nginx..."
      docker compose -f "$PROD_COMPOSE_FILE" down --remove-orphans >/dev/null 2>&1 || true
    fi
  fi
}

cleanup() {
  if [ "$CLEANING_UP" -eq 1 ]; then
    return
  fi
  CLEANING_UP=1
  echo ""
  warn "Startup interrupted — tearing down partial Nestor dev services..."
  stop_pid_file "$FRONTEND_PID" "Frontend"
  stop_pid_file "$BACKEND_PID" "Backend"
  stop_pid_file "$TUNNEL_PID" "Cloudflare Tunnel"
  if command -v docker >/dev/null 2>&1 && [ -f "$COMPOSE_FILE" ]; then
    docker compose -f "$COMPOSE_FILE" down --remove-orphans >/dev/null 2>&1 || true
  fi
  exit 130
}

trap cleanup SIGINT SIGTERM

# ---------------------------------------------------------------------------
# Safe .env Loader (without eval / shell execution)
# ---------------------------------------------------------------------------
load_env_file() {
  local file="$1"
  [ -f "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    # Strip trailing CR
    line="${line%$'\r'}"
    # Skip blanks and comments
    [[ -z "$line" || "$line" =~ ^[[:space:]]*# ]] && continue
    # Only parse valid KEY=VALUE lines
    if [[ "$line" =~ ^[[:space:]]*([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]]; then
      local key="${BASH_REMATCH[1]}"
      local val="${BASH_REMATCH[2]}"
      # Trim surrounding matching quotes if present
      if [[ "$val" =~ ^\"(.*)\"$ ]]; then
        val="${BASH_REMATCH[1]}"
      elif [[ "$val" =~ ^\'(.*)\'$ ]]; then
        val="${BASH_REMATCH[1]}"
      fi
      # Preserve already-exported shell values
      if [ -z "${!key+x}" ]; then
        export "$key=$val"
      fi
    fi
  done < "$file"
}

launch_detached() {
  local log_file="$1"
  local pid_file="$2"
  shift 2
  if command -v setsid >/dev/null 2>&1; then
    setsid "$@" </dev/null > "$log_file" 2>&1 &
  else
    nohup "$@" </dev/null > "$log_file" 2>&1 &
  fi
  echo "$!" > "$pid_file"
}

# ---------------------------------------------------------------------------
# Bootstrap Directories & Environment
# ---------------------------------------------------------------------------
banner "Nestor Hybrid Dev Startup (COMPOSE_PROJECT_NAME=${COMPOSE_PROJECT_NAME})"

mkdir -p "$PID_DIR" "$LOG_DIR" "$BACKEND_DIR/data"

if [ ! -f "$ENV_FILE" ]; then
  if [ -f "$ENV_EXAMPLE" ]; then
    cp "$ENV_EXAMPLE" "$ENV_FILE"
    warn "Created .env from .env.example — edit .env to add GEMINI_API_KEY or CLOUDFLARE_TUNNEL_TOKEN if needed."
  else
    fail "Missing both .env and .env.example in $SCRIPT_DIR"
    exit 1
  fi
fi

load_env_file "$ENV_FILE"

# Resolve local SQLite DB_PATH relative to SCRIPT_DIR (never /app/data on host)
if [ -z "${DB_PATH:-}" ] || [[ "$DB_PATH" == /app/* ]]; then
  export DB_PATH="$BACKEND_DIR/data/nestor.db"
elif [[ "$DB_PATH" != /* ]]; then
  export DB_PATH="$SCRIPT_DIR/${DB_PATH#./}"
fi

# Ensure dev CORS origins include local frontend & gateway
export CORS_ORIGINS="${CORS_ORIGINS:-http://localhost:${PORT_NGINX},http://localhost:${PORT_FRONTEND},http://127.0.0.1:${PORT_NGINX},http://127.0.0.1:${PORT_FRONTEND}}"
export GEMINI_MODEL="${GEMINI_MODEL:-gemini-2.5-flash}"

# Validate critical repo files & prerequisites
MISSING_ITEMS=()
[ -f "$COMPOSE_FILE" ]            || MISSING_ITEMS+=("Docker/docker-compose.dev.yml")
[ -f "$BACKEND_DIR/app/main.py" ] || MISSING_ITEMS+=("backend/app/main.py")
[ -f "$FRONTEND_DIR/index.html" ] || MISSING_ITEMS+=("frontend/public/index.html")
command -v docker >/dev/null 2>&1 || MISSING_ITEMS+=("docker CLI")
command -v curl   >/dev/null 2>&1 || MISSING_ITEMS+=("curl")

if [ "${#MISSING_ITEMS[@]}" -gt 0 ]; then
  fail "Missing required project files or tools: ${MISSING_ITEMS[*]}"
  exit 1
fi

if [ -z "${GEMINI_API_KEY:-}" ]; then
  warn "GEMINI_API_KEY is empty in .env — AI Vision/Advisor/Quick Order will be disabled until set."
fi

kill_previous

# ---------------------------------------------------------------------------
# Step 1: Docker Infrastructure (Nginx Dev Gateway)
# ---------------------------------------------------------------------------
step "1/5 Starting Docker infrastructure (nestor_nginx_dev on port ${PORT_NGINX})..."
PORT_NGINX="$PORT_NGINX" docker compose -f "$COMPOSE_FILE" up -d --force-recreate --remove-orphans

NGINX_READY=0
for _ in $(seq 1 30); do
  running="$(docker inspect -f '{{.State.Running}}' nestor_nginx_dev 2>/dev/null || echo false)"
  if [ "$running" = "true" ] && curl -fsS "http://127.0.0.1:${PORT_NGINX}/health" >/dev/null 2>&1; then
    NGINX_READY=1
    break
  fi
  sleep 0.5
done

if [ "$NGINX_READY" -ne 1 ]; then
  fail "Nginx gateway (nestor_nginx_dev) failed to become ready on port ${PORT_NGINX}."
  docker logs --tail 30 nestor_nginx_dev 2>&1 || true
  cleanup
fi
success "Docker Nginx gateway ready on http://localhost:${PORT_NGINX}"

# ---------------------------------------------------------------------------
# Step 2: Python Virtualenv & SQLite Database Initialization
# ---------------------------------------------------------------------------
step "2/5 Preparing Python 3.11 environment and initializing SQLite database..."
VENV_DIR="$BACKEND_DIR/.venv"
VENV_PY="$VENV_DIR/bin/python"

if [ ! -x "$VENV_PY" ]; then
  if command -v uv >/dev/null 2>&1; then
    info "Creating backend/.venv with uv (Python 3.11)..."
    uv venv --python 3.11 "$VENV_DIR"
  else
    info "Creating backend/.venv with python3 -m venv..."
    python3 -m venv "$VENV_DIR"
  fi
fi

if ! "$VENV_PY" -c "import fastapi, uvicorn, cv2, shapely" >/dev/null 2>&1; then
  info "Installing backend dependencies from backend/requirements.txt..."
  if command -v uv >/dev/null 2>&1; then
    uv pip install --python "$VENV_PY" -r "$BACKEND_DIR/requirements.txt"
  else
    "$VENV_PY" -m pip install -r "$BACKEND_DIR/requirements.txt"
  fi
fi

mkdir -p "$(dirname "$DB_PATH")"
(
  cd "$BACKEND_DIR"
  "$VENV_PY" -c "from app.database import init_db; init_db()"
)
success "SQLite database initialized at ${DB_PATH}"

# ---------------------------------------------------------------------------
# Step 3: Local Backend (FastAPI + uvicorn --reload, Detached)
# ---------------------------------------------------------------------------
step "3/5 Starting local FastAPI backend on port ${PORT_BACKEND}..."
(
  cd "$BACKEND_DIR"
  launch_detached "$LOG_DIR/backend.log" "$BACKEND_PID" \
    "$VENV_DIR/bin/uvicorn" app.main:app \
    --host "$DEV_BIND_HOST" \
    --port "$PORT_BACKEND" \
    --reload \
    --reload-dir "$BACKEND_DIR/app"
)

BACKEND_READY=0
B_PID="$(cat "$BACKEND_PID")"
for _ in $(seq 1 40); do
  if ! kill -0 "$B_PID" 2>/dev/null; then
    fail "Backend process (PID ${B_PID}) exited unexpectedly. Recent logs:"
    tail -n 30 "$LOG_DIR/backend.log" 2>/dev/null || true
    cleanup
  fi
  if curl -fsS "http://127.0.0.1:${PORT_BACKEND}/api/health" >/dev/null 2>&1; then
    BACKEND_READY=1
    break
  fi
  sleep 0.5
done

if [ "$BACKEND_READY" -ne 1 ]; then
  fail "Backend did not respond on http://127.0.0.1:${PORT_BACKEND}/api/health within 20s."
  tail -n 30 "$LOG_DIR/backend.log" 2>/dev/null || true
  cleanup
fi
success "Backend ready on http://localhost:${PORT_BACKEND} (PID ${B_PID})"

# ---------------------------------------------------------------------------
# Step 4: Optional Cloudflare Tunnel (Detached)
# ---------------------------------------------------------------------------
TUNNEL_STATUS="Disabled (set CLOUDFLARE_TUNNEL_TOKEN in .env to enable)"
if [ -n "${CLOUDFLARE_TUNNEL_TOKEN:-}" ]; then
  if command -v cloudflared >/dev/null 2>&1; then
    step "4/5 Starting Cloudflare tunnel (cloudflared)..."
    launch_detached "$LOG_DIR/cloudflared.log" "$TUNNEL_PID" \
      cloudflared tunnel --no-autoupdate run --token "$CLOUDFLARE_TUNNEL_TOKEN"
    T_PID="$(cat "$TUNNEL_PID")"
    sleep 1.5
    if kill -0 "$T_PID" 2>/dev/null; then
      TUNNEL_STATUS="Running (PID ${T_PID})"
      success "Cloudflare tunnel running (PID ${T_PID})"
    else
      warn "Cloudflare tunnel exited early — check $LOG_DIR/cloudflared.log"
      TUNNEL_STATUS="Failed (see $LOG_DIR/cloudflared.log)"
      rm -f "$TUNNEL_PID"
    fi
  else
    warn "4/5 CLOUDFLARE_TUNNEL_TOKEN is set, but 'cloudflared' is not installed — skipping tunnel."
    TUNNEL_STATUS="Skipped (cloudflared not installed)"
  fi
else
  step "4/5 Cloudflare tunnel skipped (CLOUDFLARE_TUNNEL_TOKEN not set)."
fi

# ---------------------------------------------------------------------------
# Step 5: Local Frontend Static Dev Server (Detached)
# ---------------------------------------------------------------------------
step "5/5 Starting local frontend dev server on port ${PORT_FRONTEND}..."
launch_detached "$LOG_DIR/frontend.log" "$FRONTEND_PID" \
  python3 -m http.server "$PORT_FRONTEND" \
  --bind "$DEV_BIND_HOST" \
  --directory "$FRONTEND_DIR"

FRONTEND_READY=0
F_PID="$(cat "$FRONTEND_PID")"
for _ in $(seq 1 30); do
  if ! kill -0 "$F_PID" 2>/dev/null; then
    fail "Frontend server (PID ${F_PID}) exited unexpectedly. Recent logs:"
    tail -n 30 "$LOG_DIR/frontend.log" 2>/dev/null || true
    cleanup
  fi
  if curl -fsS "http://127.0.0.1:${PORT_FRONTEND}/" >/dev/null 2>&1; then
    FRONTEND_READY=1
    break
  fi
  sleep 0.5
done

if [ "$FRONTEND_READY" -ne 1 ]; then
  fail "Frontend server did not respond on http://127.0.0.1:${PORT_FRONTEND}/ within 15s."
  tail -n 30 "$LOG_DIR/frontend.log" 2>/dev/null || true
  cleanup
fi
success "Frontend ready on http://localhost:${PORT_FRONTEND} (PID ${F_PID})"

# Verify end-to-end Nginx -> Backend routing
if curl -fsS "http://127.0.0.1:${PORT_NGINX}/api/health" >/dev/null 2>&1; then
  GATEWAY_STATUS="OK (proxying / -> :${PORT_FRONTEND}, /api -> :${PORT_BACKEND})"
else
  warn "Nginx gateway is up, but /api/health proxy check did not respond yet."
  GATEWAY_STATUS="Check Docker host.docker.internal routing"
fi

# ---------------------------------------------------------------------------
# Status Dashboard & Clean Detach
# ---------------------------------------------------------------------------
cat <<EOF

${C_GREEN}${C_BOLD}======================================================================
  Nestor Hybrid Development Environment is RUNNING (Detached)
======================================================================${C_RESET}
  App (Nginx Gateway) : http://localhost:${PORT_NGINX}
  Frontend (Direct)   : http://localhost:${PORT_FRONTEND}
  Backend API         : http://localhost:${PORT_BACKEND}
  API Swagger Docs    : http://localhost:${PORT_NGINX}/docs
  SQLite Database     : ${DB_PATH}
  Gateway Status      : ${GATEWAY_STATUS}
  Cloudflare Tunnel   : ${TUNNEL_STATUS}
  Docker Project      : ${COMPOSE_PROJECT_NAME} (container: nestor_nginx_dev)

  Logs Directory      : ${LOG_DIR}
    - Backend         : ${LOG_DIR}/backend.log
    - Frontend        : ${LOG_DIR}/frontend.log
    - Tunnel          : ${LOG_DIR}/cloudflared.log

  Watch all logs      : tail -f ${LOG_DIR}/*.log
  Stop everything     : ./dev-stop.sh
${C_GREEN}${C_BOLD}======================================================================${C_RESET}

EOF

disown -a 2>/dev/null || true
trap - SIGINT SIGTERM
exit 0
