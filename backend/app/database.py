import json
import os
import sqlite3
from pathlib import Path
from typing import Any, Dict, List

DB_PATH = os.getenv("DB_PATH", "/app/data/patternnest.db")
SEED_DIR = Path(__file__).resolve().parent.parent / "seed"


def get_conn() -> sqlite3.Connection:
    Path(DB_PATH).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    conn = get_conn()
    cur = conn.cursor()
    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS materials (
            name TEXT PRIMARY KEY,
            default_width_cm REAL NOT NULL DEFAULT 150,
            cost_per_meter REAL NOT NULL DEFAULT 120,
            allow_180 INTEGER NOT NULL DEFAULT 1
        );

        CREATE TABLE IF NOT EXISTS patterns (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            product TEXT NOT NULL,
            fabric TEXT NOT NULL,
            width_cm REAL NOT NULL,
            height_cm REAL NOT NULL,
            qty_per_unit INTEGER NOT NULL DEFAULT 1,
            orientation TEXT NOT NULL DEFAULT 'horizontal',
            allow_180 INTEGER NOT NULL DEFAULT 1,
            pair_opposite INTEGER NOT NULL DEFAULT 0,
            color TEXT NOT NULL DEFAULT '#2563eb',
            poly_json TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS order_items (
            product TEXT PRIMARY KEY,
            target_units INTEGER NOT NULL DEFAULT 60,
            sets_per_layer INTEGER NOT NULL DEFAULT 3,
            layer_mode TEXT NOT NULL DEFAULT 'auto',
            manual_layers INTEGER NOT NULL DEFAULT 20
        );
        """
    )
    conn.commit()

    # Backwards-compatible migration for existing SQLite databases
    cols = {row[1] for row in cur.execute("PRAGMA table_info(patterns)")}
    if "pair_opposite" not in cols:
        cur.execute("ALTER TABLE patterns ADD COLUMN pair_opposite INTEGER NOT NULL DEFAULT 0")
        conn.commit()

    # Seed defaults on first launch if empty
    if cur.execute("SELECT COUNT(*) FROM patterns").fetchone()[0] == 0:
        seed_defaults(conn)
    conn.close()


def seed_defaults(conn: sqlite3.Connection | None = None) -> None:
    own = conn is None
    if own:
        conn = get_conn()
    cur = conn.cursor()
    cur.execute("DELETE FROM materials")
    cur.execute("DELETE FROM patterns")
    cur.execute("DELETE FROM order_items")

    mats = json.loads((SEED_DIR / "materials.json").read_text(encoding="utf-8"))
    for m in mats:
        cur.execute(
            "INSERT OR REPLACE INTO materials (name, default_width_cm, cost_per_meter, allow_180) VALUES (?, ?, ?, ?)",
            (m["name"], m["defaultWidthCm"], m["costPerMeter"], 1 if m.get("allow180", True) else 0),
        )

    pats = json.loads((SEED_DIR / "products.json").read_text(encoding="utf-8"))
    for p in pats:
        cur.execute(
            """INSERT OR REPLACE INTO patterns
               (id, name, product, fabric, width_cm, height_cm, qty_per_unit, orientation, allow_180, color, poly_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                p["id"], p["name"], p["product"], p["fabric"],
                p["widthCm"], p["heightCm"], p["qtyPerUnit"],
                p["orientation"], 1 if p.get("allow180", True) else 0,
                p.get("color", "#2563eb"), json.dumps(p["poly"]),
            ),
        )

    orders = json.loads((SEED_DIR / "default-order.json").read_text(encoding="utf-8"))
    for o in orders:
        cur.execute(
            """INSERT OR REPLACE INTO order_items
               (product, target_units, sets_per_layer, layer_mode, manual_layers)
               VALUES (?, ?, ?, ?, ?)""",
            (o["product"], o["targetUnits"], o["setsPerLayer"], o["layerMode"], o["manualLayers"]),
        )
    conn.commit()
    if own:
        conn.close()


def load_full_state() -> Dict[str, List[Dict[str, Any]]]:
    conn = get_conn()
    cur = conn.cursor()
    materials = [
        {
            "name": r["name"],
            "defaultWidthCm": r["default_width_cm"],
            "costPerMeter": r["cost_per_meter"],
            "allow180": bool(r["allow_180"]),
        }
        for r in cur.execute("SELECT * FROM materials ORDER BY rowid")
    ]
    patterns = [
        {
            "id": r["id"],
            "name": r["name"],
            "product": r["product"],
            "fabric": r["fabric"],
            "widthCm": r["width_cm"],
            "heightCm": r["height_cm"],
            "qtyPerUnit": r["qty_per_unit"],
            "orientation": r["orientation"],
            "allow180": bool(r["allow_180"]),
            "pairOpposite": bool(r["pair_opposite"]) if "pair_opposite" in r.keys() else False,
            "color": r["color"],
            "poly": json.loads(r["poly_json"]),
        }
        for r in cur.execute("SELECT * FROM patterns ORDER BY rowid")
    ]
    order_items = [
        {
            "product": r["product"],
            "targetUnits": r["target_units"],
            "setsPerLayer": r["sets_per_layer"],
            "layerMode": r["layer_mode"],
            "manualLayers": r["manual_layers"],
        }
        for r in cur.execute("SELECT * FROM order_items ORDER BY rowid")
    ]
    conn.close()
    return {"materials": materials, "patterns": patterns, "orderItems": order_items}


def save_full_state(materials: List[Dict[str, Any]], patterns: List[Dict[str, Any]], order_items: List[Dict[str, Any]]) -> None:
    conn = get_conn()
    cur = conn.cursor()
    cur.execute("DELETE FROM materials")
    cur.execute("DELETE FROM patterns")
    cur.execute("DELETE FROM order_items")

    for m in materials:
        cur.execute(
            "INSERT OR REPLACE INTO materials (name, default_width_cm, cost_per_meter, allow_180) VALUES (?, ?, ?, ?)",
            (m["name"], float(m.get("defaultWidthCm", 150)), float(m.get("costPerMeter", 120)), 1 if m.get("allow180", True) else 0),
        )
    for p in patterns:
        cur.execute(
            """INSERT OR REPLACE INTO patterns
               (id, name, product, fabric, width_cm, height_cm, qty_per_unit, orientation, allow_180, pair_opposite, color, poly_json)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (
                p["id"], p["name"], p["product"], p["fabric"],
                float(p["widthCm"]), float(p["heightCm"]), int(p.get("qtyPerUnit", 1)),
                p.get("orientation", "horizontal"), 1 if p.get("allow180", True) else 0,
                1 if p.get("pairOpposite", False) else 0,
                p.get("color", "#2563eb"), json.dumps(p["poly"]),
            ),
        )
    for o in order_items:
        cur.execute(
            """INSERT OR REPLACE INTO order_items
               (product, target_units, sets_per_layer, layer_mode, manual_layers)
               VALUES (?, ?, ?, ?, ?)""",
            (
                o["product"], int(o.get("targetUnits", 60)), int(o.get("setsPerLayer", 3)),
                o.get("layerMode", "auto"), int(o.get("manualLayers", 20)),
            ),
        )
    conn.commit()
    conn.close()
