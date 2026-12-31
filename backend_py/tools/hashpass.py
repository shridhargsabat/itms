"""One-off helper: print an argon2 hash for a password given on argv.

Usage: python -m tools.hashpass <password>
Port of backend/src/bin/hashpass.rs. Hashing delegates to itms.security,
which pins the same params as the Rust Argon2::default() used there
(time_cost=2, memory_cost=19456, parallelism=1, hash_len=32, salt_len=16;
a fresh random salt is generated per call).
"""

import sys

from argon2.exceptions import HashingError

from itms.security import hash_password


def main(argv: list[str] | None = None) -> int:
    args = sys.argv[1:] if argv is None else argv
    pw = args[0] if args else None
    if pw is None:
        print("usage: hashpass <password>", file=sys.stderr)
        return 1
    try:
        print(hash_password(pw))
    except HashingError as e:
        print(f"hash failed: {e}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
