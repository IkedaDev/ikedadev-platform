use crate::domain::models::{StockBatchItemQuery, StockBatchItemResult, StockLevel, StockSummary};
use async_trait::async_trait;
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use uuid::Uuid;

#[derive(Debug, Clone, Default)]
pub struct ListStockFilter {
    pub warehouse_id: Option<Uuid>,
    pub catalog_item_id: Option<Uuid>,
    pub variant_id: Option<Uuid>,
    pub low_stock_only: bool,
    pub out_of_stock_only: bool,
    pub page: u32,
    pub limit: u32,
}

#[derive(Debug, Clone, Default)]
pub struct SearchStockFilters {
    pub warehouse_id: Option<Uuid>,
    pub catalog_item_id: Option<Uuid>,
    pub variant_id: Option<Uuid>,
    pub low_stock_only: bool,
    pub out_of_stock_only: bool,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateStockSettingsData {
    pub reorder_point: Option<i64>,
    pub allow_backorder: Option<bool>,
}

#[async_trait]
pub trait StockRepository: Send + Sync {
    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &ListStockFilter,
    ) -> Result<(Vec<StockLevel>, u64), AppError>;

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
        filters: &SearchStockFilters,
    ) -> Result<(Vec<StockLevel>, u64), AppError>;

    async fn update_settings(
        &self,
        tenant_id: Uuid,
        stock_level_id: Uuid,
        data: UpdateStockSettingsData,
    ) -> Result<StockLevel, AppError>;

    async fn batch_availability(
        &self,
        tenant_id: Uuid,
        warehouse_id: Option<Uuid>,
        items: &[StockBatchItemQuery],
    ) -> Result<Vec<StockBatchItemResult>, AppError>;

    async fn summary(
        &self,
        tenant_id: Uuid,
        warehouse_id: Option<Uuid>,
    ) -> Result<StockSummary, AppError>;
}
