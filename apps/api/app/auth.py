import hmac
from functools import lru_cache

import jwt
from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.config import Settings, get_settings

_bearer = HTTPBearer(auto_error=False)


@lru_cache
def _jwks(supabase_url: str) -> jwt.PyJWKClient:
    # Supabase signs sessions with an asymmetric key and publishes the public half here.
    return jwt.PyJWKClient(f"{supabase_url}/auth/v1/.well-known/jwks.json", cache_keys=True, lifespan=3600, timeout=5)


def signing_key(token: str, settings: Settings):
    """The public key that should have signed this session token (tests replace this)."""
    return _jwks(settings.supabase_url.rstrip("/")).get_signing_key_from_jwt(token).key


def owner_session(token: str, settings: Settings) -> bool:
    """A Supabase session of one of the owner's addresses, still valid."""
    if not settings.supabase_url or not settings.owners or token.count(".") != 2:
        return False
    try:
        claims = jwt.decode(
            token,
            signing_key(token, settings),
            algorithms=["ES256", "RS256"],
            audience="authenticated",
            issuer=f"{settings.supabase_url.rstrip('/')}/auth/v1",
            options={"require": ["exp", "sub"]},
        )
    except (jwt.PyJWTError, OSError):
        return False
    if settings.owner_ids:
        return str(claims.get("sub") or "").lower() in settings.owner_ids
    return str(claims.get("email") or "").lower() in settings.owners


def require_auth(
    credentials: HTTPAuthorizationCredentials | None = Depends(_bearer),
    settings: Settings = Depends(get_settings),
) -> None:
    """Single user: the request carries the API token, or the owner's own sign-in from the app."""
    supplied = credentials.credentials if credentials else ""
    if supplied and hmac.compare_digest(supplied.encode(), settings.api_token.encode()):
        return
    if supplied and owner_session(supplied, settings):
        return
    raise HTTPException(
        status.HTTP_401_UNAUTHORIZED,
        "Not authenticated",
        headers={"WWW-Authenticate": "Bearer"},
    )
