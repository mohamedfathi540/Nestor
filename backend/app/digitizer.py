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


def extract_polygon_from_bytes(
    image_bytes: bytes,
    orientation: str = "horizontal",
    threshold: int | None = None,
    precision: float = 0.0012,
) -> Dict[str, Any]:
    """
    Extract a high-precision normalized [0..1] polygon from either:
      1) A transparent PNG cutout (uses exact alpha channel directly — zero corner loss), or
      2) A white-cardboard pattern photo on a darker/patterned table (HSV white filter + spike removal).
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
        # Clean cutout from PatternCut Studio: use alpha mask directly so corners stay 100% sharp
        alpha = raw[:, :, 3]
        _, mask = cv2.threshold(alpha, 127, 255, cv2.THRESH_BINARY)
        k_small = max(3, min(5, min(h, w) // 250) | 1)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_small, k_small))
        cleaned = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    else:
        img = raw[:, :, :3] if (raw.ndim == 3 and raw.shape[2] == 4) else (
            cv2.cvtColor(raw, cv2.COLOR_GRAY2BGR) if raw.ndim == 2 else raw
        )
        hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
        _, s_ch, v_ch = cv2.split(hsv)
        # Mild blur preserves sharp corners while calming paper grain
        blur_v = cv2.GaussianBlur(v_ch, (5, 5), 0)
        # Penalize colored table tiles/reflections strongly (white cardboard has low saturation)
        score = np.clip(blur_v.astype(np.float32) - 1.15 * s_ch.astype(np.float32), 0, 255).astype(np.uint8)

        if threshold is not None and 40 <= threshold <= 240:
            _, mask = cv2.threshold(score, threshold, 255, cv2.THRESH_BINARY)
        else:
            otsu_t, _ = cv2.threshold(score, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
            # Slight +8 bias above Otsu rejects grey glass/table frame reflections
            tuned_t = min(230, int(otsu_t) + 8)
            _, mask = cv2.threshold(score, tuned_t, 255, cv2.THRESH_BINARY)

        # Adaptive small kernel preserves corners while snapping off thin tile-grout bridges
        k_open = max(5, min(11, (min(h, w) // 130) | 1))
        k_close = max(3, min(7, (min(h, w) // 200) | 1))
        kern_open = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_open, k_open))
        kern_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_close, k_close))

        # Seal tiny interior pen marks first, then OPEN to snap off edge spikes/tile bridges
        cleaned = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kern_close)
        cleaned = cv2.morphologyEx(cleaned, cv2.MORPH_OPEN, kern_open)

    contours, _ = cv2.findContours(cleaned, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not contours:
        return {"poly": [[0, 0], [1, 0], [1, 1], [0, 1]], "fillRatio": 1.0, "pointsCount": 4}

    cnt = max(contours, key=cv2.contourArea)
    x, y, bw, bh = cv2.boundingRect(cnt)

    # Smooth micro-jitter slightly, then approximate with tight epsilon so curves & corners stay accurate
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
        sum(pts[i][0] * pts[(i + 1) % len(pts)][1] - pts[(i + 1) % len(pts)][0] * pts[i][1] for i in range(len(pts)))
    ) / 2.0

    return {
        "poly": pts,
        "fillRatio": round(area, 4),
        "pointsCount": len(pts),
        "aspectRatio": round(bw / float(max(1, bh)), 3),
        "usedAlphaMask": use_alpha,
    }
