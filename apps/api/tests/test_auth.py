"""The app's sign-in: Supabase sessions are accepted only for the owner's addresses."""

import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec

from app import auth
from app.config import get_settings

URL = "https://example.supabase.co"
KEY = ec.generate_private_key(ec.SECP256R1())
OTHER_KEY = ec.generate_private_key(ec.SECP256R1())


def session_token(email: str, *, sub="u1", key=KEY, exp: int | None = None, aud="authenticated", iss=f"{URL}/auth/v1") -> str:
    claims = {"sub": sub, "email": email, "aud": aud, "iss": iss, "exp": exp or int(time.time()) + 600}
    return jwt.encode(claims, key, algorithm="ES256")


@pytest.fixture
def signed_in(monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "supabase_url", URL)
    monkeypatch.setattr(settings, "owner_emails", "Me@Example.com, second@example.com")
    monkeypatch.setattr(auth, "signing_key", lambda token, s: KEY.public_key())


def get(client, token):
    return client.get("/entries", params={"limit": 1}, headers={"Authorization": f"Bearer {token}"})


async def test_the_owner_signed_in_from_the_app_gets_in(client, signed_in):
    assert (await get(client, session_token("me@example.com"))).status_code == 200
    assert (await get(client, session_token("second@example.com"))).status_code == 200


async def test_the_api_token_still_works(client, signed_in):
    assert (await get(client, get_settings().api_token)).status_code == 200


@pytest.mark.parametrize(
    "token",
    [
        session_token("someone@else.com"),
        session_token(""),
        session_token("me@example.com", key=OTHER_KEY),
        session_token("me@example.com", exp=int(time.time()) - 10),
        session_token("me@example.com", aud="anon"),
        session_token("me@example.com", iss="https://other.supabase.co/auth/v1"),
        "not-a-token",
    ],
    ids=["stranger", "no-email", "forged", "expired", "wrong-audience", "other-project", "garbage"],
)
async def test_everyone_else_is_turned_away(client, signed_in, token):
    assert (await get(client, token)).status_code == 401


async def test_sign_ins_are_off_until_owner_emails_are_set(client, monkeypatch, signed_in):
    monkeypatch.setattr(get_settings(), "owner_emails", "")
    assert (await get(client, session_token("me@example.com"))).status_code == 401


async def test_once_pinned_only_that_account_gets_in_whatever_its_email(client, monkeypatch, signed_in):
    monkeypatch.setattr(get_settings(), "owner_user_ids", "AAAA-1")
    assert (await get(client, session_token("me@example.com", sub="aaaa-1"))).status_code == 200
    # Same email, another account (say, a sign-up that slipped through): refused.
    assert (await get(client, session_token("me@example.com", sub="bbbb-2"))).status_code == 401
