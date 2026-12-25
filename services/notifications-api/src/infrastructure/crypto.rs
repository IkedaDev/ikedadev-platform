use crate::domain::ports::SecretCipher;
use ikeda_core::crypto::AesGcmSecretCipher as CoreAesGcmSecretCipher;
use ikeda_core::error::AppError;

/// AES-256-GCM cipher for encrypting email provider credentials at rest,
/// backed by `ikeda_core::crypto::AesGcmSecretCipher`.
#[derive(Debug, Clone)]
pub struct AesGcmSecretCipher {
    inner: CoreAesGcmSecretCipher,
}

impl AesGcmSecretCipher {
    /// Derives a 256-bit key via SHA-256 from `secret_material`.
    pub fn from_passphrase(secret_material: &str) -> Result<Self, AppError> {
        Ok(Self {
            inner: CoreAesGcmSecretCipher::from_passphrase(
                secret_material,
                "NOTIFICATIONS_ENCRYPTION_KEY",
            )?,
        })
    }
}

impl SecretCipher for AesGcmSecretCipher {
    fn encrypt(&self, plaintext: &str) -> Result<String, AppError> {
        self.inner.encrypt(plaintext)
    }

    fn decrypt(&self, encoded: &str) -> Result<String, AppError> {
        self.inner.decrypt(encoded)
    }
}
