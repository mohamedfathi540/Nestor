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
from .database import (
    create_saved_nest,
    delete_saved_nest,
    get_saved_nest,
    init_db,
    list_saved_nests,
    load_full_state,
    reset_user_state,
    save_full_state,
    update_saved_nest,
)
from .digitizer import extract_polygon_from_bytes
from .model3d_router import internal_model3d_router, model3d_router
from .nest_jobs import cancel_job, create_job, get_job
from .nester import nest_batch
from .routes.auth import auth_router, limiter
from .schemas.nest_schemas import (
    NestJobCreatedResponse,
    NestJobStatusResponse,
    NestRequest,
    SavedNestCreateRequest,
    SavedNestUpdateRequest,
)
from .sparrow_engine import is_sparrow_available

settings = get_settings()

app = FastAPI(title="Nestor API", version="2.2.0")
app.state.limiter = limiter
app.add_exception_handler(RateLimitExceeded, _rate_limit_exceeded_handler)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.get_cors_origins(),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", "Authorization", "X-Internal-Sync-Key"],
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
    pinnedProducts: Optional[List[str]] = None
    productCategories: Optional[Dict[str, str]] = None
    customCategories: Optional[List[str]] = None
    userSettings: Optional[Dict[str, Any]] = None


class ParseOrderRequest(BaseModel):
    text: str


# ==================== PUBLIC ROUTES ====================

@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "backend": "Python FastAPI + OpenCV + Shapely + SciPy 3D + SQLite",
        "aiEnabled": is_ai_configured(),
        "authEnabled": True,
        "sparrowEnabled": is_sparrow_available(),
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
        payload.pinnedProducts,
        payload.productCategories,
        payload.customCategories,
        payload.userSettings,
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
    patterns = req.patterns if req.patterns is not None else db["patterns"]
    order_items = req.orderItems if req.orderItems is not None else db["orderItems"]
    return nest_batch(
        patterns=patterns,
        order_items=order_items,
        mode=req.mode,
        group_key=req.groupKey,
        roll_width_cm=req.rollWidthCm,
        selvage_cm=req.selvageCm,
        spacing_cm=req.spacingCm,
        true_poly=req.truePoly,
        allow_180_global=req.allow180Global,
        allow_90_global=req.allow90Global,
        allow_mirror_global=req.allowMirrorGlobal,
        rect_snap=req.rectSnap,
        engine=req.engine,
        time_limit_sec=min(req.timeLimitSec, settings.SPARROW_MAX_TIME_SEC),
        parallel_runs=req.parallelRuns,
        user_id=current_user["user_id"],
    )


@protected_router.post("/nest/jobs", response_model=NestJobCreatedResponse)
def create_nest_job(req: NestRequest, current_user: dict = Depends(get_current_user)):
    db = load_full_state(current_user["user_id"])
    patterns = req.patterns if req.patterns is not None else db["patterns"]
    order_items = req.orderItems if req.orderItems is not None else db["orderItems"]
    time_limit = max(2, min(req.timeLimitSec, settings.SPARROW_MAX_TIME_SEC))
    effective_engine = (
        "sparrow"
        if (req.engine in ("auto", "sparrow") and is_sparrow_available())
        else "python"
    )
    return create_job(
        user_id=current_user["user_id"],
        engine=effective_engine,
        time_limit_sec=time_limit,
        fn=nest_batch,
        fn_kwargs={
            "patterns": patterns,
            "order_items": order_items,
            "mode": req.mode,
            "group_key": req.groupKey,
            "roll_width_cm": req.rollWidthCm,
            "selvage_cm": req.selvageCm,
            "spacing_cm": req.spacingCm,
            "true_poly": req.truePoly,
            "allow_180_global": req.allow180Global,
            "allow_90_global": req.allow90Global,
            "allow_mirror_global": req.allowMirrorGlobal,
            "rect_snap": req.rectSnap,
            "engine": req.engine,
            "time_limit_sec": time_limit,
            "parallel_runs": req.parallelRuns,
            "user_id": current_user["user_id"],
        },
    )


@protected_router.get("/nest/jobs/{job_id}", response_model=NestJobStatusResponse)
def get_nest_job(job_id: str, current_user: dict = Depends(get_current_user)):
    job = get_job(job_id, current_user["user_id"])
    if job is None:
        raise HTTPException(status_code=404, detail="Nesting job not found")
    return job


@protected_router.delete("/nest/jobs/{job_id}", response_model=NestJobStatusResponse)
def delete_nest_job(job_id: str, current_user: dict = Depends(get_current_user)):
    job = cancel_job(job_id, current_user["user_id"])
    if job is None:
        raise HTTPException(status_code=404, detail="Nesting job not found")
    return job


@protected_router.get("/saved-nests")
def api_list_saved_nests(current_user: dict = Depends(get_current_user)):
    return {"items": list_saved_nests(current_user["user_id"])}


@protected_router.get("/saved-nests/{nest_id}")
def api_get_saved_nest(nest_id: str, current_user: dict = Depends(get_current_user)):
    item = get_saved_nest(current_user["user_id"], nest_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Saved nesting result not found")
    return item


@protected_router.post("/saved-nests", status_code=201)
def api_create_saved_nest(
    req: SavedNestCreateRequest, current_user: dict = Depends(get_current_user)
):
    try:
        return create_saved_nest(
            user_id=current_user["user_id"],
            name=req.name,
            saved_date=req.savedDate,
            notes=req.notes,
            result=req.result,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@protected_router.put("/saved-nests/{nest_id}")
def api_update_saved_nest(
    nest_id: str,
    req: SavedNestUpdateRequest,
    current_user: dict = Depends(get_current_user),
):
    try:
        updated = update_saved_nest(
            user_id=current_user["user_id"],
            nest_id=nest_id,
            name=req.name,
            saved_date=req.savedDate,
            notes=req.notes,
            result=req.result,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    if updated is None:
        raise HTTPException(status_code=404, detail="Saved nesting result not found")
    return updated


@protected_router.delete("/saved-nests/{nest_id}")
def api_delete_saved_nest(nest_id: str, current_user: dict = Depends(get_current_user)):
    deleted = delete_saved_nest(current_user["user_id"], nest_id)
    if not deleted:
        raise HTTPException(status_code=404, detail="Saved nesting result not found")
    return {"status": "deleted", "id": nest_id}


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
app.include_router(model3d_router)
app.include_router(internal_model3d_router)
