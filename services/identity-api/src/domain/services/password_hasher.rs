use async_trait::async_trait;
use ikeda_core::error::AppError;

/// Port for password hashing and verification (implemented via Argon2id on `spawn_blocking`).
#[async_trait]
pub trait PasswordHasherPort: Send + Sync {
    /// Hashes a plaintext password with a fresh cryptographic salt.
    async fn hash_password(&self, password: &str) -> Result<String, AppError>;

    /// Verifies a plaintext password against a stored PHC hash string.
    async fn verify_password(&self, password: &str, password_hash: &str) -> Result<bool, AppError>;

    /// Runs a constant-time dummy verification to prevent timing-based user enumeration.
    async fn verify_dummy(&self, password: &str) -> Result<(), AppError>;
}
