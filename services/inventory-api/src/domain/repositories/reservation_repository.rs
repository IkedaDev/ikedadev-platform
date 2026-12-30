use crate::domain::models::{ExpireReservationsResult, ReservationStatus, StockReservation};
use async_trait::async_trait;
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use uuid::Uuid;

#[derive(Debug, Clone)]
pub struct CreateReservationData {
    pub warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    pub variant_id: Option<Uuid>,
    pub quantity: i64,
    pub expires_at: DateTime<Utc>,
    pub reference_type: Option<String>,
    pub reference_id: Option<Uuid>,
    pub actor_id: Option<Uuid>,
    pub idempotency_key: String,
    pub request_hash: String,
}

#[derive(Debug, Clone, Default)]
pub struct ListReservationsFilter {
    pub warehouse_id: Option<Uuid>,
    pub catalog_item_id: Option<Uuid>,
    pub variant_id: Option<Uuid>,
    pub status: Option<ReservationStatus>,
    pub page: u32,
    pub limit: u32,
}

#[async_trait]
pub trait ReservationRepository: Send + Sync {
    async fn list(
        &self,
        tenant_id: Uuid,
        filter: &ListReservationsFilter,
    ) -> Result<(Vec<StockReservation>, u64), AppError>;

    /// Atomically creates a reservation hold (`ACTIVE`), increments `reserved`,
    /// and appends a `RESERVE` Kardex movement. Returns `(reservation, replayed)`.
    async fn create(
        &self,
        tenant_id: Uuid,
        data: CreateReservationData,
    ) -> Result<(StockReservation, bool), AppError>;

    /// Atomically commits an `ACTIVE` non-expired reservation, deducting `on_hand` & `reserved`
    /// and appending a `COMMIT` Kardex movement.
    async fn commit(
        &self,
        tenant_id: Uuid,
        reservation_id: Uuid,
        actor_id: Option<Uuid>,
    ) -> Result<StockReservation, AppError>;

    /// Atomically releases an `ACTIVE` reservation, decrementing `reserved` and appending `RELEASE`.
    async fn release(
        &self,
        tenant_id: Uuid,
        reservation_id: Uuid,
        actor_id: Option<Uuid>,
        reason: Option<String>,
    ) -> Result<StockReservation, AppError>;

    /// Expires all overdue `ACTIVE` reservations for the tenant, restoring `reserved` and appending `RELEASE`.
    async fn expire_overdue(&self, tenant_id: Uuid) -> Result<ExpireReservationsResult, AppError>;
}
