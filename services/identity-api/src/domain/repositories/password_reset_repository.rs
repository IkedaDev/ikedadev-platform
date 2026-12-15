use crate::domain::models::PasswordResetCandidate;
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Outcome of an atomic password reset consumption inside an RLS transaction.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConsumePasswordResetOutcome {
    /// Token was valid, unused, and unexpired; password updated and refresh tokens revoked.
    ResetCompleted { user_id: Uuid },
    /// Token was not found, already used, expired, or owning user is inactive/deleted.
    InvalidOrExpired,
}

/// Port for RLS-scoped password reset token persistence and atomic consumption.
#[async_trait]
pub trait PasswordResetTokenRepository: Send + Sync {
    /// Finds active accounts matching `email` (and optional `tenant_slug`) via
    /// `SECURITY DEFINER` `auth_find_password_reset_candidates` (strictly ACTIVE tenants & users).
    async fn find_reset_candidates(
        &self,
        email: &str,
        tenant_slug: Option<&str>,
    ) -> Result<Vec<PasswordResetCandidate>, AppError>;

    /// Resolves the `tenant_id` owning `token_hash` via
    /// `SECURITY DEFINER` `auth_resolve_password_reset_token`.
    async fn resolve_tenant_by_hash(&self, token_hash: &str) -> Result<Option<Uuid>, AppError>;

    /// Invalidates any prior unused reset tokens for `(tenant_id, user_id)` and inserts
    /// a new SHA-256 token record atomically under RLS.
    async fn create_token(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        token_hash: &str,
        expires_at: DateTime<Utc>,
    ) -> Result<Uuid, AppError>;

    /// Atomically locks the reset token (`SELECT ... FOR UPDATE`), validates single-use and
    /// expiration, updates `tenant_users.password_hash` + `password_updated_at`, marks
    /// `used_at = NOW()`, and revokes all active `refresh_tokens` for the user under RLS.
    async fn consume_and_reset_password(
        &self,
        tenant_id: Uuid,
        token_hash: &str,
        new_password_hash: &str,
    ) -> Result<ConsumePasswordResetOutcome, AppError>;
}

/// No-op implementation used by unit tests that do not exercise password reset flows.
pub struct NoopPasswordResetTokenRepository;

#[async_trait]
impl PasswordResetTokenRepository for NoopPasswordResetTokenRepository {
    async fn find_reset_candidates(
        &self,
        _email: &str,
        _tenant_slug: Option<&str>,
    ) -> Result<Vec<PasswordResetCandidate>, AppError> {
        Ok(Vec::new())
    }

    async fn resolve_tenant_by_hash(&self, _token_hash: &str) -> Result<Option<Uuid>, AppError> {
        Ok(None)
    }

    async fn create_token(
        &self,
        _tenant_id: Uuid,
        _user_id: Uuid,
        _token_hash: &str,
        _expires_at: DateTime<Utc>,
    ) -> Result<Uuid, AppError> {
        Err(AppError::InternalServerError(
            "Password reset repository is not configured".to_string(),
        ))
    }

    async fn consume_and_reset_password(
        &self,
        _tenant_id: Uuid,
        _token_hash: &str,
        _new_password_hash: &str,
    ) -> Result<ConsumePasswordResetOutcome, AppError> {
        Ok(ConsumePasswordResetOutcome::InvalidOrExpired)
    }
}
