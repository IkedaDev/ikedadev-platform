use crate::domain::models::ClientTag;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Outbound persistence port for tenant-scoped client tag catalog definitions.
#[async_trait]
pub trait ClientTagRepository: Send + Sync {
    /// Lists all tags for a tenant ordered alphabetically (`lower(name) ASC, created_at ASC`).
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<ClientTag>, AppError>;

    /// Counts tag definitions for a tenant.
    async fn count(&self, tenant_id: Uuid) -> Result<usize, AppError>;

    /// Finds a tag definition by ID within a tenant.
    async fn find_by_id(&self, tenant_id: Uuid, id: Uuid) -> Result<Option<ClientTag>, AppError>;

    /// Finds a tag definition case-insensitively by name within a tenant.
    async fn find_by_name_ci(
        &self,
        tenant_id: Uuid,
        name: &str,
    ) -> Result<Option<ClientTag>, AppError>;

    /// Persists a new tag definition.
    async fn create(&self, tenant_id: Uuid, tag: &ClientTag) -> Result<ClientTag, AppError>;

    /// Updates a tag definition and, when `old_name` is `Some(prev)` with `prev != tag.name`,
    /// atomically propagates the rename to `clients.tags` via `array_replace` in the same RLS transaction.
    async fn update_with_propagation(
        &self,
        tenant_id: Uuid,
        tag: &ClientTag,
        old_name: Option<&str>,
    ) -> Result<ClientTag, AppError>;

    /// Deletes a tag definition (historical tags already stored on `clients.tags` are preserved).
    async fn delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError>;
}
