use crate::domain::models::{LoginCandidate, TenantUser};
use async_trait::async_trait;
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Port for credential lookup and password lifecycle operations.
#[async_trait]
pub trait CredentialRepository: Send + Sync {
    /// Pre-RLS lookup via `SECURITY DEFINER` function `auth_find_login_candidates`.
    /// Returns active users belonging to active tenants matching `email` (and optional `tenant_slug`).
    async fn find_login_candidates(
        &self,
        email: &str,
        tenant_slug: Option<&str>,
    ) -> Result<Vec<LoginCandidate>, AppError>;

    /// Loads an active user and their current password hash within an RLS-scoped transaction.
    async fn find_user_with_password_hash(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
    ) -> Result<Option<(TenantUser, Option<String>)>, AppError>;

    /// Sets or updates a user's password hash and `must_change_password` flag under RLS.
    async fn update_password_hash(
        &self,
        tenant_id: Uuid,
        user_id: Uuid,
        password_hash: &str,
        must_change_password: bool,
    ) -> Result<bool, AppError>;

    /// Atomically updates the user's password hash and revokes other active refresh tokens
    /// within a single RLS transaction. Returns `Ok(None)` when the repository does not
    /// implement combined atomic execution (allowing callers to fall back to separate calls).
    async fn update_password_and_revoke_sessions(
        &self,
        _tenant_id: Uuid,
        _user_id: Uuid,
        _password_hash: &str,
        _must_change_password: bool,
        _except_token_hash: Option<&str>,
    ) -> Result<Option<bool>, AppError> {
        Ok(None)
    }

    /// Updates `last_login_at = NOW()` for the authenticated user under RLS.
    async fn touch_last_login(&self, tenant_id: Uuid, user_id: Uuid) -> Result<(), AppError>;
}
