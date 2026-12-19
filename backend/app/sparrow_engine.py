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
    """Convert normalized pattern polygon to valid CCW simple polygon vertices in cm and area."""
    rect = [[0.0, 0.0], [round(w_cm, 4), 0.0], [round(w_cm, 4), round(h_cm, 4)], [0.0, round(h_cm, 4)]]
    if not true_poly or not poly or len(poly) < 3:
        return rect, float(w_cm * h_cm)

    raw_pts = [(float(nx) * w_cm, float(ny) * h_cm) for nx, ny in poly]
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

    instance_dict = {
        "name": "nestor",
        "strip_height": round(usable_w, 4),
        "min_item_separation": round(max(0.0, float(spacing_cm)), 4),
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

        min_x_cm = min(min_x_cm, x_cm)
        min_y_cm = min(min_y_cm, y_cm)
        raw_entries.append({
            "pattern": pattern,
            "x_cm": x_cm,
            "y_cm": y_cm,
            "angle": angle_deg,
            "area": area_cm2,
        })

    # Preserve exact relative spacing if any pattern polygon had non-zero local margin
    shift_x = -min_x_cm if min_x_cm < 0.0 else 0.0
    shift_y = -min_y_cm if min_y_cm < 0.0 else 0.0

    placed: List[Dict[str, Any]] = []
    for ent in raw_entries:
        x_val = round(max(0.0, ent["x_cm"] + shift_x), 2)
        y_val = round(max(0.0, ent["y_cm"] + shift_y), 2)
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

    max_safe_workers = max(1, min(3, (os.cpu_count() or 2) - 1))
    effective_runs = max(1, min(int(parallel_runs or 1), max_safe_workers))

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
