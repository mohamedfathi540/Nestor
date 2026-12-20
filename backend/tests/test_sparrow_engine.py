import json
import math
import time
from pathlib import Path
from typing import Any, Dict, List

import pytest
from shapely.geometry import Polygon

from app.nest_jobs import cancel_job, create_job, get_job
from app.nester import nest_batch, nest_batch_python
from app.sparrow_engine import (
    build_sparrow_instance,
    is_sparrow_available,
    nest_batch_sparrow,
)

SEED_DIR = Path(__file__).resolve().parent.parent / "seed"


def _load_seed():
    patterns = json.loads((SEED_DIR / "products.json").read_text(encoding="utf-8"))
    order_items = json.loads((SEED_DIR / "default-order.json").read_text(encoding="utf-8"))
    return patterns, order_items


def _placed_item_to_shapely(item: Dict[str, Any]) -> Polygon:
    """Reconstruct placed polygon using the exact frontend transformPoly() convention."""
    p = item["pattern"]
    w = float(p["widthCm"])
    h = float(p["heightCm"])
    angle = float(item["angle"]) % 360.0
    x_off = float(item["xCm"])
    y_off = float(item["yCm"])
    poly = p["poly"]

    if abs(angle) < 1e-6:
        pts = [(nx * w, ny * h) for nx, ny in poly]
    elif abs(angle - 90.0) < 1e-6:
        pts = [((1.0 - ny) * h, nx * w) for nx, ny in poly]
    elif abs(angle - 180.0) < 1e-6:
        pts = [((1.0 - nx) * w, (1.0 - ny) * h) for nx, ny in poly]
    elif abs(angle - 270.0) < 1e-6:
        pts = [(ny * h, (1.0 - nx) * w) for nx, ny in poly]
    else:
        rad = math.radians(angle)
        c, s = math.cos(rad), math.sin(rad)
        rot = [(nx * w * c - ny * h * s, nx * w * s + ny * h * c) for nx, ny in poly]
        min_x = min(pt[0] for pt in rot)
        min_y = min(pt[1] for pt in rot)
        pts = [(rx - min_x, ry - min_y) for rx, ry in rot]

    geom = Polygon([(px + x_off, py + y_off) for px, py in pts])
    if not geom.is_valid:
        geom = geom.buffer(0)
    return geom


def _assert_valid_layout(res: Dict[str, Any]) -> None:
    usable_w = float(res["usableW"])
    placed: List[Dict[str, Any]] = res["placed"]
    assert len(placed) > 0, "Expected at least one placed piece"

    polys = [_placed_item_to_shapely(it) for it in placed]
    for idx, poly in enumerate(polys):
        min_x, min_y, max_x, max_y = poly.bounds
        assert min_x >= -0.1, f"Piece {idx} left bound {min_x} < 0"
        assert min_y >= -0.1, f"Piece {idx} top bound {min_y} < 0"
        assert max_y <= usable_w + 0.1, f"Piece {idx} bottom bound {max_y} > usableW {usable_w}"

    for i in range(len(polys)):
        for j in range(i + 1, len(polys)):
            overlap_area = polys[i].intersection(polys[j]).area
            assert overlap_area < 1e-2, (
                f"Overlap detected between piece {i} and {j}: area={overlap_area:.4f} cm^2"
            )


def test_build_sparrow_instance_ccw_and_velvet_lock():
    patterns, order_items = _load_seed()
    instance, item_map = build_sparrow_instance(
        patterns=patterns,
        order_items=order_items,
        mode="fabric",
        group_key="Velvet (قطيفة)",
        roll_width_cm=150.0,
        selvage_cm=2.0,
        spacing_cm=0.4,
        true_poly=True,
        allow_180_global=True,
        allow_90_global=False,
    )

    assert instance["strip_height"] == pytest.approx(146.8)
    assert instance["min_item_separation"] == 0.4
    assert len(instance["items"]) > 0

    ht204_1_found = False
    for item in instance["items"]:
        verts = item["shape"]["data"]
        poly = Polygon(verts)
        assert poly.is_valid
        assert poly.exterior.is_ccw, f"Item {item['id']} polygon is not CCW"

        meta = item_map[item["id"]]
        if meta["pattern"]["id"] == "HT204-1":
            ht204_1_found = True
            assert item["orientation"]["rotation"] == {
                "mode": "discrete",
                "angles": [0.0],
            }

    assert ht204_1_found, "Expected HT204-1 in Velvet (قطيفة) instance"


def test_build_sparrow_instance_allow90_angles():
    patterns, order_items = _load_seed()
    inst_dotted, _ = build_sparrow_instance(
        patterns=patterns,
        order_items=order_items,
        mode="fabric",
        group_key="Dotted Base (قماش محبب)",
        roll_width_cm=150.0,
        selvage_cm=2.0,
        spacing_cm=0.4,
        true_poly=True,
        allow_180_global=True,
        allow_90_global=True,
    )
    assert inst_dotted["items"]
    for item in inst_dotted["items"]:
        assert item["orientation"]["rotation"]["angles"] == [0.0, 90.0, 180.0, 270.0]

    inst_velvet, _ = build_sparrow_instance(
        patterns=patterns,
        order_items=order_items,
        mode="fabric",
        group_key="Velvet (قطيفة)",
        roll_width_cm=150.0,
        selvage_cm=2.0,
        spacing_cm=0.4,
        true_poly=True,
        allow_180_global=True,
        allow_90_global=True,
    )
    assert inst_velvet["items"]
    for item in inst_velvet["items"]:
        assert item["orientation"]["rotation"]["angles"] == [0.0, 90.0]


def test_nest_job_user_isolation_and_cancellation():
    def _slow_dummy(cancel_event=None):
        for _ in range(20):
            if cancel_event is not None and cancel_event.is_set():
                return {"placed": []}
            time.sleep(0.05)
        return {"placed": [{"ok": True}]}

    created = create_job("user-a", "python", 5, _slow_dummy)
    jid = created["jobId"]

    # Another user must not be able to read or cancel user-a's job
    assert get_job(jid, "user-b") is None
    assert cancel_job(jid, "user-b") is None

    cancelled = cancel_job(jid, "user-a")
    assert cancelled is not None
    assert cancelled["status"] == "cancelled"


@pytest.mark.skipif(not is_sparrow_available(), reason="Sparrow binary not installed")
@pytest.mark.parametrize("fabric_name", ["Heidi (هايدي)", "Dotted Base (قماش محبب)"])
def test_sparrow_live_zero_overlaps_and_beats_python(fabric_name: str):
    patterns, order_items = _load_seed()
    sparrow_res = nest_batch_sparrow(
        patterns=patterns,
        order_items=order_items,
        mode="fabric",
        group_key=fabric_name,
        roll_width_cm=150.0,
        selvage_cm=2.0,
        spacing_cm=0.4,
        true_poly=True,
        allow_180_global=True,
        allow_90_global=False,
        time_limit_sec=5,
    )
    python_res = nest_batch_python(
        patterns=patterns,
        order_items=order_items,
        mode="fabric",
        group_key=fabric_name,
        roll_width_cm=150.0,
        selvage_cm=2.0,
        spacing_cm=0.4,
        true_poly=True,
        allow_180_global=True,
        allow_90_global=False,
    )

    assert sparrow_res["engine"] == "Sparrow (jagua-rs Continuous)"
    assert len(sparrow_res["placed"]) == len(python_res["placed"])
    _assert_valid_layout(sparrow_res)
    assert sparrow_res["utilization"] >= python_res["utilization"], (
        f"Expected Sparrow util ({sparrow_res['utilization']}%) >= "
        f"Python util ({python_res['utilization']}%) for {fabric_name}"
    )


@pytest.mark.skipif(not is_sparrow_available(), reason="Sparrow binary not installed")
def test_sparrow_live_velvet_locked_zero_degrees():
    patterns, order_items = _load_seed()
    res = nest_batch(
        patterns=patterns,
        order_items=order_items,
        mode="fabric",
        group_key="Velvet (قطيفة)",
        roll_width_cm=150.0,
        selvage_cm=2.0,
        spacing_cm=0.4,
        true_poly=True,
        allow_180_global=True,
        allow_90_global=False,
        engine="sparrow",
        time_limit_sec=4,
    )
    assert res["engine"] == "Sparrow (jagua-rs Continuous)"
    _assert_valid_layout(res)
    for item in res["placed"]:
        assert item["angle"] == 0, f"Velvet piece rotated to {item['angle']}°"
