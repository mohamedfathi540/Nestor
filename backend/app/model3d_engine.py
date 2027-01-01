import base64
import hashlib
import json
import math
import struct
from typing import Any, Dict, List, Optional, Tuple

import cv2
import numpy as np
from scipy.spatial import Delaunay

from . import ai_assistant

ENGINE_MESH_VERSION = "2.1-pattern-driven"

# Distinct CAD palette for per-product Pattern Parts view (falls back cleanly when parts share a color)
PART_ROLE_PALETTE = (
    "#0ea5e9",  # Sky Blue
    "#10b981",  # Emerald
    "#f59e0b",  # Amber
    "#8b5cf6",  # Violet
    "#f43f5e",  # Rose
    "#14b8a6",  # Teal
    "#eab308",  # Gold
)

DEFAULT_PHOTO_PARAMS: Dict[str, Any] = {
    "surfaceProfile": "coccyx_horned",
    "baseWedgeCm": 7.4,
    "rearHornGain": 0.0,
    "outerSlopeGain": 0.0,
    "domeCrownCm": 0.0,
    "uSaddleDepth": 0.0,
    "wellDepth": 0.0,
    "thighChannelDepth": 0.0,
    "centerChannelDepth": 0.0,
    "botBevelCm": 0.35,
    "useSideProfile": True,
    "hasCenterHole": False,
    "holeWidthCm": 0.0,
    "holeDepthCm": 0.0,
    "holeOffsetZRatio": 0.5,
    "rimFilletCm": 0.75,
    "hasCoolingGel": False,
    "coverColorHex": "#283882",
    "calibrationSource": "pattern_baseline",
    "notes": "Reconstructed 1:1 from digitized product pattern parts.",
}

SUPPORTED_FAMILIES = (
    "seat_coccyx",
    "backrest_bolstered",
    "pillow_contoured",
    "wedge_block",
    "extruded_profile",
)


def compute_pattern_fingerprint(parts_rows: List[Dict[str, Any]]) -> str:
    """Deterministic SHA-256 fingerprint over engine version + all digitized pattern parts of a SKU."""
    canon = []
    for p in parts_rows or []:
        raw_poly = p.get("poly")
        if isinstance(raw_poly, list):
            poly = [[round(float(pt[0]), 4), round(float(pt[1]), 4)] for pt in raw_poly]
        else:
            try:
                parsed = json.loads(p.get("poly_json", "[]") or "[]")
                poly = [[round(float(pt[0]), 4), round(float(pt[1]), 4)] for pt in parsed]
            except Exception:
                poly = []
        canon.append(
            {
                "id": str(p.get("id") or ""),
                "w": round(float(p.get("widthCm") or p.get("width_cm") or 0.0), 2),
                "h": round(float(p.get("heightCm") or p.get("height_cm") or 0.0), 2),
                "q": int(p.get("qtyPerUnit") or p.get("qty_per_unit") or 1),
                "f": str(p.get("fabric") or ""),
                "p": poly,
            }
        )
    blob = json.dumps({"v": ENGINE_MESH_VERSION, "parts": canon}, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()[:24]


def decode_data_url(data_url: str) -> Tuple[bytes, str]:
    """Decode base64 data URL into (raw_bytes, mime_type)."""
    header, b64 = data_url.split(",", 1) if "," in data_url else ("data:image/png;base64", data_url)
    mime = "image/png"
    if "data:" in header and ";" in header:
        mime = header.split("data:", 1)[1].split(";", 1)[0].strip() or "image/png"
    return base64.b64decode(b64), mime


def extract_cover_color_hex(cover_data_url: Optional[str], default_hex: str = "#283882") -> str:
    """Extract dominant non-white foreground cover hex color from Nestor product_covers."""
    if not cover_data_url:
        return default_hex
    try:
        raw, _ = decode_data_url(cover_data_url)
        img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            return default_hex
        rgb = cv2.cvtColor(img, cv2.COLOR_BGR2RGB)
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        mask = (hsv[:, :, 2] < 240) & ((hsv[:, :, 1] > 18) | (hsv[:, :, 2] < 160))
        fg = rgb[mask] if np.count_nonzero(mask) > 100 else rgb.reshape(-1, 3)
        med = np.median(fg, axis=0).astype(int)
        return f"#{med[0]:02x}{med[1]:02x}{med[2]:02x}"
    except Exception:
        return default_hex


def _detect_opencv_interior_hole(cover_data_url: Optional[str]) -> bool:
    """Detect an enclosed white-background donut hole inside the product silhouette via OpenCV contour hierarchy."""
    if not cover_data_url:
        return False
    try:
        raw, _ = decode_data_url(cover_data_url)
        img = cv2.imdecode(np.frombuffer(raw, np.uint8), cv2.IMREAD_COLOR)
        if img is None:
            return False
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        fg_mask = ((hsv[:, :, 2] < 215) | (hsv[:, :, 1] > 32)).astype(np.uint8) * 255
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
        fg_mask = cv2.morphologyEx(fg_mask, cv2.MORPH_CLOSE, kernel)
        contours, hierarchy = cv2.findContours(fg_mask, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
        if hierarchy is None or len(contours) < 2:
            return False
        img_area = float(img.shape[0] * img.shape[1])
        hier = hierarchy[0]
        for idx, cnt in enumerate(contours):
            area = cv2.contourArea(cnt)
            if area < img_area * 0.08:
                continue
            child = hier[idx][2]
            while child != -1:
                hole_area = cv2.contourArea(contours[child])
                if hole_area >= area * 0.022:
                    return True
                child = hier[child][0]
        return False
    except Exception:
        return False


def _raw_poly_norm(part: Dict[str, Any]) -> List[List[float]]:
    raw_poly = part.get("poly")
    if isinstance(raw_poly, list):
        poly = raw_poly
    else:
        poly = json.loads(part.get("poly_json", "[]") or "[]")
    return [[round(float(p[0]), 4), round(float(p[1]), 4)] for p in poly if len(p) >= 2]


def denormalize_nestor_poly(part: Dict[str, Any]) -> np.ndarray:
    """Convert Nestor normalized [0,1]x[0,1] poly_json to exact 1:1 cm coordinates."""
    poly = _raw_poly_norm(part)
    w = float(part.get("widthCm") or part.get("width_cm") or 0.0)
    h = float(part.get("heightCm") or part.get("height_cm") or 0.0)
    if not poly or w <= 0 or h <= 0:
        return np.zeros((0, 2), dtype=float)
    pts = np.array([[float(p[0]) * w, float(p[1]) * h] for p in poly], dtype=float)
    if len(pts) > 2 and np.linalg.norm(pts[0] - pts[-1]) > 1e-6:
        pts = np.vstack([pts, pts[0]])
    return pts


def poly_area(pts: np.ndarray) -> float:
    if len(pts) < 3:
        return 0.0
    p = pts[:-1] if (len(pts) > 3 and np.linalg.norm(pts[0] - pts[-1]) < 1e-6) else pts
    if len(p) < 3:
        return 0.0
    x, y = p[:, 0], p[:, 1]
    return float(0.5 * abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))))


def poly_perimeter(pts: np.ndarray) -> float:
    if len(pts) < 2:
        return 0.0
    p = pts if np.linalg.norm(pts[0] - pts[-1]) < 1e-6 else np.vstack([pts, pts[0]])
    return float(np.sum(np.linalg.norm(np.diff(p, axis=0), axis=1)))


def heal_pattern_darts_and_notches(
    pts_closed: np.ndarray,
    *,
    max_mouth_cm: float = 1.9,
    min_detour_ratio: float = 1.65,
    max_loop_area_cm2: float = 32.0,
) -> np.ndarray:
    """Close tailor's cardboard alignment V-notches ('فورت') and sewing dart slits ('بنسة') while preserving real U-cutouts."""
    if len(pts_closed) < 6:
        return pts_closed.copy()
    pts = (
        pts_closed[:-1].copy()
        if np.linalg.norm(pts_closed[0] - pts_closed[-1]) < 1e-5
        else pts_closed.copy()
    )
    # Remove consecutive duplicate vertices first
    cleaned = [pts[0]]
    for k in range(1, len(pts)):
        if np.linalg.norm(pts[k] - cleaned[-1]) > 0.05:
            cleaned.append(pts[k])
    pts = np.array(cleaned, dtype=float)

    changed = True
    passes = 0
    while changed and len(pts) >= 6 and passes < 16:
        changed = False
        passes += 1
        n = len(pts)
        closed = np.vstack([pts, pts[0]])
        seg = np.linalg.norm(np.diff(closed, axis=0), axis=1)
        cum = np.concatenate([[0.0], np.cumsum(seg)])
        total_p = float(cum[-1]) or 1.0
        best: Optional[Tuple[float, int, int]] = None
        max_step = min(n - 3, 28)
        for i in range(n):
            for step in range(2, max_step + 1):
                j = (i + step) % n
                mouth = float(np.linalg.norm(pts[i] - pts[j]))
                if mouth > max_mouth_cm:
                    continue
                arc = float(cum[j] - cum[i]) if j > i else float(total_p - (cum[i] - cum[j]))
                if arc >= 0.34 * total_p:
                    continue
                if arc / max(mouth, 0.08) < min_detour_ratio:
                    continue
                idxs = [(i + k) % n for k in range(step + 1)]
                loop_area = poly_area(pts[idxs])
                if loop_area > max_loop_area_cm2:
                    continue
                if best is None or arc > best[0]:
                    best = (arc, i, step)
        if best is not None:
            _, i, step = best
            remove_set = {(i + k) % n for k in range(1, step)}
            pts = np.array([pts[k] for k in range(n) if k not in remove_set], dtype=float)
            changed = True

    if len(pts) < 3:
        return pts_closed.copy()
    return np.vstack([pts, pts[0]])


def smooth_closed_boundary(pts_open: np.ndarray, weight: float = 0.28, passes: int = 2) -> np.ndarray:
    """Gentle corner-aware Chaikin/Laplacian pass removing digitizer pixel jitter while preserving sharp corners."""
    p = pts_open.copy()
    n = len(p)
    if n < 8:
        return p
    for _ in range(passes):
        prev_p = np.roll(p, 1, axis=0)
        next_p = np.roll(p, -1, axis=0)
        v1 = p - prev_p
        v2 = next_p - p
        l1 = np.linalg.norm(v1, axis=1) + 1e-9
        l2 = np.linalg.norm(v2, axis=1) + 1e-9
        cos_turn = np.sum(v1 * v2, axis=1) / (l1 * l2)
        # Preserve intentional corners (> ~52 deg turn), smooth shallow pixel steps
        mask = (cos_turn > 0.62)[:, None]
        avg = 0.5 * (prev_p + next_p)
        p = np.where(mask, (1.0 - weight) * p + weight * avg, p)
    return p


def summarize_pattern_parts(parts_rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    summary: List[Dict[str, Any]] = []
    for idx, p in enumerate(parts_rows):
        pts = denormalize_nestor_poly(p)
        qty = max(1, int(p.get("qtyPerUnit") or p.get("qty_per_unit") or 1))
        summary.append(
            {
                "partIndex": idx,
                "id": str(p.get("id") or f"part-{idx+1}"),
                "name": str(p.get("name") or f"Part {idx+1}"),
                "fabric": str(p.get("fabric") or ""),
                "widthCm": round(float(p.get("widthCm") or p.get("width_cm") or 0.0), 1),
                "heightCm": round(float(p.get("heightCm") or p.get("height_cm") or 0.0), 1),
                "qty": qty,
                "qtyPerUnit": qty,
                "areaCm2": round(poly_area(pts), 1) if len(pts) >= 3 else 0.0,
                "colorHex": PART_ROLE_PALETTE[idx % len(PART_ROLE_PALETTE)],
                "polyNorm": _raw_poly_norm(p),
            }
        )
    return summary


def resample_closed_poly(pts: np.ndarray, num_pts: int = 140) -> Tuple[np.ndarray, float]:
    p = pts
    if np.linalg.norm(p[0] - p[-1]) > 1e-6:
        p = np.vstack([p, p[0]])
    diffs = np.diff(p, axis=0)
    seg_lens = np.linalg.norm(diffs, axis=1)
    cum = np.concatenate([[0.0], np.cumsum(seg_lens)])
    total = float(cum[-1]) or 1.0
    s_new = np.linspace(0.0, total, num_pts, endpoint=False)
    x_new = np.interp(s_new, cum, p[:, 0])
    y_new = np.interp(s_new, cum, p[:, 1])
    return np.column_stack([x_new, y_new]), total


def point_in_poly(x: np.ndarray, y: np.ndarray, poly_closed: np.ndarray) -> np.ndarray:
    """Vectorized even-odd ray-casting point-in-polygon check."""
    xa = np.asarray(x, dtype=float)
    ya = np.asarray(y, dtype=float)
    x0, y0 = poly_closed[:-1, 0], poly_closed[:-1, 1]
    x1, y1 = poly_closed[1:, 0], poly_closed[1:, 1]
    cond = ((y0[None, :] > ya[:, None]) != (y1[None, :] > ya[:, None])) & (
        xa[:, None]
        < (x1 - x0)[None, :] * (ya[:, None] - y0[None, :]) / ((y1 - y0)[None, :] + 1e-12) + x0[None, :]
    )
    return np.bitwise_xor.reduce(cond, axis=1)


def dist_to_segments(pts: np.ndarray, poly_closed: np.ndarray) -> np.ndarray:
    """Vectorized minimum Euclidean distance from each 2D point to closed polygon edges."""
    if len(pts) == 0:
        return np.zeros(0, dtype=float)
    p0, p1 = poly_closed[:-1], poly_closed[1:]
    v = p1 - p0
    v_len2 = np.sum(v * v, axis=1) + 1e-12
    w = pts[:, None, :] - p0[None, :, :]
    t = np.clip((w[:, :, 0] * v[None, :, 0] + w[:, :, 1] * v[None, :, 1]) / v_len2[None, :], 0.0, 1.0)
    proj = p0[None, :, :] + t[:, :, None] * v[None, :, :]
    d2 = np.sum((pts[:, None, :] - proj) ** 2, axis=2)
    return np.sqrt(np.min(d2, axis=1))


def ensure_horizontal(pts: np.ndarray) -> np.ndarray:
    """Rotate 90 deg if a strip or profile wall was digitized vertically."""
    p = heal_pattern_darts_and_notches(pts.copy())
    w = float(p[:, 0].max() - p[:, 0].min())
    h = float(p[:, 1].max() - p[:, 1].min())
    if h > w * 1.12:
        p = np.column_stack([p[:, 1], -p[:, 0]])
    p = np.column_stack([p[:, 0] - p[:, 0].min(), p[:, 1] - p[:, 1].min()])
    if np.linalg.norm(p[0] - p[-1]) > 1e-6:
        p = np.vstack([p, p[0]])
    return p


def strip_height_profile(
    poly_pts: np.ndarray,
    x_queries: np.ndarray,
    fallback: float = 6.8,
) -> np.ndarray:
    """Measure exact perpendicular cross-section thickness y_max(x) - y_min(x) across a strip/profile polygon."""
    p = ensure_horizontal(poly_pts)
    px = p[:, 0] - 0.5 * (p[:, 0].min() + p[:, 0].max())
    py = p[:, 1]
    x0, y0 = px[:-1], py[:-1]
    x1, y1 = px[1:], py[1:]
    hs: List[float] = []
    for qx in x_queries:
        cross = ((x0 <= qx) & (x1 >= qx)) | ((x1 <= qx) & (x0 >= qx))
        ys: List[float] = []
        for idx in np.where(cross)[0]:
            dx = float(x1[idx] - x0[idx])
            if abs(dx) < 1e-9:
                ys.extend([float(y0[idx]), float(y1[idx])])
            else:
                t = (float(qx) - float(x0[idx])) / dx
                if -1e-6 <= t <= 1.0 + 1e-6:
                    ys.append(float(y0[idx] + np.clip(t, 0.0, 1.0) * (y1[idx] - y0[idx])))
        span = (max(ys) - min(ys)) if len(ys) >= 2 else 0.0
        hs.append(float(span) if span > 0.4 else fallback)

    arr = np.array(hs, dtype=float)
    # Light 3-tap smoothing so end-corner rounding doesn't create sharp 1-sample drops
    if len(arr) >= 7:
        arr[0] = arr[1]
        arr[-1] = arr[-2]
        kernel = np.array([0.2, 0.6, 0.2])
        arr = np.convolve(np.pad(arr, (1, 1), mode="edge"), kernel, mode="valid")
    return arr


def sample_strip_fraction_profile(
    poly_pts: np.ndarray,
    num_samples: int = 45,
    fallback: float = 7.0,
    thick_at_zero: Optional[bool] = None,
) -> np.ndarray:
    """Sample a strip's true cross-section thickness along [0.03 .. 0.97] of its length."""
    p = ensure_horizontal(poly_pts)
    span_x = max(1.0, float(p[:, 0].max() - p[:, 0].min()))
    hw = 0.5 * span_x
    margin = min(1.4, 0.04 * span_x)
    qs = np.linspace(-hw + margin, hw - margin, num_samples)
    prof = strip_height_profile(p, qs, fallback=fallback)
    if thick_at_zero is True:
        q = max(3, num_samples // 4)
        if float(prof[:q].mean()) < float(prof[-q:].mean()):
            prof = prof[::-1]
    elif thick_at_zero is False:
        q = max(3, num_samples // 4)
        if float(prof[:q].mean()) > float(prof[-q:].mean()):
            prof = prof[::-1]
    return prof


def measure_u_notch_and_orient(pts: np.ndarray, prefer_wide_x: bool = True) -> Tuple[np.ndarray, float]:
    """Heal darts/notches, center X=0, orient any rear U-cutout to z=0, and return (oriented_pts, notch_depth_cm)."""
    p = heal_pattern_darts_and_notches(pts.copy())
    cx = 0.5 * (p[:, 0].min() + p[:, 0].max())
    cy = 0.5 * (p[:, 1].min() + p[:, 1].max())
    p = np.column_stack([p[:, 0] - cx, p[:, 1] - cy])

    best_rot = 0
    best_notch = -1.0
    spans: List[Tuple[float, float]] = []

    for k in range(4):
        ang = k * (math.pi / 2.0)
        ca, sa = math.cos(ang), math.sin(ang)
        pr = np.column_stack([p[:, 0] * ca - p[:, 1] * sa, p[:, 0] * sa + p[:, 1] * ca])
        pr[:, 1] -= pr[:, 1].min()
        z_span = float(pr[:, 1].max() - pr[:, 1].min()) or 1.0
        rs, _ = resample_closed_poly(pr, 280)
        # Only examine the lower half (z < 0.65 * z_span) near center X so front edge doesn't dominate
        lower_center = (np.abs(rs[:, 0]) < 3.2) & (rs[:, 1] < 0.68 * z_span)
        notch_depth = float(rs[lower_center, 1].max()) if np.any(lower_center) else 0.0
        # Require left and right horns at z < 2.5 cm outside |x| > 3.5 cm to confirm a true U-cutout
        has_horns = np.any((pr[:, 0] < -3.5) & (pr[:, 1] < 2.5)) and np.any((pr[:, 0] > 3.5) & (pr[:, 1] < 2.5))
        eff_notch = notch_depth if has_horns else 0.0
        spans.append((float(pr[:, 0].max() - pr[:, 0].min()), z_span))
        if eff_notch > best_notch:
            best_notch = eff_notch
            best_rot = k

    if best_notch < 4.5 and prefer_wide_x:
        best_rot = 1 if spans[1][0] > spans[0][0] * 1.05 else 0

    ang = best_rot * (math.pi / 2.0)
    ca, sa = math.cos(ang), math.sin(ang)
    p = np.column_stack([p[:, 0] * ca - p[:, 1] * sa, p[:, 0] * sa + p[:, 1] * ca])
    cx = 0.5 * (p[:, 0].min() + p[:, 0].max())
    p = np.column_stack([p[:, 0] - cx, p[:, 1] - p[:, 1].min()])
    if np.linalg.norm(p[0] - p[-1]) > 1e-6:
        p = np.vstack([p, p[0]])
    return p, max(0.0, best_notch)


def auto_orient_base_poly(pts: np.ndarray, prefer_wide_x: bool = True) -> np.ndarray:
    oriented, _ = measure_u_notch_and_orient(pts, prefer_wide_x=prefer_wide_x)
    return oriented


def _enrich_parts(parts: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    enriched: List[Dict[str, Any]] = []
    for idx, p in enumerate(parts):
        raw_pts = denormalize_nestor_poly(p)
        if len(raw_pts) < 4:
            continue
        pts = heal_pattern_darts_and_notches(raw_pts)
        w = float(pts[:, 0].max() - pts[:, 0].min())
        h = float(pts[:, 1].max() - pts[:, 1].min())
        area = poly_area(pts)
        if w <= 0.2 or h <= 0.2 or area <= 0.5:
            continue
        aspect = max(w, h) / max(0.1, min(w, h))
        fill_ratio = area / max(1.0, w * h)
        qty = max(1, int(p.get("qtyPerUnit") or p.get("qty_per_unit") or 1))
        fabric = str(p.get("fabric") or "").lower()
        raw_fabric = str(p.get("fabric") or "")
        name = str(p.get("name") or f"Part {idx+1}")
        pid = str(p.get("id") or f"part-{idx+1}")
        enriched.append(
            {
                "partIndex": idx,
                "id": pid,
                "pts": pts,
                "raw_pts": raw_pts,
                "w": w,
                "h": h,
                "long_cm": max(w, h),
                "short_cm": min(w, h),
                "area": area,
                "perim": poly_perimeter(pts),
                "aspect": aspect,
                "fill_ratio": fill_ratio,
                "qty": qty,
                "fabric": fabric,
                "raw_fabric": raw_fabric,
                "name": name.lower(),
                "raw_name": name,
                "colorHex": PART_ROLE_PALETTE[idx % len(PART_ROLE_PALETTE)],
                "polyNorm": _raw_poly_norm(p),
            }
        )
    if not enriched:
        raise ValueError("No valid polygons found for product")
    return enriched


def _make_part3d_descriptor(
    item: Dict[str, Any],
    role: str,
    explode_vec: List[float],
) -> Dict[str, Any]:
    return {
        "partIndex": int(item["partIndex"]),
        "id": item["id"],
        "name": item["raw_name"],
        "role": role,
        "fabric": item["raw_fabric"],
        "widthCm": round(float(item["w"]), 1),
        "heightCm": round(float(item["h"]), 1),
        "qty": int(item["qty"]),
        "areaCm2": round(float(item["area"]), 1),
        "colorHex": item["colorHex"],
        "polyNorm": item["polyNorm"],
        "explodeVec": [round(float(v), 2) for v in explode_vec],
    }


def infer_geometry_family(
    category: str,
    parts_rows: List[Dict[str, Any]],
    product_code: str = "",
) -> str:
    """Map Nestor product category + actual part geometry to the appropriate 3D reconstructor family."""
    cat_norm = str(category or "").strip().lower()
    code_norm = str(product_code or "").strip().lower()
    enriched = _enrich_parts(parts_rows)

    if cat_norm in ("pillow", "pillows") or any(k in cat_norm for k in ("pillow", "مخد")) or "402" in code_norm:
        return "pillow_contoured"

    if cat_norm in ("support", "supports") or any(k in cat_norm for k in ("support", "مسند", "ظهر")):
        tri_sides = [
            e for e in enriched if e["qty"] >= 2 and 1.3 <= e["aspect"] <= 2.8 and e["fill_ratio"] < 0.68
        ]
        if tri_sides or any(k in code_norm for k in ("m30", "wedge", "منحدر")):
            return "wedge_block"
        return "backrest_bolstered"

    if cat_norm in ("seat", "seats") or any(k in cat_norm for k in ("seat", "قعد", "عصعص", "بواسير")):
        return "seat_coccyx"

    if any(k in code_norm for k in ("312", "302", "502", "lumbar", "back")):
        return "backrest_bolstered"
    if any(k in code_norm for k in ("m30", "wedge")):
        return "wedge_block"
    if len(enriched) == 1 and enriched[0]["aspect"] < 2.2:
        return "extruded_profile"
    return "seat_coccyx"


def auto_classify_seat_parts(parts: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Classify every digitized part of a seat SKU into its true tailoring role (base, top, outer strips, rear/inner strips, or bottom halves)."""
    enriched = _enrich_parts(parts)

    single_panels = [e for e in enriched if e["qty"] == 1 and e["aspect"] < 1.95]
    base_cands = [
        e
        for e in single_panels
        if any(k in e["fabric"] or k in e["name"] for k in ("شنط", "محبب", "base", "bottom", "قاعد"))
    ]
    if not base_cands and len(single_panels) >= 2:
        # When two full panels share the same fabric (e.g. HT208, HT216), the slightly smaller/flatter panel is the base
        # while the larger panel wraps over the contoured top dome/wedge
        sorted_panels = sorted(single_panels, key=lambda x: x["area"])
        base_cands = [sorted_panels[0]]
    elif not base_cands and single_panels:
        base_cands = [single_panels[0]]
    elif not base_cands:
        broad = sorted([e for e in enriched if e["aspect"] < 2.2], key=lambda x: x["area"], reverse=True)
        base_cands = broad if broad else [max(enriched, key=lambda x: x["area"])]
    base_item = base_cands[0]

    rem = [e for e in enriched if e is not base_item]
    top_cands = sorted([e for e in rem if e["qty"] == 1 and e["aspect"] < 1.95], key=lambda x: x["area"], reverse=True)
    top_item = top_cands[0] if top_cands else None

    rem_other = [e for e in rem if e is not top_item]
    # Half-base panels (e.g. HT201-2 D-halves, HT202-2 C-arch halves, RC901L-2_3 semi-ovals): qty>=2 and broad aspect < 2.85
    half_panels = [e for e in rem_other if e["qty"] >= 2 and 1.4 <= e["aspect"] < 2.85]
    # True gusset strips: aspect >= 2.85
    strips = [e for e in rem_other if e["aspect"] >= 2.85]

    # Identify paired side/outer perimeter strips (qty >= 2) vs single strips (front W-wall, rear U-wall, or inner hole wall)
    paired_strips = sorted([e for e in strips if e["qty"] >= 2], key=lambda x: x["long_cm"], reverse=True)
    single_strips = sorted([e for e in strips if e["qty"] == 1], key=lambda x: x["long_cm"], reverse=True)

    side_item = paired_strips[0] if paired_strips else (single_strips[0] if len(single_strips) == 1 else None)
    rem_single_strips = [e for e in single_strips if e is not side_item]

    front_item = None
    rear_or_inner_item = None
    if len(rem_single_strips) >= 2:
        # e.g. HT209: longer single strip (41.8 cm) is Front W-Wall (#3), shorter curved strip (35.4 cm) is Rear U-Wall (#4)
        front_cands = [e for e in rem_single_strips if any(k in e["name"] for k in ("front", "امام", "أمام", "w-wall"))]
        front_item = front_cands[0] if front_cands else rem_single_strips[0]
        others = [e for e in rem_single_strips if e is not front_item]
        rear_or_inner_item = others[0] if others else None
    elif len(rem_single_strips) == 1:
        # Could be either a front strip OR an inner keyhole wall strip (like HT204-3 52.2 cm when HT204-4 2x71.5=143 cm already covers outer perim!)
        cand = rem_single_strips[0]
        outer_p = base_item["perim"]
        side_total_len = (side_item["long_cm"] * side_item["qty"]) if side_item else 0.0
        if side_item and side_total_len >= 0.86 * outer_p:
            # Paired strips already wrap ~100% of the outer perimeter -> this single strip is the INNER hole wall!
            rear_or_inner_item = cand
        else:
            front_item = cand

    return {
        "base_item": base_item,
        "top_item": top_item,
        "side_item": side_item,
        "front_item": front_item,
        "rear_or_inner_item": rear_or_inner_item,
        "half_panels": half_panels,
        "base": base_item["pts"],
        "top": top_item["pts"] if top_item else None,
        "front": ensure_horizontal(front_item["pts"]) if front_item else None,
        "side": ensure_horizontal(side_item["pts"]) if side_item else None,
        "rear_or_inner": ensure_horizontal(rear_or_inner_item["pts"]) if rear_or_inner_item else None,
        "all_enriched": enriched,
    }


def _measure_c_arch_hole_dims(c_half_pts: np.ndarray, base_w: float, base_d: float) -> Tuple[float, float]:
    """Measure exact inner hole width & depth directly from a qty=2 C-arch donut half pattern (e.g. HT202-2)."""
    p = ensure_horizontal(c_half_pts)
    w = float(p[:, 0].max() - p[:, 0].min())
    h = float(p[:, 1].max() - p[:, 1].min())
    cx = 0.5 * (p[:, 0].min() + p[:, 0].max())
    # Sample thickness at center vs left/right limbs of the C-arch
    prof = sample_strip_fraction_profile(p, num_samples=31, fallback=h * 0.6)
    limb_w = float(max(np.percentile(prof[:8], 75), np.percentile(prof[-8:], 75), 7.5))
    bridge_d = float(np.median(prof[12:19]))
    hole_w = max(7.5, min(base_w * 0.44, w - 1.75 * limb_w))
    hole_d = max(7.0, min(base_d * 0.46, base_d - 1.75 * bridge_d))
    return round(hole_w, 1), round(hole_d, 1)


def _solve_oval_dims_from_perimeter(target_perim_cm: float, aspect_dz_dx: float = 1.65) -> Tuple[float, float]:
    """Given an inner hole gusset strip length L (e.g. HT204-3 = 52.2 cm), solve exact oval width & depth with perimeter L."""
    # Ramanujan ellipse perimeter: P ≈ pi * (3*(a+b) - sqrt((3a+b)*(a+3b))), where hole_w = 2a, hole_d = 2b, b = k*a
    k = max(1.0, aspect_dz_dx)
    unit_p = math.pi * (3.0 * (1.0 + k) - math.sqrt((3.0 + k) * (1.0 + 3.0 * k)))
    a = max(3.5, target_perim_cm / max(1.0, unit_p))
    b = k * a
    return round(2.0 * a, 1), round(2.0 * b, 1)


def derive_product_baseline_params(
    parts_rows: List[Dict[str, Any]],
    geometry_family: str,
    cover_data_url: Optional[str] = None,
    product_code: str = "",
) -> Dict[str, Any]:
    """Derive 1:1 pattern-driven 3D parameters directly from THIS product's digitized pattern parts + cover photo."""
    params = dict(DEFAULT_PHOTO_PARAMS)
    params["coverColorHex"] = extract_cover_color_hex(cover_data_url, "#283882")
    params["hasCoolingGel"] = False

    if geometry_family != "seat_coccyx":
        params["surfaceProfile"] = geometry_family
        params["notes"] = f"Reconstructed {geometry_family} 1:1 from digitized 2D pattern parts."
        return params

    classified = auto_classify_seat_parts(parts_rows)
    base_oriented, u_notch_cm = measure_u_notch_and_orient(classified["base"])
    bw = float(base_oriented[:, 0].max() - base_oriented[:, 0].min())
    bd = float(base_oriented[:, 1].max() - base_oriented[:, 1].min())

    has_front = classified["front"] is not None
    has_side = classified["side"] is not None
    inner_strip_item = classified["rear_or_inner_item"]
    half_panels = classified["half_panels"]
    cv_has_hole = _detect_opencv_interior_hole(cover_data_url)

    # 1. Two-part C-arch Donut Ring Cushion (e.g. HT202: full oval top + qty=2 C-arch bottom halves)
    c_ring_halves = [hp for hp in half_panels if hp["fill_ratio"] < 0.67]
    if c_ring_halves or (cv_has_hole and not has_front and not has_side):
        if c_ring_halves:
            # Outer ring dims from assembled 2 C-halves (45.1 x ~33 cm) vs top wrap
            c_hp = c_ring_halves[0]
            hole_w, hole_d = _measure_c_arch_hole_dims(c_hp["pts"], max(bw, c_hp["long_cm"]), max(bd, 1.55 * c_hp["short_cm"]))
        else:
            hole_w, hole_d = round(bw * 0.34, 1), round(bd * 0.38, 1)
        params.update(
            {
                "surfaceProfile": "donut_ring",
                "baseWedgeCm": 5.8,
                "domeCrownCm": 2.4,
                "botBevelCm": 1.6,
                "useSideProfile": False,
                "hasCenterHole": True,
                "holeWidthCm": hole_w,
                "holeDepthCm": hole_d,
                "holeOffsetZRatio": 0.50,
                "rimFilletCm": 1.35,
                "notes": f"1:1 Donut ring reconstructed from C-arch halves (hole {hole_w}×{hole_d} cm).",
            }
        )
        return params

    # 2. Two-part Equatorial-Seam Round/Oval Cushion (e.g. HT201, RC901L: 1 Top Wrap + 2 D-Half Bases, no side gusset)
    if not has_front and not has_side and u_notch_cm < 4.5:
        # Derive true cushion loft directly from excess dimensions of Top Wrap vs assembled 2-half Base!
        base_item = classified["base_item"]
        loft_cm = 6.6
        if half_panels:
            hp = half_panels[0]
            assm_w = hp["long_cm"]
            assm_d = 2.0 * hp["short_cm"] * 0.94
            top_w = max(base_item["w"], base_item["h"])
            top_d = min(base_item["w"], base_item["h"])
            excess = max(2.5, 0.5 * ((top_w - assm_w) + (top_d - assm_d)))
            loft_cm = round(max(5.8, min(9.5, 4.2 + 0.72 * excess)), 2)
        params.update(
            {
                "surfaceProfile": "smooth_dome",
                "baseWedgeCm": round(loft_cm * 0.76, 2),
                "domeCrownCm": round(loft_cm * 0.34, 2),
                "botBevelCm": 1.55,
                "useSideProfile": False,
                "hasCenterHole": False,
                "rimFilletCm": 1.35,
                "notes": f"1:1 Rounded 2-part cushion reconstructed from top wrap + paired bottom halves ({loft_cm:.1f} cm loft).",
            }
        )
        return params

    # 3. Gusseted seats: measure true cross-section thickness curve from digitized side/perimeter strip(s)
    side_prof = (
        sample_strip_fraction_profile(classified["side"], num_samples=45, fallback=7.2, thick_at_zero=True)
        if has_side
        else np.full(45, 7.2)
    )
    mean_strip_h = float(np.mean(side_prof))
    rear_h = float(np.mean(side_prof[:8]))
    front_h = float(np.mean(side_prof[-8:]))
    taper_delta = rear_h - front_h

    front_span = 0.0
    if has_front:
        fp = sample_strip_fraction_profile(classified["front"], num_samples=31, fallback=mean_strip_h)
        front_span = float(np.percentile(fp, 92) - np.percentile(fp, 8))

    if u_notch_cm >= 4.5:
        if has_front and has_side and (front_span >= 1.8 or inner_strip_item is not None):
            # 5-part sculpted horned coccyx seat (e.g. HT209: Base + Top + Front W-Wall + Rear U-Wall + 2 Side Walls)
            params.update(
                {
                    "surfaceProfile": "coccyx_horned",
                    "baseWedgeCm": 7.4,
                    "rearHornGain": 5.4,
                    "outerSlopeGain": 1.9,
                    "uSaddleDepth": 5.6,
                    "wellDepth": 2.7,
                    "thighChannelDepth": 1.3,
                    "botBevelCm": 0.35,
                    "useSideProfile": False,
                    "rimFilletCm": 0.75,
                    "notes": "1:1 5-part coccyx seat reconstructed from U-base, top wrap, front W-wall, rear U-wall & side walls.",
                }
            )
        else:
            # 3-part U-cutout seat driven 1:1 by its digitized perimeter gusset strip (e.g. HT213-HT203, HT216)
            params.update(
                {
                    "surfaceProfile": "flat_contoured",
                    "baseWedgeCm": round(mean_strip_h, 2),
                    "rearHornGain": 0.0,
                    "outerSlopeGain": 0.25,
                    "uSaddleDepth": 0.35,
                    "wellDepth": 0.45,
                    "thighChannelDepth": 0.25,
                    "botBevelCm": 0.45,
                    "useSideProfile": True,
                    "rimFilletCm": 0.85,
                    "notes": f"1:1 U-cutout seat driven by digitized gusset profile ({rear_h:.1f}→{front_h:.1f} cm).",
                }
            )
        return params

    # 4. Seat with dedicated inner-hole wall strip (e.g. HT204: 2x71.5 cm outer wedge strips + 1x52.2 cm inner keyhole strip!)
    if inner_strip_item is not None or cv_has_hole:
        if inner_strip_item is not None:
            inner_len = max(26.0, inner_strip_item["long_cm"] - 2.0)
            hole_w, hole_d = _solve_oval_dims_from_perimeter(inner_len, aspect_dz_dx=1.68)
            hole_w = min(hole_w, round(bw * 0.36, 1))
            hole_d = min(hole_d, round(bd * 0.46, 1))
        else:
            hole_w, hole_d = round(bw * 0.26, 1), round(bd * 0.38, 1)
        params.update(
            {
                "surfaceProfile": "keyhole_slotted",
                "baseWedgeCm": round(mean_strip_h, 2),
                "rearHornGain": 0.35,
                "outerSlopeGain": 0.65,
                "uSaddleDepth": 1.1,
                "wellDepth": 0.65,
                "thighChannelDepth": 0.45,
                "centerChannelDepth": 1.4,
                "botBevelCm": 0.45,
                "useSideProfile": True,
                "hasCenterHole": True,
                "holeWidthCm": hole_w,
                "holeDepthCm": hole_d,
                "holeOffsetZRatio": 0.48,
                "rimFilletCm": 0.90,
                "notes": f"1:1 Keyhole seat driven by outer gusset ({rear_h:.1f}→{front_h:.1f} cm) & {hole_w}×{hole_d} cm inner hole strip.",
            }
        )
        return params

    # 5. Tapered Wedge / Bolstered Seat driven 1:1 by its digitized side wedge gussets (e.g. HT208: 13.0 -> 5.6 cm!)
    top_item = classified["top_item"]
    crown_from_top_excess = 0.55
    if top_item is not None:
        area_ratio = top_item["area"] / max(1.0, classified["base_item"]["area"])
        if area_ratio > 1.04:
            crown_from_top_excess = round(min(1.8, 0.45 + 4.5 * (area_ratio - 1.0)), 2)

    params.update(
        {
            "surfaceProfile": "wedge_seat",
            "baseWedgeCm": round(mean_strip_h, 2),
            "rearHornGain": 0.0,
            "outerSlopeGain": 0.35 if taper_delta > 2.5 else 0.9,
            "domeCrownCm": crown_from_top_excess,
            "uSaddleDepth": 0.0,
            "wellDepth": 0.45,
            "thighChannelDepth": 0.35,
            "botBevelCm": 0.65,
            "useSideProfile": True,
            "hasCenterHole": False,
            "rimFilletCm": 1.05,
            "notes": f"1:1 Tapered wedge seat driven directly by digitized side gussets ({rear_h:.1f} cm rear → {front_h:.1f} cm front).",
        }
    )
    return params


def calibrate_shape_from_cover_photo(
    cover_data_url: Optional[str],
    product_code: str,
    geometry_family: str,
    part_summary: List[Dict[str, Any]],
    extra_photo_data_urls: Optional[List[str]] = None,
    parts_rows: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Refine interior contour sculpting from THIS product's cover photo while preserving 1:1 pattern-driven dimensions & profiles."""
    if parts_rows:
        params = derive_product_baseline_params(
            parts_rows,
            geometry_family=geometry_family,
            cover_data_url=cover_data_url,
            product_code=product_code,
        )
    else:
        params = dict(DEFAULT_PHOTO_PARAMS)
        params["coverColorHex"] = extract_cover_color_hex(cover_data_url, params["coverColorHex"])

    pattern_locked_hole = bool(params.get("hasCenterHole"))
    pattern_hole_w = float(params.get("holeWidthCm") or 0.0)
    pattern_hole_d = float(params.get("holeDepthCm") or 0.0)
    pattern_use_side = bool(params.get("useSideProfile", True))

    if not cover_data_url or not ai_assistant.is_ai_configured() or ai_assistant.types is None:
        params["calibrationSource"] = "opencv_color_only" if cover_data_url else "pattern_baseline"
        return params

    try:
        img_parts = []
        for url in [cover_data_url] + list(extra_photo_data_urls or [])[:4]:
            if not url or not isinstance(url, str) or len(url) > 4_000_000:
                continue
            raw, mime = decode_data_url(url)
            img_parts.append(ai_assistant.types.Part.from_bytes(data=raw, mime_type=mime))

        result = ai_assistant.calibrate_3d_from_cover(
            img_parts,
            product_code=product_code,
            geometry_family=geometry_family,
            part_summary=part_summary,
            baseline_params=params,
        )

        def _clamp(key: str, lo: float, hi: float) -> float:
            val = float(result.get(key, params.get(key, 0.0)))
            return round(max(lo, min(hi, val)), 2)

        valid_profiles = {
            "smooth_dome",
            "donut_ring",
            "keyhole_slotted",
            "flat_contoured",
            "wedge_seat",
            "coccyx_horned",
            "bolstered_backrest",
            "hourglass_knee_pillow",
            "leg_channel_support",
            "u_neck_pillow",
        }
        prof = str(result.get("surfaceProfile") or params.get("surfaceProfile") or "flat_contoured").strip()
        if prof in valid_profiles and not pattern_locked_hole:
            params["surfaceProfile"] = prof

        # When useSideProfile=True, the 2D gusset strip already dictates exact rear->front wall thickness;
        # only allow subtle interior sculpting from AI vision so pattern thickness is never overridden!
        if pattern_use_side and geometry_family == "seat_coccyx":
            params["rearHornGain"] = min(_clamp("rearHornGain", 0.0, 2.2), 1.4)
            params["outerSlopeGain"] = _clamp("outerSlopeGain", 0.0, 2.2)
            params["domeCrownCm"] = _clamp("domeCrownCm", 0.0, 2.6)
            params["wellDepth"] = _clamp("wellDepth", 0.0, 2.2)
            params["thighChannelDepth"] = _clamp("thighChannelDepth", 0.0, 1.6)
            params["centerChannelDepth"] = _clamp("centerChannelDepth", 0.0, 2.8)
        else:
            params["baseWedgeCm"] = _clamp("baseWedgeCm", 4.5, 12.0)
            params["rearHornGain"] = _clamp("rearHornGain", 0.0, 7.5)
            params["outerSlopeGain"] = _clamp("outerSlopeGain", 0.0, 4.5)
            params["domeCrownCm"] = _clamp("domeCrownCm", 0.0, 4.0)
            params["uSaddleDepth"] = _clamp("uSaddleDepth", 0.0, 7.5)
            params["wellDepth"] = _clamp("wellDepth", 0.0, 4.5)
            params["thighChannelDepth"] = _clamp("thighChannelDepth", 0.0, 3.2)
            params["centerChannelDepth"] = _clamp("centerChannelDepth", 0.0, 5.5)

        params["rimFilletCm"] = _clamp("rimFilletCm", 0.30, 1.6)
        params["hasCoolingGel"] = bool(result.get("hasCoolingGel", params.get("hasCoolingGel", False)))

        has_deep_outer_u = False
        if parts_rows and geometry_family in ("seat_coccyx", "pillow_contoured"):
            classified = auto_classify_seat_parts(parts_rows)
            _, notch_cm = measure_u_notch_and_orient(classified["base"])
            if notch_cm >= 5.0:
                has_deep_outer_u = True

        if pattern_locked_hole:
            # Keep exact 1:1 hole dimensions measured from the digitized inner-hole strip / C-arch pattern!
            params["hasCenterHole"] = True
            params["holeWidthCm"] = pattern_hole_w
            params["holeDepthCm"] = pattern_hole_d
        elif bool(result.get("hasCenterHole", False)) and not has_deep_outer_u:
            params["hasCenterHole"] = True
            params["holeWidthCm"] = _clamp("holeWidthCm", 6.0, 18.0)
            params["holeDepthCm"] = _clamp("holeDepthCm", 7.0, 22.0)
            params["holeOffsetZRatio"] = _clamp("holeOffsetZRatio", 0.32, 0.68)
        else:
            params["hasCenterHole"] = False
            params["holeWidthCm"] = 0.0
            params["holeDepthCm"] = 0.0

        opencv_hex = extract_cover_color_hex(cover_data_url, "")
        hex_val = str(result.get("coverColorHex", "")).strip()
        if opencv_hex:
            params["coverColorHex"] = opencv_hex
        elif len(hex_val) == 7 and hex_val.startswith("#"):
            params["coverColorHex"] = hex_val

        params["calibrationSource"] = "gemini_vision_cover"
        params["notes"] = str(result.get("notes", params.get("notes", "")))[:500]
        return params
    except Exception as exc:
        params["calibrationSource"] = "opencv_fallback"
        params["notes"] = f"{params.get('notes', '')} ({type(exc).__name__})".strip()
        return params


def _build_inner_hole_poly(
    outer_closed: np.ndarray,
    x_min: float,
    x_max: float,
    z_min: float,
    z_max: float,
    hole_spec: Optional[Dict[str, Any]],
    num_hole_pts: int = 64,
) -> Optional[np.ndarray]:
    """Construct a smooth interior oval/keyhole loop matching the pattern-measured hole dimensions."""
    if not hole_spec or not hole_spec.get("hasCenterHole"):
        return None
    w_span = x_max - x_min
    z_span = z_max - z_min
    rx = min(float(hole_spec.get("holeWidthCm") or 0.0) * 0.5, w_span * 0.32)
    rz = min(float(hole_spec.get("holeDepthCm") or 0.0) * 0.5, z_span * 0.34)
    if rx < 2.2 or rz < 2.5:
        return None

    z_ratio = max(0.32, min(0.68, float(hole_spec.get("holeOffsetZRatio") or 0.5)))
    cz = z_min + z_span * z_ratio
    is_keyhole = str(hole_spec.get("surfaceProfile") or "") == "keyhole_slotted"

    angs = np.linspace(0.0, 2.0 * math.pi, num_hole_pts, endpoint=False)
    for shrink in (1.0, 0.90, 0.80, 0.70):
        srx, srz = rx * shrink, rz * shrink
        if srx < 2.0 or srz < 2.2:
            break
        # Slightly narrower rear tail on keyhole cushions (e.g. HT204) vs symmetric ellipse on donut rings (HT202)
        if is_keyhole:
            taper = 1.0 - 0.16 * np.maximum(0.0, -np.sin(angs))
            hx = srx * taper * np.cos(angs)
        else:
            hx = srx * np.cos(angs)
        hz = cz + srz * np.sin(angs)
        hole_pts = np.column_stack([hx, hz])
        inside_outer = point_in_poly(hole_pts[:, 0], hole_pts[:, 1], outer_closed)
        if np.all(inside_outer) and float(dist_to_segments(hole_pts, outer_closed).min()) >= 2.8:
            return hole_pts
    return None


def _inward_offset_ring(ring_pts: np.ndarray, poly_closed: np.ndarray, hole_closed: Optional[np.ndarray], offset_cm: float) -> np.ndarray:
    """Place protective Steiner vertices offset_cm inside the boundary so Delaunay never drops curved boundary edges."""
    prev_p = np.roll(ring_pts, 1, axis=0)
    next_p = np.roll(ring_pts, -1, axis=0)
    tang = next_p - prev_p
    t_len = np.linalg.norm(tang, axis=1, keepdims=True) + 1e-9
    tang = tang / t_len
    n1 = np.column_stack([-tang[:, 1], tang[:, 0]])
    cand1 = ring_pts + offset_cm * n1
    cand2 = ring_pts - offset_cm * n1

    in1 = point_in_poly(cand1[:, 0], cand1[:, 1], poly_closed)
    in2 = point_in_poly(cand2[:, 0], cand2[:, 1], poly_closed)
    if hole_closed is not None:
        in1 = in1 & (~point_in_poly(cand1[:, 0], cand1[:, 1], hole_closed))
        in2 = in2 & (~point_in_poly(cand2[:, 0], cand2[:, 1], hole_closed))

    chosen = []
    for i in range(len(ring_pts)):
        if in1[i]:
            chosen.append(cand1[i])
        elif in2[i]:
            chosen.append(cand2[i])
    if not chosen:
        return np.zeros((0, 2), dtype=float)
    arr = np.array(chosen, dtype=float)
    keep = dist_to_segments(arr, poly_closed) >= offset_cm * 0.62
    if hole_closed is not None and len(arr) > 0:
        keep = keep & (dist_to_segments(arr, hole_closed) >= offset_cm * 0.62)
    return arr[keep]


def _triangulate_footprint_2d(
    footprint_pts: np.ndarray,
    *,
    num_boundary: int = 160,
    grid_step: float = 1.25,
    hole_spec: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Smooth dart-healed constrained Delaunay triangulation with inward offset guard rings (zero jagged rim teeth, 0 open edges)."""
    healed = heal_pattern_darts_and_notches(footprint_pts)
    base_area = poly_area(healed)
    raw_bnd, base_perim = resample_closed_poly(healed, num_boundary)
    boundary = smooth_closed_boundary(raw_bnd, weight=0.28, passes=2)
    poly_closed = np.vstack([boundary, boundary[0]])
    base_area = poly_area(poly_closed)
    base_perim = poly_perimeter(poly_closed)

    x_min, x_max = float(boundary[:, 0].min()), float(boundary[:, 0].max())
    z_min, z_max = float(boundary[:, 1].min()), float(boundary[:, 1].max())

    hole_ring = _build_inner_hole_poly(poly_closed, x_min, x_max, z_min, z_max, hole_spec)
    hole_closed = np.vstack([hole_ring, hole_ring[0]]) if hole_ring is not None else None
    if hole_ring is not None:
        base_area = max(20.0, base_area - poly_area(hole_closed))
        base_perim += poly_perimeter(hole_closed)

    # Protective inward Steiner ring right behind every boundary edge so concave curves never lose teeth
    guard_outer = _inward_offset_ring(boundary, poly_closed, hole_closed, offset_cm=0.58)
    guard_hole = (
        _inward_offset_ring(hole_ring, poly_closed, hole_closed, offset_cm=0.55)
        if hole_ring is not None
        else np.zeros((0, 2), dtype=float)
    )
    guards = np.vstack([g for g in (guard_outer, guard_hole) if len(g) > 0]) if (len(guard_outer) + len(guard_hole)) > 0 else np.zeros((0, 2), dtype=float)

    gx = np.arange(x_min + 0.6, x_max - 0.6, grid_step)
    gz = np.arange(z_min + 0.6, z_max - 0.6, grid_step)
    if len(gx) > 0 and len(gz) > 0:
        GX, GZ = np.meshgrid(gx, gz)
        cand = np.column_stack([GX.ravel(), GZ.ravel()])
        in_mask = point_in_poly(cand[:, 0], cand[:, 1], poly_closed)
        if hole_closed is not None:
            in_mask = in_mask & (~point_in_poly(cand[:, 0], cand[:, 1], hole_closed))
        cand_in = cand[in_mask]
        d_b = dist_to_segments(cand_in, poly_closed)
        if hole_closed is not None and len(cand_in) > 0:
            d_b = np.minimum(d_b, dist_to_segments(cand_in, hole_closed))
        keep_int = d_b >= 1.05
        grid_int = cand_in[keep_int]
    else:
        grid_int = np.zeros((0, 2), dtype=float)

    interior = np.vstack([g for g in (guards, grid_int) if len(g) > 0]) if (len(guards) + len(grid_int)) > 0 else np.zeros((0, 2), dtype=float)
    if len(interior) > 0:
        interior_d = dist_to_segments(interior, poly_closed)
        if hole_closed is not None:
            interior_d = np.minimum(interior_d, dist_to_segments(interior, hole_closed))
    else:
        interior_d = np.zeros(0, dtype=float)

    nb_out = len(boundary)
    nb_in = len(hole_ring) if hole_ring is not None else 0
    ring_verts = np.vstack([boundary, hole_ring]) if hole_ring is not None else boundary
    pts2d = np.vstack([ring_verts, interior]) if len(interior) > 0 else ring_verts
    dist_bnd = (
        np.concatenate([np.zeros(nb_out + nb_in), interior_d])
        if len(interior) > 0
        else np.zeros(nb_out + nb_in)
    )

    tri = Delaunay(pts2d)
    simplices = tri.simplices
    a = pts2d[simplices[:, 0]]
    b = pts2d[simplices[:, 1]]
    c = pts2d[simplices[:, 2]]
    cents = (a + b + c) / 3.0
    m01 = 0.5 * (a + b)
    m12 = 0.5 * (b + c)
    m20 = 0.5 * (c + a)

    cent_in = point_in_poly(cents[:, 0], cents[:, 1], poly_closed)
    m01_in = point_in_poly(m01[:, 0], m01[:, 1], poly_closed)
    m12_in = point_in_poly(m12[:, 0], m12[:, 1], poly_closed)
    m20_in = point_in_poly(m20[:, 0], m20[:, 1], poly_closed)
    if hole_closed is not None:
        cent_in = cent_in & (~point_in_poly(cents[:, 0], cents[:, 1], hole_closed))
        m01_in = m01_in & (~point_in_poly(m01[:, 0], m01[:, 1], hole_closed))
        m12_in = m12_in & (~point_in_poly(m12[:, 0], m12[:, 1], hole_closed))
        m20_in = m20_in & (~point_in_poly(m20[:, 0], m20[:, 1], hole_closed))

    def _adj_ring_mask(u_arr: np.ndarray, v_arr: np.ndarray) -> np.ndarray:
        out_adj = (
            (u_arr < nb_out)
            & (v_arr < nb_out)
            & (((v_arr - u_arr) % nb_out == 1) | ((u_arr - v_arr) % nb_out == 1))
        )
        if nb_in == 0:
            return out_adj
        iu = u_arr - nb_out
        iv = v_arr - nb_out
        in_adj = (
            (iu >= 0)
            & (iu < nb_in)
            & (iv >= 0)
            & (iv < nb_in)
            & (((iv - iu) % nb_in == 1) | ((iu - iv) % nb_in == 1))
        )
        return out_adj | in_adj

    s0, s1, s2 = simplices[:, 0], simplices[:, 1], simplices[:, 2]
    e01_ok = _adj_ring_mask(s0, s1) | m01_in
    e12_ok = _adj_ring_mask(s1, s2) | m12_in
    e20_ok = _adj_ring_mask(s2, s0) | m20_in
    keep_tri = cent_in & e01_ok & e12_ok & e20_ok

    valid_tris: List[List[int]] = []
    for idx in np.where(keep_tri)[0]:
        i0, i1, i2 = int(s0[idx]), int(s1[idx]), int(s2[idx])
        pa, pb, pc = pts2d[i0], pts2d[i1], pts2d[i2]
        cross = (pb[0] - pa[0]) * (pc[1] - pa[1]) - (pb[1] - pa[1]) * (pc[0] - pa[0])
        if abs(cross) < 1e-8:
            continue
        valid_tris.append([i0, i2, i1] if cross < 0 else [i0, i1, i2])

    # Keep primary connected component
    if len(valid_tris) > 1:
        edge_to_tris: Dict[Tuple[int, int], List[int]] = {}
        for ti, t in enumerate(valid_tris):
            for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                edge_to_tris.setdefault((min(u, v), max(u, v)), []).append(ti)
        visited: set = set()
        best_comp: List[int] = []
        for start in range(len(valid_tris)):
            if start in visited:
                continue
            comp: List[int] = []
            stack = [start]
            visited.add(start)
            while stack:
                cur = stack.pop()
                comp.append(cur)
                ct = valid_tris[cur]
                for u, v in ((ct[0], ct[1]), (ct[1], ct[2]), (ct[2], ct[0])):
                    for nb_t in edge_to_tris[(min(u, v), max(u, v))]:
                        if nb_t not in visited:
                            visited.add(nb_t)
                            stack.append(nb_t)
            if len(comp) > len(best_comp):
                best_comp = comp
        if len(best_comp) < len(valid_tris):
            valid_tris = [valid_tris[i] for i in sorted(best_comp)]

    def _compute_bnd_edges(tris_list: List[List[int]]) -> List[List[int]]:
        ec: Dict[Tuple[int, int], int] = {}
        for t in tris_list:
            for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])):
                k = (min(u, v), max(u, v))
                ec[k] = ec.get(k, 0) + 1
        return [
            [u, v]
            for t in tris_list
            for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))
            if ec[(min(u, v), max(u, v))] == 1
        ]

    bnd_edges = _compute_bnd_edges(valid_tris)

    # Prune any non-manifold pinch ear (boundary vertex degree > 2) to guarantee 0 open edges
    for _ in range(16):
        bnd_deg: Dict[int, int] = {}
        bnd_undir = set()
        for u, v in bnd_edges:
            bnd_deg[u] = bnd_deg.get(u, 0) + 1
            bnd_deg[v] = bnd_deg.get(v, 0) + 1
            bnd_undir.add((min(u, v), max(u, v)))
        pinch_verts = {v for v, d in bnd_deg.items() if d > 2}
        if not pinch_verts:
            break
        removed_any = False
        next_tris: List[List[int]] = []
        for t in valid_tris:
            if not removed_any and any(v in pinch_verts for v in t):
                t_bnd = sum(
                    1
                    for u, v in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0]))
                    if (min(u, v), max(u, v)) in bnd_undir
                )
                if t_bnd >= 2:
                    removed_any = True
                    continue
            next_tris.append(t)
        if not removed_any:
            break
        valid_tris = next_tris
        bnd_edges = _compute_bnd_edges(valid_tris)

    # Classify each boundary edge as inner-hole edge vs outer-perimeter edge
    is_inner_edge = [
        bool(nb_in > 0 and u >= nb_out and u < nb_out + nb_in and v >= nb_out and v < nb_out + nb_in)
        for u, v in bnd_edges
    ]

    return {
        "pts2d": pts2d,
        "dist_bnd": dist_bnd,
        "valid_tris": valid_tris,
        "bnd_edges": bnd_edges,
        "is_inner_edge": is_inner_edge,
        "nb_out": nb_out,
        "nb_in": nb_in,
        "x_min": x_min,
        "x_max": x_max,
        "z_min": z_min,
        "z_max": z_max,
        "base_area": base_area,
        "base_perim": base_perim,
        "has_hole": hole_ring is not None,
    }


def compute_mesh_volume_and_area(tris_3d: np.ndarray) -> Tuple[float, float]:
    """Exact Divergence-Theorem signed volume and surface area across closed 3D triangles."""
    if len(tris_3d) == 0:
        return 0.0, 0.0
    a, b, c = tris_3d[:, 0], tris_3d[:, 1], tris_3d[:, 2]
    vol = abs(float(np.sum(np.einsum("ij,ij->i", a, np.cross(b, c))) / 6.0))
    area = float(0.5 * np.sum(np.linalg.norm(np.cross(b - a, c - a), axis=1)))
    return vol, area


def check_mesh_watertight(tris_3d: np.ndarray) -> Tuple[bool, int]:
    """Verify 0 open boundary edges across the closed 3D solid."""
    if len(tris_3d) == 0:
        return False, 0
    quant = np.round(tris_3d * 1000.0).astype(np.int64)
    edge_counts: Dict[Tuple[Tuple[int, int, int], Tuple[int, int, int]], int] = {}
    for tri in quant:
        v0 = (int(tri[0, 0]), int(tri[0, 1]), int(tri[0, 2]))
        v1 = (int(tri[1, 0]), int(tri[1, 1]), int(tri[1, 2]))
        v2 = (int(tri[2, 0]), int(tri[2, 1]), int(tri[2, 2]))
        for p, q in ((v0, v1), (v1, v2), (v2, v0)):
            if p == q:
                continue
            key = (p, q) if p < q else (q, p)
            edge_counts[key] = edge_counts.get(key, 0) + 1
    open_edges = sum(1 for cnt in edge_counts.values() if cnt != 2)
    return open_edges == 0, open_edges


def evaluate_mesh_json(
    mesh_json: Dict[str, Any],
    *,
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    photo_calibrated: bool = True,
    photo_params: Optional[Dict[str, Any]] = None,
    pattern_area_cm2: float = 0.0,
) -> Dict[str, Any]:
    """Evaluate 3D vertex heights, bottom bevel, watertight 3D triangles, and exact metrics from compact meshJson.

    Mirrors `buildWatertightSeatMesh` in `frontend/public/js/model3d-view.js` 1:1 across all families & profiles.
    """
    pp = dict(DEFAULT_PHOTO_PARAMS)
    if photo_params:
        pp.update(photo_params)

    family = str(mesh_json.get("family") or "seat_coccyx")
    sub_mode = str(mesh_json.get("subMode") or "")
    pts2d = np.asarray(mesh_json["verts"], dtype=float)
    dist_bnd = np.asarray(mesh_json["distBnd"], dtype=float)
    valid_tris: List[List[int]] = mesh_json["tris"]
    bnd_edges: List[List[int]] = mesh_json["bndEdges"]

    z_max = float(mesh_json.get("zMax") or 44.77)
    width_cm = float(mesh_json.get("widthCm") or 44.0)
    depth_cm = float(mesh_json.get("depthCm") or z_max)
    base_area = max(1.0, float(mesh_json.get("baseArea") or (width_cm * depth_cm)))
    base_perim = float(mesh_json.get("basePerim") or (2.0 * (width_cm + depth_cm)))
    splay_ratio = float(mesh_json.get("splayRatio") or 1.0)
    top_scale_x = float(mesh_json.get("topScaleX") or 1.0)
    top_scale_z = float(mesh_json.get("topScaleZ") or 1.0)

    xf_samples = np.asarray(mesh_json.get("xfSamples") or [-20.0, 20.0], dtype=float)
    hf_samples = np.asarray(mesh_json.get("hfSamples") or [6.8, 6.8], dtype=float)
    s5_frac = np.asarray(mesh_json.get("s5Frac") or [0.0, 1.0], dtype=float)
    h5_perp = np.asarray(mesh_json.get("h5Perp") or [8.0, 8.0], dtype=float)

    t_arr = np.clip(pts2d[:, 1] / (z_max or 1.0), 0.0, 1.0)
    ax = np.abs(pts2d[:, 0])
    half_w = max(1.0, 0.5 * width_cm)
    u_norm = np.clip(ax / half_w, 0.0, 1.0)
    ax_ref = ax * (22.25 / half_w)
    rim_r = float(pp.get("rimFilletCm", 0.75))
    rim_fillet = rim_r * np.exp(-((dist_bnd / 1.45) ** 1.5))
    bot_bevel_r = float(mesh_json.get("botBevelCm", pp.get("botBevelCm", 0.35)))

    if family == "backrest_bolstered":
        d_side = np.interp(t_arr, s5_frac, h5_perp)
        if sub_mode == "hourglass_knee":
            lobe_lift = 1.6 * (u_norm ** 1.5)
            leg_saddle = (2.2 + 0.8 * bucket_depth_cm) * (1.0 - 0.75 * (u_norm ** 2)) * np.exp(
                -(((t_arr - 0.50) / 0.34) ** 2)
            )
            h_raw = d_side + lobe_lift - leg_saddle
            hs = np.maximum(1.5, h_raw - (rim_fillet if photo_calibrated else 0.0) - 2.0 * seam_allowance_cm)
        else:
            # Lumbar backrest (e.g. HT312-HT302): d_side comes 1:1 from digitized Side Gusset (45.1x12 cm);
            # top & bottom edges fold Front Wrap directly down toward Back Panel (no top/bottom gusset!)
            end_dist_cm = np.minimum(pts2d[:, 1], np.maximum(0.0, z_max - pts2d[:, 1]))
            end_wrap_taper = 0.38 + 0.62 * np.clip(end_dist_cm / 4.2, 0.0, 1.0) ** 0.75
            if photo_calibrated:
                wing_crown = (
                    float(mesh_json.get("wingCrownCm", 2.15))
                    * np.exp(-(((u_norm - 0.76) / 0.24) ** 2))
                    * np.sin(math.pi * np.clip(t_arr, 0.04, 0.96))
                )
                spine_cradle = (
                    (float(mesh_json.get("spineCradleCm", 1.15)) + 0.75 * bucket_depth_cm)
                    * (1.0 - (u_norm ** 1.8))
                    * (0.45 + 0.55 * t_arr)
                )
                lumbar_swell = (
                    (float(mesh_json.get("lumbarSwellCm", 1.45)) - 0.35 * bucket_depth_cm)
                    * (1.0 - 0.4 * (u_norm ** 2))
                    * np.exp(-(((t_arr - 0.30) / 0.24) ** 2))
                )
                h_raw = (d_side + wing_crown + lumbar_swell - spine_cradle) * end_wrap_taper
                hs = np.maximum(1.4, h_raw - 0.65 * rim_fillet - 2.0 * seam_allowance_cm)
            else:
                spine_cradle = (1.1 + 0.6 * bucket_depth_cm) * (1.0 - (u_norm ** 1.6))
                hs = np.maximum(1.4, (d_side - spine_cradle) * end_wrap_taper - 2.0 * seam_allowance_cm)
    elif family == "pillow_contoured":
        # U-shaped cervical pillow (e.g. HT402): map 3D angle around the U-horseshoe onto the digitized 3-wave strip h5Perp!
        ang_u = np.arctan2(pts2d[:, 0], -(pts2d[:, 1] - 0.46 * z_max))
        arc_frac = np.clip((ang_u + math.pi) / (2.0 * math.pi), 0.0, 1.0)
        h_strip_wave = np.interp(arc_frac, s5_frac, h5_perp)
        # Plump rounded bolster dome across the C-tube cross-section
        tube_dome = 2.15 * (np.clip(dist_bnd / 3.8, 0.0, 1.0) ** 0.65)
        neck_cradle = (0.85 + 0.55 * bucket_depth_cm) * np.exp(-((u_norm / 0.42) ** 2)) * np.exp(
            -(((t_arr - 0.62) / 0.26) ** 2)
        )
        h_raw = 0.86 * h_strip_wave + tube_dome - neck_cradle
        hs = np.maximum(2.0, h_raw - (1.15 * rim_fillet if photo_calibrated else 0.0) - 2.0 * seam_allowance_cm)
    elif family == "wedge_block":
        # Longitudinal profile from Side Wall (h5Perp) + Cross-section profile from End Profile Wall (hfSamples, e.g. M30-4!)
        h_long = np.interp(t_arr, s5_frac, h5_perp)
        h_cross = np.interp(pts2d[:, 0], xf_samples, hf_samples)
        has_cross_profile = bool(mesh_json.get("hasCrossProfile", False))
        if has_cross_profile:
            # Blend exact digitized cross-section curve (e.g. M30-4 16.2->9.6->16.2 cm leg channel) with longitudinal side taper
            cross_mean = max(1.0, float(np.max(hf_samples)))
            long_scale = h_long / max(1.0, float(np.max(h5_perp)))
            valley_boost = 0.75 * bucket_depth_cm * np.exp(-((u_norm / 0.42) ** 2))
            h_raw = h_cross * long_scale - valley_boost
            hs = np.maximum(1.5, h_raw - (rim_fillet if photo_calibrated else 0.0) - 2.0 * seam_allowance_cm)
        elif sub_mode == "leg_channel":
            ch_depth = float(mesh_json.get("legChannelDepthCm", pp.get("centerChannelDepth", 3.2)))
            side_bolster = 1.8 * np.exp(-(((u_norm - 0.78) / 0.26) ** 2))
            leg_valley = (max(2.6, ch_depth) + 0.85 * bucket_depth_cm) * np.exp(-((u_norm / 0.42) ** 2))
            h_raw = h_long + side_bolster - leg_valley
            hs = np.maximum(1.5, h_raw - (rim_fillet if photo_calibrated else 0.0) - 2.0 * seam_allowance_cm)
        else:
            ch_depth = float(mesh_json.get("legChannelDepthCm", pp.get("centerChannelDepth", 0.6)))
            center_dip = (max(0.6, ch_depth) + 0.6 * bucket_depth_cm) * (1.0 - (u_norm ** 2)) * np.sin(math.pi * t_arr)
            hs = np.maximum(1.2, h_long - center_dip - (rim_fillet if photo_calibrated else 0.0) - 2.0 * seam_allowance_cm)
    elif family == "extruded_profile":
        flat_h = float(mesh_json.get("extrudeHeightCm", 7.5)) - 0.6 * bucket_depth_cm
        hs = np.maximum(
            1.2,
            np.full(len(pts2d), flat_h) - (rim_fillet if photo_calibrated else 0.0) - 2.0 * seam_allowance_cm,
        )
    else:
        # Seat family: use digitized side-strip height curve h_side_pat(t) when useSideProfile=True!
        h_front = np.interp(pts2d[:, 0], xf_samples, hf_samples)
        has_front_wall = bool(mesh_json.get("hasFrontWall", False))
        use_side_prof = bool(mesh_json.get("useSideProfile", pp.get("useSideProfile", False)))
        h_side_pat = np.interp(t_arr, s5_frac, h5_perp)

        if photo_calibrated:
            base_profile = (
                h_side_pat * (float(pp.get("baseWedgeCm", 7.4)) / max(1.0, float(np.mean(h5_perp))))
                if use_side_prof
                else np.full(len(pts2d), float(pp.get("baseWedgeCm", 7.4)))
            )
            rear_horn = (
                float(pp.get("rearHornGain", 0.0))
                * np.exp(-(((ax_ref - 8.2) / 7.8) ** 2))
                * np.exp(-(((t_arr - 0.15) / 0.25) ** 2))
            )
            outer_slope = (
                float(pp.get("outerSlopeGain", 0.0))
                * np.exp(-(((ax_ref - 17.5) / 6.0) ** 2))
                * np.exp(-(((t_arr - 0.25) / 0.36) ** 2))
            )
            dome_gain = float(pp.get("domeCrownCm", 0.0))
            dome_profile = (
                (dome_gain - 0.45 * bucket_depth_cm) * (np.clip(dist_bnd / 5.2, 0.0, 1.0) ** 0.72)
                if dome_gain > 0.05
                else np.zeros(len(pts2d))
            )
            u_saddle = (
                float(pp.get("uSaddleDepth", 0.0))
                * np.exp(-((ax_ref / 5.2) ** 2.2))
                * np.exp(-(((t_arr - 0.31) / 0.22) ** 2))
            )
            inward = np.clip((dist_bnd - 2.2) / 3.2, 0.0, 1.0) ** 1.2
            well_gain = float(pp.get("wellDepth", 0.0))
            well = (
                max(0.0, well_gain + bucket_depth_cm) * inward * np.exp(-(((t_arr - 0.56) / 0.30) ** 2))
                if (well_gain > 0.05 or abs(bucket_depth_cm) > 0.05)
                else np.zeros(len(pts2d))
            )
            thigh_gain = float(pp.get("thighChannelDepth", 0.0))
            thigh = (
                max(0.0, thigh_gain + 0.5 * bucket_depth_cm)
                * np.exp(-(((ax_ref - 10.5) / 5.8) ** 2))
                * np.exp(-(((t_arr - 0.72) / 0.26) ** 2))
                if (thigh_gain > 0.05 or (has_front_wall and bucket_depth_cm > 0.1))
                else np.zeros(len(pts2d))
            )
            center_ch = float(pp.get("centerChannelDepth", 0.0))
            slot_groove = (
                center_ch * np.exp(-((ax_ref / 4.2) ** 2)) * np.exp(-(((t_arr - 0.24) / 0.26) ** 2))
                if center_ch > 0.05
                else np.zeros(len(pts2d))
            )

            min_floor = 2.6 if (use_side_prof or dome_gain > 0.05) else (4.6 - 0.3 * bucket_depth_cm)
            h_body = np.maximum(
                min_floor,
                base_profile
                + rear_horn
                + outer_slope
                + dome_profile
                - u_saddle
                - well
                - thigh
                - slot_groove,
            )
            if has_front_wall:
                w_front = np.clip((t_arr - 0.68) / 0.32, 0.0, 1.0) ** 1.6
                h_raw = h_body * (1.0 - w_front) + h_front * w_front
            else:
                h_raw = h_body
            hs = np.maximum(1.5, h_raw - rim_fillet - 2.0 * seam_allowance_cm)
        else:
            h_side = h_side_pat
            if has_front_wall:
                u_abs = np.minimum(1.0, ax_ref / 21.0)
                h_rear = 4.9 + (h_side - 4.9) * (u_abs ** 1.6)
                thigh_groove = np.exp(-(((ax_ref - 10.5) / 6.2) ** 2))
                h_mid = h_side - (1.8 + bucket_depth_cm) * thigh_groove * (0.4 + 0.6 * np.sin(math.pi * t_arr))
                rear_blend = np.clip((t_arr - 0.18) / 0.35, 0.0, 1.0)
                h_mid = h_mid * rear_blend + h_rear * (1.0 - rear_blend)
                w_front = np.clip((t_arr - 0.62) / 0.38, 0.0, 1.0) ** 1.5
                h_raw = h_mid * (1.0 - w_front) + h_front * w_front
            else:
                h_raw = h_side - 0.5 * bucket_depth_cm
            hs = np.maximum(1.5, h_raw - 2.0 * seam_allowance_cm)

    # Bottom rim bevel / equatorial seam lift (rounds lower bolster edge on 2-part cushions & U-pillows while staying 100% watertight)
    if bot_bevel_r > 0.05 and photo_calibrated:
        bot_ys = np.minimum(hs * 0.44, bot_bevel_r * np.exp(-((dist_bnd / 1.85) ** 1.35)))
    else:
        bot_ys = np.zeros(len(pts2d), dtype=float)

    scale_xy = max(0.7, 1.0 - (seam_allowance_cm * base_perim) / (2.0 * base_area))
    z_center = z_max * 0.5
    bot = np.column_stack([pts2d[:, 0] * scale_xy, bot_ys, (pts2d[:, 1] - z_center) * scale_xy])
    top = np.column_stack(
        [
            pts2d[:, 0] * scale_xy * splay_ratio * top_scale_x,
            hs,
            (pts2d[:, 1] - z_center) * scale_xy * top_scale_z,
        ]
    )

    tris_3d_list = []
    for i0, i1, i2 in valid_tris:
        tris_3d_list.append((top[i0], top[i2], top[i1]))
        tris_3d_list.append((bot[i0], bot[i1], bot[i2]))
    for u, v in bnd_edges:
        tris_3d_list.append((bot[u], top[u], top[v]))
        tris_3d_list.append((bot[u], top[v], bot[v]))

    tris_3d = np.asarray(tris_3d_list, dtype=float)
    vol_cm3, surf_cm2 = compute_mesh_volume_and_area(tris_3d)
    is_wt, open_edges = check_mesh_watertight(tris_3d)

    eff_width = width_cm * scale_xy * max(1.0, splay_ratio * top_scale_x)
    eff_depth = depth_cm * scale_xy * max(1.0, top_scale_z)
    pat_area = float(pattern_area_cm2 or mesh_json.get("patternAreaCm2") or surf_cm2)

    return {
        "tris3d": tris_3d,
        "bot": bot,
        "top": top,
        "openEdges": open_edges,
        "metrics": {
            "volumeCm3": round(vol_cm3, 1),
            "volumeLiters": round(vol_cm3 / 1000.0, 3),
            "surfaceAreaCm2": round(surf_cm2, 1),
            "patternAreaCm2": round(pat_area, 1),
            "surfaceMatchPct": round(100.0 * surf_cm2 / pat_area, 1) if pat_area > 0 else 100.0,
            "dimsCm": {
                "width": round(eff_width, 1),
                "depth": round(eff_depth, 1),
                "height": round(float(hs.max()), 1),
            },
            "estFoamWeightG": round(vol_cm3 * (foam_density_kg_m3 / 1000.0), 1),
            "isWatertight": bool(is_wt),
        },
    }


def _total_pattern_area(parts_rows: List[Dict[str, Any]]) -> float:
    return float(
        sum(
            poly_area(denormalize_nestor_poly(p))
            * max(1, int(p.get("qtyPerUnit") or p.get("qty_per_unit") or 1))
            for p in parts_rows
        )
    )


def build_seat_coccyx_mesh(
    parts_rows: List[Dict[str, Any]],
    *,
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    photo_params: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Pattern-driven watertight seat builder mapping every actual digitized part onto the 3D solid."""
    pp = derive_product_baseline_params(parts_rows, geometry_family="seat_coccyx")
    if photo_params:
        pp.update(photo_params)

    classified = auto_classify_seat_parts(parts_rows)
    base_item = classified["base_item"]
    top_item = classified["top_item"]
    side_item = classified["side_item"]
    front_item = classified["front_item"]
    rear_or_inner_item = classified["rear_or_inner_item"]
    half_panels = classified["half_panels"]

    p1_norm, u_notch_cm = measure_u_notch_and_orient(classified["base"])

    # If base is smaller than 2 assembled C-arch halves (e.g. HT202: top 38.8x29.4 vs 2x C-arch 45.1x21.9),
    # scale footprint smoothly to match the true outer ring span of the assembled C-halves!
    if half_panels and pp.get("surfaceProfile") == "donut_ring":
        hp = half_panels[0]
        cur_w = max(1.0, float(p1_norm[:, 0].max() - p1_norm[:, 0].min()))
        cur_d = max(1.0, float(p1_norm[:, 1].max() - p1_norm[:, 1].min()))
        target_w = max(cur_w, hp["long_cm"] * 0.96)
        target_d = max(cur_d, hp["short_cm"] * 1.55)
        zc = 0.5 * (p1_norm[:, 1].min() + p1_norm[:, 1].max())
        p1_norm = np.column_stack([p1_norm[:, 0] * (target_w / cur_w), (p1_norm[:, 1] - zc) * (target_d / cur_d)])
        p1_norm[:, 1] -= p1_norm[:, 1].min()

    tri_data = _triangulate_footprint_2d(
        p1_norm,
        num_boundary=160,
        grid_step=1.25,
        hole_spec=pp if pp.get("hasCenterHole") else None,
    )

    x_min, x_max = tri_data["x_min"], tri_data["x_max"]
    z_min, z_max = tri_data["z_min"], tri_data["z_max"]
    pts2d = tri_data["pts2d"]
    dist_bnd = tri_data["dist_bnd"]
    half_w = max(1.0, 0.5 * (x_max - x_min))

    has_front_wall = classified["front"] is not None
    xf_samples = np.linspace(x_min, x_max, 91)
    if has_front_wall:
        fw = classified["front"]
        p3_hw = max(1.0, 0.5 * float(fw[:, 0].max() - fw[:, 0].min()))
        q_arr = np.clip(xf_samples * (p3_hw / half_w), -p3_hw + 0.5, p3_hw - 0.5)
        hf_raw = strip_height_profile(fw, q_arr, fallback=float(pp.get("baseWedgeCm", 6.8)))
        hf_samples = 0.5 * (hf_raw + hf_raw[::-1])
    else:
        hf_samples = np.full(91, float(pp.get("baseWedgeCm", 6.8)))

    s5_frac = np.linspace(0.0, 1.0, 45)
    if classified["side"] is not None:
        h5_perp = sample_strip_fraction_profile(
            classified["side"],
            num_samples=45,
            fallback=float(pp.get("baseWedgeCm", 7.2)),
            thick_at_zero=True,
        )
    else:
        h5_perp = np.full(45, float(pp.get("baseWedgeCm", 7.0)))

    top_scale_x = 1.0
    top_scale_z = 1.0
    if top_item is not None:
        top_w = max(top_item["w"], top_item["h"])
        base_w = max(x_max - x_min, z_max - z_min)
        if top_w > base_w * 1.02:
            splay = min(1.055, math.sqrt(top_w / max(1.0, base_w)))
            top_scale_x = round(splay, 4)
            top_scale_z = round(splay, 4)

    # Build exact 3D Pattern Parts descriptors & per-triangle / per-edge assignment!
    has_two_halves_base = len(half_panels) > 0 and top_item is None
    if has_two_halves_base:
        # e.g. HT201, HT202, RC901L: base_item is actually the single Top Wrap face, and half_panels[0] (qty=2) are the two Bottom Halves!
        actual_top_idx = base_item["partIndex"]
        actual_bot_idx = half_panels[0]["partIndex"]
    else:
        actual_top_idx = top_item["partIndex"] if top_item is not None else base_item["partIndex"]
        actual_bot_idx = base_item["partIndex"]

    part_roles: Dict[int, Tuple[str, List[float]]] = {}
    if has_two_halves_base:
        part_roles[actual_top_idx] = ("Top Wrap Surface", [0.0, 6.0, 0.0])
        part_roles[actual_bot_idx] = ("Paired Bottom Halves (×2)", [0.0, -5.5, 0.0])
    else:
        part_roles[actual_bot_idx] = ("Bottom Base Panel", [0.0, -5.5, 0.0])
        if top_item is not None:
            part_roles[actual_top_idx] = ("Top Contoured Surface", [0.0, 6.0, 0.0])
    if side_item is not None:
        role_lbl = "Left & Right Gusset Strips (×2)" if side_item["qty"] >= 2 else "Perimeter Gusset Band"
        part_roles[side_item["partIndex"]] = (role_lbl, [-6.0, 0.0, 0.0])
    if front_item is not None:
        part_roles[front_item["partIndex"]] = ("Front Profile Wall", [0.0, 0.0, 6.0])
    if rear_or_inner_item is not None:
        r_lbl = "Inner Keyhole Gusset Wall" if tri_data["has_hole"] else "Rear U-Cutout Wall"
        part_roles[rear_or_inner_item["partIndex"]] = (r_lbl, [0.0, 0.0, -6.0])

    pattern_parts_3d = [
        _make_part3d_descriptor(
            e,
            part_roles.get(e["partIndex"], ("Pattern Panel", [0.0, 4.0, 0.0]))[0],
            part_roles.get(e["partIndex"], ("Pattern Panel", [0.0, 4.0, 0.0]))[1],
        )
        for e in classified["all_enriched"]
    ]

    # Map every boundary edge ONLY to pattern parts that actually exist in THIS SKU!
    bnd_edge_part: List[int] = []
    for (u, v), is_inner in zip(tri_data["bnd_edges"], tri_data["is_inner_edge"]):
        mx = 0.5 * (pts2d[u, 0] + pts2d[v, 0])
        mz = 0.5 * (pts2d[u, 1] + pts2d[v, 1])
        if is_inner:
            if rear_or_inner_item is not None:
                bnd_edge_part.append(int(rear_or_inner_item["partIndex"]))
            elif side_item is not None:
                bnd_edge_part.append(int(side_item["partIndex"]))
            else:
                bnd_edge_part.append(int(actual_top_idx))
        else:
            if front_item is not None and mz > z_max - 3.2 and abs(mx) < half_w * 0.88:
                bnd_edge_part.append(int(front_item["partIndex"]))
            elif (
                rear_or_inner_item is not None
                and not tri_data["has_hole"]
                and u_notch_cm >= 4.5
                and mz < z_max * 0.48
                and abs(mx) < half_w * 0.40
            ):
                bnd_edge_part.append(int(rear_or_inner_item["partIndex"]))
            elif side_item is not None:
                # For 3-part wedge seats (e.g. HT208: 2x65.9=131.8 cm vs 175 cm perim), front center lip folds Top -> Base
                side_cov = (side_item["long_cm"] * side_item["qty"]) / max(1.0, tri_data["base_perim"])
                if side_cov < 0.82 and mz > z_max - 2.4 and abs(mx) < half_w * 0.55 and top_item is not None:
                    bnd_edge_part.append(int(actual_top_idx))
                else:
                    bnd_edge_part.append(int(side_item["partIndex"]))
            else:
                # Equatorial-seam 2-part cushion (HT201, HT202, RC901L): upper rounded rim is Top Wrap!
                bnd_edge_part.append(int(actual_top_idx))

    t_arr = np.clip(pts2d[:, 1] / (z_max or 1.0), 0.0, 1.0)
    has_gel = bool(pp.get("hasCoolingGel", False))
    gel_flags = [1 if (has_gel and d > 3.4 and 0.22 < t < 0.88) else 0 for d, t in zip(dist_bnd, t_arr)]
    total_pat_area = _total_pattern_area(parts_rows)
    part_summary = summarize_pattern_parts(parts_rows)
    for ps, p3 in zip(part_summary, pattern_parts_3d):
        ps["role"] = p3["role"]

    mesh_json: Dict[str, Any] = {
        "meshVersion": ENGINE_MESH_VERSION,
        "patternFingerprint": compute_pattern_fingerprint(parts_rows),
        "family": "seat_coccyx",
        "subMode": str(pp.get("surfaceProfile") or "coccyx_horned"),
        "hasFrontWall": has_front_wall,
        "useSideProfile": bool(pp.get("useSideProfile", False)),
        "botBevelCm": round(float(pp.get("botBevelCm", 0.35)), 2),
        "hasCenterHole": bool(tri_data["has_hole"]),
        "splitBottomHalves": bool(has_two_halves_base),
        "patternParts3d": pattern_parts_3d,
        "topPartIdx": int(actual_top_idx),
        "botPartIdx": int(actual_bot_idx),
        "bndEdgePart": bnd_edge_part,
        "verts": [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in pts2d],
        "distBnd": [round(float(d), 2) for d in dist_bnd],
        "gelFlags": gel_flags,
        "tris": tri_data["valid_tris"],
        "bndEdges": tri_data["bnd_edges"],
        "widthCm": round(x_max - x_min, 2),
        "depthCm": round(z_max - z_min, 2),
        "zMax": round(z_max, 3),
        "baseArea": round(tri_data["base_area"], 1),
        "basePerim": round(tri_data["base_perim"], 1),
        "splayRatio": 1.0,
        "topScaleX": top_scale_x,
        "topScaleZ": top_scale_z,
        "patternAreaCm2": round(total_pat_area, 1),
        "xfSamples": [round(float(x), 3) for x in xf_samples],
        "hfSamples": [round(float(h), 3) for h in hf_samples],
        "s5Frac": [round(float(s), 4) for s in s5_frac],
        "h5Perp": [round(float(h), 3) for h in h5_perp],
    }

    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        foam_density_kg_m3=foam_density_kg_m3,
        photo_calibrated=True,
        photo_params=pp,
        pattern_area_cm2=total_pat_area,
    )

    return {
        "geometryFamily": "seat_coccyx",
        "photoParams": pp,
        "partSummary": part_summary,
        "metrics": evaluated["metrics"],
        "meshJson": mesh_json,
    }


def build_backrest_bolstered_mesh(
    parts_rows: List[Dict[str, Any]],
    *,
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    photo_params: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Pattern-driven lumbar backrest (HT312-HT302) & hourglass knee-spacer pillow (HT502) builder."""
    pp = dict(DEFAULT_PHOTO_PARAMS)
    pp["hasCoolingGel"] = False
    pp["botBevelCm"] = 0.25
    if photo_params:
        pp.update(photo_params)

    enriched = _enrich_parts(parts_rows)
    broad_panels = [e for e in enriched if e["aspect"] < 2.2]
    paired_faces = [e for e in broad_panels if e["qty"] >= 2]
    is_hourglass_knee = (
        len(paired_faces) > 0
        and not any(e["qty"] == 1 and e["aspect"] < 2.0 for e in broad_panels)
    ) or str(pp.get("surfaceProfile")) == "hourglass_knee_pillow"

    part_roles: Dict[int, Tuple[str, List[float]]] = {}

    if is_hourglass_knee:
        # e.g. HT502: qty=2 heart faces ('وش' 24.9x24.2) + lens saddle gusset (43.5x12 x2) + outer band (8.3x52 x1)
        face_item = max(paired_faces or broad_panels, key=lambda x: x["area"])
        bp = auto_orient_base_poly(face_item["pts"], prefer_wide_x=True)
        tri_data = _triangulate_footprint_2d(bp, num_boundary=150, grid_step=1.15)
        x_min, x_max = tri_data["x_min"], tri_data["x_max"]
        z_min, z_max = tri_data["z_min"], tri_data["z_max"]
        strips = [e for e in enriched if e is not face_item and e["aspect"] >= 2.0]
        saddle_strips = [e for e in strips if e["qty"] >= 2]
        band_strips = [e for e in strips if e["qty"] == 1]
        saddle_item = saddle_strips[0] if saddle_strips else (strips[0] if strips else None)
        band_item = band_strips[0] if band_strips else saddle_item

        s5_frac = np.linspace(0.0, 1.0, 45)
        if saddle_item is not None:
            d_perp = sample_strip_fraction_profile(saddle_item["pts"], num_samples=45, fallback=10.2)
        else:
            d_perp = np.full(45, 10.2)
        splay_ratio = 1.0
        sub_mode = "hourglass_knee"
        back_w = max(1.0, x_max - x_min)
        top_part_idx = face_item["partIndex"]
        bot_part_idx = face_item["partIndex"]

        part_roles[face_item["partIndex"]] = ("Front & Back Heart Faces (×2)", [0.0, 6.0, 0.0])
        if saddle_item is not None:
            part_roles[saddle_item["partIndex"]] = ("Concave Leg-Saddle Gusset (×2)", [0.0, 0.0, 6.0])
        if band_item is not None and band_item is not saddle_item:
            part_roles[band_item["partIndex"]] = ("Outer Perimeter Band Gusset", [-6.0, 0.0, 0.0])

        pts2d = tri_data["pts2d"]
        bnd_edge_part = []
        for u, v in tri_data["bnd_edges"]:
            mz = 0.5 * (pts2d[u, 1] + pts2d[v, 1])
            if saddle_item is not None and (mz < z_max * 0.28 or mz > z_max * 0.72):
                bnd_edge_part.append(int(saddle_item["partIndex"]))
            elif band_item is not None:
                bnd_edge_part.append(int(band_item["partIndex"]))
            else:
                bnd_edge_part.append(int(top_part_idx))
    else:
        # e.g. HT312-HT302: Back Panel (29.4x45.0 x1) + Side Gussets (45.1x12.0 x2) + Front Wrap (50.3x39.7 x1)
        back_cands = [
            e
            for e in broad_panels
            if any(k in e["fabric"] or k in e["name"] for k in ("محبب", "شنط", "back", "ظهر", "قاعد"))
        ]
        if not back_cands:
            single_broad = [e for e in broad_panels if e["qty"] == 1]
            back_cands = sorted(single_broad or broad_panels, key=lambda x: x["area"])
        back_item = back_cands[0] if back_cands else max(enriched, key=lambda x: x["area"])

        bp = back_item["pts"].copy()
        bw = float(bp[:, 0].max() - bp[:, 0].min())
        bh = float(bp[:, 1].max() - bp[:, 1].min())
        if bw > bh * 1.1:
            bp = np.column_stack([bp[:, 1], -bp[:, 0]])
        cx = 0.5 * (bp[:, 0].min() + bp[:, 0].max())
        bp = np.column_stack([bp[:, 0] - cx, bp[:, 1] - bp[:, 1].min()])
        if np.linalg.norm(bp[0] - bp[-1]) > 1e-6:
            bp = np.vstack([bp, bp[0]])

        tri_data = _triangulate_footprint_2d(bp, num_boundary=160, grid_step=1.25)
        x_min, x_max = tri_data["x_min"], tri_data["x_max"]
        z_min, z_max = tri_data["z_min"], tri_data["z_max"]
        back_w = max(1.0, x_max - x_min)

        rem = [e for e in enriched if e is not back_item]
        front_cands = sorted([e for e in rem if e["aspect"] < 2.2], key=lambda x: x["area"], reverse=True)
        front_item = front_cands[0] if front_cands else None
        gusset_cands = [e for e in rem if e is not front_item and (e["qty"] >= 2 or e["aspect"] >= 2.2)]
        gusset_item = gusset_cands[0] if gusset_cands else None

        splay_ratio = 1.28
        if front_item is not None:
            front_arc_w = max(front_item["w"], front_item["h"])
            if front_arc_w > back_w * 1.12:
                splay_ratio = round(min(1.36, max(1.12, 1.0 + 0.42 * ((front_arc_w / back_w) - 1.0))), 3)
            else:
                splay_ratio = 1.08

        s5_frac = np.linspace(0.0, 1.0, 45)
        if gusset_item is not None:
            hg_raw = sample_strip_fraction_profile(gusset_item["pts"], num_samples=45, fallback=8.5, thick_at_zero=True)
        else:
            hg_raw = np.linspace(10.5, 6.5, 45)

        dx_edge = 0.5 * back_w * max(0.0, splay_ratio - 1.0)
        d_perp = np.sqrt(np.maximum(2.0 ** 2, hg_raw ** 2 - dx_edge ** 2))
        sub_mode = "lumbar_backrest"

        bot_part_idx = back_item["partIndex"]
        top_part_idx = front_item["partIndex"] if front_item is not None else back_item["partIndex"]

        part_roles[bot_part_idx] = ("Non-Slip Flat Back Panel", [0.0, -5.5, 0.0])
        if front_item is not None:
            part_roles[top_part_idx] = ("Front Bolstered Lumbar Wrap", [0.0, 6.5, 0.0])
        if gusset_item is not None:
            part_roles[gusset_item["partIndex"]] = ("Left & Right Curved Side Gussets (×2)", [-6.0, 0.0, 0.0])

        # Left & right vertical edges belong to Side Gussets (×2); top & bottom edges fold Front Wrap directly to Back!
        pts2d = tri_data["pts2d"]
        half_bw = 0.5 * back_w
        bnd_edge_part = []
        for u, v in tri_data["bnd_edges"]:
            mx = 0.5 * (pts2d[u, 0] + pts2d[v, 0])
            mz = 0.5 * (pts2d[u, 1] + pts2d[v, 1])
            is_top_or_bot_seam = (mz < 1.8 or mz > z_max - 1.8) and abs(mx) < half_bw * 0.90
            if is_top_or_bot_seam or gusset_item is None:
                bnd_edge_part.append(int(top_part_idx))
            else:
                bnd_edge_part.append(int(gusset_item["partIndex"]))

    pattern_parts_3d = [
        _make_part3d_descriptor(
            e,
            part_roles.get(e["partIndex"], ("Pattern Part", [0.0, 4.0, 0.0]))[0],
            part_roles.get(e["partIndex"], ("Pattern Part", [0.0, 4.0, 0.0]))[1],
        )
        for e in enriched
    ]

    xf_samples = np.linspace(x_min, x_max, 91)
    hf_samples = np.full(91, float(d_perp.mean()))
    total_pat_area = _total_pattern_area(parts_rows)
    part_summary = summarize_pattern_parts(parts_rows)
    for ps, p3 in zip(part_summary, pattern_parts_3d):
        ps["role"] = p3["role"]

    mesh_json: Dict[str, Any] = {
        "meshVersion": ENGINE_MESH_VERSION,
        "patternFingerprint": compute_pattern_fingerprint(parts_rows),
        "family": "backrest_bolstered",
        "subMode": sub_mode,
        "botBevelCm": 0.25,
        "patternParts3d": pattern_parts_3d,
        "topPartIdx": int(top_part_idx),
        "botPartIdx": int(bot_part_idx),
        "bndEdgePart": bnd_edge_part,
        "verts": [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in tri_data["pts2d"]],
        "distBnd": [round(float(d), 2) for d in tri_data["dist_bnd"]],
        "gelFlags": [0] * len(tri_data["pts2d"]),
        "tris": tri_data["valid_tris"],
        "bndEdges": tri_data["bnd_edges"],
        "widthCm": round(back_w, 2),
        "depthCm": round(z_max - z_min, 2),
        "zMax": round(z_max, 3),
        "baseArea": round(tri_data["base_area"], 1),
        "basePerim": round(tri_data["base_perim"], 1),
        "splayRatio": splay_ratio,
        "wingCrownCm": 2.15,
        "spineCradleCm": 1.15,
        "lumbarSwellCm": 1.45,
        "patternAreaCm2": round(total_pat_area, 1),
        "xfSamples": [round(float(x), 3) for x in xf_samples],
        "hfSamples": [round(float(h), 3) for h in hf_samples],
        "s5Frac": [round(float(s), 4) for s in s5_frac],
        "h5Perp": [round(float(h), 3) for h in d_perp],
    }

    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        foam_density_kg_m3=foam_density_kg_m3,
        photo_calibrated=True,
        photo_params=pp,
        pattern_area_cm2=total_pat_area,
    )

    return {
        "geometryFamily": "backrest_bolstered",
        "photoParams": pp,
        "partSummary": part_summary,
        "metrics": evaluated["metrics"],
        "meshJson": mesh_json,
    }


def build_pillow_contoured_mesh(
    parts_rows: List[Dict[str, Any]],
    *,
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    photo_params: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Pattern-driven contoured U-neck / cervical pillow builder (e.g. HT402: 3-wave neck strip + upper C-face + lower C-face)."""
    pp = dict(DEFAULT_PHOTO_PARAMS)
    pp["hasCoolingGel"] = False
    pp["botBevelCm"] = 1.65
    pp["rimFilletCm"] = 1.25
    if photo_params:
        pp.update(photo_params)

    enriched = _enrich_parts(parts_rows)
    faces = sorted([e for e in enriched if e["aspect"] < 2.2], key=lambda x: x["area"], reverse=True)
    top_face = faces[0] if faces else max(enriched, key=lambda x: x["area"])
    bot_face = faces[1] if len(faces) >= 2 else top_face
    strips = sorted(
        [e for e in enriched if e is not top_face and e is not bot_face and e["aspect"] >= 2.2],
        key=lambda x: x["long_cm"],
        reverse=True,
    )
    strip_item = strips[0] if strips else None

    # Use smaller/lower C-face as base footprint and bulge upper C-face outward by actual top/bottom dimension ratio!
    fp = auto_orient_base_poly(bot_face["pts"], prefer_wide_x=True)
    tri_data = _triangulate_footprint_2d(fp, num_boundary=170, grid_step=1.10)
    x_min, x_max = tri_data["x_min"], tri_data["x_max"]
    z_min, z_max = tri_data["z_min"], tri_data["z_max"]

    top_scale = 1.0
    if top_face is not bot_face:
        ratio = math.sqrt(max(1.0, top_face["area"]) / max(1.0, bot_face["area"]))
        top_scale = round(min(1.12, max(1.02, ratio)), 4)

    s5_frac = np.linspace(0.0, 1.0, 45)
    if strip_item is not None:
        h_strip = sample_strip_fraction_profile(strip_item["pts"], num_samples=45, fallback=9.6)
        base_h = float(np.clip(np.median(h_strip), 5.5, 14.5))
    else:
        h_strip = np.full(45, 9.6)
        base_h = 9.6

    part_roles: Dict[int, Tuple[str, List[float]]] = {
        top_face["partIndex"]: ("Upper Sculpted C-Face", [0.0, 6.0, 0.0]),
    }
    if bot_face is not top_face:
        part_roles[bot_face["partIndex"]] = ("Lower Rounded C-Base", [0.0, -5.5, 0.0])
    if strip_item is not None:
        part_roles[strip_item["partIndex"]] = ("Standing 3-Wave Neck Gusset", [0.0, 0.0, -6.0])

    pattern_parts_3d = [
        _make_part3d_descriptor(
            e,
            part_roles.get(e["partIndex"], ("Pillow Panel", [0.0, 4.0, 0.0]))[0],
            part_roles.get(e["partIndex"], ("Pillow Panel", [0.0, 4.0, 0.0]))[1],
        )
        for e in enriched
    ]

    wall_idx = int(strip_item["partIndex"]) if strip_item is not None else int(top_face["partIndex"])
    bnd_edge_part = [wall_idx] * len(tri_data["bnd_edges"])

    xf_samples = np.linspace(x_min, x_max, 91)
    hf_samples = np.full(91, base_h)
    total_pat_area = _total_pattern_area(parts_rows)
    part_summary = summarize_pattern_parts(parts_rows)
    for ps, p3 in zip(part_summary, pattern_parts_3d):
        ps["role"] = p3["role"]

    mesh_json: Dict[str, Any] = {
        "meshVersion": ENGINE_MESH_VERSION,
        "patternFingerprint": compute_pattern_fingerprint(parts_rows),
        "family": "pillow_contoured",
        "botBevelCm": 1.65,
        "topScaleX": top_scale,
        "topScaleZ": top_scale,
        "patternParts3d": pattern_parts_3d,
        "topPartIdx": int(top_face["partIndex"]),
        "botPartIdx": int(bot_face["partIndex"]),
        "bndEdgePart": bnd_edge_part,
        "verts": [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in tri_data["pts2d"]],
        "distBnd": [round(float(d), 2) for d in tri_data["dist_bnd"]],
        "gelFlags": [0] * len(tri_data["pts2d"]),
        "tris": tri_data["valid_tris"],
        "bndEdges": tri_data["bnd_edges"],
        "widthCm": round(x_max - x_min, 2),
        "depthCm": round(z_max - z_min, 2),
        "zMax": round(z_max, 3),
        "baseArea": round(tri_data["base_area"], 1),
        "basePerim": round(tri_data["base_perim"], 1),
        "pillowBaseHeightCm": round(base_h, 2),
        "patternAreaCm2": round(total_pat_area, 1),
        "xfSamples": [round(float(x), 3) for x in xf_samples],
        "hfSamples": [round(float(h), 3) for h in hf_samples],
        "s5Frac": [round(float(s), 4) for s in s5_frac],
        "h5Perp": [round(float(h), 3) for h in h_strip],
    }

    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        foam_density_kg_m3=foam_density_kg_m3,
        photo_calibrated=True,
        photo_params=pp,
        pattern_area_cm2=total_pat_area,
    )

    return {
        "geometryFamily": "pillow_contoured",
        "photoParams": pp,
        "partSummary": part_summary,
        "metrics": evaluated["metrics"],
        "meshJson": mesh_json,
    }


def build_wedge_block_mesh(
    parts_rows: List[Dict[str, Any]],
    *,
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    photo_params: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Pattern-driven orthopedic wedge & leg-channel elevation block builder (e.g. M30)."""
    pp = dict(DEFAULT_PHOTO_PARAMS)
    pp["hasCoolingGel"] = False
    pp["botBevelCm"] = 0.30
    if photo_params:
        pp.update(photo_params)

    enriched = _enrich_parts(parts_rows)
    base_cands = sorted([e for e in enriched if e["qty"] == 1 and e["aspect"] < 1.75], key=lambda x: x["area"], reverse=True)
    if not base_cands:
        base_cands = sorted(enriched, key=lambda x: x["area"], reverse=True)
    base_item = base_cands[0]

    side_cands = [e for e in enriched if e is not base_item and e["qty"] >= 2]
    side_item = side_cands[0] if side_cands else None
    end_walls = [e for e in enriched if e is not base_item and e is not side_item and e["qty"] == 1]

    bp = auto_orient_base_poly(base_item["pts"], prefer_wide_x=True)
    tri_data = _triangulate_footprint_2d(bp, num_boundary=160, grid_step=1.25)
    x_min, x_max = tri_data["x_min"], tri_data["x_max"]
    z_min, z_max = tri_data["z_min"], tri_data["z_max"]
    half_w = max(1.0, 0.5 * (x_max - x_min))

    # Inspect ALL single end-wall parts (e.g. M30-1 flat rear end + M30-4 U-scooped front leg-channel profile!)
    scooped_end = None
    flat_end = None
    best_dip = -1.0
    for ew in end_walls:
        prof = sample_strip_fraction_profile(ew["pts"], num_samples=31, fallback=14.0)
        dip = float(max(prof[:6].max(), prof[-6:].max()) - prof[11:20].min())
        if dip > best_dip:
            if scooped_end is not None and flat_end is None:
                flat_end = scooped_end
            best_dip = dip
            scooped_end = ew
        elif flat_end is None:
            flat_end = ew

    has_cross_profile = scooped_end is not None and best_dip >= 1.8
    xf_samples = np.linspace(x_min, x_max, 91)
    if scooped_end is not None:
        ew_h = ensure_horizontal(scooped_end["pts"])
        ew_hw = max(1.0, 0.5 * float(ew_h[:, 0].max() - ew_h[:, 0].min()))
        q_arr = np.clip(xf_samples * (ew_hw / half_w), -ew_hw + 0.5, ew_hw - 0.5)
        hf_raw = strip_height_profile(ew_h, q_arr, fallback=14.5)
        hf_samples = 0.5 * (hf_raw + hf_raw[::-1])
    else:
        hf_samples = np.full(91, 14.0)

    s5_frac = np.linspace(0.0, 1.0, 45)
    if has_cross_profile:
        rear_peak = float(min(flat_end["w"], flat_end["h"])) if flat_end is not None else float(hf_samples.max())
        front_peak = float(hf_samples.max())
        h_wedge = np.linspace(max(rear_peak, front_peak * 0.94), front_peak, 45)
    elif side_item is not None:
        h_wedge = sample_strip_fraction_profile(side_item["pts"], num_samples=45, fallback=10.0, thick_at_zero=True)
    else:
        h_wedge = np.linspace(14.5, 3.0, 45)

    part_roles: Dict[int, Tuple[str, List[float]]] = {
        base_item["partIndex"]: ("Top & Base Body Wrap", [0.0, 6.0, 0.0]),
    }
    if side_item is not None:
        part_roles[side_item["partIndex"]] = ("Left & Right Side Walls (×2)", [-6.0, 0.0, 0.0])
    if scooped_end is not None:
        lbl = "U-Scooped Leg-Channel Profile Wall" if has_cross_profile else "Front End Wall"
        part_roles[scooped_end["partIndex"]] = (lbl, [0.0, 0.0, 6.0])
    if flat_end is not None:
        part_roles[flat_end["partIndex"]] = ("Rear End Wall", [0.0, 0.0, -6.0])

    pattern_parts_3d = [
        _make_part3d_descriptor(
            e,
            part_roles.get(e["partIndex"], ("Support Panel", [0.0, 4.0, 0.0]))[0],
            part_roles.get(e["partIndex"], ("Support Panel", [0.0, 4.0, 0.0]))[1],
        )
        for e in enriched
    ]

    pts2d = tri_data["pts2d"]
    bnd_edge_part = []
    for u, v in tri_data["bnd_edges"]:
        mx = 0.5 * (pts2d[u, 0] + pts2d[v, 0])
        mz = 0.5 * (pts2d[u, 1] + pts2d[v, 1])
        if scooped_end is not None and mz > z_max - 3.5 and abs(mx) < half_w * 0.88:
            bnd_edge_part.append(int(scooped_end["partIndex"]))
        elif flat_end is not None and mz < 3.5 and abs(mx) < half_w * 0.88:
            bnd_edge_part.append(int(flat_end["partIndex"]))
        elif scooped_end is not None and flat_end is None and mz < 3.5 and abs(mx) < half_w * 0.88:
            bnd_edge_part.append(int(scooped_end["partIndex"]))
        elif side_item is not None:
            bnd_edge_part.append(int(side_item["partIndex"]))
        else:
            bnd_edge_part.append(int(base_item["partIndex"]))

    total_pat_area = _total_pattern_area(parts_rows)
    part_summary = summarize_pattern_parts(parts_rows)
    for ps, p3 in zip(part_summary, pattern_parts_3d):
        ps["role"] = p3["role"]

    mesh_json: Dict[str, Any] = {
        "meshVersion": ENGINE_MESH_VERSION,
        "patternFingerprint": compute_pattern_fingerprint(parts_rows),
        "family": "wedge_block",
        "subMode": "leg_channel" if has_cross_profile else "inclined_wedge",
        "hasCrossProfile": bool(has_cross_profile),
        "legChannelDepthCm": round(max(3.0, best_dip), 2) if has_cross_profile else 0.6,
        "botBevelCm": 0.30,
        "patternParts3d": pattern_parts_3d,
        "topPartIdx": int(base_item["partIndex"]),
        "botPartIdx": int(base_item["partIndex"]),
        "bndEdgePart": bnd_edge_part,
        "verts": [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in tri_data["pts2d"]],
        "distBnd": [round(float(d), 2) for d in tri_data["dist_bnd"]],
        "gelFlags": [0] * len(tri_data["pts2d"]),
        "tris": tri_data["valid_tris"],
        "bndEdges": tri_data["bnd_edges"],
        "widthCm": round(x_max - x_min, 2),
        "depthCm": round(z_max - z_min, 2),
        "zMax": round(z_max, 3),
        "baseArea": round(tri_data["base_area"], 1),
        "basePerim": round(tri_data["base_perim"], 1),
        "patternAreaCm2": round(total_pat_area, 1),
        "xfSamples": [round(float(x), 3) for x in xf_samples],
        "hfSamples": [round(float(h), 3) for h in hf_samples],
        "s5Frac": [round(float(s), 4) for s in s5_frac],
        "h5Perp": [round(float(h), 3) for h in h_wedge],
    }

    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        foam_density_kg_m3=foam_density_kg_m3,
        photo_calibrated=True,
        photo_params=pp,
        pattern_area_cm2=total_pat_area,
    )

    return {
        "geometryFamily": "wedge_block",
        "photoParams": pp,
        "partSummary": part_summary,
        "metrics": evaluated["metrics"],
        "meshJson": mesh_json,
    }


def build_extruded_profile_mesh(
    parts_rows: List[Dict[str, Any]],
    *,
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    photo_params: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Clean filleted 2.5D extruded foam cushion fallback."""
    pp = dict(DEFAULT_PHOTO_PARAMS)
    pp["hasCoolingGel"] = False
    pp["botBevelCm"] = 0.30
    if photo_params:
        pp.update(photo_params)

    enriched = _enrich_parts(parts_rows)
    base_item = max(enriched, key=lambda x: x["area"])
    strips = [e for e in enriched if e is not base_item and e["aspect"] >= 2.0]
    strip_item = strips[0] if strips else None
    if strip_item is not None:
        ext_h = float(np.median(sample_strip_fraction_profile(strip_item["pts"], num_samples=25, fallback=7.5)))
    else:
        ext_h = 7.5

    bp = auto_orient_base_poly(base_item["pts"], prefer_wide_x=True)
    tri_data = _triangulate_footprint_2d(bp, num_boundary=150, grid_step=1.25)
    x_min, x_max = tri_data["x_min"], tri_data["x_max"]
    z_min, z_max = tri_data["z_min"], tri_data["z_max"]
    total_pat_area = _total_pattern_area(parts_rows)

    pattern_parts_3d = [
        _make_part3d_descriptor(
            e,
            "Main Face Panel" if e is base_item else "Perimeter Gusset Strip",
            [0.0, 5.0, 0.0] if e is base_item else [-5.0, 0.0, 0.0],
        )
        for e in enriched
    ]
    wall_idx = int(strip_item["partIndex"]) if strip_item is not None else int(base_item["partIndex"])
    part_summary = summarize_pattern_parts(parts_rows)
    for ps, p3 in zip(part_summary, pattern_parts_3d):
        ps["role"] = p3["role"]

    mesh_json: Dict[str, Any] = {
        "meshVersion": ENGINE_MESH_VERSION,
        "patternFingerprint": compute_pattern_fingerprint(parts_rows),
        "family": "extruded_profile",
        "botBevelCm": 0.30,
        "patternParts3d": pattern_parts_3d,
        "topPartIdx": int(base_item["partIndex"]),
        "botPartIdx": int(base_item["partIndex"]),
        "bndEdgePart": [wall_idx] * len(tri_data["bnd_edges"]),
        "verts": [[round(float(p[0]), 2), round(float(p[1]), 2)] for p in tri_data["pts2d"]],
        "distBnd": [round(float(d), 2) for d in tri_data["dist_bnd"]],
        "gelFlags": [0] * len(tri_data["pts2d"]),
        "tris": tri_data["valid_tris"],
        "bndEdges": tri_data["bnd_edges"],
        "widthCm": round(x_max - x_min, 2),
        "depthCm": round(z_max - z_min, 2),
        "zMax": round(z_max, 3),
        "baseArea": round(tri_data["base_area"], 1),
        "basePerim": round(tri_data["base_perim"], 1),
        "extrudeHeightCm": round(ext_h, 2),
        "patternAreaCm2": round(total_pat_area, 1),
        "xfSamples": [round(x_min, 2), round(x_max, 2)],
        "hfSamples": [round(ext_h, 2), round(ext_h, 2)],
        "s5Frac": [0.0, 1.0],
        "h5Perp": [round(ext_h, 2), round(ext_h, 2)],
    }

    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        foam_density_kg_m3=foam_density_kg_m3,
        photo_calibrated=True,
        photo_params=pp,
        pattern_area_cm2=total_pat_area,
    )

    return {
        "geometryFamily": "extruded_profile",
        "photoParams": pp,
        "partSummary": part_summary,
        "metrics": evaluated["metrics"],
        "meshJson": mesh_json,
    }


def build_product_3d_model(
    parts_rows: List[Dict[str, Any]],
    *,
    product_code: str = "",
    category: str = "",
    geometry_family: Optional[str] = None,
    cover_data_url: Optional[str] = None,
    use_ai_photo: bool = True,
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    foam_density_kg_m3: float = 50.0,
    photo_params_override: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Build complete watertight 1:1 pattern-driven 3D mesh, per-part mapping, metrics, and cover-calibrated parameters."""
    family = (
        geometry_family
        if (geometry_family in SUPPORTED_FAMILIES)
        else infer_geometry_family(category, parts_rows, product_code=product_code)
    )

    if photo_params_override:
        pp = derive_product_baseline_params(
            parts_rows,
            geometry_family=family,
            cover_data_url=cover_data_url,
            product_code=product_code,
        )
        pp.update(photo_params_override)
        source_type = (
            "photo_calibrated"
            if pp.get("calibrationSource") == "gemini_vision_cover"
            else "manual_calibrated"
        )
    elif use_ai_photo and cover_data_url:
        pp = calibrate_shape_from_cover_photo(
            cover_data_url,
            product_code=product_code,
            geometry_family=family,
            part_summary=summarize_pattern_parts(parts_rows),
            parts_rows=parts_rows,
        )
        source_type = (
            "photo_calibrated"
            if pp.get("calibrationSource") == "gemini_vision_cover"
            else "auto_generated"
        )
    else:
        pp = derive_product_baseline_params(
            parts_rows,
            geometry_family=family,
            cover_data_url=cover_data_url,
            product_code=product_code,
        )
        pp["calibrationSource"] = "opencv_color_only" if cover_data_url else "pattern_baseline"
        source_type = "auto_generated"

    builders = {
        "seat_coccyx": build_seat_coccyx_mesh,
        "backrest_bolstered": build_backrest_bolstered_mesh,
        "pillow_contoured": build_pillow_contoured_mesh,
        "wedge_block": build_wedge_block_mesh,
        "extruded_profile": build_extruded_profile_mesh,
    }
    builder_fn = builders.get(family, build_seat_coccyx_mesh)
    built = builder_fn(
        parts_rows,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        foam_density_kg_m3=foam_density_kg_m3,
        photo_params=pp,
    )
    built["sourceType"] = source_type
    built["coverColorHex"] = pp.get("coverColorHex", "#283882")
    built["hasCoolingGel"] = bool(pp.get("hasCoolingGel", False))
    return built


def export_mesh_to_stl_bytes(
    mesh_json: Dict[str, Any],
    *,
    product_code: str = "NestorModel",
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    photo_calibrated: bool = True,
    photo_params: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Export watertight 1:1 binary STL in millimeters (10x cm) for CAD, mold makers, and Inspecto."""
    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        photo_calibrated=photo_calibrated,
        photo_params=photo_params,
    )
    tris_mm = evaluated["tris3d"] * 10.0
    safe_title = f"Nestor 1:1 mm STL - {product_code}"[:78].encode("ascii", errors="ignore")
    header = safe_title.ljust(80, b"\x00")

    num_tris = len(tris_mm)
    buf = bytearray(84 + num_tris * 50)
    buf[0:80] = header
    struct.pack_into("<I", buf, 80, num_tris)

    a = tris_mm[:, 0]
    b = tris_mm[:, 1]
    c = tris_mm[:, 2]
    normals = np.cross(b - a, c - a)
    norms = np.linalg.norm(normals, axis=1, keepdims=True)
    normals = np.divide(normals, np.maximum(norms, 1e-12))

    offset = 84
    for i in range(num_tris):
        n = normals[i]
        v0, v1, v2 = a[i], b[i], c[i]
        struct.pack_into(
            "<12fH",
            buf,
            offset,
            float(n[0]),
            float(n[1]),
            float(n[2]),
            float(v0[0]),
            float(v0[1]),
            float(v0[2]),
            float(v1[0]),
            float(v1[1]),
            float(v1[2]),
            float(v2[0]),
            float(v2[1]),
            float(v2[2]),
            0,
        )
        offset += 50
    return bytes(buf)


def export_mesh_to_obj_str(
    mesh_json: Dict[str, Any],
    *,
    product_code: str = "NestorModel",
    seam_allowance_cm: float = 0.0,
    bucket_depth_cm: float = 0.0,
    photo_calibrated: bool = True,
    photo_params: Optional[Dict[str, Any]] = None,
) -> str:
    """Export watertight 1:1 Wavefront OBJ in centimeters grouped by the product's actual digitized pattern parts."""
    evaluated = evaluate_mesh_json(
        mesh_json,
        seam_allowance_cm=seam_allowance_cm,
        bucket_depth_cm=bucket_depth_cm,
        photo_calibrated=photo_calibrated,
        photo_params=photo_params,
    )
    bot = evaluated["bot"]
    top = evaluated["top"]
    n_verts = len(bot)
    safe_prod = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in product_code) or "NestorModel"
    lines = [
        f"# Nestor 1:1 Pattern-Driven Watertight 3D Model ({product_code})",
        "# Units: centimeters (cm)",
        f"o {safe_prod}",
    ]
    for v in bot:
        lines.append(f"v {v[0]:.4f} {v[1]:.4f} {v[2]:.4f}")
    for v in top:
        lines.append(f"v {v[0]:.4f} {v[1]:.4f} {v[2]:.4f}")

    parts3d = mesh_json.get("patternParts3d") or []
    part_names: Dict[int, str] = {}
    for p in parts3d:
        idx = int(p.get("partIndex", 0))
        raw_lbl = f"Part{idx+1}_{p.get('id', '')}_{p.get('role', '')}"
        part_names[idx] = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in raw_lbl).strip("_") or f"Part{idx+1}"

    top_idx = int(mesh_json.get("topPartIdx", 0))
    bot_idx = int(mesh_json.get("botPartIdx", 0))
    bnd_parts = mesh_json.get("bndEdgePart") or [top_idx] * len(mesh_json["bndEdges"])

    grouped_faces: Dict[int, List[str]] = {}
    for i0, i1, i2 in mesh_json["tris"]:
        grouped_faces.setdefault(top_idx, []).append(f"f {n_verts + i0 + 1} {n_verts + i2 + 1} {n_verts + i1 + 1}")
        grouped_faces.setdefault(bot_idx, []).append(f"f {i0 + 1} {i1 + 1} {i2 + 1}")
    for edge_i, (u, v) in enumerate(mesh_json["bndEdges"]):
        p_idx = int(bnd_parts[edge_i]) if edge_i < len(bnd_parts) else top_idx
        grouped_faces.setdefault(p_idx, []).append(f"f {u + 1} {n_verts + u + 1} {n_verts + v + 1}")
        grouped_faces.setdefault(p_idx, []).append(f"f {u + 1} {n_verts + v + 1} {v + 1}")

    for p_idx in sorted(grouped_faces.keys()):
        g_name = part_names.get(p_idx, f"PatternPart_{p_idx+1}")
        lines.append(f"g {g_name}")
        lines.extend(grouped_faces[p_idx])

    return "\n".join(lines) + "\n"


def export_tris_to_stl_mm(tris_3d: np.ndarray, solid_name: str = "Nestor_3D_Model_mm") -> str:
    """Export watertight triangles to 1:1 millimeter ASCII STL for CAD/CNC molds."""
    safe_name = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in solid_name) or "Nestor_3D_Model_mm"
    lines = [f"solid {safe_name}"]
    for tri in tris_3d:
        a, b, c = tri[0], tri[1], tri[2]
        n = np.cross(b - a, c - a)
        norm = float(np.linalg.norm(n)) or 1.0
        n = n / norm
        lines.append(f"  facet normal {n[0]:.6f} {n[1]:.6f} {n[2]:.6f}")
        lines.append("    outer loop")
        for v in (a, b, c):
            lines.append(f"      vertex {v[0]*10:.3f} {v[1]*10:.3f} {v[2]*10:.3f}")
        lines.append("    endloop")
        lines.append("  endfacet")
    lines.append(f"endsolid {safe_name}")
    return "\n".join(lines) + "\n"
