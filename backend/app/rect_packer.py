import math
import random
from typing import Any, Dict, List, Optional, Tuple

from .sparrow_engine import (
    build_bulk_block_spec,
    calc_order_layers,
    pattern_to_ccw_polygon,
    resolve_group_context,
    split_bulk_counts,
    unpack_bulk_block,
)


def is_pattern_rectangular(pattern: Dict[str, Any], true_poly: bool = True) -> bool:
    """Return True if a pattern's polygon fills >= 98% of its own bounding box (pure rectangle/square)."""
    if not true_poly:
        return True
    poly = pattern.get("poly")
    if not poly or len(poly) < 3:
        return True
    xs = [float(pt[0]) for pt in poly]
    ys = [float(pt[1]) for pt in poly]
    bw = max(xs) - min(xs)
    bh = max(ys) - min(ys)
    if bw <= 1e-6 or bh <= 1e-6:
        return True
    # Shoelace area in normalized coordinates
    area2 = 0.0
    n = len(poly)
    for i in range(n):
        x1, y1 = float(poly[i][0]), float(poly[i][1])
        x2, y2 = float(poly[(i + 1) % n][0]), float(poly[(i + 1) % n][1])
        area2 += x1 * y2 - x2 * y1
    norm_area = abs(area2) * 0.5
    fill_ratio = norm_area / (bw * bh)
    return fill_ratio >= 0.98


def is_batch_rectangular(
    patterns: List[Dict[str, Any]],
    order_items: List[Dict[str, Any]],
    mode: str,
    group_key: str,
    roll_width_cm: float,
    selvage_cm: float,
    true_poly: bool = True,
    allow_90_global: bool = False,
) -> bool:
    """Return True if every active pattern in the batch is rectangular."""
    ctx = resolve_group_context(
        patterns=patterns,
        order_items=order_items,
        mode=mode,
        group_key=group_key,
        roll_width_cm=roll_width_cm,
        selvage_cm=selvage_cm,
        allow_90_global=allow_90_global,
    )
    matching = ctx["matching"]
    if not matching:
        return False
    return all(is_pattern_rectangular(p, true_poly=true_poly) for p in matching)


def _contact_score(
    px: float,
    py: float,
    rw: float,
    rh: float,
    usable_w: float,
    gap: float,
    placed: List[Tuple[float, float, float, float, int, Dict[str, Any]]],
) -> float:
    """Measure how much perimeter of (px, py, rw, rh) touches strip walls or existing pieces."""
    score = 0.0
    tol = gap + 0.15
    if px <= 0.05:
        score += rh
    if py <= 0.05:
        score += rw
    if abs((py + rh) - usable_w) <= 0.15:
        score += rw
    px1 = px + rw
    py1 = py + rh
    for ox, oy, ow, oh, _, _ in placed:
        ox1 = ox + ow
        oy1 = oy + oh
        # Vertical edge contact (left/right)
        if abs(px - (ox1 + gap)) <= tol or abs((px1 + gap) - ox) <= tol:
            ov = min(py1, oy1) - max(py, oy)
            if ov > 0:
                score += ov
        # Horizontal edge contact (top/bottom)
        if abs(py - (oy1 + gap)) <= tol or abs((py1 + gap) - oy) <= tol:
            ov = min(px1, ox1) - max(px, ox)
            if ov > 0:
                score += ov
    return score


def _maxrects_run(
    ordered_items: List[Dict[str, Any]],
    usable_w: float,
    gap: float,
    allow_90_global: bool,
    heuristic: str,
) -> Optional[Tuple[float, List[Tuple[float, float, float, float, int, Dict[str, Any]]]]]:
    free: List[Tuple[float, float, float, float]] = [(0.0, 0.0, 1e6, usable_w)]
    placed: List[Tuple[float, float, float, float, int, Dict[str, Any]]] = []
    max_x = 0.0

    for item in ordered_items:
        w = item["w"]
        h = item["h"]
        cands: List[Tuple[float, float, int]] = []
        if h <= usable_w + 1e-6:
            cands.append((w, h, 0))
        if allow_90_global and abs(w - h) > 1e-6 and w <= usable_w + 1e-6:
            cands.append((h, w, 90))
        if not cands:
            continue

        best_score = None
        best_pick = None
        for rw, rh, ang in cands:
            for fx, fy, fw, fh in free:
                if rw <= fw + 1e-6 and rh <= fh + 1e-6:
                    rem_w = fw - rw
                    rem_h = fh - rh
                    right = fx + rw
                    new_max = max(max_x, right)
                    if heuristic == "bl":
                        score = (new_max, fx, fy)
                    elif heuristic == "bssf":
                        score = (new_max, min(rem_w, rem_h), max(rem_w, rem_h), fx, fy)
                    elif heuristic == "blsf":
                        score = (new_max, max(rem_w, rem_h), min(rem_w, rem_h), fx, fy)
                    elif heuristic == "baf":
                        score = (new_max, fw * fh - rw * rh, min(rem_w, rem_h), fx, fy)
                    elif heuristic == "col":
                        score = (fx, rem_h, fy)
                    else:  # contact point
                        cp = _contact_score(fx, fy, rw, rh, usable_w, gap, placed)
                        score = (new_max, -cp, fx, fy)
                    if best_score is None or score < best_score:
                        best_score = score
                        best_pick = (fx, fy, rw, rh, ang)

        if best_pick is None:
            return None

        px, py, rw, rh, ang = best_pick
        placed.append((px, py, rw, rh, ang, item))
        if px + rw > max_x:
            max_x = px + rw

        # Subtract placed rect (+ gap) from all intersecting free rects
        ux0, uy0, ux1, uy1 = px - gap, py - gap, px + rw + gap, py + rh + gap
        new_free: List[Tuple[float, float, float, float]] = []
        for fx, fy, fw, fh in free:
            fx1, fy1 = fx + fw, fy + fh
            if ux0 >= fx1 - 1e-6 or ux1 <= fx + 1e-6 or uy0 >= fy1 - 1e-6 or uy1 <= fy + 1e-6:
                new_free.append((fx, fy, fw, fh))
                continue
            if ux0 > fx + 1e-6:
                new_free.append((fx, fy, ux0 - fx, fh))
            if ux1 < fx1 - 1e-6:
                new_free.append((ux1, fy, fx1 - ux1, fh))
            if uy0 > fy + 1e-6:
                new_free.append((fx, fy, fw, uy0 - fy))
            if uy1 < fy1 - 1e-6:
                new_free.append((fx, uy1, fw, fy1 - uy1))

        # Prune free rects completely contained in another free rect
        pruned: List[Tuple[float, float, float, float]] = []
        n_free = len(new_free)
        for i in range(n_free):
            ax0, ay0, aw, ah = new_free[i]
            if aw <= 0.1 or ah <= 0.1:
                continue
            ax1, ay1 = ax0 + aw, ay0 + ah
            contained = False
            for j in range(n_free):
                if i == j:
                    continue
                bx0, by0, bw, bh = new_free[j]
                if (
                    ax0 >= bx0 - 1e-6
                    and ay0 >= by0 - 1e-6
                    and ax1 <= bx0 + bw + 1e-6
                    and ay1 <= by0 + bh + 1e-6
                ):
                    contained = True
                    break
            if not contained:
                pruned.append((ax0, ay0, aw, ah))
        free = pruned

    return max_x, placed


def _guillotine_column_run(
    items: List[Dict[str, Any]],
    usable_w: float,
    gap: float,
    allow_90_global: bool,
    prefer_tall: bool = False,
) -> Optional[Tuple[float, List[Tuple[float, float, float, float, int, Dict[str, Any]]]]]:
    """Build clean straight-cut vertical columns by matching similar widths and filling full height."""
    remaining = list(items)
    placed: List[Tuple[float, float, float, float, int, Dict[str, Any]]] = []
    cur_x = 0.0

    # Normalize candidate orientation for each item
    def _dims(it: Dict[str, Any]) -> List[Tuple[float, float, int]]:
        w, h = it["w"], it["h"]
        out = []
        if h <= usable_w + 1e-6:
            out.append((w, h, 0))
        if allow_90_global and abs(w - h) > 1e-6 and w <= usable_w + 1e-6:
            out.append((h, w, 90))
        return out

    while remaining:
        # Pick seed piece for the new column (widest or tallest)
        seed_idx = 0
        seed_choice = None
        for idx, it in enumerate(remaining):
            for rw, rh, ang in _dims(it):
                key = (rh, rw) if prefer_tall else (rw, rh)
                if seed_choice is None or key > seed_choice[0]:
                    seed_choice = (key, idx, rw, rh, ang)
        if seed_choice is None:
            return None

        _, s_idx, col_w, s_h, s_ang = seed_choice
        seed_item = remaining.pop(s_idx)
        col_y = 0.0
        placed.append((cur_x, col_y, col_w, s_h, s_ang, seed_item))
        col_y += s_h + gap

        # Greedily fill the rest of this column with pieces whose width <= col_w
        # preferring pieces closest to col_w (minimizing wasted horizontal width!)
        while col_y < usable_w - 0.1 and remaining:
            avail_h = usable_w - col_y
            best_fill = None
            for idx, it in enumerate(remaining):
                for rw, rh, ang in _dims(it):
                    if rw <= col_w + 1e-6 and rh <= avail_h + 1e-6:
                        # Prioritize width match (least horizontal waste), then tallest fill
                        w_waste = col_w - rw
                        score = (w_waste, -rh)
                        if best_fill is None or score < best_fill[0]:
                            best_fill = (score, idx, rw, rh, ang)
            if best_fill is None:
                break
            _, f_idx, rw, rh, ang = best_fill
            f_item = remaining.pop(f_idx)
            placed.append((cur_x, col_y, rw, rh, ang, f_item))
            # If there's horizontal room next to a narrower piece inside this column, fill that sub-slot too!
            sub_x = cur_x + rw + gap
            sub_w = col_w - rw - gap
            if sub_w > 1.0:
                sub_y = col_y
                sub_h_lim = col_y + rh
                while sub_y < sub_h_lim - 0.1 and remaining:
                    best_sub = None
                    for idx, it in enumerate(remaining):
                        for sw, sh, sang in _dims(it):
                            if sw <= sub_w + 1e-6 and sh <= (sub_h_lim - sub_y) + 1e-6:
                                score = (sub_w - sw, -sh)
                                if best_sub is None or score < best_sub[0]:
                                    best_sub = (score, idx, sw, sh, sang)
                    if best_sub is None:
                        break
                    _, sb_idx, sw, sh, sang = best_sub
                    sb_item = remaining.pop(sb_idx)
                    placed.append((sub_x, sub_y, sw, sh, sang, sb_item))
                    sub_y += sh + gap
            col_y += rh + gap

        cur_x += col_w + gap

    max_x = max((p[0] + p[2] for p in placed), default=0.0)
    return max_x, placed


def _gravity_compact(
    placed: List[Tuple[float, float, float, float, int, Dict[str, Any]]],
    gap: float,
) -> Tuple[float, List[Tuple[float, float, float, float, int, Dict[str, Any]]]]:
    """Slide every rectangle strictly left (X->0) and up (Y->0) until flush edge-to-edge."""
    rects = [list(p) for p in placed]
    n = len(rects)
    for _ in range(4):
        moved = False
        # Slide left in ascending X order
        order_x = sorted(range(n), key=lambda i: (rects[i][0], rects[i][1]))
        for i in order_x:
            px, py, rw, rh, _, _ = rects[i]
            new_x = 0.0
            for j in range(n):
                if i == j:
                    continue
                ox, oy, ow, oh, _, _ = rects[j]
                if oy < py + rh + gap - 1e-6 and oy + oh + gap > py + 1e-6:
                    if ox + ow <= px + 1e-5:
                        cand = ox + ow + gap
                        if cand > new_x:
                            new_x = cand
            if new_x < px - 1e-4:
                rects[i][0] = new_x
                moved = True

        # Slide up in ascending Y order
        order_y = sorted(range(n), key=lambda i: (rects[i][1], rects[i][0]))
        for i in order_y:
            px, py, rw, rh, _, _ = rects[i]
            new_y = 0.0
            for j in range(n):
                if i == j:
                    continue
                ox, oy, ow, oh, _, _ = rects[j]
                if ox < px + rw + gap - 1e-6 and ox + ow + gap > px + 1e-6:
                    if oy + oh <= py + 1e-5:
                        cand = oy + oh + gap
                        if cand > new_y:
                            new_y = cand
            if new_y < py - 1e-4:
                rects[i][1] = new_y
                moved = True

        if not moved:
            break

    out = [tuple(r) for r in rects]
    max_x = max((r[0] + r[2] for r in out), default=0.0)
    return max_x, out


def _placed_poly_bounds(item: Dict[str, Any]) -> Optional[Tuple[float, float, float, float]]:
    """Return actual rendered polygon AABB (x0, y0, w, h) in cm for an orthogonal placement."""
    p = item["pattern"]
    ang = int(round(float(item.get("angle", 0)))) % 360
    if ang not in (0, 90, 180, 270):
        return None
    w = float(p["widthCm"])
    h = float(p["heightCm"])
    poly = p.get("poly") or [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]
    if ang == 90:
        pts = [((1.0 - float(ny)) * h, float(nx) * w) for nx, ny in poly]
    elif ang == 180:
        pts = [((1.0 - float(nx)) * w, (1.0 - float(ny)) * h) for nx, ny in poly]
    elif ang == 270:
        pts = [(float(ny) * h, (1.0 - float(nx)) * w) for nx, ny in poly]
    else:
        pts = [(float(nx) * w, float(ny) * h) for nx, ny in poly]
    lx0 = min(pt[0] for pt in pts)
    ly0 = min(pt[1] for pt in pts)
    lx1 = max(pt[0] for pt in pts)
    ly1 = max(pt[1] for pt in pts)
    x_cm = float(item["xCm"])
    y_cm = float(item["yCm"])
    return x_cm + lx0, y_cm + ly0, lx1 - lx0, ly1 - ly0


def snap_compact_rectangular_result(
    res: Dict[str, Any],
    spacing_cm: float,
) -> Dict[str, Any]:
    """Post-snap a rectangular layout (e.g. from Sparrow) flush left & up using actual polygon bounds."""
    placed = res.get("placed") or []
    if len(placed) < 2:
        return res
    gap = max(0.0, float(spacing_cm))
    usable_w = float(res.get("usableW") or 150.0)
    rects: List[Tuple[float, float, float, float, int, Dict[str, Any]]] = []
    # Track (lx0, ly0) offset between item['xCm']/['yCm'] and actual polygon top-left
    offsets: List[Tuple[float, float]] = []
    for it in placed:
        bounds = _placed_poly_bounds(it)
        if bounds is None:
            return res  # Non-orthogonal angle
        px0, py0, pw, ph = bounds
        lx0 = px0 - float(it["xCm"])
        ly0 = py0 - float(it["yCm"])
        ang = int(round(float(it.get("angle", 0)))) % 360
        rects.append((max(0.0, px0), max(0.0, py0), pw, ph, ang, it))
        offsets.append((lx0, ly0))

    # Verify actual polygon AABBs are disjoint before compacting
    for i in range(len(rects)):
        ax0, ay0, aw, ah, _, _ = rects[i]
        ax1, ay1 = ax0 + aw, ay0 + ah
        for j in range(i + 1, len(rects)):
            bx0, by0, bw, bh, _, _ = rects[j]
            bx1, by1 = bx0 + bw, by0 + bh
            if ax0 < bx1 - 0.15 and ax1 > bx0 + 0.15 and ay0 < by1 - 0.15 and ay1 > by0 + 0.15:
                return res

    # Run 2 compaction passes (left-then-up, and up-then-left) and pick shortest
    new_max_x, compacted = _gravity_compact(rects, gap)
    if any(r[1] + r[3] > usable_w + 0.15 for r in compacted):
        return res

    old_len = float(res.get("markerLengthCm") or 1e9)
    if new_max_x > old_len + 0.2:
        return res

    snapped_placed = []
    for idx, r in enumerate(compacted):
        lx0, ly0 = offsets[idx]
        snapped_placed.append({
            **r[5],
            "xCm": round(r[0] - lx0, 2),
            "yCm": round(r[1] - ly0, 2),
        })

    marker_len = round(max(0.0, new_max_x), 2)
    layers = int(res.get("layers") or 0)
    roll_w = float(res.get("rollWidthCm") or 150.0)
    true_area = sum(float(p["areaCm2"]) for p in snapped_placed)
    util = min(99.5, (true_area / max(1.0, marker_len * roll_w)) * 100.0)
    waste = max(0.0, 100.0 - util)
    return {
        **res,
        "placed": snapped_placed,
        "markerLengthCm": marker_len,
        "totalRollLengthCm": round(marker_len * layers, 2),
        "utilization": round(util, 2),
        "waste": round(waste, 2),
        "engine": f"{res.get('engine', 'Sparrow')} + RectSnap",
    }


def nest_batch_rectangular(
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
) -> Dict[str, Any]:
    """High-density 2D Rectangular / Guillotine Snap-Packer for pure rectangular/square batches."""
    ctx = resolve_group_context(
        patterns=patterns,
        order_items=order_items,
        mode=mode,
        group_key=group_key,
        roll_width_cm=roll_width_cm,
        selvage_cm=selvage_cm,
        allow_90_global=allow_90_global,
    )
    usable_w = ctx["usable_w"]
    ord_map = ctx["ord_map"]
    matching = ctx["matching"]
    gap = max(0.0, float(spacing_cm))

    items: List[Dict[str, Any]] = []
    for p in matching:
        o = ord_map.get(p["product"])
        if not o:
            continue
        l, _, s = calc_order_layers(o)
        if l <= 0:
            continue
        w_cm = float(p["widthCm"])
        h_cm = float(p["heightCm"])
        if allow_90_global:
            if min(w_cm, h_cm) > usable_w + 1e-6:
                continue
        else:
            if h_cm > usable_w + 1e-6:
                continue

        count = s * max(1, int(p.get("qtyPerUnit", 1)))
        _, area_cm2 = pattern_to_ccw_polygon(p.get("poly"), w_cm, h_cm, true_poly=true_poly)

        if bool(o.get("bulkTogether", False)) and count >= 2 and h_cm <= usable_w + 1e-6:
            req_blocks = max(1, int(o.get("bulkBlocks", 2) or 2))
            for sub_cnt in split_bulk_counts(count, req_blocks):
                spec = build_bulk_block_spec(p, sub_cnt, area_cm2, usable_w, gap)
                items.append({
                    "pattern": p,
                    "w": spec["block_w"],
                    "h": spec["block_h"],
                    "area": area_cm2 * sub_cnt,
                    "bulk_spec": spec,
                })
        else:
            for _ in range(count):
                items.append({
                    "pattern": p,
                    "w": w_cm,
                    "h": h_cm,
                    "area": area_cm2,
                    "bulk_spec": None,
                })

    if not items or ctx["layers"] <= 0:
        return {
            "mode": mode,
            "groupKey": group_key,
            "label": ctx["label"],
            "rollWidthCm": roll_width_cm,
            "usableW": usable_w,
            "selvageCm": selvage_cm,
            "placed": [],
            "markerLengthCm": 0.0,
            "totalRollLengthCm": 0.0,
            "layers": 0,
            "setsSummary": ctx["sets_summary"],
            "unitsCut": 0,
            "trueAreaCm2": 0.0,
            "utilization": 0.0,
            "waste": 0.0,
            "unfitCount": ctx["unfit_count"],
            "engine": "RectPack Guillotine · Snap",
        }

    candidates: List[Tuple[float, List[Tuple[float, float, float, float, int, Dict[str, Any]]]]] = []

    # 1. Clean Guillotine column packers (width-matched & height-matched)
    for prefer_tall in (False, True):
        res_g = _guillotine_column_run(items, usable_w, gap, allow_90_global, prefer_tall=prefer_tall)
        if res_g:
            candidates.append(_gravity_compact(res_g[1], gap))

    # 2. Multi-heuristic MaxRects across diverse sortings
    orderings = [
        sorted(items, key=lambda it: (-it["w"], -it["h"])),
        sorted(items, key=lambda it: (-it["h"], -it["w"])),
        sorted(items, key=lambda it: (-it["w"] * it["h"], -it["w"])),
        sorted(items, key=lambda it: (-max(it["w"], it["h"]), -min(it["w"], it["h"]))),
        sorted(items, key=lambda it: (-(it["w"] + it["h"]), -it["h"])),
        sorted(items, key=lambda it: (it["pattern"]["product"], -it["w"], -it["h"])),
    ]
    heuristics = ("bl", "bssf", "blsf", "baf", "col", "cp")
    for ordered in orderings:
        for heur in heuristics:
            res_m = _maxrects_run(ordered, usable_w, gap, allow_90_global, heur)
            if res_m:
                candidates.append(_gravity_compact(res_m[1], gap))

    # 3. Deterministic randomized restarts around best area/width orderings for extra density
    rng = random.Random(1337)
    base_ord = sorted(items, key=lambda it: (-it["w"] * it["h"], -it["w"]))
    for trial in range(18):
        cand_ord = list(base_ord)
        if len(cand_ord) > 3:
            swaps = max(2, len(cand_ord) // 4)
            for _ in range(swaps):
                i, j = rng.sample(range(len(cand_ord)), 2)
                cand_ord[i], cand_ord[j] = cand_ord[j], cand_ord[i]
        heur = ("bssf", "baf", "cp", "bl")[trial % 4]
        res_r = _maxrects_run(cand_ord, usable_w, gap, allow_90_global, heur)
        if res_r:
            candidates.append(_gravity_compact(res_r[1], gap))

    best_max_x, best_rects = min(candidates, key=lambda c: c[0])

    placed: List[Dict[str, Any]] = []
    for px, py, rw, rh, ang, item in best_rects:
        if item["bulk_spec"] is not None:
            placed.extend(unpack_bulk_block(item["bulk_spec"], px, py, float(ang)))
        else:
            placed.append({
                "pattern": item["pattern"],
                "xCm": round(max(0.0, px), 2),
                "yCm": round(max(0.0, py), 2),
                "angle": ang,
                "areaCm2": round(item["area"], 2),
            })

    marker_len_cm = round(max(0.0, best_max_x), 2) if placed else 0.0
    true_area = sum(p["areaCm2"] for p in placed)
    util = min(99.5, (true_area / max(1.0, marker_len_cm * float(roll_width_cm))) * 100.0) if placed else 0.0
    waste = max(0.0, 100.0 - util) if placed else 0.0

    return {
        "mode": mode,
        "groupKey": group_key,
        "label": ctx["label"],
        "rollWidthCm": roll_width_cm,
        "usableW": usable_w,
        "selvageCm": selvage_cm,
        "placed": placed,
        "markerLengthCm": marker_len_cm,
        "totalRollLengthCm": round(marker_len_cm * ctx["layers"], 2),
        "layers": ctx["layers"],
        "setsSummary": ctx["sets_summary"],
        "unitsCut": ctx["units_cut"],
        "trueAreaCm2": round(true_area, 2),
        "utilization": round(util, 2),
        "waste": round(waste, 2),
        "unfitCount": ctx["unfit_count"],
        "engine": "RectPack Guillotine · Snap",
    }
