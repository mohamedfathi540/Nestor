# Nestor

Nestor is a full-stack 2D irregular fabric marker-nesting and pattern digitization platform built with FastAPI, Rust-powered Sparrow (`jagua-rs`), OpenCV, Shapely, SQLite, and modular ES-Module JavaScript. It enables garment and upholstery workshops to digitize pattern photos, manage fabric material profiles with yield-based weight costing, optimize cutting layouts across roll widths, export 1:1 solo or merged cutting files, and isolate every user's workspace behind JWT authentication and email verification.

## Features

### Core
- **Dual-Engine 2D Irregular Polygon Nesting, Warm-Start Learning & Parallel Sparrow** — Runs server-side **Sparrow (`jagua-rs`)** continuous-geometry async jobs (including **Auto-Best Max-Density `3×45s`**) alongside an instant browser bitmask LNS engine and a rectangular guillotine snap-packer (`rect_packer.py`). Supports **0°/90°/180° rotation**, **Allow Mirror Flip** (left/right reflection for asymmetric parts), **Interlocked Bulk Blocks** (curve-to-curve true-polygon interlocking with concave outer contours), opposite-pair interlocking, same-product grouping, and **Place Large Parts at Roll Edges**. Automatically persists each problem's best-known layout + winning RNG seed (`-s`) in `nest_best_cache`, **warm-starts** future Sparrow runs (`-i solution.json`) to beat previous records, and benchmarks against Saved Results so nesting never regresses.
- **Saved Nesting Results (Name, Day Date, Notes, Full Restore & Re-Print)** — Save any specific nesting layout under a custom name and day date with cutting-room notes (`saved-nests.js`, `/api/saved-nests`). Opening a saved nest restores its full **Production Order**, fabric filter, roll settings, and cutting rules onto the Marker Nesting stage with a **Saved Result & Notes** banner and a **`Leave Saved Nest`** button that cleanly returns you to your previous live workspace. Re-print anytime as a landscape **Cutting Sheet** (with KPIs, notes, and color-coded layout) or **1:1 Actual Size**.
- **Interactive Manual Move, Multi-Select, Group Move & Mirror** — Rearrange any nested layout directly on the marker canvas with magnetic edge & blade-gap snapping, **Multi-Select** (`Shift+Click`, **`☑ Multi-Select`** toggle, or drag a selection box on empty space) to move or rotate multiple parts together, **Manual Mirror** (`⮂ Mirror ↔` / `⮃ Mirror ↕`, shortcuts `M` / `Shift+M`), live overlap highlighting, and atomic `Undo` / `Reset`.
- **Hand-Tracing Mode, Ruler Grid & Column Safety Margins** — One-click **Hand-Tracing Mode (Real Scale)** enforces realistic physical chalk & selvage clearance (`≥ 2.0 cm` selvage, `≥ 0.8 cm` gap) and enables the toggleable **10 cm / 50 cm Ruler Grid**, Y-axis cm ticks, and color-coded **per-50 cm column-width safety margin bar** (also included on printed cutting sheets).
- **Production Order Fabric Filter, Per-Product Color Coding & Auto-Match Layers** — Isolate large Production Orders by **Fabric Material** (`Filter by Fabric Material`), visually recognize every part belonging to the same product via a consistent **per-product color palette** across the marker canvas, product legend, sidebar cards, saved previews, and printed sheets, add products via the searchable **Visual Product Picker Modal**, and balance layers with **Auto-Match Layers** (`≤ Max Layers` or `= Exact Layers`).
- **Dedicated Materials Catalog & Linked GSM ⇄ m/kg Costing** — Gives every fabric its own profile with photo, specifications (composition, GSM, stretch, supplier, notes), color swatches, a live **Quick Layer Weight & Cost Estimator**, bidirectional **GSM (`g/m²`) ⇄ Meters/kg (`m/kg`)** yield-based weight costing (`1-Layer Weight = Marker Length ÷ m/kg`), and full used vs. wasted fabric weight & cost breakdowns.
- **Products Grid, Categories, Pinning, 1:1 Solo & Whole-Unit Extraction** — Organizes pattern parts under parent product cards with live search, **Pin / Unpin** to top, custom **Product Categories**, compressed cover photos, a dedicated parts editor page, **1:1 Solo Part** exports (`1:1 SVG`, `1:1 DXF`, `1:1 Print`, batch solo SVGs, PNG sheets), and **Whole Product Unit** extraction (**`Whole Unit SVG`**, **`Whole Unit DXF`**, **`Print Whole Unit`**) that automatically repeats every part by its `Qty / Unit` (`×2`, `×3`, etc.) into one 1:1 sheet with a `10 × 10 cm` scale check.
- **Universal Photo Digitizer & PatternCut Studio** — Automatically detects pattern pieces from any image type (digital/colored-background sewing sheets, black-on-white CAD/PDF line art, transparent PNGs, and camera photos) using border-seeded flood-fill, OpenCV contours, and an interactive ruler calibrator.
- **Roll Width Optimizer, Labeled Markers & Order Report** — Benchmarks roll widths (130–200 cm) with weight-scaled Chart.js cost/waste comparisons, renders product number + part name + mirror (`· M`) labels in both preview and 1:1 SVG exports, and exports CSV consumption reports.
- **Multi-User Isolation, Password Management & Session Persistence** — Scopes all materials, patterns, orders, covers, pins, categories, saved nests, best-nest caches, and user settings by `user_id` in SQLite; provides an **Account** modal for **Change Password**, workspace JSON backup, cache clearing, and account deletion; and preserves active tabs, roll controls, and final nesting results across refreshes and High-Contrast Light / Glare-Free Dark theme toggles.
- **Optional Gemini AI Backend** — Retains backend endpoints for AI Vision pattern label reading, Arabic/English order parsing, and AI Perfect Nest (`Controlled` / `Full Control`), hidden on the frontend UI by default to keep the workspace focused.

### Security
- **JWT Bearer Authentication** — Issues HS256-signed access tokens with explicit UTC expiration (`JWT_EXPIRE_MINUTES`) and server-side user verification on every protected request.
- **Email Verification Lifecycle** — Generates 24-hour expiring UUID v4 verification tokens delivered via Brevo HTTP API (gracefully skipped with a dev log link when `BREVO_API_KEY` is unset).
- **Bcrypt Password Hashing & Self-Service Password Change** — Hashes user credentials with `passlib[bcrypt]` and `bcrypt==4.0.1` and supports authenticated password updates (`POST /api/v1/auth/change-password`) with current-password verification.
- **IP Rate Limiting** — Throttles `/api/v1/auth/login`, `/register`, `/resend-verification`, and `/change-password` to `5/minute` per IP via `slowapi` to mitigate brute-force and abuse.
- **Production Secret Guard & HTTP Headers** — Refuses startup when `APP_ENV=production` and `JWT_SECRET` is unset, enforces explicit CORS origins, and sets `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy`.

### Operations
- **One-Command Hybrid Dev Environment** — Launches a Dockerized Nginx gateway alongside hot-reloading host Uvicorn and static frontend servers via `./dev.sh` and cleanly stops them via `./dev-stop.sh`.
- **Containerized Production Stack** — Deploys `backend` and `frontend` containers with built-in healthchecks, persistent SQLite volume (`patternnest_data`), and optional Cloudflare Zero Trust Tunnel support.
- **High-Contrast Light & Glare-Free Dark Themes** — 4-tier visual depth in Light Mode (distinct page canvas, crisp white windows, recessed sub-panels, and elevated modals) and balanced low-glare Dark Mode across all pages, marker previews, and charts, persisted without flash of unstyled content.

## Architecture

```mermaid
flowchart TB
    subgraph Frontend["Frontend Layer (Nginx, Vanilla ES Modules, Tailwind)"]
        AuthPages["Auth Pages (/login, /register, /verify-email)"]
        AppUI["Nestor Workspace (index.html, app.js, renderer.js, saved-nests.js, materials-view.js)"]
        CutterUI["PatternCut Studio (pattern-cutter.html)"]
        AuthClient["Auth, State and Costing (auth.js, state.js, cost-calculator.js)"]
    end

    subgraph Proxy["Reverse Proxy (Nginx 1.27 Alpine)"]
        Nginx["Nginx Gateway (:8085)"]
    end

    subgraph Backend["Backend Services (FastAPI, Python 3.11, Rust Sparrow)"]
        AuthRoutes["Auth Routes (/api/v1/auth, SlowAPI)"]
        ProtectedRoutes["Protected API Routes (/api/state, /saved-nests, /nest, /nest/jobs, /digitize, /ai)"]
        AuthCtrl["AuthController (JWT HS256, bcrypt, Brevo)"]
        Engines["Nesting and CV Engines (sparrow_engine.py, rect_packer.py, nest_jobs.py, nester.py, digitizer.py)"]
        AIMod["AI Assistant (ai_assistant.py)"]
        UserRepo["UserModel Repository (user_model.py)"]
    end

    subgraph Data["Data Layer"]
        SQLite["SQLite Database (users, materials, patterns, order_items, saved_nests, nest_best_cache, product_covers, pinned_products, product_categories, custom_categories, user_settings)"]
    end

    subgraph External["External Services (Optional)"]
        Gemini["Google Gemini API"]
        Brevo["Brevo Transactional Email API"]
        Cloudflare["Cloudflare Tunnel (cloudflared)"]
    end

    Cloudflare --> Nginx
    AuthPages --> AuthClient
    AppUI --> AuthClient
    CutterUI --> AuthClient
    AuthClient --> Nginx
    Nginx --> AuthRoutes
    Nginx --> ProtectedRoutes
    AuthRoutes --> AuthCtrl
    AuthCtrl --> UserRepo
    AuthCtrl --> Brevo
    ProtectedRoutes --> AuthCtrl
    ProtectedRoutes --> Engines
    ProtectedRoutes --> AIMod
    ProtectedRoutes --> SQLite
    UserRepo --> SQLite
    AIMod --> Gemini
```

## Quick Start

### Prerequisites
- **Python 3.11+** (recommended with `uv` or `pip`)
- **Docker** and **Docker Compose** (v2+)
- **Optional**: A Google Gemini API key (for AI Vision, Perfect Nest, and Quick Order) and a Brevo API key (for sending verification emails)

### One-Command Startup (Recommended)

```bash
# 1. Clone the repository
git clone https://github.com/mohamedfathi540/Nestor.git
cd Nestor

# 2. Configure environment variables
cp .env.example .env

# 3. Start the hybrid development environment
./dev.sh
```

`./dev.sh` starts all development services in the background:
1. **Docker Nginx Gateway** (`nestor_nginx_dev`) on `http://localhost:8085`
2. **Local FastAPI Backend** (`uvicorn --reload`) on `http://localhost:8005`
3. **Local Static Frontend Server** on `http://localhost:5185`
4. **Optional Cloudflare Tunnel** (`cloudflared`) automatically if `CLOUDFLARE_TUNNEL_TOKEN` is set in `.env`

To stop all services cleanly:

```bash
./dev-stop.sh
```

### Docker Deployment (Production)

```bash
# 1. Copy the environment template
cp .env.example .env

# 2. Generate a strong JWT secret and configure .env (set JWT_SECRET, APP_ENV=production, optional GEMINI_API_KEY / BREVO_API_KEY)
python3 -c "import secrets; print(secrets.token_hex(32))"

# 3. Build and start containers
docker compose up -d --build
```

Services exposed:
- **Web Application**: http://localhost:8085
- **Sign In / Register**: http://localhost:8085/login and http://localhost:8085/register
- **API Healthcheck**: http://localhost:8085/api/health
- **Nginx Healthcheck**: http://localhost:8085/health

### Local Development (Alternative)

#### 1. Environment & Database
```bash
cp .env.example .env
# SQLite initializes automatically on backend startup at DB_PATH (default: ./backend/data/nestor.db)
```

#### 2. Backend
```bash
cd backend
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt

# Run FastAPI bound to localhost
DB_PATH=./data/nestor.db uvicorn app.main:app --host 127.0.0.1 --port 8005 --reload
```

#### 3. Frontend
```bash
cd frontend/public
python3 -m http.server 5185 --bind 127.0.0.1
```

## Usage

### Frontend (Recommended)
1. **Register & Verify** — Create an account at `/register`, verify your email via `/verify-email?token=...`, and sign in at `/login`.
2. **Materials Catalog** — Open the **Materials** tab to manage each fabric's photo, specifications (composition, GSM, stretch, supplier, notes), color swatches, **Meters/kg ⇄ GSM** yield, and cost per kg, or preview weights with the **Quick Layer Weight Estimator**.
3. **Products & Digitizer** — Search products, pin frequently used products to the top, organize products into custom categories (`Manage Categories`, filter pills, and **Group by Category**), upload cover photos, click any product to open its dedicated parts page, edit shapes, extract any solo part at **1:1 scale** (`1:1 SVG`, `1:1 DXF`, `1:1 Print`, `1:1 Solo SVGs`, or PNG), or extract the **Whole Product Unit** (`Whole Unit SVG`, `Whole Unit DXF`, `Print Whole Unit`) with every part repeated by its `Qty / Unit`.
4. **PatternCut Studio** — Open `/pattern-cutter.html` and drop any pattern photo, digital sewing sheet, or line drawing directly onto the upload screen; Auto mode extracts all parts cleanly, lets you calibrate dimensions with a ruler, preserves your session across refreshes, and pushes parts directly into Nestor.
5. **Marker Nesting, Manual Arrange & Saved Results** — Filter the **Production Order** by **Fabric Material**, add products via the **Visual Product Picker**, optimize layers with **Auto-Match Layers**, enable **Hand-Tracing Mode**, **Ruler Grid**, **Allow Mirror Flip**, or **Bulk Block**, and run **Sparrow** (with automatic Warm-Start & Best-Known Learning Memory). Click **Move Pieces** to drag, multi-select (`Shift+Click`, **`☑ Multi-Select`**, or box-select), rotate, or mirror (`⮂ Mirror ↔` / `⮃ Mirror ↕`) parts together. Click **Save Result** to archive a marker by name, day date, and notes in the **Saved Results** tab, reopen it with its full order & settings (and click **`← Leave Saved Nest`** to return), or re-print anytime.
6. **Roll Width Optimizer & Order Report** — Compare utilization, total roll meters, used/wasted weight (kg), and weight-based cost across roll widths and export full order consumption reports.
7. **Account & Security** — Click **Account** in the top bar to change your password (`Password & Security`), export a workspace JSON backup, clear the local UI/nest cache, sign out, or permanently delete your account and all associated workspace data (`Account & Data`).

### API Endpoints

#### Public Endpoints
1. **Health Check** via `GET /api/health`
2. **Register Account** via `POST /api/v1/auth/register`
3. **Sign In (JWT)** via `POST /api/v1/auth/login`
4. **Verify Email Token** via `GET /api/v1/auth/verify?token=<uuid>`
5. **Resend Verification Email** via `POST /api/v1/auth/resend-verification`

#### Protected Endpoints (`Authorization: Bearer <token>`)
1. **Current User Profile** via `GET /api/v1/auth/me`
2. **Change Password** via `POST /api/v1/auth/change-password`
3. **Delete Account & Data** via `DELETE /api/v1/auth/account`
4. **Load User Workspace** via `GET /api/state`
5. **Save User Workspace** via `PUT /api/state`
6. **Clear User Workspace** via `POST /api/reset`
7. **Digitize Pattern Photo (OpenCV)** via `POST /api/digitize`
8. **Run Server-Side Nesting (Shapely / Sparrow)** via `POST /api/nest`
9. **Async Sparrow Nesting Jobs (Single or Parallel `parallelRuns`, Warm-Start & Mirror)** via `POST /api/nest/jobs`, `GET /api/nest/jobs/{job_id}`, and `DELETE /api/nest/jobs/{job_id}`
10. **Saved Nesting Results CRUD** via `GET /api/saved-nests`, `GET /api/saved-nests/{nest_id}`, `POST /api/saved-nests`, `PUT /api/saved-nests/{nest_id}`, and `DELETE /api/saved-nests/{nest_id}`
11. **AI Pattern Vision Reader (Backend)** via `POST /api/ai/read-pattern`
12. **AI Waste Advisor / Perfect Nest / Order Parser (Backend)** via `POST /api/ai/advise-waste`, `POST /api/ai/perfect-nest`, and `POST /api/ai/parse-order`

## Project Structure

```text
Nestor/
├── backend/
│   ├── app/
│   │   ├── main.py                 # FastAPI app, CORS, security headers, public & protected routers
│   │   ├── config.py               # Pydantic BaseSettings (.env loader, JWT guard & Sparrow config)
│   │   ├── database.py             # SQLite schema, user-scoped state, saved_nests & nest_best_cache CRUD
│   │   ├── sparrow_engine.py       # Rust Sparrow (jagua-rs) adapter, warm-start learning, mirror & bulk interlocking
│   │   ├── rect_packer.py          # Guillotine rectangular snap-packer for pure-rectangular batches
│   │   ├── nest_jobs.py            # Async background nesting job manager & status polling
│   │   ├── nester.py               # Shapely + NumPy 2D polygon nesting engine & Sparrow/RectPack dispatcher
│   │   ├── digitizer.py            # OpenCV universal contour & polygon extractor from photos/diagrams
│   │   ├── ai_assistant.py         # Gemini AI Vision, Waste Advisor, Perfect Nest & Order Parser
│   │   ├── controllers/
│   │   │   └── auth_controller.py  # JWT, bcrypt, Brevo email sender, get_current_user dependency
│   │   ├── models/
│   │   │   └── user_model.py       # SQLite User repository (CRUD & cascading delete)
│   │   ├── routes/
│   │   │   └── auth.py             # Rate-limited /api/v1/auth/* endpoints
│   │   └── schemas/
│   │       ├── auth_schemas.py     # Pydantic request/response models for auth
│   │       └── nest_schemas.py     # Pydantic schemas for Sparrow async nesting jobs
│   ├── tests/
│   │   ├── test_sparrow_engine.py  # Unit tests for Sparrow engine geometry & job integration
│   │   └── test_saved_nests.py     # Unit tests for saved_nests CRUD, validation & per-user isolation
│   ├── seed/                       # Initial seed JSON templates (materials, products, orders)
│   ├── data/                       # Local SQLite database directory (gitignored)
│   ├── requirements.txt            # Python backend dependencies
│   └── Dockerfile                  # Multi-stage Rust Sparrow + Python 3.11-slim backend image
├── frontend/
│   ├── public/
│   │   ├── index.html              # Main Nestor workspace shell (Nesting, Saved Results, Products, Materials, Optimizer, Report)
│   │   ├── pattern-cutter.html     # PatternCut Studio multi-part extractor & calibrator
│   │   ├── login.html              # Sign-in page with unverified-email resend UX
│   │   ├── register.html           # Registration page with client-side password validation
│   │   ├── verify-email.html       # Email verification token landing page
│   │   ├── logo.png                # Custom full-bleed Nestor brand logo (256x256)
│   │   ├── favicon.png             # Custom Nestor browser tab favicon (64x64)
│   │   ├── css/
│   │   │   └── styles.css          # High-contrast light mode (4-tier depth) & glare-free dark mode styles
│   │   └── js/
│   │       ├── auth.js             # Auth store (nestor-auth), Bearer apiFetch & 401 guard
│   │       ├── state.js            # User-scoped state, per-product colors, UI session & last-nest persistence
│   │       ├── saved-nests.js      # Saved Results tab, notes/date modal, full workspace restore & Leave mode
│   │       ├── cost-calculator.js  # Yield-based weight/cost & bidirectional GSM <-> m/kg math
│   │       ├── materials-view.js   # Materials catalog grid, profile editor, colors, specs & estimator
│   │       ├── app.js              # Main UI event bindings, Sparrow polling, Hand-Tracing & account controls
│   │       ├── renderer.js         # Products grid, product-colored SVG marker, ruler grid & multi-select move
│   │       ├── nesting-engine.js   # Client-side bitmask 2D nesting engine, mirror & bulk interlocking
│   │       ├── digitizer.js        # Client-side photo threshold & polygon preview
│   │       ├── part-editor.js      # Interactive polygon cleanup & brush editor
│   │       ├── part-sources.js     # IndexedDB source photo cache
│   │       └── exporters.js        # 1:1 solo, whole-unit & merged SVG/DXF/Print, Cutting Sheets & CSV exporters
│   ├── nginx.conf                  # Production Nginx config (static files, 180s /api proxy & auth routes)
│   └── Dockerfile                  # Nginx 1.27-alpine frontend container image
├── Docker/
│   ├── docker-compose.dev.yml      # Hybrid dev Nginx reverse proxy container
│   └── Nginx/
│       └── Default.dev.conf        # Dev Nginx routing (180s timeout) to host backend/frontend ports
├── docker-compose.yml              # Production multi-container stack (+ optional cloudflared)
├── dev.sh                          # One-command hybrid dev startup script
├── dev-stop.sh                     # Clean teardown script for hybrid dev services
└── .env.example                    # Environment variable template
```

## Configuration

See [`.env.example`](.env.example) for the complete list of supported variables.

| Variable | Description |
| --- | --- |
| `APP_ENV` | Runtime environment (`development` or `production`). In `production`, `JWT_SECRET` is strictly required. |
| `JWT_SECRET` | Cryptographically random secret used to sign HS256 JWT access tokens. |
| `JWT_EXPIRE_MINUTES` | Access token lifetime in minutes (default: `60`). |
| `DB_PATH` | Path to the SQLite database file (default: `./backend/data/nestor.db` locally, `/app/data/patternnest.db` in Docker). |
| `CORS_ORIGINS` | Comma-separated allow-list of trusted frontend origins. |
| `FRONTEND_URL` | Base URL used when generating email verification links (e.g., `http://localhost:8085`). |
| `BREVO_API_KEY` | Optional Brevo API key for sending verification emails (skipped gracefully in dev if unset). |
| `SENDER_EMAIL` / `SENDER_NAME` | Sender identity displayed on verification emails. |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Optional Google Gemini API key and model name (default: `gemini-2.5-flash`) for AI features. |
| `SPARROW_BIN` | Path to the compiled Rust Sparrow (`jagua-rs`) binary (default: `/usr/local/bin/sparrow`). |
| `SPARROW_DEFAULT_TIME_SEC` / `SPARROW_MAX_TIME_SEC` | Default (`15`s) and maximum (`120`s) runtime limits for Sparrow continuous-geometry nesting jobs. |
| `APP_PORT` / `PORT_NGINX` | External HTTP port exposed by Nginx (default: `8085`). |
| `PORT_BACKEND` / `PORT_FRONTEND` | Host ports used by `./dev.sh` (defaults: `8005` and `5185`). |
| `CLOUDFLARE_TUNNEL_TOKEN` | Optional Cloudflare Zero Trust Tunnel token for HTTPS public exposure. |

## Security

| Layer | Component | Purpose |
| --- | --- | --- |
| Authentication | `AuthController` (`PyJWT` HS256) | Issues and validates signed Bearer JWTs with hardcoded algorithm verification and UTC `exp` checks. |
| Password Storage | `passlib[bcrypt]` + `bcrypt==4.0.1` | Salted bcrypt password hashing with zero plaintext credential storage. |
| Account Verification | UUID v4 + 24h TTL (`users` table) | Blocks unverified accounts from signing in and expires stale verification links after 24 hours. |
| Authorization | `get_current_user` + `user_id` scoping | Re-validates active/verified user status on every request and scopes all SQLite queries strictly by `user_id`. |
| Rate Limiting | `slowapi` (`5/minute` per IP) | Protects `/login`, `/register`, `/resend-verification`, and `/change-password` against brute-force and abuse. |
| Transport & Headers | FastAPI middleware + Nginx | Enforces explicit CORS origins, `X-Content-Type-Options: nosniff`, `X-Frame-Options: SAMEORIGIN`, and `Permissions-Policy`. |
| Upload Validation | `main.py` (`MAX_UPLOAD_BYTES`) + `database.py` | Caps uploaded photos at 25 MB and validates cover image data URLs before persistence. |

## Optional Setup: Brevo Email & Gemini AI

To enable real email verification delivery and AI-assisted nesting/digitizing, add the following keys to `.env` and restart the backend:

```env
# Brevo transactional email (https://app.brevo.com)
BREVO_API_KEY="xkeysib-your-brevo-api-key"
SENDER_EMAIL="no-reply@yourdomain.com"
SENDER_NAME="Nestor"
FRONTEND_URL="https://nesting.yourdomain.com"

# Google Gemini AI (https://aistudio.google.com/apikey)
GEMINI_API_KEY="your-gemini-api-key"
GEMINI_MODEL="gemini-2.5-flash"
```

When `BREVO_API_KEY` is omitted in `development` mode, Nestor skips external email delivery and logs the `/verify-email?token=...` verification URL directly to the backend console.

## Tech Stack

### Backend
- **Python 3.11** - Core backend runtime
- **FastAPI 0.115** - REST API framework and OpenAPI schema generation
- **Sparrow (`jagua-rs` / Rust)** - High-density continuous-geometry 2D nesting engine
- **SQLite3** - Embedded relational database with foreign-key cascading and per-user tables
- **OpenCV & NumPy** - Server-side pattern photo thresholding and contour extraction
- **Shapely** - True-polygon 2D collision detection and nesting geometry
- **PyJWT & Passlib (bcrypt)** - Stateless JWT sessions and password hashing
- **SlowAPI & httpx** - IP rate limiting and async HTTP client for Brevo
- **Google GenAI SDK** - Gemini Vision and text-generation workflows

### Frontend
- **HTML5 & Vanilla ES Modules** - Zero-build modular frontend architecture
- **Tailwind CSS** - Responsive utility-first styling with dark mode
- **Chart.js** - Interactive roll-width waste and cost charts
- **Lucide Icons** - Clean vector UI iconography
- **SVG & HTML5 Canvas** - Interactive 2D cutting markers, polygon previews, and image compression

### DevOps & Infrastructure
- **Docker & Docker Compose** - Multi-container builds, healthchecks, and volume persistence
- **Nginx 1.27 Alpine** - Static asset delivery, gzip compression, auth route aliases, and `/api` reverse proxy
- **Cloudflare Tunnel (`cloudflared`)** - Optional zero-open-port HTTPS exposure

## Testing

### Backend Verification
Run Sparrow unit tests and verify authentication/state protection:

```bash
PYTHONPATH=./backend ./backend/.venv/bin/python -m unittest discover -s backend/tests

DB_PATH=./backend/data/nestor.db PYTHONPATH=./backend ./backend/.venv/bin/python -c '
from fastapi.testclient import TestClient
from app.main import app

with TestClient(app) as client:
    assert client.get("/api/health").status_code == 200
    assert client.get("/api/state").status_code == 401
    print("Health & auth protection verified.")
'
```

### Frontend Syntax Check
Validate all frontend ES modules with Node.js (if installed):

```bash
for f in auth state saved-nests cost-calculator materials-view renderer app nesting-engine exporters part-editor digitizer; do
  node --check "frontend/public/js/${f}.js"
done
```

### Debugging the Auth & State Flow

1. **Check backend health**:
   ```bash
   curl -s http://127.0.0.1:8085/api/health
   ```
   Expected JSON:
   ```json
   {"status":"ok","backend":"Python FastAPI + OpenCV + Shapely + SQLite","aiEnabled":true,"authEnabled":true}
   ```
2. **Sign in and inspect your workspace state**:
   ```bash
   TOKEN=$(curl -s -X POST http://127.0.0.1:8085/api/v1/auth/login \
     -H "Content-Type: application/json" \
     -d '{"email":"you@example.com","password":"your-password"}' | python3 -c "import sys,json; print(json.load(sys.stdin)['access_token'])")

   curl -s http://127.0.0.1:8085/api/state -H "Authorization: Bearer $TOKEN" | head -c 300
   ```
3. **Inspect logs**:
   - Hybrid dev (`./dev.sh`): check `/tmp/nestor/logs/backend.log` and `docker logs nestor_nginx_dev`
   - Docker production: `docker compose logs -f backend frontend`

## Recent Changes

| Date | Change | Details |
| --- | --- | --- |
| 2026-12-27 | **Whole Product Unit 1:1 Extraction** | Added **`Whole Unit SVG`**, **`Whole Unit DXF`**, and **`Print Whole Unit`** in Product Detail (`exporters.js`, `renderer.js`), automatically repeating every part by its `Qty / Unit` (`×2`, `×3`, etc.) into one 1:1 sheet with a `10 × 10 cm` scale check. |
| 2026-12-27 | **Fabric Filter, Full Saved-Nest Restore & Per-Product Colors** | Added **Filter by Fabric Material** to the Production Order card, upgraded Saved Nests to capture & restore their full Production Order and roll/cutting rules with a **`← Leave Saved Nest`** button returning to the live workspace, and assigned a consistent distinct color per product across the marker, legend, sidebar, saved previews, and printed sheets. |
| 2026-12-27 | **Warm-Start & Best-Known Learning Memory** | Added per-user `nest_best_cache` SQLite table, deterministic problem hashing, Sparrow `-i` warm-starting and `-s` RNG seed tracking, and automatic Saved Results benchmarking so future runs warm-start from and never regress below your best-ever layout. |
| 2026-12-27 | **Auto & Manual Mirror Flip + Multi-Select Group Move** | Added **Allow Mirror Flip** (left/right reflection) for both Sparrow and Browser JS auto-nesting, **`⮂ Mirror ↔` / `⮃ Mirror ↕`** (`M` / `Shift+M`) in Manual Move Mode, and **Multi-Select & Group Move** (`Shift+Click`, `☑ Multi-Select`, and marquee box-select) with group snapping, nudging, and rotation. |
| 2026-12-27 | **Hand-Tracing Mode, Ruler Grid & Interlocked Bulk Blocks** | Added **Hand-Tracing Mode (Real Scale)** (`≥ 2.0 cm` selvage, `≥ 0.8 cm` chalk gap), toggleable **10 cm / 50 cm Ruler Grid** with Y-axis cm ticks and per-50 cm column-width safety margin bar, and upgraded **Bulk Block** packing with true-polygon `0°/180°` interlocking and concave outer contours. |
| 2026-12-24 | **Saved Nesting Results & High-Contrast Light / Glare-Free Dark Themes** | Added per-user `saved_nests` SQLite table, `/api/saved-nests` CRUD API, unit tests (`test_saved_nests.py`), **Saved Results** tab (`saved-nests.js`) with name, day date, notes over the result, in-place editing, and Cutting Sheet / 1:1 re-printing; fixed all dark-mode lighting/glare issues and upgraded Light Mode to 4-tier high-contrast window depth (`styles.css`). |
| 2026-12-19 | **Visual Product Picker Modal** | Replaced the native Production Order `<select>` dropdown with a searchable visual picker featuring cover thumbnails, category/pin filter pills, multi-select checkboxes, and 1-click **Add Entire Category**. |
| 2026-12-19 | **Streamlined Account Modal & UI Cleanup** | Renamed the top-bar account trigger to `Account`, focused the modal on **Password & Security** + **Account & Data**, hid unused AI controls and duplicate material bars on the frontend (keeping backend endpoints intact), and fixed dark-mode styling for the Layer Optimizer bar. |
| 2026-12-19 | **Parallel Multi-Seed Sparrow (`3×45s`)** | Added `parallelRuns` multi-core execution to `sparrow_engine.py` and upgraded **Server Max-Density** to an Auto-Best workflow (instant 4-combo LNS sweep + 3 concurrent 45s Sparrow workers while keeping 90° Rotation user-controlled). |
| 2026-12-19 | **Change Password, User Settings & Auto-Match Layers** | Added rate-limited `POST /api/v1/auth/change-password`, per-user `user_settings` SQLite persistence, workspace JSON backup & cache-clear tools, **Auto-Match Layers** (`≤ Max` / `= Exact`), and uncapped order/part quantities. |
| 2026-12-17 | **Product Categories & Category Manager** | Added per-user `product_categories` and `custom_categories` tables, category filter pills, **Group by Category** view, inline card category assignment, and a **Manage Categories** modal (add, rename, delete, bulk-assign products, `+ Order`) with dark-mode fixes. |
| 2026-12-17 | **Product Search & Pinning** | Added live product search (by name, category, part, or fabric), **Pinned Only** filter, and per-user `pinned_products` SQLite persistence to keep pinned products at the top of the library. |
| 2026-12-17 | **90°/270° Rotation Overlap Fix & Full-Width Layout** | Fixed a double dimension swap in `nesting-engine.js` `buildMaskSpans()` that caused 90°/270° rotated pieces to overlap, expanded workspace containers to `max-w-[1920px]` with a wider sidebar, and restructured Production Order card headers so full product names never truncate. |
| 2026-12-17 | **Used & Wasted Fabric Weight/Cost Breakdown** | Added explicit used vs. wasted fabric weight (kg) and cost breakdown across KPI cards, Roll Width Optimizer, and Order Report tables. |
| 2026-12-15 | **Materials Catalog & Linked GSM ⇄ m/kg Yield Costing** | Added a dedicated **Materials** tab and profile view (`materials-view.js`) with photos, specs, color swatches, Quick Layer Weight Estimator, bidirectional **GSM ⇄ Meters/kg** conversion (`cost-calculator.js`), and automatic weight-based costing across Nesting, Optimizer, Order Report, AI Advisor, and CSV exports. |
| 2026-12-15 | **Final Nest Persistence & Theme Preservation** | Persisted the final placed nesting result (Sparrow, AccuNest LNS, or AI) per user across page refreshes and fixed Dark/Light theme switching so it re-renders the current nest without resetting it. |
| 2026-12-15 | **1:1 Solo Part Exports & Marker Part Labels** | Added `1:1 SVG` (with 5 cm ruler check), `1:1 DXF` (mm), `1:1 Print`, batch solo SVGs, and PNG part sheet exports, plus centered `Product #N` + `Part Name` labels inside both the live preview and 1:1 marker SVG. |
| 2026-12-15 | **Sparrow (`jagua-rs`) Continuous Nesting Engine** | Integrated the Rust Sparrow nesting binary via multi-stage Docker build, async `/api/nest/jobs` endpoints, 180s Nginx proxy timeouts, arbitrary-angle polygon transforms, and unit tests (`test_sparrow_engine.py`). |
| 2026-12-14 | **Place Large Parts at Roll Edges** | Added a nesting option (`#chk-large-edges`) that slides large main panels flush against the top and bottom selvage edges while nesting smaller parts in the center channel. |
| 2026-12-14 | **Persistent UI Session Buffer** | Added user-scoped session persistence across refreshes for active tab, product detail view, selected product/material, roll controls, and PatternCut Studio's uploaded photo (IndexedDB). |
| 2026-12-14 | **AI Controlled vs. Full Control Modes** | Added a **Controlled / Full Control** mode toggle next to AI Perfect Nest so users can lock Roll Width, Sets/Lay, Layers, Selvage, and Blade Gap or allow AI to optimize them (with 90° Rotation always locked). |
| 2026-12-14 | **Universal Pattern Detection & Upload-First Studio** | Upgraded PatternCut Studio and the OpenCV digitizer with Auto multi-mode detection (digital/colored backgrounds, black-on-white CAD line art, transparent PNGs, and camera photos) and removed the demo preload in favor of a direct upload screen. |
| 2026-12-14 | **Custom Branding & UI Polish** | Installed full-bleed custom `logo.png` and `favicon.png` across all pages, fixed dark-mode alert contrast, widened the navbar to eliminate scrolling/truncation, and cleaned up generic placeholders. |
| 2026-12-14 | **Products Grid & Cover Photos** | Converted the Products & Parts tab into a visual card grid with compressed cover photo uploads, per-user SQLite persistence (`product_covers`), and a dedicated product parts detail page. |
| 2026-12-14 | **Full-Stack Auth & Data Isolation** | Added JWT authentication, bcrypt hashing, Brevo email verification, SlowAPI rate limiting, `/login` / `/register` / `/verify-email` pages, account deletion, and strict `user_id` database scoping. |
| 2026-12-14 | **Project Rebrand to Nestor** | Renamed the application, containers, and UI branding to Nestor. |
| 2026-12-14 | **Same-Product Nesting Grouping** | Added grouping support to keep parts of the same product clustered together during multi-product marker nesting. |
| 2026-12-14 | **AI Perfect Nest & 90° Rotation** | Added Gemini-powered layout strategy optimization, 90° part rotation controls, and a live nesting progress indicator. |
| 2026-12-14 | **Bitmask Nesting Optimization** | Refactored the 2D nesting engine with bitmask compilation and improved placement heuristics for faster runs. |
| 2026-12-14 | **PatternCut Studio & Opposite Pairing** | Added standalone multi-part photo extraction (`pattern-cutter.html`), opposite-pair interlocking, and higher-precision digitizer contours. |
| 2026-12-08 | **Hybrid Development Environment** | Added `dev.sh`, `dev-stop.sh`, and Dockerized Nginx dev proxy configuration. |
| 2026-12-07 | **Initial Full-Stack Release** | Initialized FastAPI backend, OpenCV digitizer, Shapely nester, SQLite storage, and Gemini AI assistants. |

## License

This repository does not currently include a standalone `LICENSE` file. All rights are reserved by the repository owner unless a license is added.

## Self-Hosting Guide

### Phase 1: Server Preparation
- Provision a Linux host with Docker and Docker Compose v2 installed.
- Clone the repository and create `.env` from `.env.example`.

### Phase 2: Configure Secrets & Launch
```bash
cp .env.example .env
# Set APP_ENV=production and a 64-char hex JWT_SECRET in .env
docker compose up -d --build
```
Verify both containers report healthy:
```bash
docker compose ps
```

### Phase 3: HTTPS Exposure (Optional Cloudflare Tunnel)
1. Uncomment the `cloudflared` service in [`docker-compose.yml`](docker-compose.yml).
2. Add `CLOUDFLARE_TUNNEL_TOKEN` to `.env` and set `FRONTEND_URL` and `CORS_ORIGINS` to your public HTTPS domain.
3. Point your Cloudflare Public Hostname to `http://frontend:80` and run `docker compose up -d`.

### Troubleshooting

- **`RuntimeError: JWT_SECRET must be configured in environment variables when APP_ENV=production`**
  Generate a secret with `python3 -c "import secrets; print(secrets.token_hex(32))"`, add `JWT_SECRET=<value>` to `.env`, and restart the backend container (`docker compose up -d`).
- **`429 Too Many Requests` on `/api/v1/auth/login` or `/register`**
  SlowAPI limits auth endpoints to 5 requests per minute per IP. Wait 60 seconds before retrying.
- **Sessions log out after backend restart in local development**
  Set a fixed `JWT_SECRET` in `.env` so tokens remain valid across Uvicorn reloads instead of generating an ephemeral secret on each startup.
