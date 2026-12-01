"""Login, logout and "who am I" (prefix /api/auth)."""
from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field

from app import auth
from app.db import query

router = APIRouter(prefix="/api/auth", tags=["auth"])

INVALID = "Invalid email or password"


class LoginBody(BaseModel):
    email: str = Field(min_length=1, max_length=150)
    password: str = Field(min_length=1, max_length=256)


def _session_body(user: dict) -> dict:
    return {"user": user, "companies": auth.user_companies(user["user_id"])}


@router.post("/login")
def login(body: LoginBody, response: Response):
    email = body.email.strip().lower()
    rows = query(
        "SELECT user_id, email, full_name, is_demo, password_hash FROM users WHERE email = ?",
        (email,),
    )
    # Always run one bcrypt check, so unknown emails cost the same as wrong passwords
    stored = rows[0]["password_hash"] if rows else auth.dummy_hash()
    ok = auth.verify_password(body.password, stored)
    if not rows or not ok:
        auth.failed_login_delay()
        raise HTTPException(status_code=401, detail=INVALID)

    user = auth.public_user(rows[0])
    auth.set_session_cookie(response, user["user_id"])
    return _session_body(user)


@router.post("/logout")
def logout(response: Response):
    # Clears the cookie. The JWT itself stays valid until it expires (no server-side revocation).
    auth.clear_session_cookie(response)
    return {"ok": True}


@router.get("/me")
def me(user: dict = Depends(auth.current_user)):
    return _session_body(user)
