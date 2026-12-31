use crate::domain::models::{PublicTenantBranding, Tenant, TenantSiteStatus};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Filter and pagination criteria for listing platform tenants.
#[derive(Debug, Clone, Default)]
pub struct TenantListFilter {
    /// Optional case-insensitive substring match against `name` or `slug`.
    pub search: Option<String>,
    /// Optional exact status filter (`ACTIVE`, `SUSPENDED`, `INACTIVE`).
    pub status: Option<String>,
    /// Optional lower-bound filter on `created_at` (inclusive).
    pub created_after: Option<DateTime<Utc>>,
    /// 1-based page number.
    pub page: u64,
    /// Maximum items per page (`1..=100`).
    pub limit: u64,
}

/// Port defining persistence operations for platform `Tenant` entities.
#[async_trait]
pub trait TenantRepository: Send + Sync {
    /// Persists a new tenant.
    async fn create(&self, tenant: &Tenant) -> Result<Tenant, AppError>;

    /// Finds an active tenant by ID.
    async fn find_by_id(&self, id: Uuid) -> Result<Option<Tenant>, AppError>;

    /// Finds an active tenant by unique slug.
    async fn find_by_slug(&self, slug: &str) -> Result<Option<Tenant>, AppError>;

    /// Lists non-deleted tenants matching the given filter along with total count.
    async fn list(&self, filter: &TenantListFilter) -> Result<(Vec<Tenant>, u64), AppError>;

    /// Updates an existing tenant's slug, name, status, or config.
    async fn update(&self, tenant: &Tenant) -> Result<Tenant, AppError>;

    /// Soft-deletes a tenant (`deleted_at = NOW()`, `status = 'SUSPENDED'`).
    async fn soft_delete(&self, id: Uuid) -> Result<bool, AppError>;

    /// Resolves the sanitized site availability status (`ACTIVE` or `SUSPENDED` + reasons)
    /// for the tenant owning the given SHA-256 API key hash.
    ///
    /// Returns `Ok(None)` if the key is missing, revoked, expired, or the tenant is
    /// soft-deleted or `INACTIVE`.
    async fn resolve_status_by_api_key_hash(
        &self,
        _key_hash: &str,
    ) -> Result<Option<TenantSiteStatus>, AppError> {
        Ok(None)
    }

    /// Resolves ONLY the sanitized public branding subset for an `ACTIVE`, non-deleted
    /// tenant identified by its normalized slug (via `SECURITY DEFINER` pre-auth lookup).
    ///
    /// Returns `Ok(None)` if the tenant does not exist, is soft-deleted, or is not `ACTIVE`.
    async fn find_public_branding_by_slug(
        &self,
        _slug: &str,
    ) -> Result<Option<PublicTenantBranding>, AppError> {
        Ok(None)
    }
}
