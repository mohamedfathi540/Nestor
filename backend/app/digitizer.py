import cv2
import numpy as np
from typing import Dict, Any, List


def _smooth_contour(cnt: np.ndarray, window: int = 5) -> np.ndarray:
    """Gentle circular moving-average smoothing along a closed contour to remove pixel jitter without cutting corners."""
    pts = cnt.reshape(-1, 2).astype(np.float32)
    n = len(pts)
    if n < window * 2:
        return cnt
    pad = window // 2
    padded = np.vstack([pts[-pad:], pts, pts[:pad]])
    kernel = np.ones(window, dtype=np.float32) / window
    xs = np.convolve(padded[:, 0], kernel, mode="valid")
    ys = np.convolve(padded[:, 1], kernel, mode="valid")
    return np.stack([xs, ys], axis=1).reshape(-1, 1, 2).astype(np.float32)


def _border_background_stats(img_bgr: np.ndarray) -> tuple[np.ndarray, float, float]:
    """Estimate background median BGR color, luminance, and uniformity from image border pixels."""
    h, w = img_bgr.shape[:2]
    strip = max(2, min(8, int(min(h, w) * 0.02)))
    border_pixels = np.vstack(
        [
            img_bgr[:strip, :, :].reshape(-1, 3),
            img_bgr[h - strip :, :, :].reshape(-1, 3),
            img_bgr[:, :strip, :].reshape(-1, 3),
            img_bgr[:, w - strip :, :].reshape(-1, 3),
        ]
    ).astype(np.float32)
    bg_bgr = np.median(border_pixels, axis=0)
    dists = np.linalg.norm(border_pixels - bg_bgr, axis=1)
    bg_spread = float(np.median(dists))
    bg_luma = float(0.114 * bg_bgr[0] + 0.587 * bg_bgr[1] + 0.299 * bg_bgr[2])
    return bg_bgr, bg_luma, bg_spread


def _extract_diagram_or_outline_mask(
    img_bgr: np.ndarray, bg_bgr: np.ndarray, bg_luma: float
) -> np.ndarray | None:
    """
    Universal mask extractor for digital/pastel-background pattern diagrams and
    black-on-white CAD/PDF line-art patterns using border-seeded flood-fill.
    """
    h, w = img_bgr.shape[:2]
    total = float(h * w)
    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY).astype(np.float32)

    # 1. Color-distance + dark-outline barrier (works for white/colored parts on pastel/colored BG)
    dists = np.linalg.norm(img_bgr.astype(np.float32) - bg_bgr.reshape(1, 1, 3), axis=2)
    is_dark_line = (bg_luma - gray) >= 24.0
    bg_like = ((dists <= 18.0) & (~is_dark_line)).astype(np.uint8)

    # Flood-fill outside background starting from borders
    flood = bg_like.copy()
    ff_mask = np.zeros((h + 2, w + 2), np.uint8)
    for x in range(w):
        if flood[0, x] == 1:
            cv2.floodFill(flood, ff_mask, (x, 0), 2)
        if flood[h - 1, x] == 1:
            cv2.floodFill(flood, ff_mask, (x, h - 1), 2)
    for y in range(h):
        if flood[y, 0] == 1:
            cv2.floodFill(flood, ff_mask, (0, y), 2)
        if flood[y, w - 1] == 1:
            cv2.floodFill(flood, ff_mask, (w - 1, y), 2)

    fg_mask = np.where(flood == 2, 0, 255).astype(np.uint8)
    fg_ratio = float(np.count_nonzero(fg_mask)) / max(1.0, total)
    if 0.015 <= fg_ratio <= 0.88:
        return fg_mask

    # 2. Black-on-white line-art fallback: dilate dark outlines 1px and fill enclosed interiors
    barrier = (np.abs(bg_luma - gray) >= 26.0).astype(np.uint8)
    kern3 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (3, 3))
    closed_barrier = cv2.dilate(barrier, kern3, iterations=1)
    non_barrier = (1 - closed_barrier).astype(np.uint8)

    flood2 = non_barrier.copy()
    ff_mask2 = np.zeros((h + 2, w + 2), np.uint8)
    for x in range(w):
        if flood2[0, x] == 1:
            cv2.floodFill(flood2, ff_mask2, (x, 0), 2)
        if flood2[h - 1, x] == 1:
            cv2.floodFill(flood2, ff_mask2, (x, h - 1), 2)
    for y in range(h):
        if flood2[y, 0] == 1:
            cv2.floodFill(flood2, ff_mask2, (0, y), 2)
        if flood2[y, w - 1] == 1:
            cv2.floodFill(flood2, ff_mask2, (w - 1, y), 2)

    outline_mask = np.where(flood2 == 2, 0, 255).astype(np.uint8)
    outline_mask = cv2.erode(outline_mask, kern3, iterations=1)
    out_ratio = float(np.count_nonzero(outline_mask)) / max(1.0, total)
    if 0.01 <= out_ratio <= 0.88:
        return outline_mask

    return None


def extract_polygon_from_bytes(
    image_bytes: bytes,
    orientation: str = "horizontal",
    threshold: int | None = None,
    precision: float = 0.0012,
) -> Dict[str, Any]:
    """
    Extract a high-precision normalized [0..1] polygon from:
      1) A transparent PNG cutout (alpha channel directly),
      2) A digital / pastel-background pattern diagram or black-on-white line drawing, or
      3) A white-cardboard pattern photo on a darker/patterned table (HSV white filter + spike removal).
    """
    arr = np.frombuffer(image_bytes, dtype=np.uint8)
    raw = cv2.imdecode(arr, cv2.IMREAD_UNCHANGED)
    if raw is None:
        raise ValueError("Could not decode uploaded image")

    h, w = raw.shape[:2]
    use_alpha = (
        raw.ndim == 3
        and raw.shape[2] == 4
        and int(raw[:, :, 3].min()) < 245
        and int(raw[:, :, 3].max()) > 10
    )

    if use_alpha:
        alpha = raw[:, :, 3]
        _, mask = cv2.threshold(alpha, 127, 255, cv2.THRESH_BINARY)
        k_small = max(3, min(5, min(h, w) // 250) | 1)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_small, k_small))
        cleaned = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    else:
        img = (
            raw[:, :, :3]
            if (raw.ndim == 3 and raw.shape[2] == 4)
            else (cv2.cvtColor(raw, cv2.COLOR_GRAY2BGR) if raw.ndim == 2 else raw)
        )
        cleaned = None

        # Auto-detect digital / light-background / line-art patterns when threshold is not forced
        if threshold is None:
            bg_bgr, bg_luma, bg_spread = _border_background_stats(img)
            if bg_spread < 18.0 and bg_luma >= 150.0:
                cleaned = _extract_diagram_or_outline_mask(img, bg_bgr, bg_luma)

        if cleaned is None:
            hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
            _, s_ch, v_ch = cv2.split(hsv)
            blur_v = cv2.GaussianBlur(v_ch, (5, 5), 0)
            score = np.clip(
                blur_v.astype(np.float32) - 1.15 * s_ch.astype(np.float32), 0, 255
            ).astype(np.uint8)

            if threshold is not None and 40 <= threshold <= 240:
                _, mask = cv2.threshold(score, threshold, 255, cv2.THRESH_BINARY)
            else:
                otsu_t, _ = cv2.threshold(
                    score, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU
                )
                tuned_t = min(230, int(otsu_t) + 8)
                _, mask = cv2.threshold(score, tuned_t, 255, cv2.THRESH_BINARY)

            k_open = max(5, min(11, (min(h, w) // 130) | 1))
            k_close = max(3, min(7, (min(h, w) // 200) | 1))
            kern_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_open, k_open))
            kern_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_close, k_close))

            cleaned = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kern_close)
            cleaned = cv2.morphologyEx(cleaned, cv2.MORPH_OPEN, kern_open)

    contours, _ = cv2.findContours(cleaned, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not contours:
        return {"poly": [[0, 0], [1, 0], [1, 1], [0, 1]], "fillRatio": 1.0, "pointsCount": 4}

    cnt = max(contours, key=cv2.contourArea)
    x, y, bw, bh = cv2.boundingRect(cnt)

    smooth_cnt = _smooth_contour(cnt, window=5)
    peri = cv2.arcLength(smooth_cnt, True)
    eps = max(0.5, float(precision) * peri)
    approx = cv2.approxPolyDP(smooth_cnt, eps, True).reshape(-1, 2)

    pts: List[List[float]] = []
    for px, py in approx:
        nx = max(0.0, min(1.0, (float(px) - x) / float(max(1, bw))))
        ny = max(0.0, min(1.0, (float(py) - y) / float(max(1, bh))))
        if orientation == "vertical" and bw > bh:
            pts.append([round(1.0 - ny, 4), round(nx, 4)])
        else:
            pts.append([round(nx, 4), round(ny, 4)])

    area = abs(
        sum(
            pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1]
            for i in range(len(pts))
        )
    ) / 2.0

    return {
        "poly": pts,
        "fillRatio": round(area, 4),
        "pointsCount": len(pts),
        "aspectRatio": round(bw / float(max(1, bh)), 3),
        "usedAlphaMask": use_alpha,
    }
