import base64
import os
import struct
import sys
import tempfile
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import cv2
import numpy as np
from fastapi.testclient import TestClient
from passlib.context import CryptContext

BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))


def _create_user_and_token(client: TestClient, email: str, password: str = "StrongPass123!"):
    from app.database import get_conn

    pwd_ctx = CryptContext(schemes=["bcrypt"], deprecated="auto")
    now_iso = datetime.now(timezone.utc).isoformat()
    conn = get_conn()
    cur = conn.cursor()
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
        (str(uuid.uuid4()), email.lower(), pwd_ctx.hash(password), now_iso, now_iso),
    )
    conn.commit()
    conn.close()

    login_resp = client.post(
        "/api/v1/auth/login",
        json={"email": email.lower(), "password": password},
    )
    assert login_resp.status_code == 200, login_resp.text
    token = login_resp.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _make_cover_data_url(rgb=(40, 56, 130)) -> str:
    """Create a synthetic cover photo PNG data URL with white border and colored cushion center."""
    img = np.full((80, 100, 3), 255, dtype=np.uint8)
    bgr = (rgb[2], rgb[1], rgb[0])
    img[15:65, 15:85] = bgr
    ok, enc = cv2.imencode(".png", img)
    assert ok
    b64 = base64.b64encode(enc.tobytes()).decode("ascii")
    return f"data:image/png;base64,{b64}"


def _ht209_fixture_patterns():
    """Digitized 1:1 pattern parts for HT209 coccyx seat cushion (U-cutout rear + W-wave front + side walls)."""
    # Base with rear U-cutout around x=0.5, y=0.53..1.0
    base_poly = [
        [0.08, 0.01],
        [0.92, 0.01],
        [0.97, 0.15],
        [0.99, 0.55],
        [0.96, 0.82],
        [0.64, 0.99],
        [0.58, 0.99],
        [0.56, 0.62],
        [0.53, 0.54],
        [0.50, 0.52],
        [0.47, 0.54],
        [0.44, 0.62],
        [0.42, 0.99],
        [0.36, 0.99],
        [0.04, 0.82],
        [0.01, 0.55],
        [0.03, 0.15],
    ]
    top_poly = base_poly
    # Front W-wall (41.8 x 9.3 cm): flat bottom at y=1.0, W-wave top at y=0.0..0.41
    front_poly = [
        [0.00, 0.12],
        [0.24, 0.39],
        [0.50, 0.00],
        [0.76, 0.39],
        [1.00, 0.12],
        [0.98, 0.99],
        [0.02, 0.99],
    ]
    rear_u_poly = [
        [0.07, 0.00],
        [0.28, 0.58],
        [0.72, 0.58],
        [0.93, 0.00],
        [1.00, 0.45],
        [0.86, 0.99],
        [0.14, 0.99],
        [0.00, 0.45],
    ]
    side_poly = [
        [0.00, 0.45],
        [0.60, 0.00],
        [1.00, 0.72],
        [0.93, 1.00],
        [0.65, 0.57],
        [0.15, 1.00],
        [0.02, 0.80],
    ]
    return [
        {
            "id": "HT209-1",
            "name": "1_ Base",
            "product": "HT209",
            "fabric": "قماش شنط",
            "widthCm": 44.6,
            "heightCm": 44.7,
            "qtyPerUnit": 1,
            "orientation": "horizontal",
            "allow180": True,
            "color": "#059669",
            "poly": base_poly,
        },
        {
            "id": "HT209-1_2",
            "name": "2_ Top Velvet",
            "product": "HT209",
            "fabric": "قطيفة",
            "widthCm": 47.5,
            "heightCm": 39.3,
            "qtyPerUnit": 1,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#2563eb",
            "poly": top_poly,
        },
        {
            "id": "HT209-2",
            "name": "3_ Front W-Wall",
            "product": "HT209",
            "fabric": "قطيفة",
            "widthCm": 41.8,
            "heightCm": 9.3,
            "qtyPerUnit": 1,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#e11d48",
            "poly": front_poly,
        },
        {
            "id": "HT209-2_4",
            "name": "4_ Rear U-Wall",
            "product": "HT209",
            "fabric": "قطيفة",
            "widthCm": 35.4,
            "heightCm": 11.6,
            "qtyPerUnit": 1,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#7c3aed",
            "poly": rear_u_poly,
        },
        {
            "id": "HT209-2_5",
            "name": "5_ Side Wall",
            "product": "HT209",
            "fabric": "قطيفة",
            "widthCm": 50.8,
            "heightCm": 14.8,
            "qtyPerUnit": 2,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#d97706",
            "poly": side_poly,
        },
    ]


def _ht312_fixture_patterns():
    """Digitized 1:1 pattern parts for HT312-HT302 bolstered lumbar backrest."""
    return [
        {
            "id": "HT312-3",
            "name": "Back Panel",
            "product": "HT312-HT302",
            "fabric": "قماش محبب",
            "widthCm": 29.4,
            "heightCm": 45.0,
            "qtyPerUnit": 1,
            "orientation": "vertical",
            "allow180": True,
            "color": "#059669",
            "poly": [[0.01, 0.01], [0.99, 0.01], [0.98, 0.99], [0.01, 0.99]],
        },
        {
            "id": "HT312-1_2",
            "name": "Side Gusset",
            "product": "HT312-HT302",
            "fabric": "قطيفة",
            "widthCm": 45.1,
            "heightCm": 12.0,
            "qtyPerUnit": 2,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#d97706",
            "poly": [
                [0.00, 0.92],
                [0.16, 0.50],
                [0.38, 0.46],
                [0.69, 0.00],
                [0.73, 0.00],
                [0.98, 0.42],
                [1.00, 0.78],
                [0.98, 1.00],
                [0.02, 0.97],
            ],
        },
        {
            "id": "HT312-3_2",
            "name": "Front Bolster Wrap",
            "product": "HT312-HT302",
            "fabric": "قطيفة",
            "widthCm": 50.3,
            "heightCm": 39.7,
            "qtyPerUnit": 1,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#2563eb",
            "poly": [
                [0.35, 0.00],
                [0.65, 0.04],
                [0.96, 0.11],
                [0.99, 0.55],
                [0.97, 0.84],
                [0.50, 0.99],
                [0.15, 0.90],
                [0.01, 0.75],
                [0.00, 0.19],
            ],
        },
    ]


def _ht402_pillow_patterns():
    return [
        {
            "id": "HT402-1",
            "name": "Gusset Strip",
            "product": "HT402",
            "fabric": "قطيفة",
            "widthCm": 82.4,
            "heightCm": 11.8,
            "qtyPerUnit": 1,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#2563eb",
            "poly": [[0.02, 0.05], [0.98, 0.05], [0.98, 0.95], [0.02, 0.95]],
        },
        {
            "id": "HT402-2",
            "name": "Pillow Top Face",
            "product": "HT402",
            "fabric": "قطيفة",
            "widthCm": 30.8,
            "heightCm": 32.6,
            "qtyPerUnit": 1,
            "orientation": "horizontal",
            "allow180": False,
            "color": "#0891b2",
            "poly": [
                [0.15, 0.03],
                [0.85, 0.03],
                [0.98, 0.25],
                [0.98, 0.78],
                [0.82, 0.97],
                [0.50, 0.84],
                [0.18, 0.97],
                [0.02, 0.78],
                [0.02, 0.25],
            ],
        },
    ]


def _bag_patterns():
    return [
        {
            "id": "BAG-1",
            "name": "Bag Panel",
            "product": "شنطة عصعص",
            "fabric": "مشمع شنط",
            "widthCm": 46.0,
            "heightCm": 46.0,
            "qtyPerUnit": 2,
            "orientation": "horizontal",
            "allow180": True,
            "color": "#64748b",
            "poly": [[0, 0], [1, 0], [1, 1], [0, 1]],
        }
    ]


class TestModel3DEngineAndSyncAPI(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._prev_db = os.environ.get("DB_PATH")
        self._prev_jwt = os.environ.get("JWT_SECRET")
        self._prev_sync_key = os.environ.get("INTERNAL_SYNC_KEY")
        self._prev_sync_email = os.environ.get("NESTOR_SYNC_USER_EMAIL")

        os.environ["DB_PATH"] = str(Path(self._tmp.name) / "test_model3d.db")
        os.environ["JWT_SECRET"] = "test-jwt-secret-for-model3d-suite-987654321"
        os.environ["INTERNAL_SYNC_KEY"] = "shared-32-char-nestor-inspecto-sync-secret"
        os.environ["NESTOR_SYNC_USER_EMAIL"] = "factory@nestor.local"

        from app.database import init_db
        from app.main import app
        from app.routes.auth import limiter

        limiter.reset()
        init_db()
        self.client = TestClient(app)

    def tearDown(self):
        from app.routes.auth import limiter

        limiter.reset()
        for key, prev in (
            ("DB_PATH", self._prev_db),
            ("JWT_SECRET", self._prev_jwt),
            ("INTERNAL_SYNC_KEY", self._prev_sync_key),
            ("NESTOR_SYNC_USER_EMAIL", self._prev_sync_email),
        ):
            if prev is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = prev
        self._tmp.cleanup()

    def _seed_workspace(self, headers):
        patterns = (
            _ht209_fixture_patterns()
            + _ht312_fixture_patterns()
            + _ht402_pillow_patterns()
            + _bag_patterns()
        )
        payload = {
            "materials": [
                {
                    "name": "قطيفة",
                    "defaultWidthCm": 150,
                    "metersPerKg": 3.0,
                    "costPerKg": 180,
                    "allow180": False,
                },
                {
                    "name": "قماش شنط",
                    "defaultWidthCm": 150,
                    "metersPerKg": 3.5,
                    "costPerKg": 120,
                    "allow180": True,
                },
            ],
            "patterns": patterns,
            "orderItems": [{"product": "HT209", "targetUnits": 60, "setsPerLayer": 3}],
            "productCovers": {"HT209": _make_cover_data_url((40, 56, 130))},
            "productCategories": {
                "HT209": "Seats",
                "HT312-HT302": "Supports",
                "HT402": "Pillows",
                "شنطة عصعص": "شنط",
                "HT999-MISSING": "Seats",
            },
            "customCategories": ["Seats", "Supports", "Pillows", "شنط"],
        }
        resp = self.client.put("/api/state", headers=headers, json=payload)
        self.assertEqual(resp.status_code, 200, resp.text)

    def test_ht209_and_ht312_watertight_volumes_and_stl_obj_exports(self):
        from app.model3d_engine import evaluate_mesh_json

        headers = _create_user_and_token(self.client, "factory@nestor.local")
        self._seed_workspace(headers)

        # 1. HT209 (Seats -> seat_coccyx): net (0.0 cm) and sewn (0.5 cm) verification
        r209 = self.client.get("/api/model3d/products/HT209", headers=headers)
        self.assertEqual(r209.status_code, 200, r209.text)
        m209 = r209.json()
        self.assertEqual(m209["geometryFamily"], "seat_coccyx")
        self.assertTrue(m209["metrics"]["isWatertight"])
        # Net volume in realistic 10.5..12.2 L orthopedic range (~11.38 L reference)
        self.assertGreaterEqual(m209["metrics"]["volumeLiters"], 10.4)
        self.assertLessEqual(m209["metrics"]["volumeLiters"], 12.4)
        self.assertGreater(len(m209["meshJson"]["verts"]), 900)

        eval209_sewn = evaluate_mesh_json(
            m209["meshJson"],
            seam_allowance_cm=0.5,
            photo_params=m209["photoParams"],
            pattern_area_cm2=m209["metrics"]["patternAreaCm2"],
        )
        self.assertEqual(eval209_sewn["openEdges"], 0)
        self.assertGreaterEqual(eval209_sewn["metrics"]["volumeLiters"], 8.4)
        self.assertLessEqual(eval209_sewn["metrics"]["volumeLiters"], 10.1)

        # 2. HT312-HT302 (Supports -> backrest_bolstered): net (~10.40 L) & sewn (~8.35 L)
        r312 = self.client.get("/api/model3d/products/HT312-HT302", headers=headers)
        self.assertEqual(r312.status_code, 200, r312.text)
        m312 = r312.json()
        self.assertEqual(m312["geometryFamily"], "backrest_bolstered")
        self.assertTrue(m312["metrics"]["isWatertight"])
        self.assertGreaterEqual(m312["metrics"]["volumeLiters"], 9.5)
        self.assertLessEqual(m312["metrics"]["volumeLiters"], 11.4)

        eval312_sewn = evaluate_mesh_json(
            m312["meshJson"],
            seam_allowance_cm=0.5,
            photo_params=m312["photoParams"],
            pattern_area_cm2=m312["metrics"]["patternAreaCm2"],
        )
        self.assertEqual(eval312_sewn["openEdges"], 0)
        self.assertGreaterEqual(eval312_sewn["metrics"]["volumeLiters"], 7.6)
        self.assertLessEqual(eval312_sewn["metrics"]["volumeLiters"], 9.3)

        # 3. Binary 1:1 STL (mm) and Wavefront OBJ (cm) downloads + security headers
        stl_resp = self.client.get("/api/model3d/products/HT209/stl?sa=0.5", headers=headers)
        self.assertEqual(stl_resp.status_code, 200)
        self.assertEqual(stl_resp.headers.get("x-content-type-options"), "nosniff")
        self.assertIn("attachment;", stl_resp.headers.get("content-disposition", ""))
        stl_bytes = stl_resp.content
        self.assertGreater(len(stl_bytes), 84)
        num_tris = struct.unpack("<I", stl_bytes[80:84])[0]
        self.assertEqual(len(stl_bytes), 84 + num_tris * 50)

        obj_resp = self.client.get("/api/model3d/products/HT209/obj?sa=0.5", headers=headers)
        self.assertEqual(obj_resp.status_code, 200)
        self.assertIn("v ", obj_resp.text)
        self.assertIn("f ", obj_resp.text)

    def test_batch_category_filter_missing_skip_and_overwrite_protection(self):
        headers = _create_user_and_token(self.client, "factory@nestor.local")
        self._seed_workspace(headers)

        # Save manual calibration on HT209 first (0.5 cm seam, 55 kg/m³)
        cal_resp = self.client.put(
            "/api/model3d/products/HT209/calibration",
            headers=headers,
            json={
                "seamAllowanceCm": 0.5,
                "bucketDepthCm": 0.2,
                "rimFilletCm": 0.8,
                "foamDensityKgM3": 55.0,
                "foamCostPerKg": 160.0,
                "photoCalibrated": True,
                "notes": "Verified master mold v1",
            },
        )
        self.assertEqual(cal_resp.status_code, 200, cal_resp.text)
        cal_vol = cal_resp.json()["metrics"]["volumeLiters"]

        # Preview batch for Seats, Pillows, Support (singular & plural aliases; excludes 'شنط')
        prev_resp = self.client.post(
            "/api/model3d/batch/preview",
            headers=headers,
            json={"categories": ["Seats", "Pillows", "Support"], "overwriteExisting": False},
        )
        self.assertEqual(prev_resp.status_code, 200, prev_resp.text)
        prev = prev_resp.json()
        # HT312-HT302 and HT402 are eligible; HT209 is protected; HT999-MISSING is skipped_no_pattern; شنطة عصعص is excluded
        self.assertEqual(prev["eligibleCount"], 2)
        self.assertEqual(prev["skippedExistingCount"], 1)
        self.assertEqual(prev["skippedNoPatternCount"], 1)
        preview_prods = {it["product"] for it in prev["items"]}
        self.assertNotIn("شنطة عصعص", preview_prods)

        # Execute batch synchronously with overwriteExisting=False
        batch_resp = self.client.post(
            "/api/model3d/batch/jobs?sync=true",
            headers=headers,
            json={"categories": ["Seats", "Pillows", "Support"], "overwriteExisting": False},
        )
        self.assertEqual(batch_resp.status_code, 200, batch_resp.text)
        job = batch_resp.json()
        self.assertEqual(job["status"], "completed")
        self.assertEqual(job["generatedCount"], 2)
        self.assertEqual(job["skippedExistingCount"], 1)
        self.assertEqual(job["skippedNoPatternCount"], 1)

        # Confirm HT209 manual calibration was NOT overwritten
        after_209 = self.client.get("/api/model3d/products/HT209", headers=headers).json()
        self.assertEqual(after_209["seamAllowanceCm"], 0.5)
        self.assertEqual(after_209["foamDensityKgM3"], 55.0)
        self.assertEqual(after_209["metrics"]["volumeLiters"], cal_vol)
        self.assertEqual(after_209["notes"], "Verified master mold v1")

    def test_cover_photo_calibration_and_internal_inspecto_sync_bridge(self):
        headers_a = _create_user_and_token(self.client, "factory@nestor.local")
        headers_b = _create_user_and_token(self.client, "other@nestor.local")
        self._seed_workspace(headers_a)

        # Mock Gemini Vision calibration to verify AI photo calibration pipeline end-to-end
        mocked_ai = {
            "baseWedgeCm": 7.6,
            "rearHornGain": 5.5,
            "outerSlopeGain": 2.0,
            "uSaddleDepth": 5.4,
            "wellDepth": 2.6,
            "thighChannelDepth": 1.2,
            "rimFilletCm": 0.8,
            "hasCoolingGel": True,
            "coverColorHex": "#283882",
            "notes": "Gemini calibrated navy velvet orthopedic seat",
        }
        with (
            patch("app.ai_assistant.is_ai_configured", return_value=True),
            patch("app.ai_assistant.calibrate_3d_from_cover", return_value=mocked_ai),
        ):
            cal_photo_resp = self.client.post(
                "/api/model3d/products/HT209/calibrate-photo",
                headers=headers_a,
            )
        self.assertEqual(cal_photo_resp.status_code, 200, cal_photo_resp.text)
        cal_data = cal_photo_resp.json()
        self.assertEqual(cal_data["sourceType"], "photo_calibrated")
        self.assertEqual(cal_data["coverColorHex"], "#283882")
        self.assertEqual(cal_data["photoParams"]["baseWedgeCm"], 7.6)

        # Multi-tenant isolation: User B cannot view or delete User A's HT209 3D model
        self.assertEqual(
            self.client.get("/api/model3d/products", headers=headers_b).json()["items"],
            [],
        )
        self.assertEqual(
            self.client.delete("/api/model3d/products/HT209", headers=headers_b).status_code,
            404,
        )

        # Internal Inspecto Sync Bridge security: missing or wrong key -> 401
        self.assertEqual(self.client.get("/api/internal/model3d").status_code, 401)
        self.assertEqual(
            self.client.get(
                "/api/internal/model3d",
                headers={"X-Internal-Sync-Key": "wrong-secret"},
            ).status_code,
            401,
        )

        # Valid X-Internal-Sync-Key -> list summaries, fetch full payload + meshJson, fetch binary STL
        sync_headers = {"X-Internal-Sync-Key": "shared-32-char-nestor-inspecto-sync-secret"}
        list_sync = self.client.get("/api/internal/model3d", headers=sync_headers)
        self.assertEqual(list_sync.status_code, 200, list_sync.text)
        items = list_sync.json()["items"]
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["modelCode"], "HT209")

        detail_sync = self.client.get("/api/internal/model3d/HT209", headers=sync_headers)
        self.assertEqual(detail_sync.status_code, 200, detail_sync.text)
        payload = detail_sync.json()
        self.assertEqual(payload["schemaVersion"], "1.0")
        self.assertEqual(payload["modelCode"], "HT209")
        self.assertEqual(payload["sourceType"], "photo_calibrated")
        self.assertIn("verts", payload["meshJson"])
        self.assertEqual(
            payload["metrics"]["volumeLiters"],
            cal_data["metrics"]["volumeLiters"],
        )

        stl_sync = self.client.get("/api/internal/model3d/HT209/stl", headers=sync_headers)
        self.assertEqual(stl_sync.status_code, 200)
        self.assertGreater(len(stl_sync.content), 84)

    def test_legacy_v0_draft_schema_auto_migrates_cleanly(self):
        import sqlite3
        from app.database import _MIGRATED_MODEL3D_DBS, _resolve_db_path

        headers = _create_user_and_token(self.client, "factory@nestor.local")
        self._seed_workspace(headers)

        # Simulate legacy v0 draft tables lacking bucket_depth_cm / metrics_json / job_id
        db_path = _resolve_db_path()
        raw_conn = sqlite3.connect(db_path)
        raw_conn.executescript(
            """
            DROP TABLE IF EXISTS product_3d_models;
            DROP TABLE IF EXISTS model3d_batch_jobs;
            CREATE TABLE product_3d_models (
                user_id INTEGER NOT NULL,
                product TEXT NOT NULL,
                volume_cm3 REAL,
                mesh_json TEXT,
                PRIMARY KEY (user_id, product)
            );
            CREATE TABLE model3d_batch_jobs (
                id TEXT PRIMARY KEY,
                user_id INTEGER NOT NULL,
                results_json TEXT
            );
            """
        )
        raw_conn.commit()
        raw_conn.close()
        _MIGRATED_MODEL3D_DBS.discard(str(Path(db_path).resolve()))

        # Next batch job call must auto-migrate without OperationalError and succeed
        batch_resp = self.client.post(
            "/api/model3d/batch/jobs?sync=true",
            headers=headers,
            json={"categories": ["Seats", "Pillows", "Supports"], "overwriteExisting": False},
        )
        self.assertEqual(batch_resp.status_code, 200, batch_resp.text)
        self.assertEqual(batch_resp.json()["generatedCount"], 3)

    def test_modular_router_catalog_part_summary_and_per_sku_donut_hole(self):
        headers = _create_user_and_token(self.client, "factory@nestor.local")

        # Create a donut ring cushion (HT202-style) with a dark central hole on its cover photo
        donut_img = np.full((120, 140, 3), 255, dtype=np.uint8)
        cv2.ellipse(donut_img, (70, 60), (52, 42), 0, 0, 360, (110, 45, 30), -1)  # outer ring
        cv2.ellipse(donut_img, (70, 60), (20, 15), 0, 0, 360, (252, 252, 252), -1)  # white inner hole
        ok, enc = cv2.imencode(".png", donut_img)
        self.assertTrue(ok)
        donut_cover = "data:image/png;base64," + base64.b64encode(enc.tobytes()).decode("ascii")

        # Oval base + 2 C-arch top halves (no W-wave front strip -> must NOT get HT209 rear horns!)
        oval_poly = [
            [0.5 + 0.48 * np.cos(a), 0.5 + 0.48 * np.sin(a)]
            for a in np.linspace(0, 2 * np.pi, 28, endpoint=False)
        ]
        donut_patterns = [
            {
                "id": "HT202-BASE",
                "name": "Oval Ring Base",
                "product": "HT202",
                "fabric": "قماش شنط",
                "widthCm": 38.8,
                "heightCm": 29.4,
                "qtyPerUnit": 1,
                "orientation": "horizontal",
                "allow180": True,
                "color": "#059669",
                "poly": oval_poly,
            },
            {
                "id": "HT202-ARCH",
                "name": "Ring Arch Top",
                "product": "HT202",
                "fabric": "قطيفة",
                "widthCm": 45.1,
                "heightCm": 21.9,
                "qtyPerUnit": 2,
                "orientation": "horizontal",
                "allow180": False,
                "color": "#2563eb",
                "poly": [[0.0, 0.8], [0.25, 0.05], [0.75, 0.05], [1.0, 0.8], [0.75, 0.95], [0.25, 0.95]],
            },
        ]

        put_resp = self.client.put(
            "/api/state",
            headers=headers,
            json={
                "materials": [],
                "patterns": _ht209_fixture_patterns() + donut_patterns,
                "orderItems": [],
                "productCovers": {
                    "HT209": _make_cover_data_url((40, 56, 130)),
                    "HT202": donut_cover,
                },
                "productCategories": {"HT209": "Seats", "HT202": "Seats"},
                "customCategories": ["Seats"],
            },
        )
        self.assertEqual(put_resp.status_code, 200, put_resp.text)

        r202 = self.client.get("/api/model3d/products/HT202", headers=headers)
        self.assertEqual(r202.status_code, 200, r202.text)
        m202 = r202.json()
        self.assertTrue(m202["metrics"]["isWatertight"])
        self.assertTrue(m202["photoParams"]["hasCenterHole"])
        self.assertTrue(m202["meshJson"]["hasCenterHole"])
        self.assertEqual(m202["photoParams"]["rearHornGain"], 0.0)
        self.assertEqual(len(m202["partSummary"]), 2)
        self.assertTrue(m202["coverDataUrl"].startswith("data:image/"))

        cat_resp = self.client.get("/api/model3d/products", headers=headers)
        self.assertEqual(cat_resp.status_code, 200)
        cat_data = cat_resp.json()
        self.assertIn("products", cat_data)
        by_code = {p["product"]: p for p in cat_data["products"]}
        self.assertIn("HT202", by_code)
        self.assertEqual(by_code["HT202"]["part_count"], 2)
        self.assertEqual(by_code["HT202"]["has_cover"], 1)

        # Verify every digitized part of HT202 is mapped into patternParts3d and modifying a 2D pattern
        # automatically invalidates patternFingerprint and rebuilds the 3D mesh with updated volume!
        self.assertEqual(len(m202["meshJson"]["patternParts3d"]), 2)
        fp_before = m202["meshJson"]["patternFingerprint"]
        vol_before = m202["metrics"]["volumeLiters"]

        bigger_donut = [dict(p) for p in donut_patterns]
        bigger_donut[0]["widthCm"] = 46.0
        bigger_donut[0]["heightCm"] = 36.0
        bigger_donut[1]["widthCm"] = 52.0
        bigger_donut[1]["heightCm"] = 25.0
        upd_resp = self.client.put(
            "/api/state",
            headers=headers,
            json={
                "materials": [],
                "patterns": _ht209_fixture_patterns() + bigger_donut,
                "orderItems": [],
                "productCovers": {
                    "HT209": _make_cover_data_url((40, 56, 130)),
                    "HT202": donut_cover,
                },
                "productCategories": {"HT209": "Seats", "HT202": "Seats"},
                "customCategories": ["Seats"],
            },
        )
        self.assertEqual(upd_resp.status_code, 200, upd_resp.text)

        r202_after = self.client.get("/api/model3d/products/HT202", headers=headers)
        self.assertEqual(r202_after.status_code, 200, r202_after.text)
        m202_after = r202_after.json()
        self.assertNotEqual(m202_after["meshJson"]["patternFingerprint"], fp_before)
        self.assertGreater(m202_after["metrics"]["volumeLiters"], vol_before + 1.0)


if __name__ == "__main__":
    unittest.main()
