use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use serde::{Deserialize, Serialize};
use utoipa::ToSchema;
use uuid::Uuid;

/// Canonical Kardex movement types recorded in `stock_movements`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MovementType {
    /// Operational inbound stock addition (`+qty`, requires `inventory:write`).
    In,
    /// Operational outbound stock deduction (`-qty`, requires `inventory:write`).
    Out,
    /// Administrative signed adjustment (`+/-delta`, requires `inventory:manage`).
    Adjustment,
    /// Inbound leg of an atomic warehouse-to-warehouse transfer (`+qty`).
    TransferIn,
    /// Outbound leg of an atomic warehouse-to-warehouse transfer (`-qty`).
    TransferOut,
    /// Reservation hold recorded when locking `reserved` (`quantity_delta = -qty` on available).
    Reserve,
    /// Reservation release/expiration (`quantity_delta = +qty` on available).
    Release,
    /// Reservation commit deducting both `on_hand` and `reserved` (`quantity_delta = -qty`).
    Commit,
}

impl MovementType {
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::In => "IN",
            Self::Out => "OUT",
            Self::Adjustment => "ADJUSTMENT",
            Self::TransferIn => "TRANSFER_IN",
            Self::TransferOut => "TRANSFER_OUT",
            Self::Reserve => "RESERVE",
            Self::Release => "RELEASE",
            Self::Commit => "COMMIT",
        }
    }

    pub fn parse_db(raw: &str) -> Result<Self, AppError> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "IN" => Ok(Self::In),
            "OUT" => Ok(Self::Out),
            "ADJUSTMENT" => Ok(Self::Adjustment),
            "TRANSFER_IN" => Ok(Self::TransferIn),
            "TRANSFER_OUT" => Ok(Self::TransferOut),
            "RESERVE" => Ok(Self::Reserve),
            "RELEASE" => Ok(Self::Release),
            "COMMIT" => Ok(Self::Commit),
            other => Err(AppError::DatabaseError(format!(
                "Invalid movement_type in database: '{other}'"
            ))),
        }
    }
}

/// Immutable append-only Kardex ledger entry (`stock_movements`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct StockMovement {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    pub variant_id: Option<Uuid>,
    pub movement_type: MovementType,
    /// Signed quantity delta (`on_hand` delta for physical movements; `available` delta for `RESERVE`/`RELEASE`).
    pub quantity_delta: i64,
    /// Resulting physical `on_hand` balance after the operation.
    pub balance_after: i64,
    pub reason: Option<String>,
    pub reference_type: Option<String>,
    pub reference_id: Option<Uuid>,
    pub actor_id: Option<Uuid>,
    pub idempotency_key: Option<String>,
    pub created_at: DateTime<Utc>,
}

/// Result of an atomic warehouse-to-warehouse transfer (`POST /v1/movements/transfer`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct TransferMovementsResult {
    pub out_movement: StockMovement,
    pub in_movement: StockMovement,
}
