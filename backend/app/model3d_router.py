"""
Nestor 3D Model & Volume API Router (backend/app/model3d_router.py)
Provides:
  - Protected studio & batch routes under `/api/model3d/*` (`model3d_router`)
  - Service-to-service Inspecto sync bridge routes under `/api/internal/model3d/*` (`internal_model3d_router`)
"""

import json
import os
import re
import secrets
from typing import Any, Dict, List, Optional

import httpx
from fastapi import APIRouter, Body, Depends, Header, HTTPException, Response

from .ai_assistant import is_ai_configured
from .config import get_settings
from .controllers.auth_controller import get_current_user
from .database import (
    delete_product_3d_model,
    get_conn,
    get_product_3d_model,
    list_product_3d_models,
    load_full_state,
    resolve_sync_user_id,
    upsert_product_3d_model,
)
from .model3d_engine import (
    DEFAULT_PHOTO_PARAMS,
    build_product_3d_model,
    calibrate_shape_from_cover_photo,
    compute_pattern_fingerprint,
    derive_product_baseline_params,
    evaluate_mesh_json,
    export_mesh_to_obj_str,
    export_mesh_to_stl_bytes,
    summarize_pattern_parts,
)
from .model3d_jobs import (
    get_batch_job_status,
    preview_model3d_batch,
    run_model3d_batch_sync,
    start_model3d_batch_job,
)
from .schemas.model3d_schemas import (
    Model3DBatchRequest,
    Model3DCalibratePhotoRequest,
    Model3DGenerateRequest,
    Model3DPushInspectoRequest,
    Model3DSaveCalibrationRequest,
)

settings = get_settings()

model3d_router = APIRouter(
    prefix="/api/model3d",
    tags=["3D Model"],
    dependencies=[Depends(get_current_user)],
)


def _sanitize_download_stem(product: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", str(product or "").strip()).strip("._-")
    return (stem or "nestor_model3d")[:80]


def _fetch_product_parts_and_cover(user_id: int, product: str):
    clean_prod = str(product or "").strip()
    if not clean_prod:
        raise HTTPException(status_code=400, detail="Product code is required")

    with get_conn() as conn:
        cur = conn.cursor()
        rows = cur.execute(
            """
            SELECT id, name, product, fabric, width_cm, height_cm, qty_per_unit, poly_json
            FROM patterns
            WHERE user_id = ? AND product = ?
            ORDER BY rowid
            """,
            (user_id, clean_prod),
        ).fetchall()
        cover_row = cur.execute(
            "SELECT cover_data_url FROM product_covers WHERE user_id = ? AND product = ?",
            (user_id, clean_prod),
        ).fetchone()
        cat_row = cur.execute(
            "SELECT category FROM product_categories WHERE user_id = ? AND product = ?",
            (user_id, clean_prod),
        ).fetchone()

    parts = [dict(r) for r in rows]
    cover_url = cover_row["cover_data_url"] if cover_row else None
    category = str(cat_row["category"]) if cat_row and cat_row["category"] else ""
    return clean_prod, parts, cover_url, category


def _enrich_product_3d_response(
    record: Dict[str, Any],
    parts: List[Dict[str, Any]],
    cover_url: Optional[str],
) -> Dict[str, Any]:
    photo_cal = record.get("contourParams", {}).get("photoCalibrated", True) is not False
    part_summary = summarize_pattern_parts(parts) if parts else []
    p3d_by_idx = {
        int(p.get("partIndex", -1)): p
        for p in (record.get("meshJson", {}).get("patternParts3d") or [])
    }
    for ps in part_summary:
        matched = p3d_by_idx.get(int(ps.get("partIndex", -2)))
        if matched:
            ps["role"] = matched.get("role", "")
            ps["colorHex"] = matched.get("colorHex", ps.get("colorHex"))
    return {
        **record,
        "coverDataUrl": cover_url or "",
        "photoCalibrated": bool(photo_cal),
        "partSummary": part_summary,
    }


def _ensure_or_get_product_3d(user_id: int, product: str) -> Dict[str, Any]:
    clean_prod, prod_parts, cover_url, cat = _fetch_product_parts_and_cover(user_id, product)

    existing = get_product_3d_model(user_id, clean_prod, include_mesh=True)
    expected_fp = compute_pattern_fingerprint(prod_parts) if prod_parts else ""
    if existing and existing.get("meshJson", {}).get("verts"):
        cached_fp = str(existing["meshJson"].get("patternFingerprint") or "")
        if not prod_parts or cached_fp == expected_fp:
            return _enrich_product_3d_response(existing, prod_parts, cover_url)

    if not prod_parts:
        raise HTTPException(
            status_code=404,
            detail=f"No digitized pattern parts found for product '{clean_prod}'",
        )

    prev_sa = float(existing.get("seamAllowanceCm", 0.0)) if existing else 0.0
    prev_bucket = float(existing.get("bucketDepthCm", 0.0)) if existing else 0.0
    prev_density = float(existing.get("foamDensityKgM3", 50.0)) if existing else 50.0
    prev_cost = float(existing.get("foamCostPerKg", 145.0)) if existing else 145.0
    prev_notes = str(existing.get("notes") or "") if existing else ""
    prev_source = str(existing.get("sourceType") or "") if existing else ""
    prev_family = str(existing.get("geometryFamily") or "") if (existing and prev_source == "manual_calibrated") else None

    try:
        built = build_product_3d_model(
            prod_parts,
            product_code=clean_prod,
            category=cat,
            geometry_family=prev_family,
            cover_data_url=cover_url,
            use_ai_photo=bool(cover_url and is_ai_configured()),
            seam_allowance_cm=prev_sa,
            bucket_depth_cm=prev_bucket,
            foam_density_kg_m3=prev_density,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    saved = upsert_product_3d_model(
        user_id,
        clean_prod,
        {
            "category": cat,
            "geometryFamily": built["geometryFamily"],
            "sourceType": "manual_calibrated" if prev_source == "manual_calibrated" else built["sourceType"],
            "generationStatus": "ready",
            "seamAllowanceCm": prev_sa,
            "bucketDepthCm": prev_bucket,
            "rimFilletCm": built["photoParams"].get("rimFilletCm", 0.75),
            "foamDensityKgM3": prev_density,
            "foamCostPerKg": prev_cost,
            "coverColorHex": built["coverColorHex"],
            "hasCoolingGel": built["hasCoolingGel"],
            "photoParams": built["photoParams"],
            "metrics": built["metrics"],
            "meshJson": built["meshJson"],
            "notes": prev_notes or built["photoParams"].get("notes", ""),
        },
    )
    return _enrich_product_3d_response(saved, prod_parts, cover_url)


@model3d_router.get("/products")
def api_list_model3d_products(current_user: dict = Depends(get_current_user)):
    uid = current_user["user_id"]
    items = list_product_3d_models(uid, include_mesh=False)
    with get_conn() as conn:
        rows = conn.execute(
            """
            SELECT p.product,
                   COUNT(p.id) AS part_count,
                   COALESCE(pc.category, '') AS category,
                   CASE WHEN cov.cover_data_url IS NOT NULL AND cov.cover_data_url != '' THEN 1 ELSE 0 END AS has_cover,
                   m.geometry_family,
                   m.source_type,
                   m.updated_at AS calibrated_at,
                   m.metrics_json
            FROM patterns p
            LEFT JOIN product_categories pc ON pc.user_id = p.user_id AND pc.product = p.product
            LEFT JOIN product_covers cov ON cov.user_id = p.user_id AND cov.product = p.product
            LEFT JOIN product_3d_models m ON m.user_id = p.user_id AND m.product = p.product
            WHERE p.user_id = ?
            GROUP BY p.product
            ORDER BY p.product
            """,
            (uid,),
        ).fetchall()

    products_catalog = []
    for r in rows:
        d = dict(r)
        raw_m = d.pop("metrics_json", None)
        d["metrics"] = json.loads(raw_m) if raw_m else None
        products_catalog.append(d)

    return {"items": items, "products": products_catalog}


@model3d_router.get("/products/{product}")
def api_get_model3d_product(product: str, current_user: dict = Depends(get_current_user)):
    return _ensure_or_get_product_3d(current_user["user_id"], product)


@model3d_router.post("/products/{product}/generate")
def api_generate_model3d_product(
    product: str,
    req: Model3DGenerateRequest = Body(default_factory=Model3DGenerateRequest),
    current_user: dict = Depends(get_current_user),
):
    user_id = current_user["user_id"]
    clean_prod, prod_parts, cover_url, cat = _fetch_product_parts_and_cover(user_id, product)
    if not prod_parts:
        raise HTTPException(
            status_code=404,
            detail=f"No digitized pattern parts found for product '{clean_prod}'",
        )

    try:
        built = build_product_3d_model(
            prod_parts,
            product_code=clean_prod,
            category=cat,
            geometry_family=req.geometryFamily,
            cover_data_url=cover_url,
            use_ai_photo=req.useAiPhoto,
            seam_allowance_cm=req.seamAllowanceCm,
            bucket_depth_cm=req.bucketDepthCm,
            foam_density_kg_m3=req.foamDensityKgM3,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    saved = upsert_product_3d_model(
        user_id,
        clean_prod,
        {
            "category": cat,
            "geometryFamily": built["geometryFamily"],
            "sourceType": built["sourceType"],
            "generationStatus": "ready",
            "seamAllowanceCm": req.seamAllowanceCm,
            "bucketDepthCm": req.bucketDepthCm,
            "rimFilletCm": built["photoParams"].get("rimFilletCm", 0.75),
            "foamDensityKgM3": req.foamDensityKgM3,
            "foamCostPerKg": req.foamCostPerKg,
            "coverColorHex": built["coverColorHex"],
            "hasCoolingGel": built["hasCoolingGel"],
            "photoParams": built["photoParams"],
            "metrics": built["metrics"],
            "meshJson": built["meshJson"],
            "notes": built["photoParams"].get("notes", ""),
        },
    )
    return _enrich_product_3d_response(saved, prod_parts, cover_url)


@model3d_router.post("/products/{product}/calibrate-photo")
def api_calibrate_model3d_from_photo(
    product: str,
    req: Optional[Model3DCalibratePhotoRequest] = Body(default=None),
    current_user: dict = Depends(get_current_user),
):
    user_id = current_user["user_id"]
    clean_prod, prod_parts, cover_url, cat = _fetch_product_parts_and_cover(user_id, product)
    if not prod_parts:
        raise HTTPException(
            status_code=404,
            detail=f"No digitized pattern parts found for product '{clean_prod}'",
        )
    existing = _ensure_or_get_product_3d(user_id, clean_prod)
    extra_urls = req.extraPhotoDataUrls if req else []

    if not cover_url and not extra_urls:
        raise HTTPException(
            status_code=400,
            detail="Attach a product cover photo first (or add an angle photo) to run photo calibration.",
        )

    primary_photo = cover_url or (extra_urls[0] if extra_urls else None)
    addl_photos = extra_urls if cover_url else extra_urls[1:]

    calibrated_pp = calibrate_shape_from_cover_photo(
        primary_photo,
        product_code=clean_prod,
        geometry_family=existing["geometryFamily"],
        part_summary=summarize_pattern_parts(prod_parts),
        extra_photo_data_urls=addl_photos,
        parts_rows=prod_parts,
    )

    sa = req.seamAllowanceCm if req is not None else float(existing.get("seamAllowanceCm", 0.0))
    bucket = req.bucketDepthCm if req is not None else float(existing.get("bucketDepthCm", 0.0))
    density = req.foamDensityKgM3 if req is not None else float(existing.get("foamDensityKgM3", 50.0))
    foam_cost = req.foamCostPerKg if req is not None else float(existing.get("foamCostPerKg", 145.0))

    rebuilt = build_product_3d_model(
        prod_parts,
        product_code=clean_prod,
        category=cat or existing.get("category") or "",
        geometry_family=existing["geometryFamily"],
        cover_data_url=primary_photo,
        seam_allowance_cm=sa,
        bucket_depth_cm=bucket,
        foam_density_kg_m3=density,
        photo_params_override=calibrated_pp,
    )

    src_type = (
        "photo_calibrated"
        if calibrated_pp.get("calibrationSource") == "gemini_vision_cover"
        else "opencv_calibrated"
    )
    saved = upsert_product_3d_model(
        user_id,
        clean_prod,
        {
            "category": cat or existing.get("category") or "",
            "geometryFamily": existing["geometryFamily"],
            "sourceType": src_type,
            "generationStatus": "ready",
            "seamAllowanceCm": sa,
            "bucketDepthCm": bucket,
            "rimFilletCm": calibrated_pp.get("rimFilletCm", 0.75),
            "foamDensityKgM3": density,
            "foamCostPerKg": foam_cost,
            "coverColorHex": calibrated_pp.get("coverColorHex", "#283882"),
            "hasCoolingGel": bool(calibrated_pp.get("hasCoolingGel", False)),
            "photoParams": calibrated_pp,
            "metrics": rebuilt["metrics"],
            "meshJson": rebuilt["meshJson"],
            "notes": calibrated_pp.get("notes", ""),
        },
    )
    return _enrich_product_3d_response(saved, prod_parts, primary_photo)


@model3d_router.put("/products/{product}/calibration")
@model3d_router.post("/products/{product}/calibration")
def api_save_model3d_calibration(
    product: str,
    req: Model3DSaveCalibrationRequest,
    current_user: dict = Depends(get_current_user),
):
    user_id = current_user["user_id"]
    clean_prod, prod_parts, cover_url, cat = _fetch_product_parts_and_cover(user_id, product)
    existing = _ensure_or_get_product_3d(user_id, clean_prod)
    effective_cat = cat or existing.get("category") or ""

    target_family = req.geometryFamily or existing["geometryFamily"]
    pp = derive_product_baseline_params(
        prod_parts,
        geometry_family=target_family,
        cover_data_url=cover_url,
        product_code=clean_prod,
    ) if prod_parts else dict(DEFAULT_PHOTO_PARAMS)

    if existing.get("photoParams"):
        pp.update(existing["photoParams"])
    if req.photoParams:
        pp.update(req.photoParams)
    if req.rimFilletCm is not None:
        pp["rimFilletCm"] = round(float(req.rimFilletCm), 2)

    hole_changed = bool(pp.get("hasCenterHole")) != bool(existing.get("meshJson", {}).get("hasCenterHole"))
    if target_family != existing["geometryFamily"] or hole_changed:
        rebuilt = build_product_3d_model(
            prod_parts,
            product_code=clean_prod,
            category=effective_cat,
            geometry_family=target_family,
            cover_data_url=cover_url,
            seam_allowance_cm=req.seamAllowanceCm,
            bucket_depth_cm=req.bucketDepthCm,
            foam_density_kg_m3=req.foamDensityKgM3,
            photo_params_override=pp,
        )
        mesh_json = rebuilt["meshJson"]
        pat_area = rebuilt["metrics"]["patternAreaCm2"]
    else:
        mesh_json = existing["meshJson"]
        pat_area = float(existing.get("metrics", {}).get("patternAreaCm2") or 0.0)

    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=req.seamAllowanceCm,
        bucket_depth_cm=req.bucketDepthCm,
        foam_density_kg_m3=req.foamDensityKgM3,
        photo_calibrated=req.photoCalibrated,
        photo_params=pp,
        pattern_area_cm2=pat_area,
    )

    source_type = (
        "photo_calibrated"
        if (req.photoCalibrated and pp.get("calibrationSource") == "gemini_vision_cover")
        else "manual_calibrated"
    )
    has_gel = bool(pp.get("hasCoolingGel", False))
    rim_cm = float(pp.get("rimFilletCm", 0.75))

    saved = upsert_product_3d_model(
        user_id,
        clean_prod,
        {
            "category": effective_cat,
            "geometryFamily": target_family,
            "sourceType": source_type,
            "generationStatus": "ready",
            "seamAllowanceCm": req.seamAllowanceCm,
            "bucketDepthCm": req.bucketDepthCm,
            "rimFilletCm": rim_cm,
            "foamDensityKgM3": req.foamDensityKgM3,
            "foamCostPerKg": req.foamCostPerKg if req.foamCostPerKg is not None else existing.get("foamCostPerKg", 145.0),
            "coverColorHex": pp.get("coverColorHex", existing.get("coverColorHex", "#283882")),
            "hasCoolingGel": has_gel,
            "contourParams": {
                "bucketDepth": round(req.bucketDepthCm, 2),
                "rimFillet": round(rim_cm, 2),
                "hasGelWell": has_gel,
                "photoCalibrated": bool(req.photoCalibrated),
            },
            "photoParams": pp,
            "metrics": evaluated["metrics"],
            "meshJson": mesh_json,
            "notes": req.notes or pp.get("notes", ""),
        },
    )
    return _enrich_product_3d_response(saved, prod_parts, cover_url)


@model3d_router.delete("/products/{product}")
def api_delete_model3d_product(product: str, current_user: dict = Depends(get_current_user)):
    deleted = delete_product_3d_model(current_user["user_id"], product)
    if not deleted:
        raise HTTPException(status_code=404, detail="3D model record not found")
    return {"status": "deleted", "product": product}


@model3d_router.get("/products/{product}/stl")
def api_download_model3d_stl(
    product: str,
    sa: Optional[float] = None,
    bucket: Optional[float] = None,
    current_user: dict = Depends(get_current_user),
):
    rec = _ensure_or_get_product_3d(current_user["user_id"], product)
    seam_cm = float(sa) if sa is not None else float(rec.get("seamAllowanceCm", 0.0))
    bucket_cm = float(bucket) if bucket is not None else float(rec.get("bucketDepthCm", 0.0))
    photo_cal = bool(rec.get("contourParams", {}).get("photoCalibrated", True))
    stl_bytes = export_mesh_to_stl_bytes(
        rec["meshJson"],
        product_code=rec["product"],
        seam_allowance_cm=max(0.0, min(2.0, seam_cm)),
        bucket_depth_cm=max(-2.5, min(2.5, bucket_cm)),
        photo_calibrated=photo_cal,
        photo_params=rec.get("photoParams"),
    )
    stem = _sanitize_download_stem(rec["product"])
    return Response(
        content=stl_bytes,
        media_type="model/stl",
        headers={
            "Content-Disposition": f'attachment; filename="{stem}_1to1_mm.stl"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@model3d_router.get("/products/{product}/obj")
def api_download_model3d_obj(
    product: str,
    sa: Optional[float] = None,
    bucket: Optional[float] = None,
    current_user: dict = Depends(get_current_user),
):
    rec = _ensure_or_get_product_3d(current_user["user_id"], product)
    seam_cm = float(sa) if sa is not None else float(rec.get("seamAllowanceCm", 0.0))
    bucket_cm = float(bucket) if bucket is not None else float(rec.get("bucketDepthCm", 0.0))
    photo_cal = bool(rec.get("contourParams", {}).get("photoCalibrated", True))
    obj_text = export_mesh_to_obj_str(
        rec["meshJson"],
        product_code=rec["product"],
        seam_allowance_cm=max(0.0, min(2.0, seam_cm)),
        bucket_depth_cm=max(-2.5, min(2.5, bucket_cm)),
        photo_calibrated=photo_cal,
        photo_params=rec.get("photoParams"),
    )
    stem = _sanitize_download_stem(rec["product"])
    return Response(
        content=obj_text.encode("utf-8"),
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{stem}_1to1_cm.obj"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@model3d_router.post("/batch/preview")
def api_preview_model3d_batch(
    req: Model3DBatchRequest = Body(default_factory=Model3DBatchRequest),
    current_user: dict = Depends(get_current_user),
):
    return preview_model3d_batch(
        current_user["user_id"],
        categories=req.categories,
        overwrite_existing=req.overwriteExisting,
    )


@model3d_router.post("/batch/jobs")
def api_start_model3d_batch(
    req: Model3DBatchRequest = Body(default_factory=Model3DBatchRequest),
    sync: bool = False,
    current_user: dict = Depends(get_current_user),
):
    if sync:
        return run_model3d_batch_sync(
            current_user["user_id"],
            job_id=secrets.token_urlsafe(14),
            categories=req.categories,
            overwrite_existing=req.overwriteExisting,
            use_ai_photo=req.useAiPhoto,
            seam_allowance_cm=req.seamAllowanceCm,
            foam_density_kg_m3=req.foamDensityKgM3,
            foam_cost_per_kg=req.foamCostPerKg,
        )
    return start_model3d_batch_job(
        current_user["user_id"],
        categories=req.categories,
        overwrite_existing=req.overwriteExisting,
        use_ai_photo=req.useAiPhoto,
        seam_allowance_cm=req.seamAllowanceCm,
        foam_density_kg_m3=req.foamDensityKgM3,
        foam_cost_per_kg=req.foamCostPerKg,
    )


@model3d_router.get("/batch/jobs/{job_id}")
def api_get_model3d_batch_job(job_id: str, current_user: dict = Depends(get_current_user)):
    job = get_batch_job_status(current_user["user_id"], job_id)
    if job is None:
        raise HTTPException(status_code=404, detail="3D batch job not found")
    return job


@model3d_router.post("/push-inspecto")
def api_push_model3d_to_inspecto(
    req: Model3DPushInspectoRequest = Body(default_factory=Model3DPushInspectoRequest),
    current_user: dict = Depends(get_current_user),
):
    inspecto_base = (os.getenv("INSPECTO_API_URL") or settings.INSPECTO_API_URL or "").strip().rstrip("/")
    sync_key = (os.getenv("INTERNAL_SYNC_KEY") or settings.INTERNAL_SYNC_KEY or "").strip()

    if not sync_key:
        raise HTTPException(
            status_code=400,
            detail="INTERNAL_SYNC_KEY is not configured in Nestor .env yet. Set INTERNAL_SYNC_KEY on both Nestor and Inspecto.",
        )

    user_id = current_user["user_id"]
    target_products = req.products or []
    ready_records: List[Dict[str, Any]] = []
    if target_products:
        for prod in target_products[:50]:
            ready_records.append(_ensure_or_get_product_3d(user_id, prod))
    else:
        ready_records = list_product_3d_models(user_id, include_mesh=False, only_ready=True)

    if not inspecto_base:
        return {
            "status": "ready_for_pull",
            "pushed": False,
            "readyCount": len(ready_records),
            "products": [r["modelCode"] for r in ready_records],
            "message": (
                f"{len(ready_records)} calibrated 3D model(s) are published on Nestor's internal bridge "
                "(/api/internal/model3d). Click 'Sync from Nestor' in Inspecto or set INSPECTO_API_URL in .env for 1-click push."
            ),
        }

    if not (inspecto_base.startswith("http://") or inspecto_base.startswith("https://")):
        raise HTTPException(status_code=400, detail="INSPECTO_API_URL must start with http:// or https://")

    headers = {"X-Internal-Sync-Key": sync_key, "Content-Type": "application/json"}
    try:
        with httpx.Client(timeout=15.0) as client:
            if len(target_products) == 1:
                sku = target_products[0].strip()
                resp = client.post(
                    f"{inspecto_base}/api/specs/{sku}/model3d/sync-from-nestor",
                    headers=headers,
                    json={"modelCode": sku},
                )
            else:
                resp = client.post(
                    f"{inspecto_base}/api/specs/model3d/sync-all",
                    headers=headers,
                    json={"products": [r["modelCode"] for r in ready_records]},
                )
        if resp.status_code >= 400:
            raise HTTPException(
                status_code=502,
                detail=f"Inspecto responded with HTTP {resp.status_code}",
            )
        return {
            "status": "pushed",
            "pushed": True,
            "readyCount": len(ready_records),
            "products": [r["modelCode"] for r in ready_records],
            "message": f"Pushed {len(ready_records)} 3D model(s) to Inspecto.",
        }
    except HTTPException:
        raise
    except Exception:
        raise HTTPException(
            status_code=502,
            detail="Could not reach Inspecto at INSPECTO_API_URL. Models remain saved and ready for 'Sync from Nestor' pull.",
        )


# ==================== INTERNAL SERVICE-TO-SERVICE SYNC BRIDGE (NESTOR -> INSPECTO) ====================


def verify_internal_sync_header(
    x_internal_sync_key: Optional[str] = Header(default=None, alias="X-Internal-Sync-Key"),
) -> int:
    if not settings.verify_internal_sync_key(x_internal_sync_key):
        raise HTTPException(status_code=401, detail="Invalid or missing X-Internal-Sync-Key")
    sync_uid = resolve_sync_user_id()
    if sync_uid is None:
        raise HTTPException(status_code=404, detail="No active Nestor sync user found")
    return sync_uid


internal_model3d_router = APIRouter(
    prefix="/api/internal/model3d",
    tags=["Internal 3D Sync Bridge"],
)


@internal_model3d_router.get("")
def internal_list_ready_models(sync_user_id: int = Depends(verify_internal_sync_header)):
    records = list_product_3d_models(sync_user_id, include_mesh=False, only_ready=True)
    items = [
        {
            "schemaVersion": "1.0",
            "modelCode": r["modelCode"],
            "category": r["category"],
            "geometryFamily": r["geometryFamily"],
            "sourceType": r["sourceType"],
            "generationStatus": r["generationStatus"],
            "seamAllowanceCm": r["seamAllowanceCm"],
            "foamDensityKgM3": r["foamDensityKgM3"],
            "coverColorHex": r["coverColorHex"],
            "volumeLiters": r.get("metrics", {}).get("volumeLiters", 0.0),
            "volumeCm3": r.get("metrics", {}).get("volumeCm3", 0.0),
            "estFoamWeightG": r.get("metrics", {}).get("estFoamWeightG", 0.0),
            "dimsCm": r.get("metrics", {}).get("dimsCm", {}),
            "isWatertight": r.get("metrics", {}).get("isWatertight", True),
            "updatedAt": r["updatedAt"],
        }
        for r in records
    ]
    return {"schemaVersion": "1.0", "count": len(items), "items": items}


@internal_model3d_router.get("/{product}")
def internal_get_model3d_payload(
    product: str,
    sync_user_id: int = Depends(verify_internal_sync_header),
):
    rec = get_product_3d_model(sync_user_id, product, include_mesh=True)
    if rec is None or rec.get("generationStatus") != "ready":
        raise HTTPException(status_code=404, detail=f"Ready 3D model not found for SKU '{product}'")
    return {
        "schemaVersion": "1.0",
        "modelCode": rec["modelCode"],
        "category": rec["category"],
        "geometryFamily": rec["geometryFamily"],
        "sourceType": rec["sourceType"],
        "generationStatus": rec["generationStatus"],
        "seamAllowanceCm": rec["seamAllowanceCm"],
        "foamDensityKgM3": rec["foamDensityKgM3"],
        "coverColorHex": rec["coverColorHex"],
        "contourParams": rec["contourParams"],
        "photoParams": rec["photoParams"],
        "metrics": rec["metrics"],
        "meshJson": rec["meshJson"],
        "mesh_json": rec["meshJson"],
        "updatedAt": rec["updatedAt"],
    }


@internal_model3d_router.get("/{product}/stl")
def internal_get_model3d_stl(
    product: str,
    sync_user_id: int = Depends(verify_internal_sync_header),
):
    rec = get_product_3d_model(sync_user_id, product, include_mesh=True)
    if rec is None or rec.get("generationStatus") != "ready":
        raise HTTPException(status_code=404, detail=f"Ready 3D model not found for SKU '{product}'")
    photo_cal = bool(rec.get("contourParams", {}).get("photoCalibrated", True))
    stl_bytes = export_mesh_to_stl_bytes(
        rec["meshJson"],
        product_code=rec["modelCode"],
        seam_allowance_cm=rec["seamAllowanceCm"],
        bucket_depth_cm=rec["bucketDepthCm"],
        photo_calibrated=photo_cal,
        photo_params=rec.get("photoParams"),
    )
    stem = _sanitize_download_stem(rec["modelCode"])
    return Response(
        content=stl_bytes,
        media_type="model/stl",
        headers={
            "Content-Disposition": f'attachment; filename="{stem}.stl"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )


@internal_model3d_router.get("/{product}/obj")
def internal_get_model3d_obj(
    product: str,
    sync_user_id: int = Depends(verify_internal_sync_header),
):
    rec = get_product_3d_model(sync_user_id, product, include_mesh=True)
    if rec is None or rec.get("generationStatus") != "ready":
        raise HTTPException(status_code=404, detail=f"Ready 3D model not found for SKU '{product}'")
    photo_cal = bool(rec.get("contourParams", {}).get("photoCalibrated", True))
    obj_text = export_mesh_to_obj_str(
        rec["meshJson"],
        product_code=rec["modelCode"],
        seam_allowance_cm=rec["seamAllowanceCm"],
        bucket_depth_cm=rec["bucketDepthCm"],
        photo_calibrated=photo_cal,
        photo_params=rec.get("photoParams"),
    )
    stem = _sanitize_download_stem(rec["modelCode"])
    return Response(
        content=obj_text.encode("utf-8"),
        media_type="text/plain; charset=utf-8",
        headers={
            "Content-Disposition": f'attachment; filename="{stem}.obj"',
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        },
    )
