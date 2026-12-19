from fastapi import APIRouter, Depends, Query, Request
from slowapi import Limiter
from slowapi.util import get_remote_address

from ..controllers.auth_controller import AuthController, get_current_user
from ..schemas.auth_schemas import (
    ChangePasswordRequest,
    MessageResponse,
    ResendVerification,
    TokenResponse,
    UserLogin,
    UserMeResponse,
    UserRegister,
)

limiter = Limiter(key_func=get_remote_address)

auth_router = APIRouter(prefix="/api/v1/auth", tags=["api_v1", "auth"])
auth_controller = AuthController()


@auth_router.post("/register", response_model=MessageResponse)
@limiter.limit("5/minute")
async def register(request: Request, payload: UserRegister):
    return await auth_controller.register_user(payload.email, payload.password)


@auth_router.post("/login", response_model=TokenResponse)
@limiter.limit("5/minute")
def login(request: Request, payload: UserLogin):
    return auth_controller.login_user(payload.email, payload.password)


@auth_router.get("/verify", response_model=MessageResponse)
def verify_email(token: str = Query(..., min_length=1)):
    return auth_controller.verify_email(token)


@auth_router.post("/resend-verification", response_model=MessageResponse)
@limiter.limit("5/minute")
async def resend_verification(request: Request, payload: ResendVerification):
    return await auth_controller.resend_verification(payload.email)


@auth_router.get("/me", response_model=UserMeResponse)
def get_me(current_user: dict = Depends(get_current_user)):
    return current_user


@auth_router.post("/change-password", response_model=MessageResponse)
@limiter.limit("5/minute")
def change_password(
    request: Request,
    payload: ChangePasswordRequest,
    current_user: dict = Depends(get_current_user),
):
    return auth_controller.change_password(
        current_user["email"], payload.current_password, payload.new_password
    )


@auth_router.delete("/account", response_model=MessageResponse)
def delete_account(current_user: dict = Depends(get_current_user)):
    return auth_controller.delete_account(current_user["email"])
