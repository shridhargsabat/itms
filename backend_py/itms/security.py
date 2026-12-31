import hashlib
import secrets
import threading

from argon2 import PasswordHasher, Type
from argon2.exceptions import InvalidHashError, VerificationError

MIN_PASSWORD_LENGTH = 12
_ph = PasswordHasher(time_cost=2, memory_cost=19456, parallelism=1, hash_len=32, salt_len=16, type=Type.ID)
# Each hash needs about 19 MiB. An uncapped 40-thread pool could exceed the 512M container limit.
_slots = threading.BoundedSemaphore(4)


def hash_password(password: str) -> str:
    with _slots:
        return _ph.hash(password)


def verify_password(password: str, phc: str) -> bool:
    with _slots:
        try:
            return _ph.verify(phc, password)
        except (VerificationError, InvalidHashError):
            return False


def password_too_short(password: str) -> bool:
    return len(password.encode()) < MIN_PASSWORD_LENGTH  # Rust str::len() counts bytes


def generate_token() -> str:
    return secrets.token_hex(32)


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()
