//! # Secret Encryption at Rest (`AES-256-GCM`)
//!
//! Shared symmetric encryption primitive for persisting tenant credentials
//! (email provider API keys, SMTP passwords, payment gateway tokens) safely at rest.

use crate::error::AppError;
use aes_gcm::{
    aead::{Aead, KeyInit},
    Aes256Gcm, Nonce,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::fmt;

const NONCE_LEN: usize = 12;
const VERSION_PREFIX: &str = "v1:";

/// Version identifier stored inside JSONB encrypted envelopes (`{"_enc": "v1", "ciphertext": "..."}`).
pub const SECRET_ENVELOPE_VERSION: &str = "v1";

/// AES-256-GCM cipher for encrypting sensitive credentials at rest.
///
/// String format: `v1:<base64(12-byte-nonce || ciphertext+tag)>`.
/// JSONB envelope format: `{"_enc": "v1", "ciphertext": "v1:<base64(...)>"}`.
#[derive(Clone)]
pub struct AesGcmSecretCipher {
    key: [u8; 32],
    env_var_name: String,
}

impl fmt::Debug for AesGcmSecretCipher {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AesGcmSecretCipher")
            .field("env_var_name", &self.env_var_name)
            .field("key", &"[REDACTED]")
            .finish()
    }
}

impl AesGcmSecretCipher {
    /// Derives a 256-bit AES key via SHA-256 from `secret_material`.
    ///
    /// Rejects passphrases shorter than 16 non-whitespace characters.
    pub fn from_passphrase(
        secret_material: &str,
        env_var_name: impl Into<String>,
    ) -> Result<Self, AppError> {
        let env_var_name = env_var_name.into();
        let trimmed = secret_material.trim();
        if trimmed.len() < 16 {
            return Err(AppError::InternalServerError(format!(
                "{env_var_name} must be at least 16 characters long"
            )));
        }
        let digest = Sha256::digest(trimmed.as_bytes());
        let mut key = [0u8; 32];
        key.copy_from_slice(&digest);
        Ok(Self { key, env_var_name })
    }

    /// Encrypts a UTF-8 plaintext string into `v1:<base64(nonce || ciphertext+tag)>`.
    pub fn encrypt(&self, plaintext: &str) -> Result<String, AppError> {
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

    /// Decrypts a `v1:<base64(nonce || ciphertext+tag)>` string back into UTF-8 plaintext.
    pub fn decrypt(&self, encoded: &str) -> Result<String, AppError> {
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
                AppError::InternalServerError(format!(
                    "Failed to decrypt stored credentials (check {})",
                    self.env_var_name
                ))
            })?;

        String::from_utf8(plaintext).map_err(|_| {
            AppError::InternalServerError("Decrypted secret is not valid UTF-8".to_string())
        })
    }

    /// Encrypts an arbitrary JSON value into a versioned JSONB envelope:
    /// `{"_enc": "v1", "ciphertext": "v1:<base64(...)>"}`.
    pub fn encrypt_json_envelope(
        &self,
        value: &serde_json::Value,
    ) -> Result<serde_json::Value, AppError> {
        let serialized = serde_json::to_string(value).map_err(|e| {
            AppError::InternalServerError(format!("Failed to serialize secret JSON: {e}"))
        })?;
        let ciphertext = self.encrypt(&serialized)?;
        Ok(serde_json::json!({
            "_enc": SECRET_ENVELOPE_VERSION,
            "ciphertext": ciphertext,
        }))
    }

    /// Strictly decrypts a versioned JSONB envelope (`{"_enc": "v1", "ciphertext": "..."}`).
    ///
    /// Fails closed if the stored JSON is plaintext or uses an unsupported envelope version.
    pub fn decrypt_json_envelope(
        &self,
        envelope: &serde_json::Value,
    ) -> Result<serde_json::Value, AppError> {
        let version = envelope.get("_enc").and_then(serde_json::Value::as_str);
        if version != Some(SECRET_ENVELOPE_VERSION) {
            return Err(AppError::InternalServerError(
                "Stored credentials are not encrypted in a supported envelope format; please re-save the configuration"
                    .to_string(),
            ));
        }

        let ciphertext = envelope
            .get("ciphertext")
            .and_then(serde_json::Value::as_str)
            .ok_or_else(|| {
                AppError::InternalServerError(
                    "Encrypted credentials envelope is missing ciphertext".to_string(),
                )
            })?;

        let plaintext = self.decrypt(ciphertext)?;
        serde_json::from_str(&plaintext).map_err(|e| {
            AppError::InternalServerError(format!(
                "Failed to parse decrypted credentials JSON: {e}"
            ))
        })
    }

    /// Returns `true` if `value` has the expected encrypted JSON envelope marker (`_enc == "v1"`).
    #[must_use]
    pub fn is_encrypted_envelope(value: &serde_json::Value) -> bool {
        value.get("_enc").and_then(serde_json::Value::as_str) == Some(SECRET_ENVELOPE_VERSION)
            && value
                .get("ciphertext")
                .and_then(serde_json::Value::as_str)
                .is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn roundtrip_encrypt_decrypt_produces_distinct_nonces() {
        let cipher = AesGcmSecretCipher::from_passphrase(
            "test-encryption-key-0123456789",
            "TEST_ENCRYPTION_KEY",
        )
        .unwrap();
        let c1 = cipher.encrypt("re_live_super_secret_key").unwrap();
        let c2 = cipher.encrypt("re_live_super_secret_key").unwrap();
        assert_ne!(c1, c2);
        assert!(c1.starts_with("v1:"));
        assert_eq!(cipher.decrypt(&c1).unwrap(), "re_live_super_secret_key");
        assert_eq!(cipher.decrypt(&c2).unwrap(), "re_live_super_secret_key");
    }

    #[test]
    fn wrong_key_fails_decryption() {
        let c1 = AesGcmSecretCipher::from_passphrase("key-one-0123456789abcdef", "KEY").unwrap();
        let c2 = AesGcmSecretCipher::from_passphrase("key-two-0123456789abcdef", "KEY").unwrap();
        let encrypted = c1.encrypt("secret").unwrap();
        assert!(c2.decrypt(&encrypted).is_err());
    }

    #[test]
    fn json_envelope_roundtrip_and_fail_closed_on_plaintext() {
        let cipher = AesGcmSecretCipher::from_passphrase(
            "billing-test-key-0123456789abcdef",
            "BILLING_ENCRYPTION_KEY",
        )
        .unwrap();
        let original = json!({
            "access_token": "APP_USR-123456",
            "webhook_secret": "whsec_abcdef"
        });
        let envelope = cipher.encrypt_json_envelope(&original).unwrap();
        assert!(AesGcmSecretCipher::is_encrypted_envelope(&envelope));
        assert_eq!(envelope["_enc"], "v1");
        assert!(!envelope.to_string().contains("APP_USR-123456"));

        let decrypted = cipher.decrypt_json_envelope(&envelope).unwrap();
        assert_eq!(decrypted, original);

        // Plaintext JSON MUST fail closed
        assert!(!AesGcmSecretCipher::is_encrypted_envelope(&original));
        assert!(cipher.decrypt_json_envelope(&original).is_err());
    }

    #[test]
    fn debug_redacts_key() {
        let cipher = AesGcmSecretCipher::from_passphrase(
            "super-secret-passphrase-123456",
            "BILLING_ENCRYPTION_KEY",
        )
        .unwrap();
        let dbg = format!("{cipher:?}");
        assert!(dbg.contains("[REDACTED]"));
        assert!(!dbg.contains("super-secret-passphrase"));
    }

    #[test]
    fn rejects_short_passphrase() {
        assert!(AesGcmSecretCipher::from_passphrase("too-short", "TEST_KEY").is_err());
    }
}
