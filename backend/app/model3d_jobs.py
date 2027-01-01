import logging
import secrets
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Set

from .database import (
    get_model3d_batch_job,
    list_product_3d_models,
    load_full_state,
    upsert_model3d_batch_job,
    upsert_product_3d_model,
)
from .model3d_engine import build_product_3d_model, infer_geometry_family

logger = logging.getLogger("nestor.model3d_jobs")

_EXECUTOR = ThreadPoolExecutor(max_workers=2, thread_name_prefix="nestor-m3d")
_CATEGORY_ALIASES = {
    "seat": "seats",
    "seats": "seats",
    "pillow": "pillows",
    "pillows": "pillows",
    "support": "supports",
    "supports": "supports",
}


def canonicalize_category_key(raw: str) -> str:
    clean = str(raw or "").strip().lower()
    return _CATEGORY_ALIASES.get(clean, clean)


def normalize_target_categories(categories: List[str]) -> Set[str]:
    out: Set[str] = set()
    for c in categories or []:
        canon = canonicalize_category_key(c)
        if canon:
            out.add(canon)
    return out


def preview_model3d_batch(
    user_id: int,
    *,
    categories: List[str],
    overwrite_existing: bool = False,
) -> Dict[str, Any]:
    """Dry-run eligibility scan pairing patterns + product_covers + product_categories for target categories."""
    db = load_full_state(user_id)
    patterns = db.get("patterns") or []
    product_categories: Dict[str, str] = db.get("productCategories") or {}
    product_covers: Dict[str, str] = db.get("productCovers") or {}
    existing_models = {
        m["product"]: m for m in list_product_3d_models(user_id, include_mesh=False)
    }

    target_set = normalize_target_categories(categories)
    parts_by_prod: Dict[str, List[Dict[str, Any]]] = {}
    for p in patterns:
        prod = str(p.get("product") or "").strip()
        if prod:
            parts_by_prod.setdefault(prod, []).append(p)

    # All known products in either patterns or product_categories
    all_products = sorted(set(parts_by_prod.keys()) | set(product_categories.keys()))

    items: List[Dict[str, Any]] = []
    eligible_count = 0
    with_cover_count = 0
    skipped_existing = 0
    skipped_no_pattern = 0

    for prod in all_products:
        raw_cat = str(product_categories.get(prod) or "").strip()
        canon_cat = canonicalize_category_key(raw_cat)
        if target_set and canon_cat not in target_set:
            continue

        prod_parts = parts_by_prod.get(prod) or []
        has_cover = bool(product_covers.get(prod))
        existing = existing_models.get(prod)

        if not prod_parts:
            skipped_no_pattern += 1
            items.append(
                {
                    "product": prod,
                    "category": raw_cat,
                    "partCount": 0,
                    "hasCoverPhoto": has_cover,
                    "geometryFamily": "",
                    "status": "skipped_no_pattern",
                    "existingSourceType": existing["sourceType"] if existing else None,
                }
            )
            continue

        try:
            family = infer_geometry_family(raw_cat, prod_parts, product_code=prod)
        except Exception:
            skipped_no_pattern += 1
            items.append(
                {
                    "product": prod,
                    "category": raw_cat,
                    "partCount": len(prod_parts),
                    "hasCoverPhoto": has_cover,
                    "geometryFamily": "",
                    "status": "skipped_no_pattern",
                    "existingSourceType": existing["sourceType"] if existing else None,
                }
            )
            continue

        if existing and not overwrite_existing:
            skipped_existing += 1
            items.append(
                {
                    "product": prod,
                    "category": raw_cat,
                    "partCount": len(prod_parts),
                    "hasCoverPhoto": has_cover,
                    "geometryFamily": existing.get("geometryFamily") or family,
                    "status": "skipped_existing",
                    "existingSourceType": existing.get("sourceType"),
                    "volumeLiters": existing.get("metrics", {}).get("volumeLiters"),
                }
            )
            continue

        eligible_count += 1
        if has_cover:
            with_cover_count += 1
        items.append(
            {
                "product": prod,
                "category": raw_cat,
                "partCount": len(prod_parts),
                "hasCoverPhoto": has_cover,
                "geometryFamily": family,
                "status": "eligible",
                "existingSourceType": existing.get("sourceType") if existing else None,
            }
        )

    return {
        "categories": categories,
        "overwriteExisting": overwrite_existing,
        "totalMatchingCategory": len(items),
        "eligibleCount": eligible_count,
        "withCoverPhotoCount": with_cover_count,
        "skippedExistingCount": skipped_existing,
        "skippedNoPatternCount": skipped_no_pattern,
        "items": items,
    }


def run_model3d_batch_sync(
    user_id: int,
    *,
    job_id: str,
    categories: List[str],
    overwrite_existing: bool = False,
    use_ai_photo: bool = False,
    seam_allowance_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    foam_cost_per_kg: float = 145.0,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """Execute batch 3D generation synchronously (used both directly in tests and inside ThreadPoolExecutor)."""
    preview = preview_model3d_batch(
        user_id,
        categories=categories,
        overwrite_existing=overwrite_existing,
    )
    db = load_full_state(user_id)
    patterns = db.get("patterns") or []
    product_covers: Dict[str, str] = db.get("productCovers") or {}
    parts_by_prod: Dict[str, List[Dict[str, Any]]] = {}
    for p in patterns:
        prod = str(p.get("product") or "").strip()
        if prod:
            parts_by_prod.setdefault(prod, []).append(p)

    items = list(preview["items"])
    eligible_indices = [idx for idx, it in enumerate(items) if it["status"] == "eligible"]

    job_state: Dict[str, Any] = {
        "jobId": job_id,
        "status": "running",
        "categories": categories,
        "overwriteExisting": overwrite_existing,
        "useAiPhoto": use_ai_photo,
        "totalEligible": len(eligible_indices),
        "processedCount": 0,
        "generatedCount": 0,
        "skippedExistingCount": preview["skippedExistingCount"],
        "skippedNoPatternCount": preview["skippedNoPatternCount"],
        "failedCount": 0,
        "items": items,
        "errorMessage": "",
        "finishedAt": None,
    }
    upsert_model3d_batch_job(user_id, job_state)

    for idx in eligible_indices:
        if cancel_event is not None and cancel_event.is_set():
            job_state["status"] = "cancelled"
            job_state["finishedAt"] = datetime.now(timezone.utc).isoformat()
            return upsert_model3d_batch_job(user_id, job_state)

        entry = items[idx]
        prod = entry["product"]
        cat = entry["category"]
        prod_parts = parts_by_prod.get(prod) or []
        cover_url = product_covers.get(prod)

        try:
            built = build_product_3d_model(
                prod_parts,
                product_code=prod,
                category=cat,
                geometry_family=entry.get("geometryFamily") or None,
                cover_data_url=cover_url,
                use_ai_photo=use_ai_photo,
                seam_allowance_cm=seam_allowance_cm,
                bucket_depth_cm=0.0,
                foam_density_kg_m3=foam_density_kg_m3,
            )
            saved = upsert_product_3d_model(
                user_id,
                prod,
                {
                    "category": cat,
                    "geometryFamily": built["geometryFamily"],
                    "sourceType": built["sourceType"],
                    "generationStatus": "ready",
                    "seamAllowanceCm": seam_allowance_cm,
                    "bucketDepthCm": 0.0,
                    "rimFilletCm": built["photoParams"].get("rimFilletCm", 0.75),
                    "foamDensityKgM3": foam_density_kg_m3,
                    "foamCostPerKg": foam_cost_per_kg,
                    "coverColorHex": built["coverColorHex"],
                    "hasCoolingGel": built["hasCoolingGel"],
                    "photoParams": built["photoParams"],
                    "metrics": built["metrics"],
                    "meshJson": built["meshJson"],
                    "notes": built["photoParams"].get("notes", ""),
                },
            )
            entry["status"] = "ready"
            entry["geometryFamily"] = saved["geometryFamily"]
            entry["volumeLiters"] = saved["metrics"].get("volumeLiters")
            entry["estFoamWeightG"] = saved["metrics"].get("estFoamWeightG")
            entry["coverColorHex"] = saved["coverColorHex"]
            job_state["generatedCount"] += 1
        except Exception as exc:
            logger.exception("Failed generating 3D model for SKU %s", prod)
            entry["status"] = "failed"
            entry["error"] = str(exc)[:240]
            job_state["failedCount"] += 1

        job_state["processedCount"] += 1
        upsert_model3d_batch_job(user_id, job_state)

    job_state["status"] = "completed"
    job_state["finishedAt"] = datetime.now(timezone.utc).isoformat()
    return upsert_model3d_batch_job(user_id, job_state)


def start_model3d_batch_job(
    user_id: int,
    *,
    categories: List[str],
    overwrite_existing: bool = False,
    use_ai_photo: bool = False,
    seam_allowance_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    foam_cost_per_kg: float = 145.0,
) -> Dict[str, Any]:
    """Enqueue a background batch 3D generation job across selected categories."""
    job_id = secrets.token_urlsafe(14)
    preview = preview_model3d_batch(
        user_id,
        categories=categories,
        overwrite_existing=overwrite_existing,
    )
    initial = upsert_model3d_batch_job(
        user_id,
        {
            "jobId": job_id,
            "status": "queued",
            "categories": categories,
            "overwriteExisting": overwrite_existing,
            "useAiPhoto": use_ai_photo,
            "totalEligible": preview["eligibleCount"],
            "processedCount": 0,
            "generatedCount": 0,
            "skippedExistingCount": preview["skippedExistingCount"],
            "skippedNoPatternCount": preview["skippedNoPatternCount"],
            "failedCount": 0,
            "items": preview["items"],
            "errorMessage": "",
            "finishedAt": None,
        },
    )

    def _bg() -> None:
        try:
            run_model3d_batch_sync(
                user_id,
                job_id=job_id,
                categories=categories,
                overwrite_existing=overwrite_existing,
                use_ai_photo=use_ai_photo,
                seam_allowance_cm=seam_allowance_cm,
                foam_density_kg_m3=foam_density_kg_m3,
                foam_cost_per_kg=foam_cost_per_kg,
            )
        except Exception as exc:
            logger.exception("Unhandled error in model3d batch job %s", job_id)
            upsert_model3d_batch_job(
                user_id,
                {
                    **initial,
                    "status": "failed",
                    "errorMessage": str(exc)[:500],
                    "finishedAt": datetime.now(timezone.utc).isoformat(),
                },
            )

    _EXECUTOR.submit(_bg)
    return initial


def get_batch_job_status(user_id: int, job_id: str) -> Optional[Dict[str, Any]]:
    return get_model3d_batch_job(user_id, job_id)
