use crate::domain::models::{MovementType, StockMovement, TransferMovementsResult};
use async_trait::async_trait;
use ikeda_core::criteria::Criteria;
use ikeda_core::error::AppError;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct RecordMovementData {
    pub warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    pub variant_id: Option<Uuid>,
    pub movement_type: MovementType,
    /// Signed delta applied to `on_hand` (`> 0` for `IN`, `< 0` for `OUT`, non-zero for `ADJUSTMENT`).
    pub quantity_delta: i64,
    pub reason: Option<String>,
    pub reference_type: Option<String>,
    pub reference_id: Option<Uuid>,
    pub actor_id: Option<Uuid>,
    pub idempotency_key: String,
    pub request_hash: String,
}

#[derive(Debug, Clone)]
pub struct RecordTransferData {
    pub from_warehouse_id: Uuid,
    pub to_warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    pub variant_id: Option<Uuid>,
    pub quantity: i64,
    pub reason: Option<String>,
    pub reference_type: Option<String>,
    pub reference_id: Option<Uuid>,
    pub actor_id: Option<Uuid>,
    pub idempotency_key: String,
    pub request_hash: String,
}

#[derive(Debug, Clone, Default)]
pub struct ListMovementsFilter {
    pub warehouse_id: Option<Uuid>,
    pub catalog_item_id: Option<Uuid>,
    pub variant_id: Option<Uuid>,
    pub movement_type: Option<MovementType>,
    pub page: u32,
    pub limit: u32,
}

#[async_trait]
pub trait MovementRepository: Send + Sync {
    /// Atomically applies an `IN`, `OUT`, or `ADJUSTMENT` movement and appends a Kardex row.
    /// Returns `(movement, replayed)`.
    async fn record_movement(
        &self,
        tenant_id: Uuid,
        data: RecordMovementData,
    ) -> Result<(StockMovement, bool), AppError>;

    /// Atomically transfers stock between two warehouses using deterministic `ORDER BY id` locking.
    /// Returns `(transfer_result, replayed)`.
    async fn record_transfer(
        &self,
        tenant_id: Uuid,
        data: RecordTransferData,
    ) -> Result<(TransferMovementsResult, bool), AppError>;

    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &ListMovementsFilter,
    ) -> Result<(Vec<StockMovement>, u64), AppError>;

    async fn search(
        &self,
        tenant_id: Uuid,
        criteria: &Criteria,
    ) -> Result<(Vec<StockMovement>, u64), AppError>;
}
