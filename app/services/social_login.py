"""Log in / sign up to Forge with GitHub or Google, the usual server-side way:

  /api/v1/auth/oauth/{provider}/start     -> remembers a random state + PKCE secret in a short-lived signed cookie
                                              and sends the browser to the provider;
  /api/v1/auth/oauth/{provider}/callback  -> checks the state, swaps the code for a token, reads the verified
                                              email, finds or creates the Forge user, and sends the browser back to
                                              the site with a one-time ticket in the URL fragment (never sent to a server);
  POST /api/v1/auth/oauth/exchange        -> the page trades the ticket (60 s, single use) for normal Forge tokens.

Linking: a GitHub/Google account is remembered by the provider's permanent user id. A new one joins an existing
Forge account with the same verified email only if that account has no password: Forge does not verify emails at
sign-up, so someone could register another person's email and wait for them to log in with Google.
"""
from __future__ import annotations

import base64
import hashlib
import re
import secrets
import time
from dataclasses import dataclass
from urllib.parse import urlencode

import httpx
from jose import JWTError, jwt
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import NO_PASSWORD_PREFIX, create_access_token, create_refresh_token
from app.models.user import User
from app.models.user_identity import UserIdentity
from app.schemas.user import Token
from app.utils import builtin_oauth

STATE_COOKIE = "forge_login_state"
STATE_TTL = 600
TICKET_TTL = 60
SCOPES = {"github": "read:user user:email", "google": "openid email profile"}
_used_tickets: dict[str, float] = {}


class LoginError(Exception):
    """Shown to the person on the login page."""


@dataclass
class Profile:
    subject: str
    email: str
    username_hint: str


def _secret() -> str:
    return get_settings().secret_key


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def providers() -> list[str]:
    return [name for name in ("google", "github") if builtin_oauth.credentials(name)]


def start(provider: str, redirect_uri: str) -> tuple[str, str]:
    """-> (the provider's sign-in URL, the signed state cookie value)."""
    if provider not in providers():
        raise LoginError("This sign-in option is not available.")
    p, client_id, _ = builtin_oauth.resolve(provider)
    state, verifier = secrets.token_urlsafe(24), secrets.token_urlsafe(48)
    challenge = _b64(hashlib.sha256(verifier.encode("ascii")).digest())
    params = {"response_type": "code", "client_id": client_id, "redirect_uri": redirect_uri, "scope": SCOPES[provider],
              "state": state, "code_challenge": challenge, "code_challenge_method": "S256"}
    if provider == "google":
        params["prompt"] = "select_account"
    if provider == "github":
        params["allow_signup"] = "true"
    base = p.auth_url.split("?")[0]
    cookie = jwt.encode({"type": "login_state", "p": provider, "s": state, "v": verifier, "exp": int(time.time()) + STATE_TTL}, _secret(), algorithm="HS256")
    return f"{base}?{urlencode(params)}", cookie


def read_state(cookie: str | None, provider: str, state: str | None) -> str:
    """-> the PKCE verifier, if the state the provider sent back is the one this browser was given."""
    try:
        data = jwt.decode(cookie or "", _secret(), algorithms=["HS256"])
    except JWTError:
        raise LoginError("The sign-in took too long or was started in another browser. Try again.") from None
    if data.get("type") != "login_state" or data.get("p") != provider or not state or not secrets.compare_digest(str(data.get("s")), state):
        raise LoginError("The sign-in could not be checked. Try again.")
    return str(data["v"])


def _client() -> httpx.AsyncClient:  # replaced in tests
    return httpx.AsyncClient(timeout=15)


async def fetch_profile(provider: str, code: str, verifier: str, redirect_uri: str) -> Profile:
    p, client_id, secret = builtin_oauth.resolve(provider)
    async with _client() as client:
        try:
            res = await client.post(p.token_url, headers={"Accept": "application/json"}, data={
                "grant_type": "authorization_code", "code": code, "redirect_uri": redirect_uri,
                "client_id": client_id, "client_secret": secret, "code_verifier": verifier})
            token = (res.json() if res.content else {}).get("access_token")
            if not token:
                raise LoginError(f"{p.label} did not accept the sign-in. Try again.")
            auth = {"Authorization": f"Bearer {token}"}
            if provider == "github":
                gh = {**auth, "Accept": "application/vnd.github+json", "User-Agent": "Forge"}
                user = (await client.get("https://api.github.com/user", headers=gh)).json()
                emails = (await client.get("https://api.github.com/user/emails", headers=gh)).json()
                verified = [e for e in emails if isinstance(e, dict) and e.get("verified") and e.get("email")] if isinstance(emails, list) else []
                verified.sort(key=lambda e: not e.get("primary"))
                if not verified:
                    raise LoginError("Your GitHub account has no verified email address. Verify one on GitHub, then try again.")
                return Profile(subject=str(user["id"]), email=verified[0]["email"], username_hint=str(user.get("login") or ""))
            info = (await client.get("https://openidconnect.googleapis.com/v1/userinfo", headers=auth)).json()
            if not info.get("sub") or not info.get("email") or info.get("email_verified") is not True:
                raise LoginError("Google did not share a verified email address.")
            return Profile(subject=str(info["sub"]), email=str(info["email"]), username_hint=str(info["email"]).split("@")[0])
        except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
            raise LoginError(f"Could not reach {p.label}. Try again.") from exc


def _free_username(db: Session, hint: str) -> str:
    base = re.sub(r"[^A-Za-z0-9_]", "_", hint).strip("_")[:20] or "user"
    if len(base) < 3:
        base = (base + "_user")[:20]
    name = base
    while db.query(User).filter(User.username == name).first() is not None:
        name = f"{base[:15]}_{secrets.randbelow(10_000):04d}"
    return name


def find_or_create_user(db: Session, provider: str, profile: Profile) -> User:
    identity = db.query(UserIdentity).filter(UserIdentity.provider == provider, UserIdentity.subject == profile.subject).first()
    if identity is not None:
        user = db.get(User, identity.user_id)
    else:
        user = db.query(User).filter(User.email == profile.email).first()
        if user is not None and user.has_password:
            raise LoginError(f"There is already a Forge account for {profile.email}. Log in with your email and password.")
        if user is None:
            user = User(email=profile.email, username=_free_username(db, profile.username_hint),
                        password_hash=NO_PASSWORD_PREFIX + secrets.token_hex(16))
            db.add(user)
            db.flush()
        db.add(UserIdentity(user_id=user.id, provider=provider, subject=profile.subject, email=profile.email))
        db.commit()
        db.refresh(user)
    if user is None or not user.is_active:
        raise LoginError("This account is not active.")
    return user


def make_ticket(user: User) -> str:
    return jwt.encode({"type": "login_ticket", "sub": str(user.id), "jti": secrets.token_urlsafe(12), "exp": int(time.time()) + TICKET_TTL},
                      _secret(), algorithm="HS256")


def redeem_ticket(db: Session, ticket: str) -> Token:
    try:
        data = jwt.decode(ticket, _secret(), algorithms=["HS256"])
    except JWTError:
        raise LoginError("This sign-in link has expired. Try again.") from None
    now = time.time()
    for key, until in list(_used_tickets.items()):
        if until < now:
            _used_tickets.pop(key, None)
    jti = str(data.get("jti"))
    if data.get("type") != "login_ticket" or jti in _used_tickets:
        raise LoginError("This sign-in link was already used. Try again.")
    _used_tickets[jti] = now + TICKET_TTL
    from uuid import UUID
    user = db.get(User, UUID(str(data["sub"])))
    if user is None or not user.is_active:
        raise LoginError("This account is not active.")
    return Token(access_token=create_access_token(str(user.id)), refresh_token=create_refresh_token(str(user.id)), token_type="bearer")
