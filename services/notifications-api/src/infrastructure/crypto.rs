use crate::domain::ports::SecretCipher;
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use ikeda_core::error::AppError;
use rand::RngCore;
use sha2::{Digest, Sha256};

const NONCE_LEN: usize = 12;
const VERSION_PREFIX: &str = "v1:";

/// AES-256-GCM cipher for encrypting email provider credentials at rest.
///
/// Format: `v1:<base64(12-byte-nonce || ciphertext+tag)>`.
#[derive(Clone)]
pub struct AesGcmSecretCipher {
    key: [u8; 32],
}

impl AesGcmSecretCipher {
    /// Derives a 256-bit key via SHA-256 from `secret_material`.
    pub fn from_passphrase(secret_material: &str) -> Result<Self, AppError> {
        let trimmed = secret_material.trim();
        if trimmed.len() < 16 {
            return Err(AppError::InternalServerError(
                "NOTIFICATIONS_ENCRYPTION_KEY must be at least 16 characters long".to_string(),
            ));
        }
        let digest = Sha256::digest(trimmed.as_bytes());
        let mut key = [0u8; 32];
        key.copy_from_slice(&digest);
        Ok(Self { key })
    }
}

impl SecretCipher for AesGcmSecretCipher {
    fn encrypt(&self, plaintext: &str) -> Result<String, AppError> {
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| {
            AppError::InternalServerError("Failed to initialize AES-256-GCM cipher".to_string())
        })?;

        let mut nonce_bytes = [0u8; NONCE_LEN];
        rand::rngs::OsRng.fill_bytes(&mut nonce_bytes);
        let nonce = Nonce::from_slice(&nonce_bytes);

        let ciphertext = cipher
            .encrypt(nonce, plaintext.as_bytes())
            .map_err(|_| AppError::InternalServerError("Failed to encrypt secret".to_string()))?;

        let mut payload = Vec::with_capacity(NONCE_LEN + ciphertext.len());
        payload.extend_from_slice(&nonce_bytes);
        payload.extend_from_slice(&ciphertext);

        Ok(format!("{VERSION_PREFIX}{}", B64.encode(payload)))
    }

    fn decrypt(&self, encoded: &str) -> Result<String, AppError> {
        let b64 = encoded.strip_prefix(VERSION_PREFIX).ok_or_else(|| {
            AppError::InternalServerError("Unsupported encrypted secret format".to_string())
        })?;

        let raw = B64.decode(b64).map_err(|_| {
            AppError::InternalServerError("Corrupted base64 encrypted secret".to_string())
        })?;

        if raw.len() <= NONCE_LEN {
            return Err(AppError::InternalServerError(
                "Truncated encrypted secret payload".to_string(),
            ));
        }

        let (nonce_bytes, ciphertext) = raw.split_at(NONCE_LEN);
        let cipher = Aes256Gcm::new_from_slice(&self.key).map_err(|_| {
            AppError::InternalServerError("Failed to initialize AES-256-GCM cipher".to_string())
        })?;

        let plaintext = cipher
            .decrypt(Nonce::from_slice(nonce_bytes), ciphertext)
            .map_err(|_| {
                AppError::InternalServerError(
                    "Failed to decrypt provider credentials (check NOTIFICATIONS_ENCRYPTION_KEY)"
                        .to_string(),
                )
            })?;

        String::from_utf8(plaintext).map_err(|_| {
            AppError::InternalServerError("Decrypted secret is not valid UTF-8".to_string())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_encrypt_decrypt_produces_distinct_nonces() {
        let cipher = AesGcmSecretCipher::from_passphrase("test-encryption-key-0123456789").unwrap();
        let c1 = cipher.encrypt("re_live_super_secret_key").unwrap();
        let c2 = cipher.encrypt("re_live_super_secret_key").unwrap();
        assert_ne!(c1, c2);
        assert!(c1.starts_with("v1:"));
        assert_eq!(cipher.decrypt(&c1).unwrap(), "re_live_super_secret_key");
        assert_eq!(cipher.decrypt(&c2).unwrap(), "re_live_super_secret_key");
    }

    #[test]
    fn wrong_key_fails_decryption() {
        let c1 = AesGcmSecretCipher::from_passphrase("key-one-0123456789abcdef").unwrap();
        let c2 = AesGcmSecretCipher::from_passphrase("key-two-0123456789abcdef").unwrap();
        let encrypted = c1.encrypt("secret").unwrap();
        assert!(c2.decrypt(&encrypted).is_err());
    }
}
