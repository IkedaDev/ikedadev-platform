use crate::domain::models::ClientCustomField;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use uuid::Uuid;

/// Outbound persistence port for tenant-scoped client custom field definitions.
#[async_trait]
pub trait CustomFieldRepository: Send + Sync {
    /// Lists all custom field definitions for a tenant ordered by `sort_order ASC, created_at ASC`.
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<ClientCustomField>, AppError>;

    /// Counts active custom field definitions for a tenant.
    async fn count(&self, tenant_id: Uuid) -> Result<usize, AppError>;

    /// Finds a single custom field definition by ID within a tenant.
    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        id: Uuid,
    ) -> Result<Option<ClientCustomField>, AppError>;

    /// Finds a single custom field definition by key within a tenant.
    async fn find_by_key(
        &self,
        tenant_id: Uuid,
        key: &str,
    ) -> Result<Option<ClientCustomField>, AppError>;

    /// Persists a new custom field definition.
    async fn create(
        &self,
        tenant_id: Uuid,
        field: &ClientCustomField,
    ) -> Result<ClientCustomField, AppError>;

    /// Updates an existing custom field definition (key is immutable).
    async fn update(
        &self,
        tenant_id: Uuid,
        field: &ClientCustomField,
    ) -> Result<ClientCustomField, AppError>;

    /// Hard-deletes a custom field definition (historical values in `clients.metadata` remain intact).
    async fn delete(&self, tenant_id: Uuid, id: Uuid) -> Result<bool, AppError>;
}
