use crate::domain::services::PasswordHasherPort;
use argon2::{
    password_hash::{rand_core::OsRng, PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Algorithm, Argon2, Params, Version,
};
use async_trait::async_trait;
use ikeda_core::error::AppError;
use std::sync::Arc;
use tokio::sync::Semaphore;

/// Minimum allowed plaintext password length.
pub const MIN_PASSWORD_LEN: usize = 8;
/// Maximum allowed plaintext password length (anti-DoS cap before hashing).
pub const MAX_PASSWORD_LEN: usize = 128;
/// Maximum concurrent Argon2id operations per process (protects 256 MiB Cloud Run memory limit).
const MAX_CONCURRENT_HASHES: usize = 4;

// Precomputed Argon2id PHC hash (m=19456, t=2, p=1) used exclusively for constant-time
// dummy verification when a login email does not exist.
const DUMMY_PASSWORD_PLACEHOLDER: &str = "ikeda-dummy-timing-guard-2026";

/// Argon2id password hasher executing CPU/memory-intensive work on `tokio::task::spawn_blocking`
/// with a bounded concurrency semaphore.
pub struct Argon2PasswordHasher {
    semaphore: Arc<Semaphore>,
    dummy_hash: String,
    memory_kib: u32,
    iterations: u32,
    parallelism: u32,
}

impl Argon2PasswordHasher {
    /// Creates a production Argon2id hasher (19 MiB, 2 iterations, 1 lane).
    pub fn new() -> Result<Self, AppError> {
        Self::with_params(19 * 1024, 2, 1)
    }

    /// Creates an Argon2id hasher with explicit parameters (useful for fast unit tests).
    pub fn with_params(
        memory_kib: u32,
        iterations: u32,
        parallelism: u32,
    ) -> Result<Self, AppError> {
        let params = Params::new(memory_kib, iterations, parallelism, None).map_err(|e| {
            AppError::InternalServerError(format!("Invalid Argon2id parameters: {e}"))
        })?;
        let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
        let salt = SaltString::generate(&mut OsRng);
        let dummy_hash = argon2
            .hash_password(DUMMY_PASSWORD_PLACEHOLDER.as_bytes(), &salt)
            .map_err(|e| {
                AppError::InternalServerError(format!("Failed to initialize dummy hash: {e}"))
            })?
            .to_string();

        Ok(Self {
            semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_HASHES)),
            dummy_hash,
            memory_kib,
            iterations,
            parallelism,
        })
    }

    fn build_argon2(
        memory_kib: u32,
        iterations: u32,
        parallelism: u32,
    ) -> Result<Argon2<'static>, AppError> {
        let params = Params::new(memory_kib, iterations, parallelism, None).map_err(|e| {
            AppError::InternalServerError(format!("Invalid Argon2id parameters: {e}"))
        })?;
        Ok(Argon2::new(Algorithm::Argon2id, Version::V0x13, params))
    }
}

#[async_trait]
impl PasswordHasherPort for Argon2PasswordHasher {
    async fn hash_password(&self, password: &str) -> Result<String, AppError> {
        if password.len() < MIN_PASSWORD_LEN || password.len() > MAX_PASSWORD_LEN {
            return Err(AppError::BadRequest(format!(
                "Password length must be between {MIN_PASSWORD_LEN} and {MAX_PASSWORD_LEN} characters"
            )));
        }

        let _permit = self.semaphore.acquire().await.map_err(|e| {
            AppError::InternalServerError(format!("Password hasher semaphore closed: {e}"))
        })?;

        let password_owned = password.to_string();
        let m = self.memory_kib;
        let t = self.iterations;
        let p = self.parallelism;

        tokio::task::spawn_blocking(move || {
            let argon2 = Self::build_argon2(m, t, p)?;
            let salt = SaltString::generate(&mut OsRng);
            argon2
                .hash_password(password_owned.as_bytes(), &salt)
                .map(|h| h.to_string())
                .map_err(|e| AppError::InternalServerError(format!("Argon2id hashing failed: {e}")))
        })
        .await
        .map_err(|e| AppError::InternalServerError(format!("Argon2id task join error: {e}")))?
    }

    async fn verify_password(&self, password: &str, password_hash: &str) -> Result<bool, AppError> {
        if password.is_empty() || password.len() > MAX_PASSWORD_LEN {
            return Ok(false);
        }

        let _permit = self.semaphore.acquire().await.map_err(|e| {
            AppError::InternalServerError(format!("Password hasher semaphore closed: {e}"))
        })?;

        let password_owned = password.to_string();
        let hash_owned = password_hash.to_string();

        tokio::task::spawn_blocking(move || {
            let parsed = match PasswordHash::new(&hash_owned) {
                Ok(h) => h,
                Err(_) => return Ok(false),
            };
            Ok(Argon2::default()
                .verify_password(password_owned.as_bytes(), &parsed)
                .is_ok())
        })
        .await
        .map_err(|e| AppError::InternalServerError(format!("Argon2id verify join error: {e}")))?
    }

    async fn verify_dummy(&self, password: &str) -> Result<(), AppError> {
        let bounded = if password.len() > MAX_PASSWORD_LEN {
            &password[..MAX_PASSWORD_LEN]
        } else {
            password
        };
        let _ = self.verify_password(bounded, &self.dummy_hash).await?;
        Ok(())
    }
}
