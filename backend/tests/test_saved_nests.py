import os
import sys
import tempfile
import unittest
import uuid
from datetime import datetime, timezone
from pathlib import Path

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


def _sample_result():
    return {
        "mode": "product",
        "groupKey": "Model-A",
        "label": "Model-A (Merged)",
        "rollWidthCm": 150,
        "usableW": 146,
        "selvageCm": 2.0,
        "spacingCm": 0.4,
        "markerLengthCm": 215.5,
        "totalRollLengthCm": 4310.0,
        "layers": 20,
        "unitsCut": 60,
        "setsSummary": "3 sets/lay",
        "utilization": 84.2,
        "waste": 15.8,
        "unfitCount": 0,
        "badgeText": "Sparrow High-Density",
        "metersPerKg": 3.0,
        "costPerKg": 180,
        "placed": [
            {
                "xCm": 0.0,
                "yCm": 0.0,
                "angle": 0,
                "pattern": {
                    "id": "p1",
                    "name": "Top Cover",
                    "product": "Model-A",
                    "fabric": "Velvet",
                    "widthCm": 40,
                    "heightCm": 30,
                    "qtyPerUnit": 1,
                    "orientation": "horizontal",
                    "allow180": True,
                    "color": "#2563eb",
                    "poly": [[0, 0], [1, 0], [1, 1], [0, 1]],
                },
            }
        ],
    }


class TestSavedNestsAPI(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._prev_db = os.environ.get("DB_PATH")
        self._prev_jwt = os.environ.get("JWT_SECRET")
        os.environ["DB_PATH"] = str(Path(self._tmp.name) / "test_saved_nests.db")
        os.environ["JWT_SECRET"] = "test-secret-key-for-saved-nests-unit-tests-12345"

        from app.database import init_db
        from app.main import app

        init_db()
        self.client = TestClient(app)

    def tearDown(self):
        if self._prev_db is None:
            os.environ.pop("DB_PATH", None)
        else:
            os.environ["DB_PATH"] = self._prev_db
        if self._prev_jwt is None:
            os.environ.pop("JWT_SECRET", None)
        else:
            os.environ["JWT_SECRET"] = self._prev_jwt
        self._tmp.cleanup()

    def test_saved_nests_crud_and_user_isolation(self):
        headers_a = _create_user_and_token(self.client, "alice@example.com")
        headers_b = _create_user_and_token(self.client, "bob@example.com")

        # Initially empty
        resp = self.client.get("/api/saved-nests", headers=headers_a)
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.json()["items"], [])

        # Create a saved nesting result with name, day date, and notes
        create_resp = self.client.post(
            "/api/saved-nests",
            headers=headers_a,
            json={
                "name": "Order #105 Velvet Batch",
                "savedDate": "2026-12-24",
                "notes": "Cut 20 layers on Table 2.\nCheck nap direction.",
                "result": _sample_result(),
            },
        )
        self.assertEqual(create_resp.status_code, 201)
        created = create_resp.json()
        nest_id = created["id"]
        self.assertEqual(created["name"], "Order #105 Velvet Batch")
        self.assertEqual(created["savedDate"], "2026-12-24")
        self.assertIn("Table 2", created["notes"])
        self.assertEqual(created["result"]["markerLengthCm"], 215.5)

        # List returns created record for Alice
        list_resp = self.client.get("/api/saved-nests", headers=headers_a)
        self.assertEqual(list_resp.status_code, 200)
        self.assertEqual(len(list_resp.json()["items"]), 1)

        # Bob cannot see, read, edit, or delete Alice's saved nest
        self.assertEqual(self.client.get("/api/saved-nests", headers=headers_b).json()["items"], [])
        self.assertEqual(self.client.get(f"/api/saved-nests/{nest_id}", headers=headers_b).status_code, 404)
        self.assertEqual(
            self.client.put(
                f"/api/saved-nests/{nest_id}",
                headers=headers_b,
                json={"name": "Hijacked"},
            ).status_code,
            404,
        )
        self.assertEqual(self.client.delete(f"/api/saved-nests/{nest_id}", headers=headers_b).status_code, 404)

        # Alice updates notes, name, date, and edited piece position
        edited_result = _sample_result()
        edited_result["placed"][0]["xCm"] = 12.5
        edited_result["markerLengthCm"] = 210.0
        update_resp = self.client.put(
            f"/api/saved-nests/{nest_id}",
            headers=headers_a,
            json={
                "name": "Order #105 Velvet Batch (Revised)",
                "savedDate": "2026-12-25",
                "notes": "Updated after manual piece move.",
                "result": edited_result,
            },
        )
        self.assertEqual(update_resp.status_code, 200)
        updated = update_resp.json()
        self.assertEqual(updated["name"], "Order #105 Velvet Batch (Revised)")
        self.assertEqual(updated["savedDate"], "2026-12-25")
        self.assertEqual(updated["notes"], "Updated after manual piece move.")
        self.assertEqual(updated["result"]["placed"][0]["xCm"], 12.5)
        self.assertEqual(updated["result"]["markerLengthCm"], 210.0)

        # Validation checks
        bad_date = self.client.post(
            "/api/saved-nests",
            headers=headers_a,
            json={
                "name": "Bad Date",
                "savedDate": "24-12-2026",
                "notes": "",
                "result": _sample_result(),
            },
        )
        self.assertEqual(bad_date.status_code, 422)

        bad_name = self.client.post(
            "/api/saved-nests",
            headers=headers_a,
            json={
                "name": "   ",
                "savedDate": "2026-12-24",
                "notes": "",
                "result": _sample_result(),
            },
        )
        self.assertEqual(bad_name.status_code, 400)

        # Alice deletes the saved nest
        del_resp = self.client.delete(f"/api/saved-nests/{nest_id}", headers=headers_a)
        self.assertEqual(del_resp.status_code, 200)
        self.assertEqual(self.client.get(f"/api/saved-nests/{nest_id}", headers=headers_a).status_code, 404)


if __name__ == "__main__":
    unittest.main()
