import json
import os
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List

from passlib.context import CryptContext

from .config import get_settings

SEED_DIR = Path(__file__).resolve().parent.parent / "seed"

# One-time bootstrap owner account requested by the project owner to hold
# existing project data exclusively; new accounts start empty.
_BOOTSTRAP_OWNER_EMAIL = "mo.fathi5090@gmail.com"
_BOOTSTRAP_OWNER_PASSWORD = "123"
_pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
_MIGRATED_MODEL3D_DBS: set[str] = set()


def _resolve_db_path() -> str:
    raw = os.getenv("DB_PATH") or get_settings().DB_PATH
    return raw


def _migrate_model3d_tables_if_needed(conn: sqlite3.Connection) -> None:
    """Upgrade legacy v0 draft 3D tables (which lacked bucket_depth_cm / metrics_json / job_id) cleanly."""
    cur = conn.cursor()
    m_cols = _table_columns(cur, "product_3d_models")
    j_cols = _table_columns(cur, "model3d_batch_jobs")

    needs_models_rebuild = bool(m_cols) and (
        "bucket_depth_cm" not in m_cols
        or "metrics_json" not in m_cols
        or "photo_params_json" not in m_cols
        or "foam_cost_per_kg" not in m_cols
    )
    needs_jobs_rebuild = bool(j_cols) and (
        "job_id" not in j_cols
        or "items_json" not in j_cols
        or "generated_count" not in j_cols
    )

    if needs_models_rebuild:
        cur.execute("DROP TABLE IF EXISTS product_3d_models")
    if needs_jobs_rebuild:
        cur.execute("DROP TABLE IF EXISTS model3d_batch_jobs")

    if not m_cols or not j_cols or needs_models_rebuild or needs_jobs_rebuild:
        cur.executescript(
            """
            CREATE TABLE IF NOT EXISTS product_3d_models (
                user_id INTEGER NOT NULL,
                product TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT '',
                geometry_family TEXT NOT NULL DEFAULT 'seat_coccyx',
                source_type TEXT NOT NULL DEFAULT 'auto_generated',
                generation_status TEXT NOT NULL DEFAULT 'ready',
                seam_allowance_cm REAL NOT NULL DEFAULT 0.0,
                bucket_depth_cm REAL NOT NULL DEFAULT 0.0,
                rim_fillet_cm REAL NOT NULL DEFAULT 0.75,
                foam_density_kg_m3 REAL NOT NULL DEFAULT 50.0,
                foam_cost_per_kg REAL NOT NULL DEFAULT 145.0,
                cover_color_hex TEXT NOT NULL DEFAULT '#283882',
                has_cooling_gel INTEGER NOT NULL DEFAULT 1,
                photo_params_json TEXT NOT NULL DEFAULT '{}',
                contour_params_json TEXT NOT NULL DEFAULT '{}',
                metrics_json TEXT NOT NULL DEFAULT '{}',
                mesh_json TEXT NOT NULL DEFAULT '{}',
                notes TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                PRIMARY KEY (user_id, product),
                FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
            );

            CREATE INDEX IF NOT EXISTS ix_product_3d_models_user_status
                ON product_3d_models(user_id, generation_status, updated_at DESC);

            CREATE TABLE IF NOT EXISTS model3d_batch_jobs (
                user_id INTEGER NOT NULL,
                job_id TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'queued',
                categories_json TEXT NOT NULL DEFAULT '[]',
                overwrite_existing INTEGER NOT NULL DEFAULT 0,
                use_ai_photo INTEGER NOT NULL DEFAULT 0,
                total_eligible INTEGER NOT NULL DEFAULT 0,
                processed_count INTEGER NOT NULL DEFAULT 0,
                generated_count INTEGER NOT NULL DEFAULT 0,
                skipped_existing_count INTEGER NOT NULL DEFAULT 0,
                skipped_no_pattern_count INTEGER NOT NULL DEFAULT 0,
                failed_count INTEGER NOT NULL DEFAULT 0,
                items_json TEXT NOT NULL DEFAULT '[]',
                error_message TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                finished_at TEXT,
                PRIMARY KEY (user_id, job_id),
                FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
            );
            """
        )
        conn.commit()


def get_conn() -> sqlite3.Connection:
    db_path = _resolve_db_path()
    resolved_key = str(Path(db_path).resolve())
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path, timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 30000")
    if resolved_key not in _MIGRATED_MODEL3D_DBS:
        if _table_exists(conn.cursor(), "users"):
            _migrate_model3d_tables_if_needed(conn)
            _MIGRATED_MODEL3D_DBS.add(resolved_key)
    return conn


def _table_exists(cur: sqlite3.Cursor, table_name: str) -> bool:
    row = cur.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name=?",
        (table_name,),
    ).fetchone()
    return row is not None


def _table_columns(cur: sqlite3.Cursor, table_name: str) -> set[str]:
    if not _table_exists(cur, table_name):
        return set()
    return {row[1] for row in cur.execute(f"PRAGMA table_info({table_name})")}


def _create_user_scoped_data_tables(cur: sqlite3.Cursor) -> None:
    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS materials (
            user_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            default_width_cm REAL NOT NULL DEFAULT 150,
            meters_per_kg REAL NOT NULL DEFAULT 3.0,
            cost_per_kg REAL NOT NULL DEFAULT 180,
            allow_180 INTEGER NOT NULL DEFAULT 1,
            specs_json TEXT NOT NULL DEFAULT '{}',
            colors_json TEXT NOT NULL DEFAULT '[]',
            photo_data_url TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (user_id, name),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS patterns (
            user_id INTEGER NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            product TEXT NOT NULL,
            fabric TEXT NOT NULL,
            width_cm REAL NOT NULL,
            height_cm REAL NOT NULL,
            qty_per_unit INTEGER NOT NULL DEFAULT 1,
            orientation TEXT NOT NULL DEFAULT 'horizontal',
            allow_180 INTEGER NOT NULL DEFAULT 1,
            pair_opposite INTEGER NOT NULL DEFAULT 0,
            direction_mark TEXT NOT NULL DEFAULT '',
            color TEXT NOT NULL DEFAULT '#2563eb',
            poly_json TEXT NOT NULL,
            PRIMARY KEY (user_id, id),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS order_items (
            user_id INTEGER NOT NULL,
            product TEXT NOT NULL,
            target_units INTEGER NOT NULL DEFAULT 60,
            sets_per_layer INTEGER NOT NULL DEFAULT 3,
            layer_mode TEXT NOT NULL DEFAULT 'auto',
            manual_layers INTEGER NOT NULL DEFAULT 20,
            bulk_together INTEGER NOT NULL DEFAULT 0,
            bulk_blocks INTEGER NOT NULL DEFAULT 2,
            PRIMARY KEY (user_id, product),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS product_covers (
            user_id INTEGER NOT NULL,
            product TEXT NOT NULL,
            cover_data_url TEXT NOT NULL,
            PRIMARY KEY (user_id, product),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS pinned_products (
            user_id INTEGER NOT NULL,
            product TEXT NOT NULL,
            PRIMARY KEY (user_id, product),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS product_categories (
            user_id INTEGER NOT NULL,
            product TEXT NOT NULL,
            category TEXT NOT NULL,
            PRIMARY KEY (user_id, product),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS custom_categories (
            user_id INTEGER NOT NULL,
            name TEXT NOT NULL,
            PRIMARY KEY (user_id, name),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS user_settings (
            user_id INTEGER PRIMARY KEY,
            settings_json TEXT NOT NULL DEFAULT '{}',
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS saved_nests (
            user_id INTEGER NOT NULL,
            id TEXT NOT NULL,
            name TEXT NOT NULL,
            saved_date TEXT NOT NULL,
            notes TEXT NOT NULL DEFAULT '',
            result_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, id),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS ix_saved_nests_user_date
            ON saved_nests(user_id, saved_date DESC, updated_at DESC);

        CREATE TABLE IF NOT EXISTS nest_best_cache (
            user_id INTEGER NOT NULL,
            problem_hash TEXT NOT NULL,
            marker_length_cm REAL NOT NULL,
            placed_count INTEGER NOT NULL DEFAULT 0,
            rng_seed INTEGER,
            sparrow_solution_json TEXT NOT NULL DEFAULT '',
            result_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, problem_hash),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS product_3d_models (
            user_id INTEGER NOT NULL,
            product TEXT NOT NULL,
            category TEXT NOT NULL DEFAULT '',
            geometry_family TEXT NOT NULL DEFAULT 'seat_coccyx',
            source_type TEXT NOT NULL DEFAULT 'auto_generated',
            generation_status TEXT NOT NULL DEFAULT 'ready',
            seam_allowance_cm REAL NOT NULL DEFAULT 0.0,
            bucket_depth_cm REAL NOT NULL DEFAULT 0.0,
            rim_fillet_cm REAL NOT NULL DEFAULT 0.75,
            foam_density_kg_m3 REAL NOT NULL DEFAULT 50.0,
            foam_cost_per_kg REAL NOT NULL DEFAULT 145.0,
            cover_color_hex TEXT NOT NULL DEFAULT '#283882',
            has_cooling_gel INTEGER NOT NULL DEFAULT 1,
            photo_params_json TEXT NOT NULL DEFAULT '{}',
            contour_params_json TEXT NOT NULL DEFAULT '{}',
            metrics_json TEXT NOT NULL DEFAULT '{}',
            mesh_json TEXT NOT NULL DEFAULT '{}',
            notes TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, product),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );

        CREATE INDEX IF NOT EXISTS ix_product_3d_models_user_status
            ON product_3d_models(user_id, generation_status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS model3d_batch_jobs (
            user_id INTEGER NOT NULL,
            job_id TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'queued',
            categories_json TEXT NOT NULL DEFAULT '[]',
            overwrite_existing INTEGER NOT NULL DEFAULT 0,
            use_ai_photo INTEGER NOT NULL DEFAULT 0,
            total_eligible INTEGER NOT NULL DEFAULT 0,
            processed_count INTEGER NOT NULL DEFAULT 0,
            generated_count INTEGER NOT NULL DEFAULT 0,
            skipped_existing_count INTEGER NOT NULL DEFAULT 0,
            skipped_no_pattern_count INTEGER NOT NULL DEFAULT 0,
            failed_count INTEGER NOT NULL DEFAULT 0,
            items_json TEXT NOT NULL DEFAULT '[]',
            error_message TEXT NOT NULL DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            finished_at TEXT,
            PRIMARY KEY (user_id, job_id),
            FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE CASCADE
        );
        """
    )


def _ensure_bootstrap_owner(cur: sqlite3.Cursor) -> int:
    email_norm = _BOOTSTRAP_OWNER_EMAIL.strip().lower()
    existing = cur.execute(
        "SELECT user_id FROM users WHERE email = ?", (email_norm,)
    ).fetchone()
    if existing:
        return int(existing["user_id"])

    now_iso = datetime.now(timezone.utc).isoformat()
    hashed = _pwd_context.hash(_BOOTSTRAP_OWNER_PASSWORD)
    cur.execute(
        """
        INSERT INTO users (
            user_uuid, email, hashed_password,
            is_active, is_verified,
            verification_token, verification_token_expires_at,
            create_at, update_at
        )
        VALUES (?, ?, ?, 1, 1, NULL, NULL, ?, ?)
        """,
        (str(uuid.uuid4()), email_norm, hashed, now_iso, now_iso),
    )
    return int(cur.lastrowid)


_DEFAULT_SPECS = {
    "composition": "",
    "gsm": "",
    "stretch": "",
    "supplier": "",
    "notes": "",
}


def _normalize_specs(raw: Any) -> Dict[str, str]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = {}
    if not isinstance(raw, dict):
        raw = {}
    return {
        "composition": str(raw.get("composition") or "").strip()[:200],
        "gsm": str(raw.get("gsm") or "").strip()[:60],
        "stretch": str(raw.get("stretch") or "").strip()[:120],
        "supplier": str(raw.get("supplier") or "").strip()[:160],
        "notes": str(raw.get("notes") or "").strip()[:1000],
    }


def _normalize_colors(raw: Any) -> List[Dict[str, str]]:
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = []
    if not isinstance(raw, list):
        return []
    out: List[Dict[str, str]] = []
    for item in raw[:40]:
        if not isinstance(item, dict):
            continue
        cname = str(item.get("name") or "").strip()[:60]
        chex = str(item.get("hex") or "#cbd5e1").strip()[:20]
        if not cname:
            continue
        if not chex.startswith("#"):
            chex = "#cbd5e1"
        out.append({"name": cname, "hex": chex})
    return out


def _normalize_photo_url(raw: Any) -> str:
    if isinstance(raw, str) and raw.startswith("data:image/") and len(raw) <= 2_500_000:
        return raw
    return ""


def _migrate_materials_columns(cur: sqlite3.Cursor) -> None:
    cols = _table_columns(cur, "materials")
    if not cols:
        return
    if "meters_per_kg" not in cols:
        cur.execute(
            "ALTER TABLE materials ADD COLUMN meters_per_kg REAL NOT NULL DEFAULT 3.0"
        )
    if "cost_per_kg" not in cols:
        cur.execute(
            "ALTER TABLE materials ADD COLUMN cost_per_kg REAL NOT NULL DEFAULT 180"
        )
    if "specs_json" not in cols:
        cur.execute(
            "ALTER TABLE materials ADD COLUMN specs_json TEXT NOT NULL DEFAULT '{}'"
        )
    if "colors_json" not in cols:
        cur.execute(
            "ALTER TABLE materials ADD COLUMN colors_json TEXT NOT NULL DEFAULT '[]'"
        )
    if "photo_data_url" not in cols:
        cur.execute(
            "ALTER TABLE materials ADD COLUMN photo_data_url TEXT NOT NULL DEFAULT ''"
        )


def _seed_defaults_for_user(cur: sqlite3.Cursor, user_id: int) -> None:
    mats = json.loads((SEED_DIR / "materials.json").read_text(encoding="utf-8"))
    for m in mats:
        cur.execute(
            """
            INSERT OR REPLACE INTO materials
                (user_id, name, default_width_cm, meters_per_kg, cost_per_kg,
                 allow_180, specs_json, colors_json, photo_data_url)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                m["name"],
                float(m.get("defaultWidthCm", 150)),
                max(0.05, float(m.get("metersPerKg", 3.0))),
                max(0.0, float(m.get("costPerKg", 180))),
                1 if m.get("allow180", True) else 0,
                json.dumps(_normalize_specs(m.get("specs")), ensure_ascii=False),
                json.dumps(_normalize_colors(m.get("colors")), ensure_ascii=False),
                _normalize_photo_url(m.get("photoDataUrl", "")),
            ),
        )

    pats = json.loads((SEED_DIR / "products.json").read_text(encoding="utf-8"))
    for p in pats:
        cur.execute(
            """
            INSERT OR REPLACE INTO patterns
                (user_id, id, name, product, fabric, width_cm, height_cm,
                 qty_per_unit, orientation, allow_180, pair_opposite, color, poly_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                p["id"],
                p["name"],
                p["product"],
                p["fabric"],
                p["widthCm"],
                p["heightCm"],
                p["qtyPerUnit"],
                p["orientation"],
                1 if p.get("allow180", True) else 0,
                1 if p.get("pairOpposite", False) else 0,
                p.get("color", "#2563eb"),
                json.dumps(p["poly"]),
            ),
        )

    orders = json.loads((SEED_DIR / "default-order.json").read_text(encoding="utf-8"))
    for o in orders:
        cur.execute(
            """
            INSERT OR REPLACE INTO order_items
                (user_id, product, target_units, sets_per_layer, layer_mode, manual_layers)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                o["product"],
                o["targetUnits"],
                o["setsPerLayer"],
                o["layerMode"],
                o["manualLayers"],
            ),
        )


def init_db() -> None:
    conn = get_conn()
    cur = conn.cursor()

    cur.executescript(
        """
        CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS users (
            user_id INTEGER PRIMARY KEY AUTOINCREMENT,
            user_uuid TEXT UNIQUE NOT NULL,
            email TEXT UNIQUE NOT NULL,
            hashed_password TEXT NOT NULL,
            is_active INTEGER NOT NULL DEFAULT 1,
            is_verified INTEGER NOT NULL DEFAULT 0,
            verification_token TEXT,
            verification_token_expires_at TEXT,
            create_at TEXT NOT NULL,
            update_at TEXT NOT NULL
        );

        CREATE UNIQUE INDEX IF NOT EXISTS ix_users_email ON users(email);
        """
    )
    conn.commit()

    migrated_row = cur.execute(
        "SELECT value FROM app_meta WHERE key = 'owner_migrated'"
    ).fetchone()

    if not migrated_row or migrated_row["value"] != "1":
        owner_id = _ensure_bootstrap_owner(cur)

        has_legacy_materials = (
            _table_exists(cur, "materials")
            and "user_id" not in _table_columns(cur, "materials")
        )
        has_legacy_patterns = (
            _table_exists(cur, "patterns")
            and "user_id" not in _table_columns(cur, "patterns")
        )
        has_legacy_orders = (
            _table_exists(cur, "order_items")
            and "user_id" not in _table_columns(cur, "order_items")
        )

        if has_legacy_materials or has_legacy_patterns or has_legacy_orders:
            # Preserve all existing project data one time only under the owner account
            if has_legacy_materials:
                cur.execute("ALTER TABLE materials RENAME TO materials_legacy")
            if has_legacy_patterns:
                cur.execute("ALTER TABLE patterns RENAME TO patterns_legacy")
            if has_legacy_orders:
                cur.execute("ALTER TABLE order_items RENAME TO order_items_legacy")

            _create_user_scoped_data_tables(cur)

            if has_legacy_materials:
                legacy_mat_cols = _table_columns(cur, "materials_legacy")
                mpk_col = "meters_per_kg" if "meters_per_kg" in legacy_mat_cols else "3.0"
                c_col = "cost_per_kg" if "cost_per_kg" in legacy_mat_cols else "180"
                sp_col = "specs_json" if "specs_json" in legacy_mat_cols else "'{}'"
                cl_col = "colors_json" if "colors_json" in legacy_mat_cols else "'[]'"
                ph_col = "photo_data_url" if "photo_data_url" in legacy_mat_cols else "''"
                cur.execute(
                    f"""
                    INSERT OR REPLACE INTO materials
                        (user_id, name, default_width_cm, meters_per_kg, cost_per_kg,
                         allow_180, specs_json, colors_json, photo_data_url)
                    SELECT ?, name, default_width_cm, {mpk_col}, {c_col},
                           allow_180, {sp_col}, {cl_col}, {ph_col}
                    FROM materials_legacy
                    """,
                    (owner_id,),
                )
                cur.execute("DROP TABLE materials_legacy")

            if has_legacy_patterns:
                legacy_pat_cols = _table_columns(cur, "patterns_legacy")
                pair_col = "pair_opposite" if "pair_opposite" in legacy_pat_cols else "0"
                cur.execute(
                    f"""
                    INSERT OR REPLACE INTO patterns
                        (user_id, id, name, product, fabric, width_cm, height_cm,
                         qty_per_unit, orientation, allow_180, pair_opposite, color, poly_json)
                    SELECT ?, id, name, product, fabric, width_cm, height_cm,
                           qty_per_unit, orientation, allow_180, {pair_col}, color, poly_json
                    FROM patterns_legacy
                    """,
                    (owner_id,),
                )
                cur.execute("DROP TABLE patterns_legacy")

            if has_legacy_orders:
                cur.execute(
                    """
                    INSERT OR REPLACE INTO order_items
                        (user_id, product, target_units, sets_per_layer, layer_mode, manual_layers)
                    SELECT ?, product, target_units, sets_per_layer, layer_mode, manual_layers
                    FROM order_items_legacy
                    """,
                    (owner_id,),
                )
                cur.execute("DROP TABLE order_items_legacy")
        else:
            _create_user_scoped_data_tables(cur)
            owner_pattern_count = cur.execute(
                "SELECT COUNT(*) FROM patterns WHERE user_id = ?", (owner_id,)
            ).fetchone()[0]
            if owner_pattern_count == 0:
                _seed_defaults_for_user(cur, owner_id)

        cur.execute(
            "INSERT OR REPLACE INTO app_meta (key, value) VALUES ('owner_migrated', '1')"
        )
        _migrate_materials_columns(cur)
        if "bulk_together" not in _table_columns(cur, "order_items"):
            cur.execute("ALTER TABLE order_items ADD COLUMN bulk_together INTEGER NOT NULL DEFAULT 0")
        if "bulk_blocks" not in _table_columns(cur, "order_items"):
            cur.execute("ALTER TABLE order_items ADD COLUMN bulk_blocks INTEGER NOT NULL DEFAULT 2")
        if "direction_mark" not in _table_columns(cur, "patterns"):
            cur.execute("ALTER TABLE patterns ADD COLUMN direction_mark TEXT NOT NULL DEFAULT ''")
        _migrate_model3d_tables_if_needed(conn)
        conn.commit()
    else:
        _create_user_scoped_data_tables(cur)
        _migrate_materials_columns(cur)
        if "bulk_together" not in _table_columns(cur, "order_items"):
            cur.execute("ALTER TABLE order_items ADD COLUMN bulk_together INTEGER NOT NULL DEFAULT 0")
        if "bulk_blocks" not in _table_columns(cur, "order_items"):
            cur.execute("ALTER TABLE order_items ADD COLUMN bulk_blocks INTEGER NOT NULL DEFAULT 2")
        if "direction_mark" not in _table_columns(cur, "patterns"):
            cur.execute("ALTER TABLE patterns ADD COLUMN direction_mark TEXT NOT NULL DEFAULT ''")
        _migrate_model3d_tables_if_needed(conn)
        conn.commit()

    conn.close()


def reset_user_state(user_id: int) -> None:
    conn = get_conn()
    cur = conn.cursor()
    cur.execute("DELETE FROM materials WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM patterns WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM order_items WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM product_covers WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM pinned_products WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM product_categories WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM custom_categories WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM product_3d_models WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM model3d_batch_jobs WHERE user_id = ?", (user_id,))
    conn.commit()
    conn.close()


def load_full_state(user_id: int) -> Dict[str, Any]:
    conn = get_conn()
    cur = conn.cursor()
    materials = [
        {
            "name": r["name"],
            "defaultWidthCm": r["default_width_cm"],
            "metersPerKg": float(r["meters_per_kg"]) if "meters_per_kg" in r.keys() else 3.0,
            "costPerKg": float(r["cost_per_kg"]) if "cost_per_kg" in r.keys() else 180.0,
            "allow180": bool(r["allow_180"]),
            "specs": _normalize_specs(r["specs_json"] if "specs_json" in r.keys() else "{}"),
            "colors": _normalize_colors(r["colors_json"] if "colors_json" in r.keys() else "[]"),
            "photoDataUrl": _normalize_photo_url(r["photo_data_url"] if "photo_data_url" in r.keys() else ""),
        }
        for r in cur.execute(
            "SELECT * FROM materials WHERE user_id = ? ORDER BY rowid", (user_id,)
        )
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
            "directionMark": (
                str(r["direction_mark"])
                if ("direction_mark" in r.keys() and r["direction_mark"] in ("up", "down", "left", "right"))
                else ""
            ),
            "color": r["color"],
            "poly": json.loads(r["poly_json"]),
        }
        for r in cur.execute(
            "SELECT * FROM patterns WHERE user_id = ? ORDER BY rowid", (user_id,)
        )
    ]
    order_items = [
        {
            "product": r["product"],
            "targetUnits": r["target_units"],
            "setsPerLayer": r["sets_per_layer"],
            "layerMode": r["layer_mode"],
            "manualLayers": r["manual_layers"],
            "bulkTogether": bool(r["bulk_together"]) if "bulk_together" in r.keys() else False,
            "bulkBlocks": max(1, int(r["bulk_blocks"])) if "bulk_blocks" in r.keys() else 2,
        }
        for r in cur.execute(
            "SELECT * FROM order_items WHERE user_id = ? ORDER BY rowid", (user_id,)
        )
    ]
    product_covers = {
        r["product"]: r["cover_data_url"]
        for r in cur.execute(
            "SELECT product, cover_data_url FROM product_covers WHERE user_id = ?",
            (user_id,),
        )
    }
    pinned_products = [
        r["product"]
        for r in cur.execute(
            "SELECT product FROM pinned_products WHERE user_id = ? ORDER BY rowid",
            (user_id,),
        )
    ]
    product_categories = {
        r["product"]: r["category"]
        for r in cur.execute(
            "SELECT product, category FROM product_categories WHERE user_id = ?",
            (user_id,),
        )
    }
    custom_categories = [
        r["name"]
        for r in cur.execute(
            "SELECT name FROM custom_categories WHERE user_id = ? ORDER BY rowid",
            (user_id,),
        )
    ]
    us_row = cur.execute(
        "SELECT settings_json FROM user_settings WHERE user_id = ?",
        (user_id,),
    ).fetchone()
    user_settings: Dict[str, Any] = {}
    if us_row and us_row["settings_json"]:
        try:
            parsed = json.loads(us_row["settings_json"])
            if isinstance(parsed, dict):
                user_settings = parsed
        except Exception:
            user_settings = {}
    conn.close()
    model3d_summaries = list_product_3d_models(user_id, include_mesh=False)
    return {
        "materials": materials,
        "patterns": patterns,
        "orderItems": order_items,
        "productCovers": product_covers,
        "pinnedProducts": pinned_products,
        "productCategories": product_categories,
        "customCategories": custom_categories,
        "userSettings": user_settings,
        "model3dSummaries": model3d_summaries,
    }


def save_full_state(
    user_id: int,
    materials: List[Dict[str, Any]],
    patterns: List[Dict[str, Any]],
    order_items: List[Dict[str, Any]],
    product_covers: Dict[str, str] | None = None,
    pinned_products: List[str] | None = None,
    product_categories: Dict[str, str] | None = None,
    custom_categories: List[str] | None = None,
    user_settings: Dict[str, Any] | None = None,
) -> None:
    conn = get_conn()
    cur = conn.cursor()
    cur.execute("DELETE FROM materials WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM patterns WHERE user_id = ?", (user_id,))
    cur.execute("DELETE FROM order_items WHERE user_id = ?", (user_id,))
    if product_covers is not None:
        cur.execute("DELETE FROM product_covers WHERE user_id = ?", (user_id,))
    if pinned_products is not None:
        cur.execute("DELETE FROM pinned_products WHERE user_id = ?", (user_id,))
    if product_categories is not None:
        cur.execute("DELETE FROM product_categories WHERE user_id = ?", (user_id,))
    if custom_categories is not None:
        cur.execute("DELETE FROM custom_categories WHERE user_id = ?", (user_id,))

    for m in materials:
        cur.execute(
            """
            INSERT OR REPLACE INTO materials
                (user_id, name, default_width_cm, meters_per_kg, cost_per_kg,
                 allow_180, specs_json, colors_json, photo_data_url)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                m["name"],
                float(m.get("defaultWidthCm", 150)),
                max(0.05, float(m.get("metersPerKg", 3.0))),
                max(0.0, float(m.get("costPerKg", 180))),
                1 if m.get("allow180", True) else 0,
                json.dumps(_normalize_specs(m.get("specs")), ensure_ascii=False),
                json.dumps(_normalize_colors(m.get("colors")), ensure_ascii=False),
                _normalize_photo_url(m.get("photoDataUrl", "")),
            ),
        )
    for p in patterns:
        cur.execute(
            """
            INSERT OR REPLACE INTO patterns
                (user_id, id, name, product, fabric, width_cm, height_cm,
                 qty_per_unit, orientation, allow_180, pair_opposite, direction_mark, color, poly_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                p["id"],
                p["name"],
                p["product"],
                p["fabric"],
                float(p["widthCm"]),
                float(p["heightCm"]),
                int(p.get("qtyPerUnit", 1)),
                p.get("orientation", "horizontal"),
                1 if p.get("allow180", True) else 0,
                1 if p.get("pairOpposite", False) else 0,
                p.get("directionMark") if p.get("directionMark") in ("up", "down", "left", "right") else "",
                p.get("color", "#2563eb"),
                json.dumps(p["poly"]),
            ),
        )
    for o in order_items:
        cur.execute(
            """
            INSERT OR REPLACE INTO order_items
                (user_id, product, target_units, sets_per_layer, layer_mode, manual_layers, bulk_together, bulk_blocks)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                user_id,
                o["product"],
                int(o.get("targetUnits", 60)),
                int(o.get("setsPerLayer", 3)),
                o.get("layerMode", "auto"),
                int(o.get("manualLayers", 20)),
                1 if o.get("bulkTogether", False) else 0,
                max(1, int(o.get("bulkBlocks", 2) or 2)),
            ),
        )
    if product_covers is not None:
        for prod, data_url in product_covers.items():
            if (
                isinstance(prod, str)
                and prod.strip()
                and isinstance(data_url, str)
                and data_url.startswith("data:image/")
                and len(data_url) <= 2_500_000
            ):
                cur.execute(
                    """
                    INSERT OR REPLACE INTO product_covers
                        (user_id, product, cover_data_url)
                    VALUES (?, ?, ?)
                    """,
                    (user_id, prod.strip(), data_url),
                )
    if pinned_products is not None:
        seen_pinned = set()
        for prod in pinned_products:
            if isinstance(prod, str):
                cleaned = prod.strip()
                if cleaned and cleaned not in seen_pinned:
                    seen_pinned.add(cleaned)
                    cur.execute(
                        """
                        INSERT OR REPLACE INTO pinned_products (user_id, product)
                        VALUES (?, ?)
                        """,
                        (user_id, cleaned),
                    )
    if product_categories is not None:
        for prod, cat in product_categories.items():
            if isinstance(prod, str) and isinstance(cat, str):
                p_clean = prod.strip()
                c_clean = cat.strip()[:80]
                if p_clean and c_clean:
                    cur.execute(
                        """
                        INSERT OR REPLACE INTO product_categories (user_id, product, category)
                        VALUES (?, ?, ?)
                        """,
                        (user_id, p_clean, c_clean),
                    )
    if custom_categories is not None:
        seen_cats = set()
        for name in custom_categories:
            if isinstance(name, str):
                cleaned = name.strip()[:80]
                if cleaned and cleaned not in seen_cats:
                    seen_cats.add(cleaned)
                    cur.execute(
                        """
                        INSERT OR REPLACE INTO custom_categories (user_id, name)
                        VALUES (?, ?)
                        """,
                        (user_id, cleaned),
                    )
    if user_settings is not None and isinstance(user_settings, dict):
        safe_settings = {
            "workshopName": str(user_settings.get("workshopName", "")).strip()[:80],
            "defaultTargetUnits": max(1, min(100000, int(user_settings.get("defaultTargetUnits", 60) or 60))),
            "defaultSetsPerLayer": max(1, min(100, int(user_settings.get("defaultSetsPerLayer", 3) or 3))),
            "defaultSelvageCm": max(0.0, min(10.0, float(user_settings.get("defaultSelvageCm", 2.0) if user_settings.get("defaultSelvageCm") is not None else 2.0))),
            "defaultSpacingCm": max(0.0, min(5.0, float(user_settings.get("defaultSpacingCm", 0.4) if user_settings.get("defaultSpacingCm") is not None else 0.4))),
            "defaultNestEngine": user_settings.get("defaultNestEngine") if user_settings.get("defaultNestEngine") in ("sparrow-fast", "sparrow-max", "browser") else "sparrow-fast",
            "defaultAiControlMode": "full" if user_settings.get("defaultAiControlMode") == "full" else "controlled",
            "showMarkerLabels": bool(user_settings.get("showMarkerLabels", True)),
        }
        cur.execute(
            """
            INSERT OR REPLACE INTO user_settings (user_id, settings_json)
            VALUES (?, ?)
            """,
            (user_id, json.dumps(safe_settings, ensure_ascii=False)),
        )
    conn.commit()
    conn.close()


_MAX_SAVED_NEST_JSON_BYTES = 5 * 1024 * 1024  # 5 MB per saved nesting snapshot


def _format_saved_nest_row(row: sqlite3.Row) -> Dict[str, Any]:
    try:
        parsed_result = json.loads(row["result_json"])
    except Exception:
        parsed_result = {}
    return {
        "id": row["id"],
        "name": row["name"],
        "savedDate": row["saved_date"],
        "notes": row["notes"] or "",
        "result": parsed_result,
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }


def list_saved_nests(user_id: int) -> List[Dict[str, Any]]:
    conn = get_conn()
    cur = conn.cursor()
    rows = cur.execute(
        """
        SELECT id, name, saved_date, notes, result_json, created_at, updated_at
        FROM saved_nests
        WHERE user_id = ?
        ORDER BY saved_date DESC, updated_at DESC
        """,
        (user_id,),
    ).fetchall()
    conn.close()
    return [_format_saved_nest_row(r) for r in rows]


def get_saved_nest(user_id: int, nest_id: str) -> Dict[str, Any] | None:
    conn = get_conn()
    cur = conn.cursor()
    row = cur.execute(
        """
        SELECT id, name, saved_date, notes, result_json, created_at, updated_at
        FROM saved_nests
        WHERE user_id = ? AND id = ?
        """,
        (user_id, nest_id),
    ).fetchone()
    conn.close()
    if not row:
        return None
    return _format_saved_nest_row(row)


def create_saved_nest(
    user_id: int,
    name: str,
    saved_date: str | None,
    notes: str,
    result: Dict[str, Any],
) -> Dict[str, Any]:
    clean_name = str(name or "").strip()[:120]
    if not clean_name:
        raise ValueError("Saved nesting name is required")
    clean_date = (
        str(saved_date).strip()
        if saved_date
        else datetime.now(timezone.utc).strftime("%Y-%m-%d")
    )
    clean_notes = str(notes or "").strip()[:4000]
    result_str = json.dumps(result, ensure_ascii=False)
    if len(result_str.encode("utf-8")) > _MAX_SAVED_NEST_JSON_BYTES:
        raise ValueError("Saved nesting snapshot exceeds maximum allowed size")

    nest_id = str(uuid.uuid4())
    now_iso = datetime.now(timezone.utc).isoformat()
    conn = get_conn()
    cur = conn.cursor()
    cur.execute(
        """
        INSERT INTO saved_nests
            (user_id, id, name, saved_date, notes, result_json, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            user_id,
            nest_id,
            clean_name,
            clean_date,
            clean_notes,
            result_str,
            now_iso,
            now_iso,
        ),
    )
    conn.commit()
    row = cur.execute(
        """
        SELECT id, name, saved_date, notes, result_json, created_at, updated_at
        FROM saved_nests
        WHERE user_id = ? AND id = ?
        """,
        (user_id, nest_id),
    ).fetchone()
    conn.close()
    return _format_saved_nest_row(row)


def update_saved_nest(
    user_id: int,
    nest_id: str,
    name: str | None = None,
    saved_date: str | None = None,
    notes: str | None = None,
    result: Dict[str, Any] | None = None,
) -> Dict[str, Any] | None:
    conn = get_conn()
    cur = conn.cursor()
    existing = cur.execute(
        """
        SELECT id, name, saved_date, notes, result_json, created_at, updated_at
        FROM saved_nests
        WHERE user_id = ? AND id = ?
        """,
        (user_id, nest_id),
    ).fetchone()
    if not existing:
        conn.close()
        return None

    next_name = existing["name"]
    if name is not None:
        cleaned = str(name).strip()[:120]
        if not cleaned:
            conn.close()
            raise ValueError("Saved nesting name cannot be empty")
        next_name = cleaned

    next_date = str(saved_date).strip() if saved_date is not None else existing["saved_date"]
    next_notes = str(notes).strip()[:4000] if notes is not None else existing["notes"]

    next_result_json = existing["result_json"]
    if result is not None:
        serialized = json.dumps(result, ensure_ascii=False)
        if len(serialized.encode("utf-8")) > _MAX_SAVED_NEST_JSON_BYTES:
            conn.close()
            raise ValueError("Saved nesting snapshot exceeds maximum allowed size")
        next_result_json = serialized

    now_iso = datetime.now(timezone.utc).isoformat()
    cur.execute(
        """
        UPDATE saved_nests
        SET name = ?, saved_date = ?, notes = ?, result_json = ?, updated_at = ?
        WHERE user_id = ? AND id = ?
        """,
        (next_name, next_date, next_notes, next_result_json, now_iso, user_id, nest_id),
    )
    conn.commit()
    row = cur.execute(
        """
        SELECT id, name, saved_date, notes, result_json, created_at, updated_at
        FROM saved_nests
        WHERE user_id = ? AND id = ?
        """,
        (user_id, nest_id),
    ).fetchone()
    conn.close()
    return _format_saved_nest_row(row)


def delete_saved_nest(user_id: int, nest_id: str) -> bool:
    conn = get_conn()
    cur = conn.cursor()
    cur.execute(
        "DELETE FROM saved_nests WHERE user_id = ? AND id = ?",
        (user_id, nest_id),
    )
    deleted = cur.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


def get_best_nest_cache(user_id: int, problem_hash: str) -> Dict[str, Any] | None:
    conn = get_conn()
    cur = conn.cursor()
    row = cur.execute(
        """
        SELECT problem_hash, marker_length_cm, placed_count, rng_seed,
               sparrow_solution_json, result_json, updated_at
        FROM nest_best_cache
        WHERE user_id = ? AND problem_hash = ?
        """,
        (user_id, problem_hash),
    ).fetchone()
    conn.close()
    if not row:
        return None
    try:
        parsed_result = json.loads(row["result_json"])
    except Exception:
        return None
    sparrow_sol = None
    if row["sparrow_solution_json"]:
        try:
            sparrow_sol = json.loads(row["sparrow_solution_json"])
        except Exception:
            sparrow_sol = None
    return {
        "problemHash": row["problem_hash"],
        "markerLengthCm": float(row["marker_length_cm"]),
        "placedCount": int(row["placed_count"]),
        "rngSeed": row["rng_seed"],
        "sparrowSolution": sparrow_sol,
        "result": parsed_result,
        "updatedAt": row["updated_at"],
    }


def upsert_best_nest_cache(
    user_id: int,
    problem_hash: str,
    marker_length_cm: float,
    placed_count: int,
    rng_seed: int | None,
    sparrow_solution: Dict[str, Any] | None,
    result: Dict[str, Any],
) -> None:
    result_str = json.dumps(result, ensure_ascii=False)
    if len(result_str.encode("utf-8")) > _MAX_SAVED_NEST_JSON_BYTES:
        return
    sol_str = json.dumps(sparrow_solution, ensure_ascii=False) if sparrow_solution else ""
    if len(sol_str.encode("utf-8")) > _MAX_SAVED_NEST_JSON_BYTES:
        sol_str = ""
    now_iso = datetime.now(timezone.utc).isoformat()
    conn = get_conn()
    cur = conn.cursor()
    cur.execute(
        """
        INSERT OR REPLACE INTO nest_best_cache
            (user_id, problem_hash, marker_length_cm, placed_count,
             rng_seed, sparrow_solution_json, result_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            user_id,
            problem_hash,
            float(marker_length_cm),
            int(placed_count),
            int(rng_seed) if rng_seed is not None else None,
            sol_str,
            result_str,
            now_iso,
        ),
    )
    conn.commit()
    conn.close()


_MAX_MODEL3D_MESH_JSON_BYTES = 8 * 1024 * 1024  # 8 MB max per 3D mesh record


def _safe_json_obj(raw: Any) -> Dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    return {}


def _safe_json_list(raw: Any) -> List[Any]:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str) and raw:
        try:
            parsed = json.loads(raw)
            if isinstance(parsed, list):
                return parsed
        except Exception:
            pass
    return []


def _format_product_3d_row(row: sqlite3.Row, include_mesh: bool = True) -> Dict[str, Any]:
    photo_params = _safe_json_obj(row["photo_params_json"])
    contour_params = _safe_json_obj(row["contour_params_json"])
    metrics = _safe_json_obj(row["metrics_json"])
    out: Dict[str, Any] = {
        "schemaVersion": "1.0",
        "modelCode": row["product"],
        "product": row["product"],
        "category": row["category"] or "",
        "geometryFamily": row["geometry_family"] or "seat_coccyx",
        "sourceType": row["source_type"] or "auto_generated",
        "generationStatus": row["generation_status"] or "ready",
        "seamAllowanceCm": float(row["seam_allowance_cm"]),
        "bucketDepthCm": float(row["bucket_depth_cm"]),
        "rimFilletCm": float(row["rim_fillet_cm"]),
        "foamDensityKgM3": float(row["foam_density_kg_m3"]),
        "foamCostPerKg": float(row["foam_cost_per_kg"]),
        "coverColorHex": row["cover_color_hex"] or "#283882",
        "hasCoolingGel": bool(row["has_cooling_gel"]),
        "contourParams": contour_params or {
            "bucketDepth": float(row["bucket_depth_cm"]),
            "rimFillet": float(row["rim_fillet_cm"]),
            "hasGelWell": bool(row["has_cooling_gel"]),
        },
        "photoParams": photo_params,
        "metrics": metrics,
        "notes": row["notes"] or "",
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
    }
    if include_mesh:
        out["meshJson"] = _safe_json_obj(row["mesh_json"])
    return out


def list_product_3d_models(
    user_id: int,
    *,
    include_mesh: bool = False,
    only_ready: bool = False,
) -> List[Dict[str, Any]]:
    conn = get_conn()
    cur = conn.cursor()
    cols = (
        "*"
        if include_mesh
        else (
            "user_id, product, category, geometry_family, source_type, generation_status, "
            "seam_allowance_cm, bucket_depth_cm, rim_fillet_cm, foam_density_kg_m3, foam_cost_per_kg, "
            "cover_color_hex, has_cooling_gel, photo_params_json, contour_params_json, metrics_json, "
            "notes, created_at, updated_at"
        )
    )
    if only_ready:
        rows = cur.execute(
            f"SELECT {cols} FROM product_3d_models WHERE user_id = ? AND generation_status = 'ready' ORDER BY product ASC",
            (user_id,),
        ).fetchall()
    else:
        rows = cur.execute(
            f"SELECT {cols} FROM product_3d_models WHERE user_id = ? ORDER BY product ASC",
            (user_id,),
        ).fetchall()
    conn.close()
    return [_format_product_3d_row(r, include_mesh=include_mesh) for r in rows]


def get_product_3d_model(
    user_id: int,
    product: str,
    *,
    include_mesh: bool = True,
) -> Dict[str, Any] | None:
    clean_prod = str(product or "").strip()
    if not clean_prod:
        return None
    conn = get_conn()
    cur = conn.cursor()
    row = cur.execute(
        "SELECT * FROM product_3d_models WHERE user_id = ? AND product = ?",
        (user_id, clean_prod),
    ).fetchone()
    if row is None:
        row = cur.execute(
            "SELECT * FROM product_3d_models WHERE user_id = ? AND LOWER(TRIM(product)) = LOWER(?)",
            (user_id, clean_prod),
        ).fetchone()
    conn.close()
    if not row:
        return None
    return _format_product_3d_row(row, include_mesh=include_mesh)


def upsert_product_3d_model(
    user_id: int,
    product: str,
    data: Dict[str, Any],
) -> Dict[str, Any]:
    clean_prod = str(product or "").strip()[:120]
    if not clean_prod:
        raise ValueError("Product code is required")

    now_iso = datetime.now(timezone.utc).isoformat()
    mesh_str = json.dumps(data.get("meshJson") or {}, ensure_ascii=False)
    if len(mesh_str.encode("utf-8")) > _MAX_MODEL3D_MESH_JSON_BYTES:
        raise ValueError("Generated 3D mesh JSON exceeds maximum allowed size")

    photo_params = data.get("photoParams") or {}
    seam_cm = float(data.get("seamAllowanceCm", 0.0))
    bucket_cm = float(data.get("bucketDepthCm", 0.0))
    rim_cm = float(data.get("rimFilletCm", photo_params.get("rimFilletCm", 0.75)))
    density = float(data.get("foamDensityKgM3", 50.0))
    foam_cost = float(data.get("foamCostPerKg", 145.0))
    has_gel = bool(data.get("hasCoolingGel", photo_params.get("hasCoolingGel", True)))
    cover_hex = str(data.get("coverColorHex") or photo_params.get("coverColorHex") or "#283882").strip()[:16]
    if not (len(cover_hex) == 7 and cover_hex.startswith("#")):
        cover_hex = "#283882"

    contour_params = data.get("contourParams") or {
        "bucketDepth": round(bucket_cm, 2),
        "rimFillet": round(rim_cm, 2),
        "hasGelWell": has_gel,
    }
    metrics = data.get("metrics") or {}

    conn = get_conn()
    cur = conn.cursor()
    existing = cur.execute(
        "SELECT created_at FROM product_3d_models WHERE user_id = ? AND product = ?",
        (user_id, clean_prod),
    ).fetchone()
    created_at = existing["created_at"] if existing else now_iso

    cur.execute(
        """
        INSERT OR REPLACE INTO product_3d_models (
            user_id, product, category, geometry_family, source_type, generation_status,
            seam_allowance_cm, bucket_depth_cm, rim_fillet_cm, foam_density_kg_m3, foam_cost_per_kg,
            cover_color_hex, has_cooling_gel, photo_params_json, contour_params_json,
            metrics_json, mesh_json, notes, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            user_id,
            clean_prod,
            str(data.get("category") or "").strip()[:80],
            str(data.get("geometryFamily") or "seat_coccyx").strip()[:60],
            str(data.get("sourceType") or "auto_generated").strip()[:60],
            str(data.get("generationStatus") or "ready").strip()[:40],
            seam_cm,
            bucket_cm,
            rim_cm,
            density,
            foam_cost,
            cover_hex,
            1 if has_gel else 0,
            json.dumps(photo_params, ensure_ascii=False),
            json.dumps(contour_params, ensure_ascii=False),
            json.dumps(metrics, ensure_ascii=False),
            mesh_str,
            str(data.get("notes") or "").strip()[:2000],
            created_at,
            now_iso,
        ),
    )
    conn.commit()
    row = cur.execute(
        "SELECT * FROM product_3d_models WHERE user_id = ? AND product = ?",
        (user_id, clean_prod),
    ).fetchone()
    conn.close()
    return _format_product_3d_row(row, include_mesh=True)


def delete_product_3d_model(user_id: int, product: str) -> bool:
    clean_prod = str(product or "").strip()
    if not clean_prod:
        return False
    conn = get_conn()
    cur = conn.cursor()
    cur.execute(
        "DELETE FROM product_3d_models WHERE user_id = ? AND product = ?",
        (user_id, clean_prod),
    )
    deleted = cur.rowcount > 0
    conn.commit()
    conn.close()
    return deleted


def resolve_sync_user_id(sync_email: str | None = None) -> int | None:
    """Resolve the authoritative factory account user_id for service-to-service Inspecto sync."""
    target_email = (
        str(sync_email or os.getenv("NESTOR_SYNC_USER_EMAIL") or get_settings().NESTOR_SYNC_USER_EMAIL or "")
        .strip()
        .lower()
    )
    conn = get_conn()
    cur = conn.cursor()
    if target_email:
        row = cur.execute(
            "SELECT user_id FROM users WHERE LOWER(email) = ? AND is_active = 1",
            (target_email,),
        ).fetchone()
        conn.close()
        return int(row["user_id"]) if row else None

    row = cur.execute(
        """
        SELECT u.user_id,
               (SELECT COUNT(*) FROM product_3d_models m WHERE m.user_id = u.user_id) AS m3d_cnt,
               (SELECT COUNT(*) FROM patterns p WHERE p.user_id = u.user_id) AS pat_cnt
        FROM users u
        WHERE u.is_active = 1
        ORDER BY m3d_cnt DESC, pat_cnt DESC, u.user_id ASC
        LIMIT 1
        """
    ).fetchone()
    conn.close()
    return int(row["user_id"]) if row else None


def upsert_model3d_batch_job(user_id: int, job_data: Dict[str, Any]) -> Dict[str, Any]:
    now_iso = datetime.now(timezone.utc).isoformat()
    job_id = str(job_data["jobId"])
    conn = get_conn()
    cur = conn.cursor()
    existing = cur.execute(
        "SELECT created_at FROM model3d_batch_jobs WHERE user_id = ? AND job_id = ?",
        (user_id, job_id),
    ).fetchone()
    created_at = existing["created_at"] if existing else str(job_data.get("createdAt") or now_iso)
    cur.execute(
        """
        INSERT OR REPLACE INTO model3d_batch_jobs (
            user_id, job_id, status, categories_json, overwrite_existing, use_ai_photo,
            total_eligible, processed_count, generated_count, skipped_existing_count,
            skipped_no_pattern_count, failed_count, items_json, error_message,
            created_at, updated_at, finished_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            user_id,
            job_id,
            str(job_data.get("status") or "queued"),
            json.dumps(job_data.get("categories") or [], ensure_ascii=False),
            1 if job_data.get("overwriteExisting") else 0,
            1 if job_data.get("useAiPhoto") else 0,
            int(job_data.get("totalEligible", 0)),
            int(job_data.get("processedCount", 0)),
            int(job_data.get("generatedCount", 0)),
            int(job_data.get("skippedExistingCount", 0)),
            int(job_data.get("skippedNoPatternCount", 0)),
            int(job_data.get("failedCount", 0)),
            json.dumps(job_data.get("items") or [], ensure_ascii=False),
            str(job_data.get("errorMessage") or "")[:1000],
            created_at,
            now_iso,
            job_data.get("finishedAt"),
        ),
    )
    conn.commit()
    conn.close()
    return get_model3d_batch_job(user_id, job_id) or job_data


def get_model3d_batch_job(user_id: int, job_id: str) -> Dict[str, Any] | None:
    conn = get_conn()
    cur = conn.cursor()
    row = cur.execute(
        "SELECT * FROM model3d_batch_jobs WHERE user_id = ? AND job_id = ?",
        (user_id, str(job_id)),
    ).fetchone()
    conn.close()
    if not row:
        return None
    total = int(row["total_eligible"])
    proc = int(row["processed_count"])
    pct = 100 if row["status"] == "completed" else (int(round(100 * proc / total)) if total > 0 else 0)
    return {
        "jobId": row["job_id"],
        "status": row["status"],
        "progressPct": min(100, max(0, pct)),
        "categories": _safe_json_list(row["categories_json"]),
        "overwriteExisting": bool(row["overwrite_existing"]),
        "useAiPhoto": bool(row["use_ai_photo"]),
        "totalEligible": total,
        "processedCount": proc,
        "generatedCount": int(row["generated_count"]),
        "skippedExistingCount": int(row["skipped_existing_count"]),
        "skippedNoPatternCount": int(row["skipped_no_pattern_count"]),
        "failedCount": int(row["failed_count"]),
        "items": _safe_json_list(row["items_json"]),
        "errorMessage": row["error_message"] or "",
        "createdAt": row["created_at"],
        "updatedAt": row["updated_at"],
        "finishedAt": row["finished_at"],
    }
