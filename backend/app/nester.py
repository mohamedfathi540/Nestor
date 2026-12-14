import math
import random
from typing import Any, Dict, List, Tuple
import cv2
import numpy as np
from shapely.geometry import Polygon


def poly_area_cm2(poly: List[List[float]], w_cm: float, h_cm: float) -> float:
    pts = [(nx * w_cm, ny * h_cm) for nx, ny in poly]
    if len(pts) < 3:
        return w_cm * h_cm
    g = Polygon(pts)
    if not g.is_valid:
        g = g.buffer(0)
    return float(abs(g.area))


def _raster_mask(poly: List[List[float]], w_cm: float, h_cm: float, angle: int, spacing_cm: float, res: int, true_poly: bool) -> Tuple[int, int, np.ndarray]:
    pad = max(0.0, spacing_cm)
    pw = max(1, math.ceil((w_cm + pad) * res))
    ph = max(1, math.ceil((h_cm + pad) * res))
    if not true_poly:
        return pw, ph, np.ones((ph, pw), dtype=np.uint8)

    mask = np.zeros((ph, pw), dtype=np.uint8)
    off = (pad * res) / 2.0
    if angle == 180:
        pts = np.array([[(1.0 - nx) * w_cm * res + off, (1.0 - ny) * h_cm * res + off] for nx, ny in poly], dtype=np.int32)
    else:
        pts = np.array([[nx * w_cm * res + off, ny * h_cm * res + off] for nx, ny in poly], dtype=np.int32)
    cv2.fillPoly(mask, [pts], 1)
    if pad > 0:
        k = max(1, int(round(pad * res)))
        kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
        mask = cv2.dilate(mask, kernel, iterations=1)
    return pw, ph, mask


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
) -> Dict[str, Any]:
    usable_w = max(10.0, roll_width_cm - 2.0 * selvage_cm)
    res = 2  # 0.5 cm grid precision
    grid_h = int(math.floor(usable_w * res))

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
    sets_summary = f"{calc_layers(active_orders[0])[2]} sets/lay" if len(active_orders) == 1 else (" · ".join(sets_parts) or "0 sets/lay")

    instances = []
    for p in matching:
        o = ord_map.get(p["product"])
        if not o:
            continue
        l, _, s = calc_layers(o)
        if l <= 0 or p["heightCm"] > usable_w:
            continue
        area = poly_area_cm2(p["poly"], p["widthCm"], p["heightCm"])
        for _ in range(s * int(p.get("qtyPerUnit", 1))):
            instances.append({"pattern": p, "area": area})

    if not instances or layers <= 0:
        return {
            "mode": mode, "groupKey": group_key, "label": label,
            "rollWidthCm": roll_width_cm, "usableW": usable_w, "selvageCm": selvage_cm,
            "placed": [], "markerLengthCm": 0.0, "totalRollLengthCm": 0.0,
            "layers": 0, "setsSummary": sets_summary, "unitsCut": 0,
            "trueAreaCm2": 0.0, "utilization": 0.0, "waste": 0.0,
            "unfitCount": sum(1 for p in matching if p["heightCm"] > usable_w),
            "engine": "Python Shapely + NumPy",
        }

    mask_cache = {}
    for p in matching:
        can_flip = bool(p.get("pairOpposite", False) or (allow_180_global and p.get("allow180", True)))
        angles = [0, 180] if can_flip else [0]
        mask_cache[p["id"]] = [(ang, *_raster_mask(p["poly"], p["widthCm"], p["heightCm"], ang, spacing_cm, res, true_poly)) for ang in angles]

    # Run diverse deterministic heuristics + randomized swap permutations with wall-hugging
    orderings = [
        ("bottom", sorted(instances, key=lambda it: (-it["pattern"]["heightCm"], -it["area"]))),
        ("top", sorted(instances, key=lambda it: (-it["pattern"]["heightCm"], -it["area"]))),
        ("alt", sorted(instances, key=lambda it: -it["area"])),
        ("bottom", sorted(instances, key=lambda it: (-it["pattern"]["widthCm"], -it["pattern"]["heightCm"]))),
        ("alt", sorted(instances, key=lambda it: -(it["pattern"]["widthCm"] * it["pattern"]["heightCm"]))),
    ]
    rng = random.Random(42)
    base_ord = list(orderings[2][1])
    for idx_r in range(3):
        cand = list(base_ord)
        if len(cand) > 2:
            for _ in range(min(4, len(cand) // 2)):
                i, j = rng.sample(range(len(cand)), 2)
                cand[i], cand[j] = cand[j], cand[i]
        orderings.append((("bottom", "top", "alt")[idx_r], cand))

    max_grid_w = max(400, int(math.ceil(sum(it["pattern"]["widthCm"] + spacing_cm for it in instances) * res)) + 160)
    best_placed = []
    best_len_cm = float("inf")

    for y_mode, ordered in orderings:
        grid = np.zeros((grid_h, max_grid_w), dtype=np.uint8)
        placed = []
        max_used_x = 0

        for idx_i, item in enumerate(ordered):
            variants = mask_cache[item["pattern"]["id"]]
            top_down = (y_mode == "top") or (y_mode == "alt" and (idx_i % 2 == 1))
            best_spot = None
            for ang, pw, ph, mask in variants:
                if ph > grid_h:
                    continue
                limit_x = min(max_grid_w - pw - 1, max_used_x + pw + 4)
                found = False
                y_range = range(grid_h - ph, -1, -2) if top_down else range(0, grid_h - ph + 1, 2)
                for gx in range(0, limit_x + 1, 2):
                    if best_spot and gx + pw > best_spot[2] + 2:
                        break
                    for gy in y_range:
                        if not np.any(grid[gy:gy + ph, gx:gx + pw] & mask):
                            fx, fy = gx, gy
                            while fx > 0 and not np.any(grid[fy:fy + ph, fx - 1:fx - 1 + pw] & mask):
                                fx -= 1
                            if not top_down:
                                while fy > 0 and not np.any(grid[fy - 1:fy - 1 + ph, fx:fx + pw] & mask):
                                    fy -= 1
                            else:
                                while fy < grid_h - ph and not np.any(grid[fy + 1:fy + 1 + ph, fx:fx + pw] & mask):
                                    fy += 1
                            while fx > 0 and not np.any(grid[fy:fy + ph, fx - 1:fx - 1 + pw] & mask):
                                fx -= 1
                            right_x = fx + pw
                            new_max = max(max_used_x, right_x)
                            best_max = max(max_used_x, best_spot[2]) if best_spot else 10**9
                            better_y = (fy > best_spot[1]) if top_down else (fy < best_spot[1])
                            if best_spot is None or new_max < best_max or (new_max == best_max and right_x < best_spot[2]) or (new_max == best_max and right_x == best_spot[2] and better_y):
                                best_spot = (fx, fy, right_x, ang, pw, ph, mask)
                            found = True
                            break
                    if found:
                        break

            if best_spot:
                fx, fy, right_x, ang, pw, ph, mask = best_spot
                grid[fy:fy + ph, fx:fx + pw] |= mask
                max_used_x = max(max_used_x, right_x)
                placed.append({
                    "pattern": item["pattern"],
                    "xCm": round(fx / res, 2),
                    "yCm": round(fy / res, 2),
                    "angle": ang,
                    "areaCm2": round(item["area"], 2),
                })

        marker_len_cm = max(0.0, (max_used_x / res) - spacing_cm / 2.0)
        if marker_len_cm < best_len_cm:
            best_len_cm = marker_len_cm
            best_placed = placed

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
        "unfitCount": sum(1 for p in matching if p["heightCm"] > usable_w),
        "engine": "Python Shapely + NumPy",
    }
