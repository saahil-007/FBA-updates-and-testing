import os
import re
import hmac
import hashlib
import logging
import secrets
from datetime import datetime, timedelta, timezone
from typing import Optional, Dict, Any

import jwt
from fastapi import Depends, Header, HTTPException

logger = logging.getLogger("FBA-Backend.Auth")

_raw_jwt_secret = (os.environ.get("JWT_SECRET") or "").strip()
if not _raw_jwt_secret or _raw_jwt_secret == "fba-dev-secret-change-in-production":
    logger.warning(
        "JWT_SECRET is not set (or uses an insecure default). "
        "Generated an ephemeral in-memory signing key; configure JWT_SECRET in production."
    )
    JWT_SECRET = secrets.token_hex(32)
else:
    JWT_SECRET = _raw_jwt_secret

JWT_ALGORITHM = "HS256"
JWT_EXPIRY_HOURS = int(os.environ.get("JWT_EXPIRY_HOURS", "24"))
PBKDF2_ITERATIONS = 600_000
LEGACY_PBKDF2_ITERATIONS = 100_000

_EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def validate_email(email: str) -> str:
    cleaned = (email or "").strip().lower()
    if not cleaned or len(cleaned) > 254 or not _EMAIL_RE.match(cleaned):
        raise HTTPException(status_code=400, detail="Please enter a valid email address.")
    return cleaned


def validate_password_strength(password: str) -> None:
    if not password or len(password) < 8:
        raise HTTPException(status_code=400, detail="Password must be at least 8 characters long.")
    if len(password) > 128:
        raise HTTPException(status_code=400, detail="Password must be 128 characters or fewer.")
    if not any(ch.isupper() for ch in password):
        raise HTTPException(status_code=400, detail="Password must contain at least one uppercase letter.")
    if not any(ch.isdigit() for ch in password):
        raise HTTPException(status_code=400, detail="Password must contain at least one number.")


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def verify_password(password: str, stored_hash: Optional[str]) -> bool:
    if not password or not stored_hash or "$" not in stored_hash:
        return False
    parts = stored_hash.split("$")
    if len(parts) == 4 and parts[0] == "pbkdf2_sha256":
        try:
            iterations = int(parts[1])
        except ValueError:
            return False
        salt, expected_hex = parts[2], parts[3]
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), iterations)
        return hmac.compare_digest(dk.hex(), expected_hex)
    if len(parts) == 2:
        # Backward-compatible verification for existing 100k-iteration hashes
        salt, expected_hex = parts
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), LEGACY_PBKDF2_ITERATIONS)
        return hmac.compare_digest(dk.hex(), expected_hex)
    return False


def sign_cookie_value(session_id: str, value: str) -> str:
    mac = hmac.new(
        JWT_SECRET.encode("utf-8"),
        f"{session_id}:{value}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()[:32]
    return f"{value}.{mac}"


def verify_cookie_value(session_id: str, signed_value: Optional[str]) -> Optional[str]:
    if not signed_value or "." not in signed_value:
        return None
    value, provided_mac = signed_value.rsplit(".", 1)
    expected_mac = hmac.new(
        JWT_SECRET.encode("utf-8"),
        f"{session_id}:{value}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()[:32]
    if hmac.compare_digest(provided_mac, expected_mac):
        return value
    return None


def create_access_token(user: Dict[str, Any]) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user["id"]),
        "email": user["email"],
        "full_name": user.get("full_name") or "",
        "role": user.get("role") or "teacher",
        "iat": now,
        "exp": now + timedelta(hours=JWT_EXPIRY_HOURS),
    }
    return jwt.encode(payload, JWT_SECRET, algorithm=JWT_ALGORITHM)


def decode_access_token(token: str) -> Dict[str, Any]:
    try:
        return jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token expired. Please sign in again.")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid authentication token.")


def get_current_user(authorization: Optional[str] = Header(None)) -> Dict[str, Any]:
    if not authorization or not authorization.startswith("Bearer "):
        raise HTTPException(status_code=401, detail="Missing or invalid Authorization header")
    token = authorization.split(" ", 1)[1].strip()
    if not token:
        raise HTTPException(status_code=401, detail="Missing authentication token")
    payload = decode_access_token(token)
    return {
        "id": payload["sub"],
        "email": payload.get("email"),
        "full_name": payload.get("full_name"),
        "role": payload.get("role", "teacher"),
    }


def require_admin(current_user: Dict[str, Any] = Depends(get_current_user)) -> Dict[str, Any]:
    if current_user.get("role") != "admin":
        raise HTTPException(status_code=403, detail="Administrator privileges required.")
    return current_user


def get_optional_user(authorization: Optional[str] = Header(None)) -> Optional[Dict[str, Any]]:
    if not authorization or not authorization.startswith("Bearer "):
        return None
    try:
        return get_current_user(authorization)
    except HTTPException:
        return None

