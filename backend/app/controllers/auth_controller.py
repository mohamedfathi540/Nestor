import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, Optional

import httpx
import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import OAuth2PasswordBearer
from passlib.context import CryptContext

from ..config import get_settings
from ..models.user_model import UserModel

logger = logging.getLogger("nestor.auth")

# Module-level singletons
pwd_context = CryptContext(schemes=["bcrypt"], deprecated="auto")
oauth2_scheme = OAuth2PasswordBearer(tokenUrl="/api/v1/auth/login")

JWT_ALGORITHM = "HS256"
VERIFICATION_TOKEN_TTL_HOURS = 24

# TODO(security): Consider adding OAuth2/OIDC SSO, MFA, and leaked-password checks for production.


class AuthController:
    """Authentication business logic: hashing, JWT, Brevo verification, account lifecycle."""

    @staticmethod
    def verify_password(plain: str, hashed: str) -> bool:
        try:
            return pwd_context.verify(plain, hashed)
        except Exception:
            return False

    @staticmethod
    def hash_password(password: str) -> str:
        return pwd_context.hash(password)

    @staticmethod
    def create_access_token(
        data: Dict[str, Any], expires_delta: Optional[timedelta] = None
    ) -> str:
        settings = get_settings()
        to_encode = data.copy()
        expire = datetime.now(timezone.utc) + (
            expires_delta
            if expires_delta is not None
            else timedelta(minutes=settings.JWT_EXPIRE_MINUTES)
        )
        to_encode.update({"exp": expire})
        secret = settings.get_jwt_secret()
        return jwt.encode(to_encode, secret, algorithm=JWT_ALGORITHM)

    @staticmethod
    def decode_access_token(token: str) -> Dict[str, Any]:
        settings = get_settings()
        secret = settings.get_jwt_secret()
        try:
            # Hardcoded algorithm prevents 'none' / algorithm-confusion attacks
            payload = jwt.decode(token, secret, algorithms=[JWT_ALGORITHM])
            return payload
        except jwt.ExpiredSignatureError:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Token has expired",
                headers={"WWW-Authenticate": "Bearer"},
            )
        except jwt.PyJWTError:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Could not validate credentials",
                headers={"WWW-Authenticate": "Bearer"},
            )

    @staticmethod
    async def send_verification_email(email: str, token: str) -> None:
        settings = get_settings()
        frontend_url = (settings.FRONTEND_URL or "http://localhost:8085").rstrip("/")
        verify_link = f"{frontend_url}/verify-email?token={token}"

        if not settings.BREVO_API_KEY:
            logger.warning(
                "BREVO_API_KEY is not set; skipping verification email delivery."
            )
            if settings.APP_ENV.lower() != "production":
                logger.info(
                    "Dev email verification link for %s: %s", email, verify_link
                )
            return

        sender_email = settings.SENDER_EMAIL or "no-reply@nestor.app"
        sender_name = settings.SENDER_NAME or "Nestor"

        payload = {
            "sender": {"name": sender_name, "email": sender_email},
            "to": [{"email": email}],
            "subject": "Verify your Nestor account",
            "htmlContent": (
                "<html><body>"
                "<h2>Welcome to Nestor</h2>"
                "<p>Please verify your email address by clicking the link below (valid for 24 hours):</p>"
                f'<p><a href="{verify_link}">Verify Email Address</a></p>'
                "<p>If you did not create an account, you can safely ignore this email.</p>"
                "</body></html>"
            ),
        }

        async with httpx.AsyncClient(timeout=30) as client:
            resp = await client.post(
                "https://api.brevo.com/v3/smtp/email",
                headers={
                    "api-key": settings.BREVO_API_KEY,
                    "Content-Type": "application/json",
                },
                json=payload,
            )
            if resp.status_code >= 400:
                logger.error(
                    "Brevo email API returned status %s for recipient %s",
                    resp.status_code,
                    email,
                )

    async def register_user(self, email: str, password: str) -> Dict[str, str]:
        user_model = UserModel.create_instance()
        email_norm = email.strip().lower()
        existing = user_model.get_user_by_email(email_norm)
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An account with this email already exists",
            )

        token = str(uuid.uuid4())
        expires_at = (
            datetime.now(timezone.utc) + timedelta(hours=VERIFICATION_TOKEN_TTL_HOURS)
        ).isoformat()
        hashed = self.hash_password(password)

        user_model.create_user(
            email=email_norm,
            hashed_password=hashed,
            verification_token=token,
            verification_token_expires_at=expires_at,
            is_verified=False,
        )
        await self.send_verification_email(email_norm, token)
        return {"message": "User registered. Please check your email to verify."}

    def login_user(self, email: str, password: str) -> Dict[str, str]:
        user_model = UserModel.create_instance()
        email_norm = email.strip().lower()
        user = user_model.get_user_by_email(email_norm)

        if not user or not self.verify_password(password, user["hashed_password"]):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Invalid credentials",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if not user["is_verified"]:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Email not verified",
                headers={"WWW-Authenticate": "Bearer"},
            )

        if not user["is_active"]:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Account is deactivated",
            )

        access_token = self.create_access_token(
            {"sub": user["email"], "uid": user["user_id"]}
        )
        return {
            "access_token": access_token,
            "token_type": "bearer",
            "email": user["email"],
        }

    def verify_email(self, token: str) -> Dict[str, str]:
        if not token or not token.strip():
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification token",
            )
        user_model = UserModel.create_instance()
        user = user_model.get_user_by_verification_token(token.strip())
        if not user:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Invalid or expired verification token",
            )

        if user["is_verified"]:
            return {"message": "Email successfully verified"}

        expires_raw = user.get("verification_token_expires_at")
        if expires_raw:
            try:
                expires_dt = datetime.fromisoformat(expires_raw)
                if expires_dt.tzinfo is None:
                    expires_dt = expires_dt.replace(tzinfo=timezone.utc)
                if datetime.now(timezone.utc) > expires_dt:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Invalid or expired verification token",
                    )
            except ValueError:
                pass

        user_model.verify_user(user["user_id"])
        return {"message": "Email successfully verified"}

    async def resend_verification(self, email: str) -> Dict[str, str]:
        user_model = UserModel.create_instance()
        email_norm = email.strip().lower()
        user = user_model.get_user_by_email(email_norm)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Account not found",
            )
        if user["is_verified"]:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Email is already verified",
            )

        token = str(uuid.uuid4())
        expires_at = (
            datetime.now(timezone.utc) + timedelta(hours=VERIFICATION_TOKEN_TTL_HOURS)
        ).isoformat()
        user_model.update_verification_token(user["user_id"], token, expires_at)
        await self.send_verification_email(email_norm, token)
        return {"message": "Verification email resent. Please check your inbox."}

    def change_password(
        self, email: str, current_password: str, new_password: str
    ) -> Dict[str, str]:
        user_model = UserModel.create_instance()
        user = user_model.get_user_by_email(email)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Account not found",
            )
        if not self.verify_password(current_password, user["hashed_password"]):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Current password is incorrect",
            )
        if current_password == new_password:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="New password must be different from your current password",
            )
        hashed = self.hash_password(new_password)
        user_model.update_password(user["user_id"], hashed)
        return {"message": "Password updated successfully"}

    def delete_account(self, email: str) -> Dict[str, str]:
        user_model = UserModel.create_instance()
        user = user_model.get_user_by_email(email)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_404_NOT_FOUND,
                detail="Account not found",
            )
        user_model.delete_user(user["user_id"])
        return {"message": "Account and all associated data deleted successfully"}


def get_current_user(token: str = Depends(oauth2_scheme)) -> Dict[str, Any]:
    payload = AuthController.decode_access_token(token)
    email = payload.get("sub")
    if not email or not isinstance(email, str):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )

    user_model = UserModel.create_instance()
    user = user_model.get_user_by_email(email)
    if not user or not user["is_active"] or not user["is_verified"]:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Could not validate credentials",
            headers={"WWW-Authenticate": "Bearer"},
        )

    return {
        "user_id": user["user_id"],
        "email": user["email"],
        "is_verified": user["is_verified"],
    }
