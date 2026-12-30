use crate::domain::models::Warehouse;
use async_trait::async_trait;
use ikeda_core::error::AppError;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct CreateWarehouseData {
    pub name: String,
    pub code: String,
    pub is_default: bool,
    pub is_active: bool,
    pub metadata: serde_json::Value,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateWarehouseData {
    pub name: Option<String>,
    pub code: Option<String>,
    pub is_default: Option<bool>,
    pub is_active: Option<bool>,
    pub metadata: Option<serde_json::Value>,
}

#[async_trait]
pub trait WarehouseRepository: Send + Sync {
    async fn list(&self, tenant_id: Uuid) -> Result<Vec<Warehouse>, AppError>;

    async fn find_by_id(
        &self,
        tenant_id: Uuid,
        warehouse_id: Uuid,
    ) -> Result<Option<Warehouse>, AppError>;

    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateWarehouseData,
    ) -> Result<Warehouse, AppError>;

    async fn update(
        &self,
        tenant_id: Uuid,
        warehouse_id: Uuid,
        data: UpdateWarehouseData,
    ) -> Result<Warehouse, AppError>;

    async fn soft_delete(&self, tenant_id: Uuid, warehouse_id: Uuid) -> Result<bool, AppError>;
}
