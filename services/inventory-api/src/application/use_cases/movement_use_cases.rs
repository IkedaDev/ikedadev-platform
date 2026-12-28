use crate::domain::models::{MovementType, StockMovement, TransferMovementsResult};
use crate::domain::repositories::{
    ListMovementsFilter, MovementRepository, RecordMovementData, RecordTransferData,
};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::response::{PaginatedApiResponse, PaginationMeta};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

pub const MAX_IDEMPOTENCY_KEY_LEN: usize = 255;
pub const MAX_TRANSFER_IDEMPOTENCY_KEY_LEN: usize = 250;

/// Request payload for `POST /v1/movements` (`IN`, `OUT`, or `ADJUSTMENT`).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RecordMovementCommand {
    pub warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    #[serde(default)]
    pub variant_id: Option<Uuid>,
    pub movement_type: MovementType,
    /// Quantity to move: strictly positive for `IN`/`OUT`; signed non-zero delta for `ADJUSTMENT`.
    #[serde(alias = "quantity_delta")]
    pub quantity: i64,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub reference_type: Option<String>,
    #[serde(default)]
    pub reference_id: Option<Uuid>,
}

/// Request payload for `POST /v1/movements/transfer`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RecordTransferCommand {
    pub from_warehouse_id: Uuid,
    pub to_warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    #[serde(default)]
    pub variant_id: Option<Uuid>,
    /// Positive integer number of units to transfer atomically.
    pub quantity: i64,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub reference_type: Option<String>,
    #[serde(default)]
    pub reference_id: Option<Uuid>,
}

pub fn validate_idempotency_key(raw: &str, max_len: usize) -> Result<String, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > max_len {
        return Err(AppError::BadRequest(format!(
            "Header 'Idempotency-Key' is required and must be 1..={max_len} characters"
        )));
    }
    Ok(trimmed.to_string())
}

fn validate_optional_text(
    val: Option<String>,
    field: &str,
    max_len: usize,
) -> Result<Option<String>, AppError> {
    let Some(raw) = val else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().count() > max_len {
        return Err(AppError::UnprocessableEntity {
            message: format!("'{field}' cannot exceed {max_len} characters"),
            errors: vec![ValidationErrorDetail::new(
                field,
                format!("Maximum {max_len} characters"),
            )
            .with_code("max_length")],
        });
    }
    Ok(Some(trimmed.to_string()))
}

pub struct RecordMovementUseCase {
    repo: Arc<dyn MovementRepository>,
}

impl RecordMovementUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn MovementRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        actor_id: Option<Uuid>,
        idempotency_key: &str,
        cmd: RecordMovementCommand,
    ) -> Result<(StockMovement, bool), AppError> {
        let key = validate_idempotency_key(idempotency_key, MAX_IDEMPOTENCY_KEY_LEN)?;

        if cmd.warehouse_id.is_nil() {
            return Err(AppError::UnprocessableEntity {
                message: "warehouse_id cannot be nil UUID".to_string(),
                errors: vec![ValidationErrorDetail::new("warehouse_id", "Invalid UUID")
                    .with_code("invalid_uuid")],
            });
        }
        if cmd.catalog_item_id.is_nil() {
            return Err(AppError::UnprocessableEntity {
                message: "catalog_item_id cannot be nil UUID".to_string(),
                errors: vec![
                    ValidationErrorDetail::new("catalog_item_id", "Invalid UUID")
                        .with_code("invalid_uuid"),
                ],
            });
        }

        let quantity_delta = match cmd.movement_type {
            MovementType::In => {
                if cmd.quantity <= 0 {
                    return Err(AppError::UnprocessableEntity {
                        message: "Quantity for IN movement must be > 0".to_string(),
                        errors: vec![ValidationErrorDetail::new("quantity", "Must be > 0")
                            .with_code("invalid_quantity")],
                    });
                }
                cmd.quantity
            }
            MovementType::Out => {
                if cmd.quantity <= 0 {
                    return Err(AppError::UnprocessableEntity {
                        message: "Quantity for OUT movement must be > 0".to_string(),
                        errors: vec![ValidationErrorDetail::new("quantity", "Must be > 0")
                            .with_code("invalid_quantity")],
                    });
                }
                cmd.quantity
                    .checked_neg()
                    .ok_or_else(|| AppError::UnprocessableEntity {
                        message: "Quantity overflow".to_string(),
                        errors: vec![ValidationErrorDetail::new("quantity", "Value out of range")],
                    })?
            }
            MovementType::Adjustment => {
                if cmd.quantity == 0 {
                    return Err(AppError::UnprocessableEntity {
                        message: "Quantity delta for ADJUSTMENT cannot be 0".to_string(),
                        errors: vec![ValidationErrorDetail::new("quantity", "Must be non-zero")
                            .with_code("invalid_quantity")],
                    });
                }
                cmd.quantity
            }
            other => {
                return Err(AppError::UnprocessableEntity {
                    message: format!(
                        "Movement type '{}' cannot be submitted directly; use IN, OUT, or ADJUSTMENT",
                        other.as_str()
                    ),
                    errors: vec![ValidationErrorDetail::new(
                        "movement_type",
                        "Allowed values: IN, OUT, ADJUSTMENT",
                    )
                    .with_code("invalid_movement_type")],
                });
            }
        };

        let reason = validate_optional_text(cmd.reason, "reason", 255)?;
        let reference_type = validate_optional_text(cmd.reference_type, "reference_type", 64)?;

        self.repo
            .record_movement(
                tenant_id,
                RecordMovementData {
                    warehouse_id: cmd.warehouse_id,
                    catalog_item_id: cmd.catalog_item_id,
                    variant_id: cmd.variant_id,
                    movement_type: cmd.movement_type,
                    quantity_delta,
                    reason,
                    reference_type,
                    reference_id: cmd.reference_id,
                    actor_id,
                    idempotency_key: key,
                },
            )
            .await
    }
}

pub struct RecordTransferUseCase {
    repo: Arc<dyn MovementRepository>,
}

impl RecordTransferUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn MovementRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        actor_id: Option<Uuid>,
        idempotency_key: &str,
        cmd: RecordTransferCommand,
    ) -> Result<(TransferMovementsResult, bool), AppError> {
        let key = validate_idempotency_key(idempotency_key, MAX_TRANSFER_IDEMPOTENCY_KEY_LEN)?;

        if cmd.from_warehouse_id.is_nil() || cmd.to_warehouse_id.is_nil() {
            return Err(AppError::UnprocessableEntity {
                message: "from_warehouse_id and to_warehouse_id must be valid non-nil UUIDs"
                    .to_string(),
                errors: vec![ValidationErrorDetail::new(
                    "from_warehouse_id",
                    "Invalid warehouse UUID",
                )
                .with_code("invalid_uuid")],
            });
        }
        if cmd.from_warehouse_id == cmd.to_warehouse_id {
            return Err(AppError::UnprocessableEntity {
                message: "Source and destination warehouses must be different".to_string(),
                errors: vec![ValidationErrorDetail::new(
                    "to_warehouse_id",
                    "Must be different from from_warehouse_id",
                )
                .with_code("same_warehouse_transfer")],
            });
        }
        if cmd.catalog_item_id.is_nil() {
            return Err(AppError::UnprocessableEntity {
                message: "catalog_item_id cannot be nil UUID".to_string(),
                errors: vec![
                    ValidationErrorDetail::new("catalog_item_id", "Invalid UUID")
                        .with_code("invalid_uuid"),
                ],
            });
        }
        if cmd.quantity <= 0 {
            return Err(AppError::UnprocessableEntity {
                message: "Transfer quantity must be > 0".to_string(),
                errors: vec![ValidationErrorDetail::new("quantity", "Must be > 0")
                    .with_code("invalid_quantity")],
            });
        }

        let reason = validate_optional_text(cmd.reason, "reason", 255)?;
        let reference_type = validate_optional_text(cmd.reference_type, "reference_type", 64)?;

        self.repo
            .record_transfer(
                tenant_id,
                RecordTransferData {
                    from_warehouse_id: cmd.from_warehouse_id,
                    to_warehouse_id: cmd.to_warehouse_id,
                    catalog_item_id: cmd.catalog_item_id,
                    variant_id: cmd.variant_id,
                    quantity: cmd.quantity,
                    reason,
                    reference_type,
                    reference_id: cmd.reference_id,
                    actor_id,
                    idempotency_key: key,
                },
            )
            .await
    }
}

pub struct ListMovementsUseCase {
    repo: Arc<dyn MovementRepository>,
}

impl ListMovementsUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn MovementRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        mut filter: ListMovementsFilter,
    ) -> Result<PaginatedApiResponse<StockMovement>, AppError> {
        filter.page = filter.page.max(1);
        filter.limit = filter.limit.clamp(1, 100);
        let (rows, total) = self.repo.list(tenant_id, &filter).await?;
        let meta = PaginationMeta::new(u64::from(filter.page), u64::from(filter.limit), total);
        Ok(PaginatedApiResponse::with_pagination(rows, meta))
    }
}

pub struct SearchMovementsUseCase {
    repo: Arc<dyn MovementRepository>,
}

impl SearchMovementsUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn MovementRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        criteria: Criteria,
    ) -> Result<PaginatedApiResponse<StockMovement>, AppError> {
        let pag = criteria.pagination.unwrap_or_default();
        let page = pag.page.max(1);
        let limit = pag.sql_limit();
        let (rows, total) = self.repo.search(tenant_id, &criteria).await?;
        let meta = PaginationMeta::new(page, limit, total);
        Ok(PaginatedApiResponse::with_pagination(rows, meta))
    }
}
