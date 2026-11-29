use crate::domain::models::{ClientMeta, RefreshTokenRecord};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Outcome of an atomic refresh token rotation attempt inside an RLS transaction.
#[derive(Debug, Clone)]
pub enum RotateRefreshOutcome {
    /// Token was valid and active; rotated to the new record.
    Rotated {
        user_id: Uuid,
        family_id: Uuid,
        new_record_id: Uuid,
    },
    /// Token was already revoked or replaced -> potential theft! Entire `family_id` revoked.
    ReusedToken { family_id: Uuid },
    /// Token not found or expired.
    InvalidOrExpired,
}

/// Port for RLS-scoped refresh token persistence, rotation, and revocation.
#[async_trait]
pub trait RefreshTokenRepository: Send + Sync {
    /// Resolves the `tenant_id` owning `token_hash` via `SECURITY DEFINER` `auth_resolve_refresh_token`.
    async fn resolve_tenant_by_hash(&self, token_hash: &str) -> Result<Option<Uuid>, AppError>;

    /// Inserts a newly issued refresh token record under RLS.
    async fn insert(&self, tenant_id: Uuid, record: &RefreshTokenRecord) -> Result<(), AppError>;

    /// Atomically locks the existing refresh token (`SELECT ... FOR UPDATE`), validates it,
    /// revokes the entire family if reuse is detected, or marks it replaced and inserts the new token.
    async fn rotate(
        &self,
        tenant_id: Uuid,
        old_token_hash: &str,
        new_token_hash: &str,
        new_expires_at: DateTime<Utc>,
        meta: &ClientMeta,
    ) -> Result<RotateRefreshOutcome, AppError>;

    /// Revokes a single refresh token (or its family) by hash under RLS.
    async fn revoke_by_hash(&self, tenant_id: Uuid, token_hash: &str) -> Result<bool, AppError>;

    /// Revokes all active refresh tokens for a user (optionally keeping one token hash active).
    async fn revoke_all_for_user(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        except_token_hash: Option<&str>,
    ) -> Result<u64, AppError>;
}
