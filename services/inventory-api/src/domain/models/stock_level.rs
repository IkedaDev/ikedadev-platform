use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Stock level row for an opaque `(catalog_item_id, variant_id)` inside a warehouse.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct StockLevel {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    pub variant_id: Option<Uuid>,
    /// Physical units currently in the warehouse.
    pub on_hand: i64,
    /// Units currently locked by ACTIVE non-expired reservations.
    pub reserved: i64,
    /// Derived sellable balance: `on_hand - reserved`.
    pub available: i64,
    /// Threshold at or below which stock is flagged as low (0 disables alert).
    pub reorder_point: i64,
    /// When `true`, stock may go below zero (`on_hand < reserved` permitted).
    pub allow_backorder: bool,
    /// Convenience indicator: `allow_backorder || available > 0`.
    pub in_stock: bool,
    pub updated_at: DateTime<Utc>,
}

impl StockLevel {
    /// Constructs a [`StockLevel`] deriving `available` and `in_stock` consistently.
    #[allow(clippy::too_many_arguments)]
    #[must_use]
    pub fn from_parts(
        id: Uuid,
        tenant_id: Uuid,
        warehouse_id: Uuid,
        catalog_item_id: Uuid,
        variant_id: Option<Uuid>,
        on_hand: i64,
        reserved: i64,
        reorder_point: i64,
        allow_backorder: bool,
        updated_at: DateTime<Utc>,
    ) -> Self {
        let available = on_hand.saturating_sub(reserved);
        let in_stock = allow_backorder || available > 0;
        Self {
            id,
            tenant_id,
            warehouse_id,
            catalog_item_id,
            variant_id,
            on_hand,
            reserved,
            available,
            reorder_point,
            allow_backorder,
            in_stock,
            updated_at,
        }
    }
}

/// Single item lookup entry inside `POST /v1/stock/batch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct StockBatchItemQuery {
    pub catalog_item_id: Uuid,
    #[serde(default)]
    pub variant_id: Option<Uuid>,
}

/// Availability entry returned by `POST /v1/stock/batch` for live storefronts.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct StockBatchItemResult {
    pub catalog_item_id: Uuid,
    pub variant_id: Option<Uuid>,
    pub warehouse_id: Option<Uuid>,
    pub on_hand: i64,
    pub reserved: i64,
    pub available: i64,
    pub allow_backorder: bool,
    pub in_stock: bool,
}

/// Aggregated inventory KPIs returned by `GET /v1/stock/summary`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct StockSummary {
    pub tracked_items: i64,
    pub low_stock_count: i64,
    pub out_of_stock_count: i64,
    pub total_reserved_units: i64,
}
