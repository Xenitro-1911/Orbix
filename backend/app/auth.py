"""Accounts and access control: bcrypt passwords, JWT session cookie, guards.

Session: a JWT (HS256, 8 h) signed with SECRET_KEY, stored in the httpOnly,
SameSite=Lax cookie "orbix_session". The site is same-origin, so the browser
sends it automatically and scripts cannot read it.

Guards (FastAPI dependencies):
  current_user            -> 401 unless the cookie holds a valid, live session
  company_reader / company_writer
                          -> require_company(company_id, user, write=False/True)
  require_company(...)    -> 404 if the user is not a member (never reveals
                             whether the company exists); 403 on write for viewers
"""
import logging
import os
import secrets
import time
from datetime import datetime, timedelta, timezone

import bcrypt
import jwt
from fastapi import Depends, HTTPException, Request, Response

from app.db import query  # importing db also loads backend/.env

log = logging.getLogger("orbix.auth")

COOKIE_NAME = "orbix_session"
ALGORITHM = "HS256"
SESSION_HOURS = 8
BCRYPT_ROUNDS = 12
# Set COOKIE_SECURE=1 when the site is served over https
COOKIE_SECURE = os.getenv("COOKIE_SECURE", "0") == "1"

SECRET_KEY = os.getenv("SECRET_KEY", "")
if len(SECRET_KEY) < 32:
    # No usable key: sign with a random one for this process only. Sessions
    # then end whenever the server restarts (including every --reload).
    log.warning("SECRET_KEY missing or shorter than 32 chars; using a random per-process key. "
                "Add SECRET_KEY to backend/.env.")
    SECRET_KEY = secrets.token_urlsafe(48)

NOT_AUTHENTICATED = "Not authenticated"
COMPANY_NOT_FOUND = "Company not found"   # same text as the routers' own 404s


# ---------- Passwords ----------

def hash_password(password: str) -> str:
    """bcrypt hash; bcrypt only reads 72 bytes, so longer passwords are refused."""
    raw = password.encode("utf-8")
    if len(raw) > 72:
        raise ValueError("Password is longer than 72 bytes")
    return bcrypt.hashpw(raw, bcrypt.gensalt(rounds=BCRYPT_ROUNDS)).decode("ascii")


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return bcrypt.checkpw(password.encode("utf-8"), password_hash.encode("ascii"))
    except (ValueError, TypeError):   # over-long password or malformed hash
        return False


_dummy_hash = None


def dummy_hash() -> str:
    """A real hash at the same cost, checked when the email is unknown so that
    'no such user' and 'wrong password' take about the same time."""
    global _dummy_hash
    if _dummy_hash is None:
        _dummy_hash = hash_password(secrets.token_urlsafe(24))
    return _dummy_hash


# ---------- Tokens and cookie ----------

def create_token(user_id: int) -> str:
    now = datetime.now(timezone.utc)
    payload = {"sub": str(user_id), "iat": now, "exp": now + timedelta(hours=SESSION_HOURS)}
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def read_token(token: str) -> int | None:
    """User id from a valid token, else None (bad signature, expired, malformed)."""
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM],
                             options={"require": ["exp", "sub"]})
        return int(payload["sub"])
    except (jwt.PyJWTError, ValueError, TypeError):
        return None


def set_session_cookie(response: Response, user_id: int) -> None:
    response.set_cookie(
        COOKIE_NAME, create_token(user_id),
        max_age=SESSION_HOURS * 3600, httponly=True, samesite="lax",
        secure=COOKIE_SECURE, path="/",
    )


def clear_session_cookie(response: Response) -> None:
    # Same attributes as when it was set, or the browser keeps it
    response.delete_cookie(COOKIE_NAME, path="/", httponly=True, samesite="lax",
                           secure=COOKIE_SECURE)


# ---------- Users ----------

def public_user(row: dict) -> dict:
    return {
        "user_id": row["user_id"],
        "email": row["email"],
        "full_name": row["full_name"],
        "is_demo": bool(row["is_demo"]),
    }


def user_companies(user_id: int) -> list[dict]:
    return query(
        "SELECT c.company_id, c.name, uc.role "
        "FROM user_companies uc JOIN companies c ON c.company_id = uc.company_id "
        "WHERE uc.user_id = ? ORDER BY c.name",
        (user_id,),
    )


# ---------- Dependencies ----------

def current_user(request: Request) -> dict:
    """The logged-in user, re-read from the database on every request (so a
    deleted account stops working at once). 401 otherwise."""
    token = request.cookies.get(COOKIE_NAME)
    user_id = read_token(token) if token else None
    if user_id is None:
        raise HTTPException(status_code=401, detail=NOT_AUTHENTICATED)
    rows = query("SELECT user_id, email, full_name, is_demo FROM users WHERE user_id = ?",
                 (user_id,))
    if not rows:
        raise HTTPException(status_code=401, detail=NOT_AUTHENTICATED)
    return public_user(rows[0])


def require_company(company_id: int, user: dict, write: bool = False, cursor=None) -> str:
    """Return the user's role in the company.
    404 if not a member (same answer as a missing company), 403 if write and viewer.
    Pass a cursor to run the check inside an open transaction."""
    sql = "SELECT role FROM user_companies WHERE user_id = ? AND company_id = ?"
    params = (user["user_id"], company_id)
    if cursor is None:
        rows = query(sql, params)
        role = rows[0]["role"] if rows else None
    else:
        cursor.execute(sql, params)
        row = cursor.fetchone()
        role = row[0] if row else None
    if role is None:
        raise HTTPException(status_code=404, detail=COMPANY_NOT_FOUND)
    if write and role == "viewer":
        raise HTTPException(status_code=403, detail="Your role in this company is read-only")
    return role


def company_reader(company_id: int, user: dict = Depends(current_user)) -> dict:
    """Route guard: member of the company in the path (any role)."""
    require_company(company_id, user, write=False)
    return user


def company_writer(company_id: int, user: dict = Depends(current_user)) -> dict:
    """Route guard: member with write access (owner or accountant)."""
    require_company(company_id, user, write=True)
    return user


def failed_login_delay() -> None:
    """Small random pause on failure: blunts timing probes and rapid guessing."""
    time.sleep(0.25 + secrets.randbelow(150) / 1000)
