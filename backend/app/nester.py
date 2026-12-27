import logging
import math
import random
import threading
from typing import Any, Dict, List, Optional, Tuple
import cv2
import numpy as np
from shapely.geometry import Polygon

from .rect_packer import (
    is_batch_rectangular,
    nest_batch_rectangular,
    snap_compact_rectangular_result,
)
from .sparrow_engine import (
    build_bulk_block_spec,
    is_sparrow_available,
    nest_batch_sparrow,
    split_bulk_counts,
    unpack_bulk_block,
)

logger = logging.getLogger("nestor.nester")


def _normalize_unit_poly(poly: List[List[float]]) -> List[List[float]]:
    if not poly or len(poly) < 3:
        return [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
    xs = [float(p[0]) for p in poly]
    ys = [float(p[1]) for p in poly]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    sx, sy = max_x - min_x, max_y - min_y
    if sx <= 1e-6 or sy <= 1e-6:
        return [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
    return [[(float(x) - min_x) / sx, (float(y) - min_y) / sy] for x, y in poly]


def poly_area_cm2(poly: List[List[float]], w_cm: float, h_cm: float) -> float:
    norm = _normalize_unit_poly(poly)
    pts = [(nx * w_cm, ny * h_cm) for nx, ny in norm]
    if len(pts) < 3:
        return w_cm * h_cm
    g = Polygon(pts)
    if not g.is_valid:
        g = g.buffer(0)
    return float(abs(g.area))


def _raster_mask(
    poly: List[List[float]],
    w_cm: float,
    h_cm: float,
    angle: int,
    spacing_cm: float,
    res: int,
    true_poly: bool,
) -> Tuple[int, int, int, np.ndarray]:
    poly = _normalize_unit_poly(poly)
    swap = angle in (90, 270)
    eff_w = h_cm if swap else w_cm
    eff_h = w_cm if swap else h_cm
    pad = max(0.0, spacing_cm)
    half_pad_px = (pad * res) * 0.5
    pad_px = math.ceil(half_pad_px) if half_pad_px > 0 else 0
    core_w = max(1, math.ceil(eff_w * res))
    core_h = max(1, math.ceil(eff_h * res))
    pw = core_w + pad_px * 2
    ph = core_h + pad_px * 2
    if not true_poly or len(poly) < 3:
        return pw, ph, pad_px, np.ones((ph, pw), dtype=np.uint8)

    mask = np.zeros((ph, pw), dtype=np.uint8)
    if angle == 90:
        pts = np.array(
            [[(1.0 - ny) * eff_w * res + pad_px, nx * eff_h * res + pad_px] for nx, ny in poly],
            dtype=np.int32,
        )
    elif angle == 180:
        pts = np.array(
            [[(1.0 - nx) * eff_w * res + pad_px, (1.0 - ny) * eff_h * res + pad_px] for nx, ny in poly],
            dtype=np.int32,
        )
    elif angle == 270:
        pts = np.array(
            [[ny * eff_w * res + pad_px, (1.0 - nx) * eff_h * res + pad_px] for nx, ny in poly],
            dtype=np.int32,
        )
    else:
        pts = np.array(
            [[nx * eff_w * res + pad_px, ny * eff_h * res + pad_px] for nx, ny in poly],
            dtype=np.int32,
        )
    cv2.fillPoly(mask, [pts], 1)
    if pad_px > 0:
        k = max(1, pad_px * 2 + 1)
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        mask = cv2.dilate(mask, kernel, iterations=1)
    return pw, ph, pad_px, mask


def _slide_left(grid: np.ndarray, mask: np.ndarray, fx: int, fy: int, pw: int, ph: int) -> int:
    step = 16
    while step >= 1:
        while fx - step >= 0 and not np.any(grid[fy:fy + ph, fx - step:fx - step + pw] & mask):
            fx -= step
        step >>= 1
    return fx


def _slide_y(grid: np.ndarray, mask: np.ndarray, fx: int, fy: int, pw: int, ph: int, max_gy: int, down: bool) -> int:
    step = 8
    if not down:
        while step >= 1:
            while fy - step >= 0 and not np.any(grid[fy - step:fy - step + ph, fx:fx + pw] & mask):
                fy -= step
            step >>= 1
    else:
        while step >= 1:
            while fy + step <= max_gy and not np.any(grid[fy + step:fy + step + ph, fx:fx + pw] & mask):
                fy += step
            step >>= 1
    return fy


def _settle(grid: np.ndarray, mask: np.ndarray, gx: int, gy: int, pw: int, ph: int, max_gy: int, down: bool) -> Tuple[int, int]:
    fx = _slide_left(grid, mask, gx, gy, pw, ph)
    fy = _slide_y(grid, mask, fx, gy, pw, ph, max_gy, down)
    fx2 = _slide_left(grid, mask, fx, fy, pw, ph)
    if fx2 < fx:
        fx = fx2
        fy = _slide_y(grid, mask, fx, fy, pw, ph, max_gy, down)
    return fx, fy


def _build_big_small(instances: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    s = sorted(instances, key=lambda it: (-it["area"], -it["pattern"]["heightCm"]))
    out = []
    lo, hi = 0, len(s) - 1
    while lo <= hi:
        out.append(s[lo])
        lo += 1
        if lo <= hi:
            out.append(s[lo])
            lo += 1
        if lo <= hi:
            out.append(s[hi])
            hi -= 1
    return out


def nest_batch_python(
    patterns: List[Dict[str, Any]],
    order_items: List[Dict[str, Any]],
    mode: str,
    group_key: str,
    roll_width_cm: float,
    selvage_cm: float,
    spacing_cm: float,
    true_poly: bool = True,
    allow_180_global: bool = True,
    allow_90_global: bool = False,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    usable_w = max(10.0, roll_width_cm - 2.0 * selvage_cm)

    ord_map = {o["product"]: o for o in order_items}

    def calc_layers(o: Dict[str, Any]) -> Tuple[int, int, int]:
        sets = max(1, int(o.get("setsPerLayer", 1)))
        if o.get("layerMode") == "manual":
            layers = max(1, int(o.get("manualLayers", 1)))
            return layers, layers * sets, sets
        target = max(0, int(o.get("targetUnits", 0)))
        layers = math.ceil(target / sets) if target > 0 else 0
        return layers, layers * sets, sets

    if mode == "product":
        if group_key == "__ALL__":
            active_orders = [o for o in order_items if calc_layers(o)[0] > 0]
            pset = {o["product"] for o in active_orders}
            matching = [p for p in patterns if p["product"] in pset]
            label = "All Ordered Products (Merged)"
        else:
            active_orders = [ord_map[group_key]] if group_key in ord_map else []
            matching = [p for p in patterns if p["product"] == group_key]
            label = f"{group_key} (All Parts Merged)"
    else:
        matching = [p for p in patterns if p["fabric"] == group_key and p["product"] in ord_map]
        pset = {p["product"] for p in matching}
        active_orders = [o for o in order_items if o["product"] in pset and calc_layers(o)[0] > 0]
        label = group_key

    layers = 0
    units_cut = 0
    sets_parts = []
    for o in active_orders:
        l, u, s = calc_layers(o)
        layers = max(layers, l)
        units_cut += u
        sets_parts.append(f"{o['product']}: {s}/lay")
    sets_summary = (
        f"{calc_layers(active_orders[0])[2]} sets/lay"
        if len(active_orders) == 1
        else (" · ".join(sets_parts) or "0 sets/lay")
    )

    def _fits_usable(p: Dict[str, Any]) -> bool:
        if allow_90_global:
            return min(p["widthCm"], p["heightCm"]) <= usable_w
        return p["heightCm"] <= usable_w

    instances = []
    mask_patterns: List[Dict[str, Any]] = []
    seen_mask_ids = set()
    for p in matching:
        o = ord_map.get(p["product"])
        if not o:
            continue
        l, _, s = calc_layers(o)
        if l <= 0 or not _fits_usable(p):
            continue
        area = poly_area_cm2(p["poly"], p["widthCm"], p["heightCm"])
        count = s * int(p.get("qtyPerUnit", 1))
        if bool(o.get("bulkTogether", False)) and count >= 2 and float(p["heightCm"]) <= usable_w + 1e-6:
            req_blocks = max(1, int(o.get("bulkBlocks", 2) or 2))
            can_flip_bulk = bool(p.get("pairOpposite", False) or (allow_180_global and p.get("allow180", True)))
            for sub_cnt in split_bulk_counts(count, req_blocks):
                spec = build_bulk_block_spec(
                    p, sub_cnt, area, usable_w, spacing_cm,
                    true_poly=true_poly, allow_180=can_flip_bulk,
                )
                bw, bh = spec["block_w"], spec["block_h"]
                hull_cm = spec.get("hull_verts")
                hull_norm = (
                    [[round(x / max(1e-6, bw), 4), round(y / max(1e-6, bh), 4)] for x, y in hull_cm]
                    if hull_cm and len(hull_cm) >= 3
                    else [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
                )
                bulk_id = f"__BULK__{p['id']}__{sub_cnt}"
                bulk_p = {
                    **p,
                    "id": bulk_id,
                    "widthCm": bw,
                    "heightCm": bh,
                    "poly": hull_norm,
                    "pairOpposite": False,
                    "_bulkSpec": spec,
                }
                if bulk_id not in seen_mask_ids:
                    mask_patterns.append(bulk_p)
                    seen_mask_ids.add(bulk_id)
                bbox_area = bw * bh
                aspect = max(bw, bh) / max(0.5, min(bw, bh))
                instances.append({
                    "pattern": bulk_p,
                    "area": area * sub_cnt,
                    "bbox": bbox_area,
                    "concavity": 0.0,
                    "aspect": aspect,
                })
        else:
            if p["id"] not in seen_mask_ids:
                mask_patterns.append(p)
                seen_mask_ids.add(p["id"])
            bbox_area = p["widthCm"] * p["heightCm"]
            aspect = max(p["widthCm"], p["heightCm"]) / max(0.5, min(p["widthCm"], p["heightCm"]))
            for _ in range(count):
                instances.append({
                    "pattern": p,
                    "area": area,
                    "bbox": bbox_area,
                    "concavity": max(0.0, bbox_area - area),
                    "aspect": aspect,
                })

    if not instances or layers <= 0:
        return {
            "mode": mode, "groupKey": group_key, "label": label,
            "rollWidthCm": roll_width_cm, "usableW": usable_w, "selvageCm": selvage_cm,
            "placed": [], "markerLengthCm": 0.0, "totalRollLengthCm": 0.0,
            "layers": 0, "setsSummary": sets_summary, "unitsCut": 0,
            "trueAreaCm2": 0.0, "utilization": 0.0, "waste": 0.0,
            "unfitCount": sum(1 for p in matching if not _fits_usable(p)),
            "engine": "Python Shapely + NumPy High-Density",
        }

    total_w_est = sum(it["pattern"]["widthCm"] + spacing_cm for it in instances)
    res = 3 if (total_w_est <= 2200 and len(instances) <= 50) else 2
    grid_h = int(math.floor(usable_w * res))
    step = max(2, res)

    mask_cache = {}
    for p in mask_patterns:
        is_bulk = "_bulkSpec" in p
        can_flip = bool(p.get("pairOpposite", False) or (allow_180_global and p.get("allow180", True)))
        if can_flip:
            angles = [0, 90, 180, 270] if allow_90_global else [0, 180]
        else:
            angles = [0, 90] if allow_90_global else [0]
        mask_cache[p["id"]] = [
            (ang, *_raster_mask(p["poly"], p["widthCm"], p["heightCm"], ang, spacing_cm, res, False if is_bulk else true_poly))
            for ang in angles
        ]

    orderings = [
        ("pocket", _build_big_small(instances)),
        ("pocket", sorted(instances, key=lambda it: (-it["pattern"]["heightCm"], -it["area"]))),
        ("pocket", sorted(instances, key=lambda it: (-it["concavity"], -it["area"]))),
        ("pocket", sorted(instances, key=lambda it: (-it["aspect"], -it["pattern"]["widthCm"]))),
        ("bottom", sorted(instances, key=lambda it: (-it["pattern"]["heightCm"], -it["area"]))),
        ("top", sorted(instances, key=lambda it: (-it["pattern"]["heightCm"], -it["area"]))),
        ("alt", sorted(instances, key=lambda it: -it["area"])),
        ("bottom", sorted(instances, key=lambda it: (-it["pattern"]["widthCm"], -it["pattern"]["heightCm"]))),
    ]
    rng = random.Random(42)
    base_ord = sorted(instances, key=lambda it: -it["area"])
    for idx_r in range(3):
        cand = list(base_ord)
        if len(cand) > 2:
            for _ in range(min(4, len(cand) // 2)):
                i, j = rng.sample(range(len(cand)), 2)
                cand[i], cand[j] = cand[j], cand[i]
        orderings.append((("pocket", "bottom", "alt")[idx_r], cand))

    max_grid_w = max(400, int(math.ceil(total_w_est * res)) + 160 * res)
    best_raw: Optional[List[Dict[str, Any]]] = None
    best_max_x = 10**9

    for y_mode, ordered in orderings:
        if cancel_event is not None and cancel_event.is_set():
            break
        grid = np.zeros((grid_h, max_grid_w), dtype=np.uint8)
        raw_placed = []
        max_used_x = 0
        aborted = False

        for idx_i, item in enumerate(ordered):
            variants = mask_cache[item["pattern"]["id"]]
            top_down = (y_mode == "top") or (y_mode == "alt" and (idx_i % 2 == 1))
            is_pocket = y_mode == "pocket"
            best_spot = None

            for ang, pw, ph, pad_px, mask in variants:
                if ph > grid_h:
                    continue
                max_gy = grid_h - ph
                limit_x = min(max_grid_w - pw - 1, min(max_used_x + pw + 4 * res, best_max_x + step))

                for gx in range(0, limit_x + 1, step):
                    if best_spot and gx + pw > best_spot[2] + step:
                        break
                    found_col = False
                    if is_pocket:
                        in_free = False
                        free_start = 0
                        for gy in range(0, max_gy + 1, step):
                            free = not np.any(grid[gy:gy + ph, gx:gx + pw] & mask)
                            if free and not in_free:
                                in_free = True
                                free_start = gy
                                fx, fy = _settle(grid, mask, gx, gy, pw, ph, max_gy, False)
                                right_x = fx + pw
                                new_max = max(max_used_x, right_x)
                                best_max = max(max_used_x, best_spot[2]) if best_spot else 10**9
                                edge_d = min(fy, max_gy - fy)
                                if best_spot is None or new_max < best_max or (new_max == best_max and right_x < best_spot[2]) or (new_max == best_max and right_x == best_spot[2] and edge_d < best_spot[7]):
                                    best_spot = (fx, fy, right_x, ang, pw, ph, pad_px, edge_d, mask)
                                found_col = True
                            elif not free and in_free:
                                in_free = False
                                free_end = gy - step
                                if free_end > free_start:
                                    fx, fy = _settle(grid, mask, gx, free_end, pw, ph, max_gy, True)
                                    right_x = fx + pw
                                    new_max = max(max_used_x, right_x)
                                    best_max = max(max_used_x, best_spot[2]) if best_spot else 10**9
                                    edge_d = min(fy, max_gy - fy)
                                    if best_spot is None or new_max < best_max or (new_max == best_max and right_x < best_spot[2]) or (new_max == best_max and right_x == best_spot[2] and edge_d < best_spot[7]):
                                        best_spot = (fx, fy, right_x, ang, pw, ph, pad_px, edge_d, mask)
                        if in_free:
                            end_y = max_gy if not np.any(grid[max_gy:max_gy + ph, gx:gx + pw] & mask) else (max_gy // step) * step
                            fx, fy = _settle(grid, mask, gx, end_y, pw, ph, max_gy, True)
                            right_x = fx + pw
                            new_max = max(max_used_x, right_x)
                            best_max = max(max_used_x, best_spot[2]) if best_spot else 10**9
                            edge_d = min(fy, max_gy - fy)
                            if best_spot is None or new_max < best_max or (new_max == best_max and right_x < best_spot[2]) or (new_max == best_max and right_x == best_spot[2] and edge_d < best_spot[7]):
                                best_spot = (fx, fy, right_x, ang, pw, ph, pad_px, edge_d, mask)
                        if found_col:
                            break
                    else:
                        y_range = range(max_gy, -1, -step) if top_down else range(0, max_gy + 1, step)
                        prev_free = False
                        for gy in y_range:
                            free = not np.any(grid[gy:gy + ph, gx:gx + pw] & mask)
                            if free and not prev_free:
                                fx, fy = _settle(grid, mask, gx, gy, pw, ph, max_gy, top_down)
                                right_x = fx + pw
                                new_max = max(max_used_x, right_x)
                                best_max = max(max_used_x, best_spot[2]) if best_spot else 10**9
                                tie = (max_gy - fy) if top_down else fy
                                if best_spot is None or new_max < best_max or (new_max == best_max and right_x < best_spot[2]) or (new_max == best_max and right_x == best_spot[2] and tie < best_spot[7]):
                                    best_spot = (fx, fy, right_x, ang, pw, ph, pad_px, tie, mask)
                                found_col = True
                            prev_free = free
                        if found_col:
                            break

            if best_spot:
                fx, fy, right_x, ang, pw, ph, pad_px, _, mask = best_spot
                grid[fy:fy + ph, fx:fx + pw] |= mask
                max_used_x = max(max_used_x, right_x)
                raw_placed.append({
                    "item": item, "fx": fx, "fy": fy, "right_x": right_x,
                    "ang": ang, "pw": pw, "ph": ph, "pad_px": pad_px, "mask": mask,
                })
                if max_used_x > best_max_x + res:
                    aborted = True
                    break

        if not aborted and max_used_x < best_max_x:
            best_max_x = max_used_x
            best_raw = raw_placed

    # Final 2-pass compaction on winning layout
    if best_raw and len(best_raw) >= 2:
        grid = np.zeros((grid_h, max_grid_w), dtype=np.uint8)
        for pl in best_raw:
            grid[pl["fy"]:pl["fy"] + pl["ph"], pl["fx"]:pl["fx"] + pl["pw"]] |= pl["mask"]
        for _ in range(2):
            improved = False
            order_idx = sorted(range(len(best_raw)), key=lambda i: -best_raw[i]["right_x"])
            for idx in order_idx:
                pl = best_raw[idx]
                grid[pl["fy"]:pl["fy"] + pl["ph"], pl["fx"]:pl["fx"] + pl["pw"]] &= (1 - pl["mask"])
                best_c = (pl["fx"], pl["fy"], pl["right_x"], pl["ang"], pl["pw"], pl["ph"], pl["pad_px"], pl["mask"])
                for ang, pw, ph, pad_px, mask in mask_cache[pl["item"]["pattern"]["id"]]:
                    if ph > grid_h:
                        continue
                    max_gy = grid_h - ph
                    search_x = min(max_grid_w - pw - 1, best_c[2] - pw - 1)
                    if search_x < 0:
                        continue
                    for gx in range(0, search_x + 1, max(1, res - 1)):
                        if gx + pw >= best_c[2]:
                            break
                        found = False
                        for gy in range(0, max_gy + 1, max(1, res - 1)):
                            if not np.any(grid[gy:gy + ph, gx:gx + pw] & mask):
                                for down in (False, True):
                                    fx, fy = _settle(grid, mask, gx, gy, pw, ph, max_gy, down)
                                    if fx + pw < best_c[2]:
                                        best_c = (fx, fy, fx + pw, ang, pw, ph, pad_px, mask)
                                        improved = True
                                found = True
                                break
                        if found:
                            break
                fx, fy, rx, ang, pw, ph, pad_px, mask = best_c
                best_raw[idx] = {**pl, "fx": fx, "fy": fy, "right_x": rx, "ang": ang, "pw": pw, "ph": ph, "pad_px": pad_px, "mask": mask}
                grid[fy:fy + ph, fx:fx + pw] |= mask
            if not improved:
                break

    best_placed = []
    true_max_right_cm = 0.0
    for pl in (best_raw or []):
        pad_cm = pl["pad_px"] / res
        x_cm = max(0.0, pl["fx"] / res + pad_cm)
        y_cm = max(0.0, pl["fy"] / res + pad_cm)
        w_cm = pl["item"]["pattern"]["heightCm"] if pl["ang"] in (90, 270) else pl["item"]["pattern"]["widthCm"]
        true_max_right_cm = max(true_max_right_cm, x_cm + w_cm)
        bulk_spec = pl["item"]["pattern"].get("_bulkSpec")
        if bulk_spec:
            best_placed.extend(unpack_bulk_block(bulk_spec, x_cm, y_cm, pl["ang"]))
            continue
        best_placed.append({
            "pattern": pl["item"]["pattern"],
            "xCm": round(x_cm, 2),
            "yCm": round(y_cm, 2),
            "angle": pl["ang"],
            "areaCm2": round(pl["item"]["area"], 2),
        })

    best_len_cm = max(0.0, true_max_right_cm) if best_placed else 0.0
    true_area = sum(p["areaCm2"] for p in best_placed)
    util = min(99.0, (true_area / max(1.0, best_len_cm * roll_width_cm)) * 100.0)
    waste = max(0.0, 100.0 - util)

    return {
        "mode": mode, "groupKey": group_key, "label": label,
        "rollWidthCm": roll_width_cm, "usableW": usable_w, "selvageCm": selvage_cm,
        "placed": best_placed,
        "markerLengthCm": round(best_len_cm, 2),
        "totalRollLengthCm": round(best_len_cm * layers, 2),
        "layers": layers,
        "setsSummary": sets_summary,
        "unitsCut": units_cut,
        "trueAreaCm2": round(true_area, 2),
        "utilization": round(util, 2),
        "waste": round(waste, 2),
        "unfitCount": sum(1 for p in matching if not _fits_usable(p)),
        "engine": "Python Shapely + NumPy High-Density",
    }


def _pick_better_rect_or_engine(
    rect_res: Optional[Dict[str, Any]],
    other_res: Dict[str, Any],
) -> Dict[str, Any]:
    """Compare Rectangular Snap-Packer vs Sparrow/Python; prefer cleaner flush layout when shorter or within 0.5%."""
    if not rect_res or not rect_res.get("placed"):
        return other_res
    if not other_res or not other_res.get("placed"):
        return rect_res
    r_cnt = len(rect_res["placed"])
    o_cnt = len(other_res["placed"])
    if r_cnt > o_cnt:
        return rect_res
    if r_cnt < o_cnt:
        return other_res
    r_len = float(rect_res.get("markerLengthCm") or 1e9)
    o_len = float(other_res.get("markerLengthCm") or 1e9)
    if r_len <= o_len * 1.005:
        return rect_res
    return other_res


def nest_batch(
    patterns: List[Dict[str, Any]],
    order_items: List[Dict[str, Any]],
    mode: str,
    group_key: str,
    roll_width_cm: float,
    selvage_cm: float,
    spacing_cm: float,
    true_poly: bool = True,
    allow_180_global: bool = True,
    allow_90_global: bool = False,
    allow_mirror_global: bool = False,
    rect_snap: bool = True,
    engine: str = "auto",
    time_limit_sec: int = 15,
    parallel_runs: int = 1,
    cancel_event: Optional[threading.Event] = None,
    user_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Unified nesting dispatcher: runs Sparrow (jagua-rs) when available, competes with RectPack on pure rectangles, with automatic Python fallback."""
    rect_res: Optional[Dict[str, Any]] = None
    if rect_snap and is_batch_rectangular(
        patterns=patterns,
        order_items=order_items,
        mode=mode,
        group_key=group_key,
        roll_width_cm=roll_width_cm,
        selvage_cm=selvage_cm,
        true_poly=true_poly,
        allow_90_global=allow_90_global,
    ):
        try:
            rect_res = nest_batch_rectangular(
                patterns=patterns,
                order_items=order_items,
                mode=mode,
                group_key=group_key,
                roll_width_cm=roll_width_cm,
                selvage_cm=selvage_cm,
                spacing_cm=spacing_cm,
                true_poly=true_poly,
                allow_180_global=allow_180_global,
                allow_90_global=allow_90_global,
            )
        except Exception as exc:
            logger.warning("Rectangular snap-packer failed: %s", exc)

    fallback_reason: Optional[str] = None
    if engine in ("auto", "sparrow"):
        if is_sparrow_available():
            try:
                sp_res = nest_batch_sparrow(
                    patterns=patterns,
                    order_items=order_items,
                    mode=mode,
                    group_key=group_key,
                    roll_width_cm=roll_width_cm,
                    selvage_cm=selvage_cm,
                    spacing_cm=spacing_cm,
                    true_poly=true_poly,
                    allow_180_global=allow_180_global,
                    allow_90_global=allow_90_global,
                    allow_mirror_global=allow_mirror_global,
                    time_limit_sec=time_limit_sec,
                    parallel_runs=parallel_runs,
                    cancel_event=cancel_event,
                    user_id=user_id,
                )
                if rect_res is not None:
                    sp_res = snap_compact_rectangular_result(sp_res, spacing_cm)
                return _pick_better_rect_or_engine(rect_res, sp_res)
            except Exception as exc:
                if cancel_event is not None and cancel_event.is_set():
                    raise
                logger.warning("Sparrow nesting failed; falling back to Python engine: %s", exc)
                fallback_reason = str(exc)
        elif engine == "sparrow":
            fallback_reason = "Sparrow binary unavailable"

    if rect_res and rect_res.get("placed"):
        if fallback_reason:
            rect_res["fallbackReason"] = fallback_reason
        return rect_res

    result = nest_batch_python(
        patterns=patterns,
        order_items=order_items,
        mode=mode,
        group_key=group_key,
        roll_width_cm=roll_width_cm,
        selvage_cm=selvage_cm,
        spacing_cm=spacing_cm,
        true_poly=true_poly,
        allow_180_global=allow_180_global,
        allow_90_global=allow_90_global,
        cancel_event=cancel_event,
    )
    if fallback_reason:
        result["fallbackReason"] = fallback_reason
    return result
