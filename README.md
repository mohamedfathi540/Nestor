# Nestor — 2D Fabric Marker & Nesting Software

Production-ready 2D irregular fabric pattern-nesting software with per-product layer calculation, Python OpenCV photo digitization, shared SQLite database, and Gemini AI assistants.

## Architecture
- `backend/` — **Python 3.11 + FastAPI**
  - `app/database.py` — Shared SQLite database (persisted in Docker volume `patternnest_data`, pre-seeded with HT204 & HT202)
  - `app/digitizer.py` — Server-side **OpenCV + NumPy** contour extractor
  - `app/nester.py` — Server-side **Shapely + NumPy** 2D polygon collision & multi-permutation nesting engine
  - `app/ai_assistant.py` — **Gemini AI** (Vision pattern label reader, Waste Reduction Advisor, Arabic/English Natural-Language Order Parser)
  - `app/main.py` — REST API endpoints (`/api/state`, `/api/digitize`, `/api/nest`, `/api/ai/*`)
- `frontend/` — **Nginx Alpine** serving modular HTML/CSS/ES-Module JS and reverse-proxying `/api/*` to `backend:8000`
- `docker-compose.yml` — Runs `backend` + `frontend` (port `8085`) + optional `cloudflared` Cloudflare Tunnel

## Quick Start on Your Server
```bash
cp .env.example .env
# Add your GEMINI_API_KEY (and optional CLOUDFLARE_TUNNEL_TOKEN) in .env
docker compose up -d --build
```
- Open `http://<your-server-ip>:8085`
- API docs (Swagger UI): `http://<your-server-ip>:8085/api/docs`
- For Cloudflare Tunnel, point your Public Hostname (e.g. `nesting.yourdomain.com`) to `http://frontend:80`.
