"""Encryption at rest for third-party tokens (Fernet key derived from SECRET_KEY)."""
import base64
import hashlib
import json
from functools import lru_cache

from cryptography.fernet import Fernet, InvalidToken

from .config import get_settings


@lru_cache(maxsize=1)
def _f() -> Fernet:
    key = hashlib.sha256(("tokens:" + get_settings().secret_key).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(key))


def seal(data: dict) -> str:
    return _f().encrypt(json.dumps(data).encode()).decode()


def unseal(blob: str) -> dict:
    if not blob:
        return {}
    try:
        return json.loads(_f().decrypt(blob.encode()))
    except InvalidToken:
        return {}
