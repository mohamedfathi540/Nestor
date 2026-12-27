import hashlib
import json
import logging
import math
import os
import random
import signal
import subprocess
import tempfile
import threading
import time
from collections import Counter
from concurrent.futures import ThreadPoolExecutor, as_completed
from glob import glob
from typing import Any, Dict, List, Optional, Tuple

from shapely.affinity import translate
from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry.polygon import orient
from shapely.ops import unary_union

from .config import get_settings
from .database import get_best_nest_cache, list_saved_nests, upsert_best_nest_cache

logger = logging.getLogger("nestor.sparrow")


def is_sparrow_available() -> bool:
    """Return True if the configured Sparrow CLI binary exists and is executable."""
    bin_path = get_settings().SPARROW_BIN
    if not bin_path or not isinstance(bin_path, str):
        return False
    resolved = os.path.realpath(bin_path)
    return os.path.isfile(resolved) and os.access(resolved, os.X_OK)


def calc_order_layers(order_item: Dict[str, Any]) -> Tuple[int, int, int]:
    """Return (layers, units_cut, sets_per_layer) using Nestor's exact layer logic."""
    sets = max(1, int(order_item.get("setsPerLayer", 1)))
    if order_item.get("layerMode") == "manual":
        layers = max(1, int(order_item.get("manualLayers", 1)))
        return layers, layers * sets, sets
    target = max(0, int(order_item.get("targetUnits", 0)))
    layers = math.ceil(target / sets) if target > 0 else 0
    return layers, layers * sets, sets


def resolve_group_context(
    patterns: List[Dict[str, Any]],
    order_items: List[Dict[str, Any]],
    mode: str,
    group_key: str,
    roll_width_cm: float,
    selvage_cm: float,
    allow_90_global: bool = False,
) -> Dict[str, Any]:
    """Resolve matching patterns, active orders, layers, and summary metadata."""
    usable_w = max(10.0, float(roll_width_cm) - 2.0 * float(selvage_cm))
    ord_map = {o["product"]: o for o in order_items}

    if mode == "product":
        if group_key == "__ALL__":
            active_orders = [o for o in order_items if calc_order_layers(o)[0] > 0]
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
        active_orders = [o for o in order_items if o["product"] in pset and calc_order_layers(o)[0] > 0]
        label = group_key

    layers = 0
    units_cut = 0
    sets_parts = []
    for o in active_orders:
        l, u, s = calc_order_layers(o)
        layers = max(layers, l)
        units_cut += u
        sets_parts.append(f"{o['product']}: {s}/lay")
    sets_summary = (
        f"{calc_order_layers(active_orders[0])[2]} sets/lay"
        if len(active_orders) == 1
        else (" · ".join(sets_parts) or "0 sets/lay")
    )

    def _fits(p: Dict[str, Any]) -> bool:
        h = float(p["heightCm"])
        w = float(p["widthCm"])
        if allow_90_global:
            return min(w, h) <= usable_w
        return h <= usable_w

    unfit_count = sum(1 for p in matching if not _fits(p))

    return {
        "usable_w": usable_w,
        "ord_map": ord_map,
        "active_orders": active_orders,
        "matching": matching,
        "label": label,
        "layers": layers,
        "units_cut": units_cut,
        "sets_summary": sets_summary,
        "unfit_count": unfit_count,
    }


def _dedupe_points(pts: List[Tuple[float, float]], eps: float = 1e-5) -> List[List[float]]:
    out: List[List[float]] = []
    for x, y in pts:
        if not out or math.hypot(x - out[-1][0], y - out[-1][1]) > eps:
            out.append([round(float(x), 4), round(float(y), 4)])
    while len(out) > 1 and math.hypot(out[0][0] - out[-1][0], out[0][1] - out[-1][1]) <= eps:
        out.pop()
    return out


def pattern_to_ccw_polygon(
    poly: Optional[List[List[float]]],
    w_cm: float,
    h_cm: float,
    true_poly: bool = True,
) -> Tuple[List[List[float]], float]:
    """Convert normalized pattern polygon to valid CCW simple polygon vertices in cm and area.

    Always re-normalizes the polygon to its exact [0, 1] x [0, 1] bounding box so smoothing
    or rounding margins can never shrink a piece below its exact widthCm x heightCm.
    """
    rect = [[0.0, 0.0], [round(w_cm, 4), 0.0], [round(w_cm, 4), round(h_cm, 4)], [0.0, round(h_cm, 4)]]
    if not true_poly or not poly or len(poly) < 3:
        return rect, float(w_cm * h_cm)

    xs = [float(p[0]) for p in poly]
    ys = [float(p[1]) for p in poly]
    min_x, max_x = min(xs), max(xs)
    min_y, max_y = min(ys), max(ys)
    span_x = max_x - min_x
    span_y = max_y - min_y
    if span_x <= 1e-6 or span_y <= 1e-6:
        return rect, float(w_cm * h_cm)

    raw_pts = [(((float(nx) - min_x) / span_x) * w_cm, ((float(ny) - min_y) / span_y) * h_cm) for nx, ny in poly]
    cleaned = _dedupe_points(raw_pts)
    if len(cleaned) < 3:
        return rect, float(w_cm * h_cm)

    geom = Polygon(cleaned)
    if not geom.is_valid or geom.is_empty:
        geom = geom.buffer(0)
    if isinstance(geom, MultiPolygon):
        geom = max(geom.geoms, key=lambda g: g.area, default=Polygon())
    if geom.is_empty or geom.area <= 1e-4 or not isinstance(geom, Polygon):
        return rect, float(w_cm * h_cm)

    geom = orient(geom, sign=1.0)
    coords = list(geom.exterior.coords)[:-1]
    verts = _dedupe_points([(c[0], c[1]) for c in coords])
    if len(verts) < 3:
        return rect, float(w_cm * h_cm)
    return verts, float(abs(geom.area))


def _allowed_angles_for_pattern(
    pattern: Dict[str, Any],
    allow_180_global: bool,
    allow_90_global: bool,
) -> List[float]:
    can_flip = bool(pattern.get("pairOpposite", False) or (allow_180_global and pattern.get("allow180", True)))
    if can_flip:
        return [0.0, 90.0, 180.0, 270.0] if allow_90_global else [0.0, 180.0]
    return [0.0, 90.0] if allow_90_global else [0.0]


def split_bulk_counts(total_count: int, requested_blocks: int = 2) -> List[int]:
    """Split `total_count` pieces evenly across up to `requested_blocks` blocks (each >= 2 pieces when possible)."""
    if total_count < 2:
        return [total_count]
    max_blocks = max(1, total_count // 2)
    k = max(1, min(int(requested_blocks or 1), max_blocks))
    base = total_count // k
    rem = total_count % k
    return [base + (1 if i < rem else 0) for i in range(k)]


def _binary_search_min_dy(top_g: Polygon, bot_g: Polygon, dx: float, gap: float) -> float:
    """Find smallest vertical offset dy >= 0 so top_g and translate(bot_g, dx, dy) stay >= gap apart."""
    lo = 0.0
    hi = max(0.1, float(top_g.bounds[3] - bot_g.bounds[1]) + gap + 0.5)
    for _ in range(18):
        mid = 0.5 * (lo + hi)
        cand = translate(bot_g, xoff=dx, yoff=mid)
        if top_g.distance(cand) >= gap - 1e-4:
            hi = mid
        else:
            lo = mid
    return hi


def _binary_search_min_dx(left_g: Polygon, right_g: Polygon, dy: float, gap: float) -> float:
    """Find smallest horizontal offset dx >= 0 so left_g and translate(right_g, dx, dy) stay >= gap apart."""
    lo = 0.0
    hi = max(0.1, float(left_g.bounds[2] - right_g.bounds[0]) + gap + 0.5)
    for _ in range(18):
        mid = 0.5 * (lo + hi)
        cand = translate(right_g, xoff=mid, yoff=dy)
        if left_g.distance(cand) >= gap - 1e-4:
            hi = mid
        else:
            lo = mid
    return hi


def _build_bulk_hull_verts(
    offsets: List[Tuple[float, float, int]],
    p0: Polygon,
    p180: Polygon,
    bw: float,
    bh: float,
) -> List[List[float]]:
    """Compute a valid CCW convex hull polygon containing all pieces in the bulk block."""
    rect = [[0.0, 0.0], [bw, 0.0], [bw, bh], [0.0, bh]]
    if not offsets:
        return rect
    placed_polys = [
        translate(p180 if ang == 180 else p0, xoff=lx, yoff=ly)
        for lx, ly, ang in offsets
    ]
    hull = unary_union(placed_polys).convex_hull
    if not isinstance(hull, Polygon) or hull.is_empty or not hull.is_valid:
        return rect
    hull = orient(hull, sign=1.0)
    coords = _dedupe_points([(c[0], c[1]) for c in list(hull.exterior.coords)[:-1]])
    if len(coords) < 3:
        return rect
    # Only use hull if it meaningfully trims area vs full rectangle
    if abs(hull.area) >= 0.985 * (bw * bh):
        return rect
    return coords


def build_bulk_block_spec(
    pattern: Dict[str, Any],
    count: int,
    single_area: float,
    usable_w: float,
    spacing_cm: float,
    true_poly: bool = True,
    allow_180: bool = True,
) -> Dict[str, Any]:
    """Pack `count` copies of `pattern` into one tight bulk block fitting `usable_w`.

    When `true_poly` is enabled, interlocks curved/irregular shapes (including 180° flips
    when `allow_180` is True) instead of locking them into a rigid 0°-only rectangular grid.
    """
    w = float(pattern["widthCm"])
    h = float(pattern["heightCm"])
    gap = max(0.0, float(spacing_cm))
    safe_usable_w = max(h, usable_w - 0.05)

    # 1. Baseline rigid 0°-only rectangular grid
    max_rows = max(1, int(math.floor((safe_usable_w + gap + 1e-6) / max(0.1, h + gap))))
    cols = max(1, int(math.ceil(count / max_rows)))
    rows = max(1, int(math.ceil(count / cols)))
    best_bw = round(cols * w + (cols - 1) * gap, 4)
    best_bh = round(rows * h + (rows - 1) * gap, 4)
    best_offsets: List[Tuple[float, float, int]] = []
    for idx in range(count):
        c = idx // rows
        r = idx % rows
        best_offsets.append((c * (w + gap), r * (h + gap), 0))
    best_area = best_bw * best_bh

    verts0, _ = pattern_to_ccw_polygon(pattern.get("poly"), w, h, true_poly=true_poly)
    p0 = Polygon(verts0).buffer(0)
    verts180 = [[w - x, h - y] for x, y in verts0]
    p180 = Polygon(verts180).buffer(0)

    # Only run polygon interlocking when shape isn't already a near-perfect rectangle
    is_non_rect = true_poly and count >= 2 and isinstance(p0, Polygon) and not p0.is_empty and (single_area < 0.96 * w * h)

    if is_non_rect:
        angle_pairs = [((180, p180), (0, p0)), ((0, p0), (180, p180)), ((0, p0), (0, p0))] if allow_180 else [((0, p0), (0, p0))]

        def _consider_candidate(raw_offsets: List[Tuple[float, float, int]]) -> None:
            nonlocal best_bw, best_bh, best_offsets, best_area
            if len(raw_offsets) != count:
                return
            min_x = min(lx for lx, _, _ in raw_offsets)
            min_y = min(ly for _, ly, _ in raw_offsets)
            norm = [(round(lx - min_x, 4), round(ly - min_y, 4), ang) for lx, ly, ang in raw_offsets]
            cand_bw = round(max(lx + w for lx, _, _ in norm), 4)
            cand_bh = round(max(ly + h for _, ly, _ in norm), 4)
            if cand_bh > safe_usable_w + 1e-4:
                return
            cand_area = cand_bw * cand_bh
            if cand_area < best_area - 1e-2 or (abs(cand_area - best_area) <= 1e-2 and cand_bw < best_bw):
                best_area = cand_area
                best_bw = cand_bw
                best_bh = cand_bh
                best_offsets = norm

        # 2. Candidate A: Vertical Interlocked Pairs (curve-to-curve stacked vertically)
        best_vpair = None
        for (ang_a, pa), (ang_b, pb) in angle_pairs:
            for step in range(-10, 11):
                dx = (step / 20.0) * w
                dy = _binary_search_min_dy(pa, pb, dx, gap)
                minx = min(0.0, dx)
                maxx = max(w, dx + w)
                pw = maxx - minx
                ph = max(h, dy + h)
                if ph > safe_usable_w + 1e-4:
                    continue
                eff = (2.0 * single_area) / max(1e-6, pw * ph)
                if best_vpair is None or eff > best_vpair[0]:
                    best_vpair = (eff, pw, ph, dx - minx, -minx, dy, ang_a, ang_b, pa, pb)

        if best_vpair is not None:
            _, pw, ph, bx_off, ax_off, dy_ab, ang_a, ang_b, pa, pb = best_vpair
            pair_geom = unary_union([translate(pa, xoff=ax_off, yoff=0.0), translate(pb, xoff=bx_off, yoff=dy_ab)])
            # Exact vertical pitch between consecutive stacked pairs
            step_y = _binary_search_min_dy(pair_geom, pair_geom, 0.0, gap)
            # Exact horizontal pitch between side-by-side columns of pairs
            step_x = _binary_search_min_dx(pair_geom, pair_geom, 0.0, gap)
            n_pairs = math.ceil(count / 2)
            max_pair_rows = max(1, 1 + int(math.floor((safe_usable_w - ph + 1e-6) / max(0.1, step_y))))
            p_cols = max(1, int(math.ceil(n_pairs / max_pair_rows)))
            p_rows = max(1, int(math.ceil(n_pairs / p_cols)))
            cand_offs: List[Tuple[float, float, int]] = []
            for p_idx in range(n_pairs):
                c = p_idx // p_rows
                r = p_idx % p_rows
                ox = c * step_x
                oy = r * step_y
                cand_offs.append((ox + ax_off, oy, ang_a))
                if len(cand_offs) < count:
                    cand_offs.append((ox + bx_off, oy + dy_ab, ang_b))
            _consider_candidate(cand_offs)

        # 3. Candidate B: Horizontal Interlocked Pairs (curve-to-curve side-by-side)
        best_hpair = None
        for (ang_a, pa), (ang_b, pb) in angle_pairs:
            for step in range(-10, 11):
                dy = (step / 20.0) * h
                dx = _binary_search_min_dx(pa, pb, dy, gap)
                miny = min(0.0, dy)
                maxy = max(h, dy + h)
                pw = max(w, dx + w)
                ph = maxy - miny
                if ph > safe_usable_w + 1e-4:
                    continue
                eff = (2.0 * single_area) / max(1e-6, pw * ph)
                if best_hpair is None or eff > best_hpair[0]:
                    best_hpair = (eff, pw, ph, dx, -miny, dy - miny, ang_a, ang_b, pa, pb)

        if best_hpair is not None:
            _, pw, ph, dx_ab, ay_off, by_off, ang_a, ang_b, pa, pb = best_hpair
            pair_geom = unary_union([translate(pa, xoff=0.0, yoff=ay_off), translate(pb, xoff=dx_ab, yoff=by_off)])
            step_y = _binary_search_min_dy(pair_geom, pair_geom, 0.0, gap)
            step_x = _binary_search_min_dx(pair_geom, pair_geom, 0.0, gap)
            n_pairs = math.ceil(count / 2)
            max_pair_rows = max(1, 1 + int(math.floor((safe_usable_w - ph + 1e-6) / max(0.1, step_y))))
            p_cols = max(1, int(math.ceil(n_pairs / max_pair_rows)))
            p_rows = max(1, int(math.ceil(n_pairs / p_cols)))
            cand_offs = []
            for p_idx in range(n_pairs):
                c = p_idx // p_rows
                r = p_idx % p_rows
                ox = c * step_x
                oy = r * step_y
                cand_offs.append((ox, oy + ay_off, ang_a))
                if len(cand_offs) < count:
                    cand_offs.append((ox + dx_ab, oy + by_off, ang_b))
            _consider_candidate(cand_offs)

    hull_verts = _build_bulk_hull_verts(best_offsets, p0, p180, best_bw, best_bh) if is_non_rect else [
        [0.0, 0.0], [best_bw, 0.0], [best_bw, best_bh], [0.0, best_bh]
    ]

    return {
        "source_pattern": pattern,
        "count": count,
        "single_area": single_area,
        "w": w,
        "h": h,
        "rows": rows,
        "cols": cols,
        "block_w": best_bw,
        "block_h": best_bh,
        "offsets": best_offsets,
        "hull_verts": hull_verts,
    }


def unpack_bulk_block(
    spec: Dict[str, Any],
    bx: float,
    by: float,
    angle_deg: float,
) -> List[Dict[str, Any]]:
    """Expand a placed bulk macro-block at (bx, by, angle_deg) back into individual pieces."""
    ang = _normalize_angle_deg(angle_deg)
    w = spec["w"]
    h = spec["h"]
    bw = spec["block_w"]
    bh = spec["block_h"]
    src = spec["source_pattern"]
    single_area = round(float(spec["single_area"]), 2)
    out: List[Dict[str, Any]] = []
    for entry in spec["offsets"]:
        if len(entry) >= 3:
            lx, ly, local_ang = float(entry[0]), float(entry[1]), int(entry[2])
        else:
            lx, ly, local_ang = float(entry[0]), float(entry[1]), 0

        if ang == 180.0:
            px = bx + (bw - lx - w)
            py = by + (bh - ly - h)
            p_ang = (local_ang + 180) % 360
        elif ang == 90.0:
            px = bx + (bh - ly - h)
            py = by + lx
            p_ang = (local_ang + 90) % 360
        elif ang == 270.0:
            px = bx + ly
            py = by + (bw - lx - w)
            p_ang = (local_ang + 270) % 360
        else:
            px = bx + lx
            py = by + ly
            p_ang = local_ang % 360
        out.append({
            "pattern": src,
            "xCm": round(max(0.0, px), 2),
            "yCm": round(max(0.0, py), 2),
            "angle": p_ang,
            "areaCm2": single_area,
        })
    return out


def build_sparrow_instance(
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
) -> Tuple[Dict[str, Any], Dict[int, Dict[str, Any]]]:
    """Build a jagua-rs 1.0 / Sparrow JSON strip-packing instance and item metadata map."""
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

    items: List[Dict[str, Any]] = []
    item_map: Dict[int, Dict[str, Any]] = {}

    for p in matching:
        o = ord_map.get(p["product"])
        if not o:
            continue
        l, _, s = calc_order_layers(o)
        if l <= 0:
            continue

        w_cm = float(p["widthCm"])
        h_cm = float(p["heightCm"])
        angles = _allowed_angles_for_pattern(p, allow_180_global, allow_90_global)

        # Filter angles that exceed usable strip height
        valid_angles = []
        for ang in angles:
            eff_h = w_cm if ang in (90.0, 270.0) else h_cm
            if eff_h <= usable_w + 1e-6:
                valid_angles.append(ang)
        if not valid_angles:
            continue

        demand = s * max(1, int(p.get("qtyPerUnit", 1)))
        if demand <= 0:
            continue

        verts, area_cm2 = pattern_to_ccw_polygon(p.get("poly"), w_cm, h_cm, true_poly=true_poly)
        item_id = len(items)

        if bool(o.get("bulkTogether", False)) and demand >= 2 and h_cm <= usable_w + 1e-6:
            req_blocks = max(1, int(o.get("bulkBlocks", 2) or 2))
            sub_counts = split_bulk_counts(demand, req_blocks)
            # Group identical block sizes into one Sparrow item with demand = multiplicity
            grouped_counts: Dict[int, int] = {}
            for sc in sub_counts:
                grouped_counts[sc] = grouped_counts.get(sc, 0) + 1
            can_flip_bulk = bool(p.get("pairOpposite", False) or (allow_180_global and p.get("allow180", True)))
            for sub_cnt, block_demand in grouped_counts.items():
                bulk_spec = build_bulk_block_spec(
                    p, sub_cnt, area_cm2, usable_w, spacing_cm,
                    true_poly=true_poly, allow_180=can_flip_bulk,
                )
                bw = bulk_spec["block_w"]
                bh = bulk_spec["block_h"]
                bulk_angles = []
                for ang in valid_angles:
                    eff_h = bw if ang in (90.0, 270.0) else bh
                    if eff_h <= usable_w + 1e-6:
                        bulk_angles.append(ang)
                if not bulk_angles:
                    bulk_angles = [0.0]
                block_verts = bulk_spec.get("hull_verts") or [[0.0, 0.0], [bw, 0.0], [bw, bh], [0.0, bh]]
                block_pattern = {**p, "widthCm": bw, "heightCm": bh}
                sub_item_id = len(items)
                items.append({
                    "id": sub_item_id,
                    "demand": block_demand,
                    "orientation": {
                        "rotation": {
                            "mode": "discrete",
                            "angles": bulk_angles,
                        }
                    },
                    "shape": {
                        "type": "simple_polygon",
                        "data": block_verts,
                    },
                })
                item_map[sub_item_id] = {
                    "pattern": block_pattern,
                    "vertices": block_verts,
                    "area": area_cm2 * sub_cnt,
                    "bulk_meta": bulk_spec,
                }
            continue

        if allow_mirror_global and true_poly and demand >= 2:
            raw_mir = [[round(w_cm - x, 4), y] for x, y in reversed(verts)]
            g_orig = Polygon(verts).buffer(0)
            g_mir = Polygon(raw_mir).buffer(0)
            is_asymmetric = (
                isinstance(g_orig, Polygon)
                and isinstance(g_mir, Polygon)
                and not g_mir.is_empty
                and g_orig.symmetric_difference(g_mir).area > 0.03 * max(1.0, area_cm2)
            )
            if is_asymmetric:
                g_mir = orient(g_mir, sign=1.0)
                mir_verts = _dedupe_points([(c[0], c[1]) for c in list(g_mir.exterior.coords)[:-1]])
                if len(mir_verts) >= 3:
                    norm_demand = math.ceil(demand / 2)
                    mir_demand = demand - norm_demand
                    id_norm = len(items)
                    items.append({
                        "id": id_norm,
                        "demand": norm_demand,
                        "orientation": {
                            "rotation": {
                                "mode": "discrete",
                                "angles": valid_angles,
                            }
                        },
                        "shape": {
                            "type": "simple_polygon",
                            "data": verts,
                        },
                    })
                    item_map[id_norm] = {
                        "pattern": p,
                        "vertices": verts,
                        "area": area_cm2,
                        "mirror": False,
                    }
                    id_mir = len(items)
                    items.append({
                        "id": id_mir,
                        "demand": mir_demand,
                        "orientation": {
                            "rotation": {
                                "mode": "discrete",
                                "angles": valid_angles,
                            }
                        },
                        "shape": {
                            "type": "simple_polygon",
                            "data": mir_verts,
                        },
                    })
                    item_map[id_mir] = {
                        "pattern": p,
                        "vertices": mir_verts,
                        "area": area_cm2,
                        "mirror": True,
                    }
                    continue

        items.append({
            "id": item_id,
            "demand": demand,
            "orientation": {
                "rotation": {
                    "mode": "discrete",
                    "angles": valid_angles,
                }
            },
            "shape": {
                "type": "simple_polygon",
                "data": verts,
            },
        })
        item_map[item_id] = {
            "pattern": p,
            "vertices": verts,
            "area": area_cm2,
            "mirror": False,
        }

    min_sep = round(max(0.0, float(spacing_cm)), 4)
    # jagua-rs enforces min_item_separation against both top and bottom strip walls,
    # so pad strip_height by 2*min_sep to preserve the exact usable_w interior.
    instance_dict = {
        "name": "nestor",
        "strip_height": round(usable_w + 2.0 * min_sep, 4),
        "min_item_separation": min_sep,
        "items": items,
    }
    return instance_dict, item_map


def _normalize_angle_deg(raw_angle: float) -> float:
    ang = float(raw_angle) % 360.0
    for snap in (0.0, 90.0, 180.0, 270.0, 360.0):
        if abs(ang - snap) < 1e-3:
            ang = 0.0 if snap == 360.0 else snap
            break
    return ang


def _transform_vertices(
    verts: List[List[float]],
    angle_deg: float,
    tx: float,
    ty: float,
) -> List[Tuple[float, float]]:
    rad = math.radians(angle_deg)
    c = math.cos(rad)
    s = math.sin(rad)
    return [(x * c - y * s + tx, x * s + y * c + ty) for x, y in verts]


def parse_sparrow_solution(
    solution_data: Dict[str, Any],
    item_map: Dict[int, Dict[str, Any]],
    *,
    mode: str,
    group_key: str,
    label: str,
    roll_width_cm: float,
    usable_w: float,
    selvage_cm: float,
    layers: int,
    sets_summary: str,
    units_cut: int,
    unfit_count: int = 0,
) -> Dict[str, Any]:
    """Convert Sparrow's solution JSON into Nestor's exact placement & KPI schema."""
    sol = solution_data.get("solution") or {}
    layout = sol.get("layout") or {}
    placed_items = layout.get("placed_items") or []
    wall_pad_y = float(solution_data.get("min_item_separation") or 0.0)

    raw_entries: List[Dict[str, Any]] = []
    min_x_cm = 0.0
    min_y_cm = 0.0
    max_right_x = 0.0

    for pl in placed_items:
        item_id = int(pl["item_id"])
        meta = item_map.get(item_id)
        if not meta:
            continue
        pattern = meta["pattern"]
        verts = meta["vertices"]
        area_cm2 = float(meta["area"])
        w_cm = float(pattern["widthCm"])
        h_cm = float(pattern["heightCm"])

        tf = pl.get("transformation") or {}
        raw_rot = float(tf.get("rotation", 0.0))
        trans = tf.get("translation") or [0.0, 0.0]
        tx, ty = float(trans[0]), float(trans[1])

        angle_deg = _normalize_angle_deg(raw_rot)
        placed_pts = _transform_vertices(verts, raw_rot, tx, ty)
        poly_min_x = min(pt[0] for pt in placed_pts)
        poly_min_y = min(pt[1] for pt in placed_pts)
        poly_max_x = max(pt[0] for pt in placed_pts)
        max_right_x = max(max_right_x, poly_max_x)

        # Align xCm/yCm with frontend transformPoly() convention so SVG/DXF vertices match Sparrow exactly
        if angle_deg == 0.0:
            x_cm, y_cm = tx, ty
        elif angle_deg == 90.0:
            x_cm, y_cm = tx - h_cm, ty
        elif angle_deg == 180.0:
            x_cm, y_cm = tx - w_cm, ty - h_cm
        elif angle_deg == 270.0:
            x_cm, y_cm = tx, ty - w_cm
        else:
            x_cm, y_cm = poly_min_x, poly_min_y

        # Remove the top wall min_item_separation padding added to strip_height
        y_cm -= wall_pad_y
        poly_min_y -= wall_pad_y

        min_x_cm = min(min_x_cm, poly_min_x)
        min_y_cm = min(min_y_cm, poly_min_y)
        raw_entries.append({
            "pattern": pattern,
            "x_cm": x_cm,
            "y_cm": y_cm,
            "angle": angle_deg,
            "mirror": bool(meta.get("mirror", False)),
            "area": area_cm2,
            "bulk_meta": meta.get("bulk_meta"),
        })

    # Preserve exact relative spacing if any pattern polygon had non-zero local margin
    shift_x = -min_x_cm if min_x_cm < 0.0 else 0.0
    shift_y = -min_y_cm if min_y_cm < 0.0 else 0.0

    placed: List[Dict[str, Any]] = []
    for ent in raw_entries:
        x_val = round(ent["x_cm"] + shift_x, 2)
        y_val = round(ent["y_cm"] + shift_y, 2)
        if ent.get("bulk_meta"):
            placed.extend(unpack_bulk_block(ent["bulk_meta"], max(0.0, x_val), max(0.0, y_val), ent["angle"]))
            continue
        ang_val = round(ent["angle"], 2)
        if ang_val == int(ang_val):
            ang_val = int(ang_val)
        placed.append({
            "pattern": ent["pattern"],
            "xCm": x_val,
            "yCm": y_val,
            "angle": ang_val,
            "mirror": bool(ent.get("mirror", False)),
            "areaCm2": round(ent["area"], 2),
        })

    marker_len_cm = max(0.0, max_right_x + shift_x) if placed else 0.0
    true_area = sum(p["areaCm2"] for p in placed)
    util = min(99.5, (true_area / max(1.0, marker_len_cm * float(roll_width_cm))) * 100.0) if placed else 0.0
    waste = max(0.0, 100.0 - util) if placed else 0.0

    return {
        "mode": mode,
        "groupKey": group_key,
        "label": label,
        "rollWidthCm": roll_width_cm,
        "usableW": usable_w,
        "selvageCm": selvage_cm,
        "placed": placed,
        "markerLengthCm": round(marker_len_cm, 2),
        "totalRollLengthCm": round(marker_len_cm * layers, 2),
        "layers": layers,
        "setsSummary": sets_summary,
        "unitsCut": units_cut,
        "trueAreaCm2": round(true_area, 2),
        "utilization": round(util, 2),
        "waste": round(waste, 2),
        "unfitCount": unfit_count,
        "engine": "Sparrow (jagua-rs Continuous)",
    }


def compute_sparrow_instance_hash(instance_dict: Dict[str, Any]) -> str:
    """Deterministic SHA-256 fingerprint of a Sparrow strip-packing instance."""
    canonical = json.dumps(instance_dict, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def _expected_piece_signature(item_map: Dict[int, Dict[str, Any]], items: List[Dict[str, Any]]) -> Counter:
    """Multiset of (pattern_id, round(w,1), round(h,1)) expected in the final unpacked layout."""
    sig: Counter = Counter()
    for it in items:
        meta = item_map.get(int(it["id"]))
        if not meta:
            continue
        dem = int(it.get("demand", 0))
        bulk = meta.get("bulk_meta")
        if bulk:
            src = bulk["source_pattern"]
            sig[(str(src["id"]), round(float(src["widthCm"]), 1), round(float(src["heightCm"]), 1))] += dem * int(bulk["count"])
        else:
            p = meta["pattern"]
            sig[(str(p["id"]), round(float(p["widthCm"]), 1), round(float(p["heightCm"]), 1))] += dem
    return sig


def _find_best_matching_saved_result(
    user_id: int,
    roll_width_cm: float,
    selvage_cm: float,
    expected_sig: Counter,
    expected_count: int,
) -> Optional[Dict[str, Any]]:
    """Find the shortest Saved Nesting Result for this user that matches the exact roll & parts."""
    if not expected_count:
        return None
    try:
        saved_items = list_saved_nests(user_id)
    except Exception:
        return None

    best_res: Optional[Dict[str, Any]] = None
    best_len = float("inf")
    best_name = ""
    for rec in saved_items:
        r = rec.get("result")
        if not isinstance(r, dict):
            continue
        placed = r.get("placed")
        if not isinstance(placed, list) or len(placed) != expected_count:
            continue
        if abs(float(r.get("rollWidthCm") or 0.0) - float(roll_width_cm)) > 0.05:
            continue
        if abs(float(r.get("selvageCm") or 0.0) - float(selvage_cm)) > 0.05:
            continue
        sig: Counter = Counter()
        for pl in placed:
            pat = pl.get("pattern") or {}
            sig[(str(pat.get("id", "")), round(float(pat.get("widthCm") or 0.0), 1), round(float(pat.get("heightCm") or 0.0), 1))] += 1
        if sig != expected_sig:
            continue
        mlen = float(r.get("markerLengthCm") or 1e9)
        if mlen > 0.0 and mlen < best_len:
            best_len = mlen
            best_res = r
            best_name = str(rec.get("name") or "Saved")

    if best_res is not None:
        return {**best_res, "_savedName": best_name}
    return None


def _rehydrate_cached_result(
    cached_res: Dict[str, Any],
    *,
    mode: str,
    group_key: str,
    label: str,
    roll_width_cm: float,
    usable_w: float,
    selvage_cm: float,
    layers: int,
    sets_summary: str,
    units_cut: int,
    unfit_count: int,
    engine_label: str,
    rng_seed: Optional[int] = None,
) -> Dict[str, Any]:
    marker_len = float(cached_res.get("markerLengthCm") or 0.0)
    out = {
        **cached_res,
        "mode": mode,
        "groupKey": group_key,
        "label": label,
        "rollWidthCm": roll_width_cm,
        "usableW": usable_w,
        "selvageCm": selvage_cm,
        "layers": layers,
        "totalRollLengthCm": round(marker_len * layers, 2),
        "setsSummary": sets_summary,
        "unitsCut": units_cut,
        "unfitCount": unfit_count,
        "engine": engine_label,
    }
    if rng_seed is not None:
        out["rngSeed"] = int(rng_seed)
    out.pop("_savedName", None)
    return out


def run_sparrow_subprocess(
    instance_dict: Dict[str, Any],
    time_limit_sec: int,
    cancel_event: Optional[threading.Event] = None,
    workers: Optional[int] = None,
    rng_seed: Optional[int] = None,
    warm_start_solution: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Execute the compiled Sparrow binary in an isolated temp directory and return its solution JSON."""
    settings = get_settings()
    sparrow_bin = os.path.realpath(settings.SPARROW_BIN)
    if not (os.path.isfile(sparrow_bin) and os.access(sparrow_bin, os.X_OK)):
        raise FileNotFoundError("Sparrow binary is not available or not executable")

    clamped_time = max(2, min(int(settings.SPARROW_MAX_TIME_SEC), int(time_limit_sec)))
    inst_name = str(instance_dict.get("name") or "nestor")
    effective_seed = int(rng_seed) if rng_seed is not None else random.randint(1, 2_147_483_647)

    with tempfile.TemporaryDirectory(prefix="nestor_sparrow_") as tmpdir:
        if warm_start_solution is not None:
            in_path = os.path.join(tmpdir, "warm_start.json")
            with open(in_path, "w", encoding="utf-8") as fh:
                json.dump(warm_start_solution, fh)
        else:
            in_path = os.path.join(tmpdir, "instance.json")
            with open(in_path, "w", encoding="utf-8") as fh:
                json.dump(instance_dict, fh)

        stdout_path = os.path.join(tmpdir, "sparrow_stdout.log")
        stderr_path = os.path.join(tmpdir, "sparrow_stderr.log")
        cmd = [sparrow_bin, "-i", in_path, "-t", str(clamped_time), "-s", str(effective_seed)]
        if workers is not None and int(workers) >= 1:
            cmd.extend(["--workers", str(int(workers))])

        cancelled = False
        deadline = time.monotonic() + clamped_time + 30.0
        with open(stdout_path, "w", encoding="utf-8") as out_fh, open(
            stderr_path, "w", encoding="utf-8"
        ) as err_fh:
            proc = subprocess.Popen(
                cmd,
                cwd=tmpdir,
                stdout=out_fh,
                stderr=err_fh,
            )
            try:
                while proc.poll() is None:
                    if cancel_event is not None and cancel_event.is_set():
                        cancelled = True
                        try:
                            proc.send_signal(signal.SIGINT)
                        except ProcessLookupError:
                            break
                        try:
                            proc.wait(timeout=2.0)
                        except subprocess.TimeoutExpired:
                            proc.terminate()
                            try:
                                proc.wait(timeout=1.0)
                            except subprocess.TimeoutExpired:
                                proc.kill()
                                proc.wait(timeout=1.0)
                        break

                    if time.monotonic() > deadline:
                        proc.terminate()
                        try:
                            proc.wait(timeout=2.0)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                            proc.wait(timeout=1.0)
                        raise TimeoutError(f"Sparrow exceeded deadline ({clamped_time}s)")

                    time.sleep(0.25)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    proc.wait(timeout=1.0)

        with open(stderr_path, "r", encoding="utf-8", errors="replace") as err_fh:
            stderr = err_fh.read()

        out_dir = os.path.join(tmpdir, "output")
        expected_out = os.path.join(out_dir, f"final_{inst_name}.json")
        sol_path: Optional[str] = None
        if os.path.isfile(expected_out):
            sol_path = expected_out
        else:
            candidates = sorted(glob(os.path.join(out_dir, "final_*.json"))) or sorted(
                glob(os.path.join(out_dir, "*.json"))
            )
            if candidates:
                sol_path = candidates[-1]

        if sol_path and os.path.isfile(sol_path):
            with open(sol_path, "r", encoding="utf-8") as fh:
                return json.load(fh)

        if cancelled:
            return {"solution": {"layout": {"placed_items": []}}}

        err_tail = (stderr or "").strip()[-400:]
        raise RuntimeError(f"Sparrow exited with code {proc.returncode}: {err_tail}")


def nest_batch_sparrow(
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
    time_limit_sec: int = 15,
    parallel_runs: int = 1,
    cancel_event: Optional[threading.Event] = None,
    user_id: Optional[int] = None,
) -> Dict[str, Any]:
    """Run continuous-geometry strip packing via Sparrow with Warm-Start & Best-Known Learning Memory."""
    ctx = resolve_group_context(
        patterns=patterns,
        order_items=order_items,
        mode=mode,
        group_key=group_key,
        roll_width_cm=roll_width_cm,
        selvage_cm=selvage_cm,
        allow_90_global=allow_90_global,
    )
    instance_dict, item_map = build_sparrow_instance(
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
    )

    if not instance_dict["items"] or ctx["layers"] <= 0:
        return {
            "mode": mode,
            "groupKey": group_key,
            "label": ctx["label"],
            "rollWidthCm": roll_width_cm,
            "usableW": ctx["usable_w"],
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
            "engine": "Sparrow (jagua-rs Continuous)",
        }

    # Look up learned best-known layout & Sparrow warm-start solution for this exact problem
    problem_hash = compute_sparrow_instance_hash(instance_dict)
    cached_entry: Optional[Dict[str, Any]] = None
    saved_benchmark: Optional[Dict[str, Any]] = None
    if user_id is not None:
        try:
            cached_entry = get_best_nest_cache(user_id, problem_hash)
        except Exception as exc:
            logger.warning("Failed to read nest_best_cache: %s", exc)
        expected_sig = _expected_piece_signature(item_map, instance_dict["items"])
        expected_count = sum(expected_sig.values())
        saved_benchmark = _find_best_matching_saved_result(
            user_id=user_id,
            roll_width_cm=roll_width_cm,
            selvage_cm=selvage_cm,
            expected_sig=expected_sig,
            expected_count=expected_count,
        )

    warm_sol = cached_entry.get("sparrowSolution") if cached_entry else None
    cpu_total = os.cpu_count() or 2
    max_safe_workers = max(1, min(3, cpu_total - 1))
    effective_runs = max(1, min(int(parallel_runs or 1), max_safe_workers))
    workers_per_proc = max(1, cpu_total // effective_runs)

    def _parse(sol_data: Dict[str, Any], seed_val: int) -> Dict[str, Any]:
        parsed = parse_sparrow_solution(
            solution_data=sol_data,
            item_map=item_map,
            mode=mode,
            group_key=group_key,
            label=ctx["label"],
            roll_width_cm=roll_width_cm,
            usable_w=ctx["usable_w"],
            selvage_cm=selvage_cm,
            layers=ctx["layers"],
            sets_summary=ctx["sets_summary"],
            units_cut=ctx["units_cut"],
            unfit_count=ctx["unfit_count"],
        )
        parsed["rngSeed"] = seed_val
        return parsed

    def _is_strictly_better(cand: Dict[str, Any], baseline: Optional[Dict[str, Any]]) -> bool:
        if not cand or not cand.get("placed"):
            return False
        if not baseline or not baseline.get("placed"):
            return True
        c_cnt = len(cand["placed"])
        b_cnt = len(baseline["placed"])
        if c_cnt != b_cnt:
            return c_cnt > b_cnt
        return float(cand.get("markerLengthCm") or 1e9) < float(baseline.get("markerLengthCm") or 1e9) - 0.01

    best_parsed: Optional[Dict[str, Any]] = None
    best_raw_sol: Optional[Dict[str, Any]] = None
    best_seed: Optional[int] = None
    best_worker_idx = 1
    used_warm_start = False

    if effective_runs <= 1:
        seed = random.randint(1, 2_147_483_647)
        try:
            sol_data = run_sparrow_subprocess(
                instance_dict=instance_dict,
                time_limit_sec=time_limit_sec,
                cancel_event=cancel_event,
                workers=workers_per_proc,
                rng_seed=seed,
                warm_start_solution=warm_sol,
            )
            used_warm_start = warm_sol is not None
        except Exception:
            if warm_sol is None:
                raise
            # Fallback to cold start if warm-start JSON fails for any reason
            sol_data = run_sparrow_subprocess(
                instance_dict=instance_dict,
                time_limit_sec=time_limit_sec,
                cancel_event=cancel_event,
                workers=workers_per_proc,
                rng_seed=seed,
                warm_start_solution=None,
            )
            used_warm_start = False
        best_parsed = _parse(sol_data, seed)
        best_raw_sol = sol_data
        best_seed = seed
    else:
        first_error: Optional[Exception] = None

        def _run_worker(worker_idx: int) -> Tuple[int, int, Dict[str, Any], Dict[str, Any], bool]:
            seed = random.randint(1, 2_147_483_647)
            use_warm = (worker_idx == 1 and warm_sol is not None)
            try:
                sol_data = run_sparrow_subprocess(
                    instance_dict=instance_dict,
                    time_limit_sec=time_limit_sec,
                    cancel_event=cancel_event,
                    workers=workers_per_proc,
                    rng_seed=seed,
                    warm_start_solution=warm_sol if use_warm else None,
                )
            except Exception:
                if not use_warm:
                    raise
                use_warm = False
                sol_data = run_sparrow_subprocess(
                    instance_dict=instance_dict,
                    time_limit_sec=time_limit_sec,
                    cancel_event=cancel_event,
                    workers=workers_per_proc,
                    rng_seed=seed,
                    warm_start_solution=None,
                )
            return worker_idx, seed, sol_data, _parse(sol_data, seed), use_warm

        with ThreadPoolExecutor(max_workers=effective_runs, thread_name_prefix="sparrow") as pool:
            futures = [pool.submit(_run_worker, i + 1) for i in range(effective_runs)]
            for fut in as_completed(futures):
                try:
                    w_idx, seed, raw_sol, parsed, was_warm = fut.result()
                    if _is_strictly_better(parsed, best_parsed):
                        best_parsed = parsed
                        best_raw_sol = raw_sol
                        best_seed = seed
                        best_worker_idx = w_idx
                        used_warm_start = was_warm
                except Exception as exc:
                    if first_error is None:
                        first_error = exc
                    logger.warning("Parallel Sparrow worker failed: %s", exc)

        if best_parsed is None:
            if first_error is not None:
                raise first_error
            best_parsed = _parse({"solution": {"layout": {"placed_items": []}}}, 0)

    # Compare against learned best-known cache & matching Saved Results (Never-Worse Guarantee)
    prev_best_res: Optional[Dict[str, Any]] = cached_entry["result"] if cached_entry else None
    prev_best_source = "Learned Best"
    if saved_benchmark is not None and _is_strictly_better(saved_benchmark, prev_best_res):
        prev_best_res = saved_benchmark
        prev_best_source = f"Saved: {saved_benchmark.get('_savedName') or 'Benchmark'}"

    if best_parsed and best_parsed.get("placed"):
        if _is_strictly_better(best_parsed, prev_best_res):
            # Learned a new record! Persist to nest_best_cache for future warm-starts
            if user_id is not None:
                try:
                    upsert_best_nest_cache(
                        user_id=user_id,
                        problem_hash=problem_hash,
                        marker_length_cm=float(best_parsed["markerLengthCm"]),
                        placed_count=len(best_parsed["placed"]),
                        rng_seed=best_seed,
                        sparrow_solution=best_raw_sol,
                        result=best_parsed,
                    )
                except Exception as exc:
                    logger.warning("Failed to save nest_best_cache: %s", exc)
            if prev_best_res is not None:
                best_parsed["engine"] = (
                    f"★ New Record (Warm-Start · Seed #{best_worker_idx})"
                    if used_warm_start
                    else f"★ New Record (Seed #{best_worker_idx})"
                )
            elif effective_runs > 1:
                best_parsed["engine"] = f"Sparrow Parallel ({effective_runs}×{time_limit_sec}s · Seed #{best_worker_idx})"
            return best_parsed

        # Previous learned or saved layout is strictly better or equal -> return it!
        if prev_best_res is not None:
            return _rehydrate_cached_result(
                prev_best_res,
                mode=mode,
                group_key=group_key,
                label=ctx["label"],
                roll_width_cm=roll_width_cm,
                usable_w=ctx["usable_w"],
                selvage_cm=selvage_cm,
                layers=ctx["layers"],
                sets_summary=ctx["sets_summary"],
                units_cut=ctx["units_cut"],
                unfit_count=ctx["unfit_count"],
                engine_label=f"★ {prev_best_source} ({float(prev_best_res['markerLengthCm']):.1f} cm)",
                rng_seed=cached_entry.get("rngSeed") if cached_entry else None,
            )

    return best_parsed
