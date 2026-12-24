//! Password hashing (argon2id) + opaque bearer tokens (sha256-hashed at rest).

use argon2::password_hash::{phc::PasswordHash, PasswordHasher, PasswordVerifier};
use argon2::Argon2;
use rand::TryRng;
use sha2::{Digest, Sha256};

/// Argon2id PHC string, e.g. `$argon2id$v=19$m=19456,t=2,p=1$...`.
pub fn hash_password(password: &str) -> Result<String, argon2::password_hash::Error> {
    Ok(Argon2::default()
        .hash_password(password.as_bytes())?
        .to_string())
}

pub fn verify_password(password: &str, hash: &str) -> bool {
    PasswordHash::new(hash)
        .map(|parsed| Argon2::default().verify_password(password.as_bytes(), &parsed).is_ok())
        .unwrap_or(false)
}

/// 64-char hex bearer token (256 bits of entropy).
pub fn generate_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::SysRng
        .try_fill_bytes(&mut bytes)
        .expect("OS RNG failure");
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// sha256 hex — what we actually store in `sessions.token_hash`.
pub fn hash_token(token: &str) -> String {
    let digest = Sha256::digest(token.as_bytes());
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    // Pinned PHC vector for `legacy-compat-test-pw`, generated under
    // argon2 0.5.3 (argon2id defaults: v=19, m=19456, t=2, p=1).
    // A stored hash from before the 0.6 bump must keep verifying.
    const LEGACY_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$K8Gs6IKi15KFxdH7SZf5YA$VAvvn3EhrFtWRTFyB+a1vVyhE9aJUBbDJgSbr1pzVso";

    #[test]
    fn legacy_phc_hash_still_verifies() {
        assert!(verify_password("legacy-compat-test-pw", LEGACY_HASH));
        assert!(!verify_password("wrong-password", LEGACY_HASH));
    }

    #[test]
    fn new_hash_roundtrips_with_default_params() {
        let hash = hash_password("legacy-compat-test-pw").expect("hash");
        assert!(hash.starts_with("$argon2id$v=19$m=19456,t=2,p=1$"), "{hash}");
        assert!(verify_password("legacy-compat-test-pw", &hash));
        assert!(!verify_password("wrong-password", &hash));
    }
}
