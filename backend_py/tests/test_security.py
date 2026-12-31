from itms.security import generate_token, hash_password, hash_token, password_too_short, verify_password

LEGACY = "$argon2id$v=19$m=19456,t=2,p=1$l/ODILCbmSkDIH+IZpJMXA$mZFQLW4fl906Gi01wc6ZKKiakkmx6vRXJlXfeiMGvSM"
PW = "legacy-compat-test-pw-7"


def test_legacy_phc_hash_still_verifies():
    assert verify_password(PW, LEGACY)
    assert not verify_password(PW + "-x", LEGACY)
    assert not verify_password(PW, "garbage")


def test_new_hash_roundtrips_with_default_params():
    h = hash_password(PW)
    assert h.startswith("$argon2id$v=19$m=19456,t=2,p=1$")
    assert verify_password(PW, h) and not verify_password(PW + "-x", h)


def test_eleven_chars_rejected_twelve_accepted():
    assert password_too_short("a" * 11) and not password_too_short("a" * 12)
    assert not password_too_short("é" * 6)  # 12 bytes: Rust accepts it


def test_token_shape():
    t = generate_token()
    assert len(t) == 64 and int(t, 16) >= 0
    assert hash_token("abc") == "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
