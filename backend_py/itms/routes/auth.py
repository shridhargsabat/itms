"""Port of backend/src/routes/auth.rs.

Two mounts (routes/mod.rs: public login/demo, guards in auth_ctx for the
protected logout/me/theme routes). Cookie/token/IP/CSRF primitives live in
itms/auth_ctx.py (foundation F6); they are re-exported here so this module
exposes the same surface as the Rust module.
"""
from fastapi import APIRouter

from itms.app import Mount
from itms.auth_ctx import (
    SESSION_COOKIE,
    cookie_value,
    session_clear_cookie,
    session_set_cookie,
    session_token,
)

__all__ = [
    "SESSION_COOKIE",
    "cookie_value",
    "protected_router",
    "public_router",
    "session_clear_cookie",
    "session_set_cookie",
    "session_token",
]

public_router = APIRouter()
protected_router = APIRouter()
MOUNTS = [
    Mount("/auth", public_router, protected=False),
    Mount("/auth", protected_router),
]
