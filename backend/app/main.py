import os
from typing import Any, Dict, List, Optional
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .database import init_db, load_full_state, save_full_state, seed_defaults
from .digitizer import extract_polygon_from_bytes
from .nester import nest_batch_python
from .ai_assistant import is_ai_configured, ai_read_pattern_photo, ai_advise_waste, ai_parse_order

app = FastAPI(title="PSF API", version="2.0.0")

_default_origins = "http://localhost:8085,http://localhost:5185,http://127.0.0.1:8085,http://127.0.0.1:5185"
_cors_origins = [o.strip() for o in os.getenv("CORS_ORIGINS", _default_origins).split(",") if o.strip()]

app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_methods=["GET", "POST", "PUT", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.on_event("startup")
def on_startup():
    init_db()


class StatePayload(BaseModel):
    materials: List[Dict[str, Any]]
    patterns: List[Dict[str, Any]]
    orderItems: List[Dict[str, Any]]


class NestRequest(BaseModel):
    mode: str = "product"
    groupKey: str = "HT204"
    rollWidthCm: float = 150.0
    selvageCm: float = 2.0
    spacingCm: float = 0.4
    truePoly: bool = True
    allow180Global: bool = True


class ParseOrderRequest(BaseModel):
    text: str


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "backend": "Python FastAPI + OpenCV + Shapely + SQLite",
        "aiEnabled": is_ai_configured(),
    }


@app.get("/api/state")
def get_state():
    return load_full_state()


@app.put("/api/state")
def put_state(payload: StatePayload):
    save_full_state(payload.materials, payload.patterns, payload.orderItems)
    return {"status": "saved"}


@app.post("/api/reset")
def reset_state():
    seed_defaults()
    return load_full_state()


@app.post("/api/digitize")
async def digitize_photo(
    file: UploadFile = File(...),
    orientation: str = Form("horizontal"),
    threshold: Optional[int] = Form(None),
):
    raw = await file.read()
    try:
        return extract_polygon_from_bytes(raw, orientation=orientation, threshold=threshold)
    except Exception as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@app.post("/api/nest")
def run_nest(req: NestRequest):
    db = load_full_state()
    return nest_batch_python(
        patterns=db["patterns"],
        order_items=db["orderItems"],
        mode=req.mode,
        group_key=req.groupKey,
        roll_width_cm=req.rollWidthCm,
        selvage_cm=req.selvageCm,
        spacing_cm=req.spacingCm,
        true_poly=req.truePoly,
        allow_180_global=req.allow180Global,
    )


@app.post("/api/ai/read-pattern")
async def api_ai_read_pattern(
    file: UploadFile = File(...),
    orientation: str = Form("horizontal"),
):
    raw = await file.read()
    # Always run Python OpenCV contour extraction
    cv_res = extract_polygon_from_bytes(raw, orientation=orientation)
    if not is_ai_configured():
        return {"aiUsed": False, "cv": cv_res, "message": "Add GEMINI_API_KEY in .env to enable AI label reading."}

    db = load_full_state()
    mat_names = [m["name"] for m in db["materials"]]
    try:
        ai_res = ai_read_pattern_photo(raw, file.content_type or "image/jpeg", mat_names)
        return {"aiUsed": True, "cv": cv_res, "ai": ai_res}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI Vision error: {exc}")


@app.post("/api/ai/advise-waste")
def api_ai_advise(summary: Dict[str, Any]):
    if not is_ai_configured():
        raise HTTPException(status_code=400, detail="GEMINI_API_KEY is not set in .env")
    try:
        return ai_advise_waste(summary)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI Advisor error: {exc}")


@app.post("/api/ai/parse-order")
def api_ai_parse_order(req: ParseOrderRequest):
    if not is_ai_configured():
        raise HTTPException(status_code=400, detail="GEMINI_API_KEY is not set in .env")
    db = load_full_state()
    prods = sorted({p["product"] for p in db["patterns"]})
    try:
        return ai_parse_order(req.text, prods)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI Order Parser error: {exc}")
