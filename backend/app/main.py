from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Depends, FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from slowapi import _rate_limit_exceeded_handler
from slowapi.errors import RateLimitExceeded

from .ai_assistant import (
    ai_advise_waste,
    ai_parse_order,
    ai_perfect_nest_strategy,
    ai_read_pattern_photo,
    is_ai_configured,
)
from .config import get_settings
from .controllers.auth_controller import get_current_user
from .database import init_db, load_full_state, reset_user_state, save_full_state
from .digitizer import extract_polygon_from_bytes
from .nester import nest_batch_python
from .routes.auth import auth_router, limiter

settings = get_settings()

app = FastAPI(title="Nestor API", version="2.1.0")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.get_cors_origins(),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization"],
)


@app.middleware("http")
async def add_security_headers(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "SAMEORIGIN")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    response.headers.setdefault(
        "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
    )
    return response


@app.on_event("startup")
def on_startup():
    # Fail fast in production if JWT_SECRET is missing
    settings.get_jwt_secret()
    init_db()


class StatePayload(BaseModel):
    materials: List[Dict[str, Any]]
    patterns: List[Dict[str, Any]]
    orderItems: List[Dict[str, Any]]
    productCovers: Optional[Dict[str, str]] = None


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


# ==================== PUBLIC ROUTES ====================

@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "backend": "Python FastAPI + OpenCV + Shapely + SQLite",
        "aiEnabled": is_ai_configured(),
        "authEnabled": True,
    }


app.include_router(auth_router)


# ==================== PROTECTED ROUTES ====================

protected_router = APIRouter(
    prefix="/api",
    dependencies=[Depends(get_current_user)],
)

MAX_UPLOAD_BYTES = 25 * 1024 * 1024  # 25 MB (matches Nginx client_max_body_size)


@protected_router.get("/state")
def get_state(current_user: dict = Depends(get_current_user)):
    return load_full_state(current_user["user_id"])


@protected_router.put("/state")
def put_state(payload: StatePayload, current_user: dict = Depends(get_current_user)):
    save_full_state(
        current_user["user_id"],
        payload.materials,
        payload.patterns,
        payload.orderItems,
        payload.productCovers,
    )
    return {"status": "saved"}


@protected_router.post("/reset")
def reset_state(current_user: dict = Depends(get_current_user)):
    reset_user_state(current_user["user_id"])
    return load_full_state(current_user["user_id"])


@protected_router.post("/digitize")
async def digitize_photo(
    file: UploadFile = File(...),
    orientation: str = Form("horizontal"),
    threshold: Optional[int] = Form(None),
    precision: Optional[float] = Form(None),
    current_user: dict = Depends(get_current_user),
):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded image file is empty")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded image exceeds 25 MB limit")

    kwargs: Dict[str, Any] = {"orientation": orientation, "threshold": threshold}
    if precision is not None:
        kwargs["precision"] = max(0.0002, min(0.05, float(precision)))

    try:
        return extract_polygon_from_bytes(raw, **kwargs)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception:
        raise HTTPException(
            status_code=400, detail="Failed to extract polygon from uploaded image"
        )


@protected_router.post("/nest")
def run_nest(req: NestRequest, current_user: dict = Depends(get_current_user)):
    db = load_full_state(current_user["user_id"])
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


@protected_router.post("/ai/read-pattern")
async def api_ai_read_pattern(
    file: UploadFile = File(...),
    orientation: str = Form("horizontal"),
    current_user: dict = Depends(get_current_user),
):
    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail="Uploaded image file is empty")
    if len(raw) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="Uploaded image exceeds 25 MB limit")
    try:
        cv_res = extract_polygon_from_bytes(raw, orientation=orientation)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if not is_ai_configured():
        return {
            "aiUsed": False,
            "cv": cv_res,
            "message": "Add GEMINI_API_KEY in .env to enable AI label reading.",
        }

    db = load_full_state(current_user["user_id"])
    mat_names = [m["name"] for m in db["materials"]]
    try:
        ai_res = ai_read_pattern_photo(raw, file.content_type or "image/jpeg", mat_names)
        return {"aiUsed": True, "cv": cv_res, "ai": ai_res}
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI Vision error: {exc}")


@protected_router.post("/ai/advise-waste")
def api_ai_advise(
    summary: Dict[str, Any], current_user: dict = Depends(get_current_user)
):
    if not is_ai_configured():
        raise HTTPException(status_code=400, detail="GEMINI_API_KEY is not set in .env")
    try:
        return ai_advise_waste(summary)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI Advisor error: {exc}")


@protected_router.post("/ai/perfect-nest")
def api_ai_perfect_nest(
    payload: Dict[str, Any], current_user: dict = Depends(get_current_user)
):
    if not is_ai_configured():
        raise HTTPException(status_code=400, detail="GEMINI_API_KEY is not set in .env")
    try:
        return ai_perfect_nest_strategy(payload)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI Perfect Nest error: {exc}")


@protected_router.post("/ai/parse-order")
def api_ai_parse_order(
    req: ParseOrderRequest, current_user: dict = Depends(get_current_user)
):
    if not is_ai_configured():
        raise HTTPException(status_code=400, detail="GEMINI_API_KEY is not set in .env")
    db = load_full_state(current_user["user_id"])
    prods = sorted({p["product"] for p in db["patterns"]})
    try:
        return ai_parse_order(req.text, prods)
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"AI Order Parser error: {exc}")


app.include_router(protected_router)
