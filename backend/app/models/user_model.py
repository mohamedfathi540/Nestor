import uuid
from datetime import datetime, timezone
from typing import Any, Dict, Optional

from ..database import get_conn


def _row_to_user(row) -> Optional[Dict[str, Any]]:
    if row is None:
        return None
    return {
        "user_id": int(row["user_id"]),
        "user_uuid": row["user_uuid"],
        "email": row["email"],
        "hashed_password": row["hashed_password"],
        "is_active": bool(row["is_active"]),
        "is_verified": bool(row["is_verified"]),
        "verification_token": row["verification_token"],
        "verification_token_expires_at": row["verification_token_expires_at"],
        "create_at": row["create_at"],
        "update_at": row["update_at"],
    }


class UserModel:
    """Repository layer for User CRUD operations on SQLite."""

    @classmethod
    def create_instance(cls) -> "UserModel":
        return cls()

    def get_user_by_email(self, email: str) -> Optional[Dict[str, Any]]:
        conn = get_conn()
        try:
            row = conn.execute(
                "SELECT * FROM users WHERE email = ?", (email.strip().lower(),)
            ).fetchone()
            return _row_to_user(row)
        finally:
            conn.close()

    def get_user_by_id(self, user_id: int) -> Optional[Dict[str, Any]]:
        conn = get_conn()
        try:
            row = conn.execute(
                "SELECT * FROM users WHERE user_id = ?", (user_id,)
            ).fetchone()
            return _row_to_user(row)
        finally:
            conn.close()

    def get_user_by_verification_token(self, token: str) -> Optional[Dict[str, Any]]:
        conn = get_conn()
        try:
            row = conn.execute(
                "SELECT * FROM users WHERE verification_token = ?", (token,)
            ).fetchone()
            return _row_to_user(row)
        finally:
            conn.close()

    def create_user(
        self,
        email: str,
        hashed_password: str,
        verification_token: Optional[str],
        verification_token_expires_at: Optional[str],
        is_verified: bool = False,
    ) -> Dict[str, Any]:
        now_iso = datetime.now(timezone.utc).isoformat()
        email_norm = email.strip().lower()
        user_uuid = str(uuid.uuid4())
        conn = get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO users (
                    user_uuid, email, hashed_password,
                    is_active, is_verified,
                    verification_token, verification_token_expires_at,
                    create_at, update_at
                )
                VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?)
                """,
                (
                    user_uuid,
                    email_norm,
                    hashed_password,
                    1 if is_verified else 0,
                    verification_token,
                    verification_token_expires_at,
                    now_iso,
                    now_iso,
                ),
            )
            user_id = cur.lastrowid
            conn.commit()
            row = conn.execute(
                "SELECT * FROM users WHERE user_id = ?", (user_id,)
            ).fetchone()
            return _row_to_user(row)  # type: ignore[return-value]
        finally:
            conn.close()

    def verify_user(self, user_id: int) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        conn = get_conn()
        try:
            conn.execute(
                """
                UPDATE users
                SET is_verified = 1,
                    verification_token = NULL,
                    verification_token_expires_at = NULL,
                    update_at = ?
                WHERE user_id = ?
                """,
                (now_iso, user_id),
            )
            conn.commit()
        finally:
            conn.close()

    def update_verification_token(
        self, user_id: int, token: str, expires_at: str
    ) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        conn = get_conn()
        try:
            conn.execute(
                """
                UPDATE users
                SET verification_token = ?,
                    verification_token_expires_at = ?,
                    update_at = ?
                WHERE user_id = ?
                """,
                (token, expires_at, now_iso, user_id),
            )
            conn.commit()
        finally:
            conn.close()

    def update_password(self, user_id: int, hashed_password: str) -> None:
        conn = get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE users
                SET hashed_password = ?, update_at = ?
                WHERE user_id = ?
                """,
                (hashed_password, datetime.now(timezone.utc).isoformat(), user_id),
            )
            conn.commit()
        finally:
            conn.close()

    def delete_user(self, user_id: int) -> bool:
        conn = get_conn()
        try:
            cur = conn.cursor()
            cur.execute("DELETE FROM materials WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM patterns WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM order_items WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM product_covers WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM pinned_products WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM product_categories WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM custom_categories WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM user_settings WHERE user_id = ?", (user_id,))
            cur.execute("DELETE FROM users WHERE user_id = ?", (user_id,))
            deleted = cur.rowcount > 0
            conn.commit()
            return deleted
        finally:
            conn.close()
