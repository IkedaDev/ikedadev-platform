use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// User belonging to a specific tenant (authenticated natively via Argon2id + RS256 JWT).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TenantUser {
    /// User UUID (also used as the `sub` claim in issued JWTs).
    pub id: Uuid,
    /// Owning tenant identifier (enforced via PostgreSQL RLS).
    pub tenant_id: Uuid,
    /// User email address (case-insensitively unique per tenant).
    pub email: String,
    /// User full name.
    pub full_name: String,
    /// Assigned roles/scopes.
    pub roles: Vec<String>,
    /// Whether the user account is active.
    pub is_active: bool,
    /// Whether the user must change their password on next login.
    #[serde(default)]
    pub must_change_password: bool,
    /// Timestamp of the user's most recent successful login.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_login_at: Option<DateTime<Utc>>,
    /// Creation timestamp in UTC.
    pub created_at: DateTime<Utc>,
    /// Last modification timestamp in UTC.
    pub updated_at: DateTime<Utc>,
    /// Soft deletion timestamp (`None` if active).
    pub deleted_at: Option<DateTime<Utc>>,
}

/// Response returned when creating a user; includes `generated_password` once if auto-generated.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct CreatedTenantUser {
    #[serde(flatten)]
    pub user: TenantUser,
    /// One-time generated initial password when no `initial_password` was provided.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub generated_password: Option<String>,
}

impl TenantUser {
    /// Instantiates a new active `TenantUser`.
    #[must_use]
    pub fn new(
        tenant_id: Uuid,
        id: Uuid,
        email: String,
        full_name: String,
        roles: Vec<String>,
        must_change_password: bool,
    ) -> Self {
        let now = Utc::now();
        Self {
            id,
            tenant_id,
            email,
            full_name,
            roles,
            is_active: true,
            must_change_password,
            last_login_at: None,
            created_at: now,
            updated_at: now,
            deleted_at: None,
        }
    }

    /// Returns `true` if soft-deleted.
    #[must_use]
    pub fn is_deleted(&self) -> bool {
        self.deleted_at.is_some()
    }

    /// Marks user as inactive and soft-deleted.
    pub fn mark_deleted(&mut self) {
        let now = Utc::now();
        self.is_active = false;
        self.deleted_at = Some(now);
        self.updated_at = now;
    }
}
