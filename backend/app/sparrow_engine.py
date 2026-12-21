import json
import logging
import math
import os
import signal
import subprocess
import tempfile
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from glob import glob
from typing import Any, Dict, List, Optional, Tuple

from shapely.geometry import MultiPolygon, Polygon
from shapely.geometry.polygon import orient

from .config import get_settings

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


def build_bulk_block_spec(
    pattern: Dict[str, Any],
    count: int,
    single_area: float,
    usable_w: float,
    spacing_cm: float,
) -> Dict[str, Any]:
    """Pack `count` copies of `pattern` into one tight rectangular grid block fitting `usable_w`."""
    w = float(pattern["widthCm"])
    h = float(pattern["heightCm"])
    gap = max(0.0, float(spacing_cm))
    safe_usable_w = max(h, usable_w - 0.05)
    max_rows = max(1, int(math.floor((safe_usable_w + gap + 1e-6) / max(0.1, h + gap))))
    cols = max(1, int(math.ceil(count / max_rows)))
    rows = max(1, int(math.ceil(count / cols)))
    block_w = round(cols * w + (cols - 1) * gap, 4)
    block_h = round(rows * h + (rows - 1) * gap, 4)
    offsets: List[Tuple[float, float]] = []
    for idx in range(count):
        c = idx // rows
        r = idx % rows
        offsets.append((c * (w + gap), r * (h + gap)))
    return {
        "source_pattern": pattern,
        "count": count,
        "single_area": single_area,
        "w": w,
        "h": h,
        "rows": rows,
        "cols": cols,
        "block_w": block_w,
        "block_h": block_h,
        "offsets": offsets,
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
    for lx, ly in spec["offsets"]:
        if ang == 180.0:
            px = bx + (bw - lx - w)
            py = by + (bh - ly - h)
            p_ang = 180
        elif ang == 90.0:
            px = bx + (bh - ly - h)
            py = by + lx
            p_ang = 90
        elif ang == 270.0:
            px = bx + ly
            py = by + (bw - lx - w)
            p_ang = 270
        else:
            px = bx + lx
            py = by + ly
            p_ang = 0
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
            for sub_cnt, block_demand in grouped_counts.items():
                bulk_spec = build_bulk_block_spec(p, sub_cnt, area_cm2, usable_w, spacing_cm)
                bw = bulk_spec["block_w"]
                bh = bulk_spec["block_h"]
                bulk_angles = []
                for ang in valid_angles:
                    eff_h = bw if ang in (90.0, 270.0) else bh
                    if eff_h <= usable_w + 1e-6:
                        bulk_angles.append(ang)
                if not bulk_angles:
                    bulk_angles = [0.0]
                block_verts = [[0.0, 0.0], [bw, 0.0], [bw, bh], [0.0, bh]]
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


def run_sparrow_subprocess(
    instance_dict: Dict[str, Any],
    time_limit_sec: int,
    cancel_event: Optional[threading.Event] = None,
    workers: Optional[int] = None,
) -> Dict[str, Any]:
    """Execute the compiled Sparrow binary in an isolated temp directory and return its solution JSON."""
    settings = get_settings()
    sparrow_bin = os.path.realpath(settings.SPARROW_BIN)
    if not (os.path.isfile(sparrow_bin) and os.access(sparrow_bin, os.X_OK)):
        raise FileNotFoundError("Sparrow binary is not available or not executable")

    clamped_time = max(2, min(int(settings.SPARROW_MAX_TIME_SEC), int(time_limit_sec)))
    inst_name = str(instance_dict.get("name") or "nestor")

    with tempfile.TemporaryDirectory(prefix="nestor_sparrow_") as tmpdir:
        in_path = os.path.join(tmpdir, "instance.json")
        with open(in_path, "w", encoding="utf-8") as fh:
            json.dump(instance_dict, fh)

        stdout_path = os.path.join(tmpdir, "sparrow_stdout.log")
        stderr_path = os.path.join(tmpdir, "sparrow_stderr.log")
        cmd = [sparrow_bin, "-i", in_path, "-t", str(clamped_time)]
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
    time_limit_sec: int = 15,
    parallel_runs: int = 1,
    cancel_event: Optional[threading.Event] = None,
) -> Dict[str, Any]:
    """Run continuous-geometry strip packing via Sparrow and return Nestor's result dict."""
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

    cpu_total = os.cpu_count() or 2
    max_safe_workers = max(1, min(3, cpu_total - 1))
    effective_runs = max(1, min(int(parallel_runs or 1), max_safe_workers))
    workers_per_proc = max(1, cpu_total // effective_runs)

    def _parse(sol_data: Dict[str, Any]) -> Dict[str, Any]:
        return parse_sparrow_solution(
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

    if effective_runs <= 1:
        solution_data = run_sparrow_subprocess(
            instance_dict=instance_dict,
            time_limit_sec=time_limit_sec,
            cancel_event=cancel_event,
            workers=workers_per_proc,
        )
        return _parse(solution_data)

    # Run multiple independent Sparrow processes concurrently across CPU cores
    # and pick the layout with the most placed parts and shortest marker length.
    best_parsed: Optional[Dict[str, Any]] = None
    best_worker_idx = 1
    first_error: Optional[Exception] = None

    def _run_worker(worker_idx: int) -> Tuple[int, Dict[str, Any]]:
        sol_data = run_sparrow_subprocess(
            instance_dict=instance_dict,
            time_limit_sec=time_limit_sec,
            cancel_event=cancel_event,
            workers=workers_per_proc,
        )
        return worker_idx, _parse(sol_data)

    with ThreadPoolExecutor(max_workers=effective_runs, thread_name_prefix="sparrow") as pool:
        futures = [pool.submit(_run_worker, i + 1) for i in range(effective_runs)]
        for fut in as_completed(futures):
            try:
                w_idx, parsed = fut.result()
                if best_parsed is None:
                    best_parsed = parsed
                    best_worker_idx = w_idx
                else:
                    c_placed = len(parsed.get("placed") or [])
                    b_placed = len(best_parsed.get("placed") or [])
                    if c_placed > b_placed or (
                        c_placed == b_placed
                        and c_placed > 0
                        and float(parsed.get("markerLengthCm") or 1e9)
                        < float(best_parsed.get("markerLengthCm") or 1e9)
                    ):
                        best_parsed = parsed
                        best_worker_idx = w_idx
            except Exception as exc:
                if first_error is None:
                    first_error = exc
                logger.warning("Parallel Sparrow worker failed: %s", exc)

    if best_parsed is not None:
        best_parsed["engine"] = f"Sparrow Parallel ({effective_runs}×{time_limit_sec}s · Seed #{best_worker_idx})"
        return best_parsed

    if first_error is not None:
        raise first_error
    return _parse({"solution": {"layout": {"placed_items": []}}})
