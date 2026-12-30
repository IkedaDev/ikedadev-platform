use super::movement_use_cases::{
    compute_canonical_request_hash, validate_idempotency_key, MAX_IDEMPOTENCY_KEY_LEN,
};
use crate::domain::models::{ExpireReservationsResult, StockReservation};
use crate::domain::repositories::{
    CreateReservationData, ListReservationsFilter, ReservationRepository,
};
use chrono::{DateTime, Duration, Utc};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::response::{PaginatedApiResponse, PaginationMeta};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Default reservation TTL when neither `expires_at` nor `ttl_seconds` is provided (15 minutes).
pub const DEFAULT_RESERVATION_TTL_SECONDS: i64 = 900;
/// Maximum reservation TTL allowed (30 days).
pub const MAX_RESERVATION_TTL_SECONDS: i64 = 30 * 24 * 60 * 60;

/// Request payload for `POST /v1/reservations`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct CreateReservationCommand {
    pub warehouse_id: Uuid,
    pub catalog_item_id: Uuid,
    #[serde(default)]
    pub variant_id: Option<Uuid>,
    pub quantity: i64,
    /// Explicit expiration timestamp in UTC (takes precedence over `ttl_seconds` when provided).
    #[serde(default)]
    pub expires_at: Option<DateTime<Utc>>,
    /// Relative TTL in seconds (default 900s = 15m, max 30 days).
    #[serde(default)]
    pub ttl_seconds: Option<i64>,
    #[serde(default)]
    pub reference_type: Option<String>,
    #[serde(default)]
    pub reference_id: Option<Uuid>,
}

/// Computes the canonical SHA-256 request hash for `POST /v1/reservations`.
///
/// Uses the caller-provided `expires_at` and `ttl_seconds` (rather than the resolved `Utc::now() + ttl`)
/// so identical retries with a relative `ttl_seconds` remain deterministically idempotent.
#[allow(clippy::too_many_arguments)]
pub fn compute_reservation_request_hash(
    warehouse_id: Uuid,
    catalog_item_id: Uuid,
    variant_id: Option<Uuid>,
    quantity: i64,
    expires_at: Option<DateTime<Utc>>,
    ttl_seconds: Option<i64>,
    reference_type: Option<&str>,
    reference_id: Option<Uuid>,
) -> Result<String, AppError> {
    let canonical = serde_json::json!({
        "operation": "reservation",
        "warehouse_id": warehouse_id,
        "catalog_item_id": catalog_item_id,
        "variant_id": variant_id,
        "quantity": quantity,
        "expires_at": expires_at,
        "ttl_seconds": ttl_seconds,
        "reference_type": reference_type,
        "reference_id": reference_id,
    });
    compute_canonical_request_hash(&canonical)
}

/// Optional request body for `POST /v1/reservations/{id}/release`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct ReleaseReservationCommand {
    #[serde(default)]
    pub reason: Option<String>,
}

pub struct ListReservationsUseCase {
    repo: Arc<dyn ReservationRepository>,
}

impl ListReservationsUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn ReservationRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        mut filter: ListReservationsFilter,
    ) -> Result<PaginatedApiResponse<StockReservation>, AppError> {
        filter.page = filter.page.max(1);
        filter.limit = filter.limit.clamp(1, 100);
        let (rows, total) = self.repo.list(tenant_id, &filter).await?;
        let meta = PaginationMeta::new(u64::from(filter.page), u64::from(filter.limit), total);
        Ok(PaginatedApiResponse::with_pagination(rows, meta))
    }
}

pub struct CreateReservationUseCase {
    repo: Arc<dyn ReservationRepository>,
}

impl CreateReservationUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn ReservationRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        actor_id: Option<Uuid>,
        idempotency_key: &str,
        cmd: CreateReservationCommand,
    ) -> Result<(StockReservation, bool), AppError> {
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
        if cmd.quantity <= 0 {
            return Err(AppError::UnprocessableEntity {
                message: "Reservation quantity must be > 0".to_string(),
                errors: vec![ValidationErrorDetail::new("quantity", "Must be > 0")
                    .with_code("invalid_quantity")],
            });
        }

        let now = Utc::now();
        let expires_at = match (cmd.expires_at, cmd.ttl_seconds) {
            (Some(exp), _) => {
                if exp <= now {
                    return Err(AppError::UnprocessableEntity {
                        message: "expires_at must be in the future".to_string(),
                        errors: vec![ValidationErrorDetail::new(
                            "expires_at",
                            "Must be in the future",
                        )
                        .with_code("invalid_expires_at")],
                    });
                }
                if exp > now + Duration::seconds(MAX_RESERVATION_TTL_SECONDS) {
                    return Err(AppError::UnprocessableEntity {
                        message: "expires_at exceeds maximum TTL of 30 days".to_string(),
                        errors: vec![ValidationErrorDetail::new(
                            "expires_at",
                            "Maximum TTL is 30 days",
                        )
                        .with_code("ttl_too_long")],
                    });
                }
                exp
            }
            (None, Some(ttl)) => {
                if !(1..=MAX_RESERVATION_TTL_SECONDS).contains(&ttl) {
                    return Err(AppError::UnprocessableEntity {
                        message: format!(
                            "ttl_seconds must be between 1 and {MAX_RESERVATION_TTL_SECONDS}"
                        ),
                        errors: vec![ValidationErrorDetail::new(
                            "ttl_seconds",
                            format!("Must be 1..={MAX_RESERVATION_TTL_SECONDS}"),
                        )
                        .with_code("invalid_ttl")],
                    });
                }
                now + Duration::seconds(ttl)
            }
            (None, None) => now + Duration::seconds(DEFAULT_RESERVATION_TTL_SECONDS),
        };

        let reference_type = cmd
            .reference_type
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if let Some(ref rt) = reference_type {
            if rt.chars().count() > 64 {
                return Err(AppError::UnprocessableEntity {
                    message: "reference_type cannot exceed 64 characters".to_string(),
                    errors: vec![ValidationErrorDetail::new(
                        "reference_type",
                        "Maximum 64 characters",
                    )
                    .with_code("max_length")],
                });
            }
        }

        let request_hash = compute_reservation_request_hash(
            cmd.warehouse_id,
            cmd.catalog_item_id,
            cmd.variant_id,
            cmd.quantity,
            cmd.expires_at,
            cmd.ttl_seconds,
            reference_type.as_deref(),
            cmd.reference_id,
        )?;

        self.repo
            .create(
                tenant_id,
                CreateReservationData {
                    warehouse_id: cmd.warehouse_id,
                    catalog_item_id: cmd.catalog_item_id,
                    variant_id: cmd.variant_id,
                    quantity: cmd.quantity,
                    expires_at,
                    reference_type,
                    reference_id: cmd.reference_id,
                    actor_id,
                    idempotency_key: key,
                    request_hash,
                },
            )
            .await
    }
}

pub struct CommitReservationUseCase {
    repo: Arc<dyn ReservationRepository>,
}

impl CommitReservationUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn ReservationRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        reservation_id: Uuid,
        actor_id: Option<Uuid>,
    ) -> Result<StockReservation, AppError> {
        self.repo.commit(tenant_id, reservation_id, actor_id).await
    }
}

pub struct ReleaseReservationUseCase {
    repo: Arc<dyn ReservationRepository>,
}

impl ReleaseReservationUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn ReservationRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        reservation_id: Uuid,
        actor_id: Option<Uuid>,
        cmd: ReleaseReservationCommand,
    ) -> Result<StockReservation, AppError> {
        let reason = cmd
            .reason
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if let Some(ref r) = reason {
            if r.chars().count() > 255 {
                return Err(AppError::UnprocessableEntity {
                    message: "reason cannot exceed 255 characters".to_string(),
                    errors: vec![
                        ValidationErrorDetail::new("reason", "Maximum 255 characters")
                            .with_code("max_length"),
                    ],
                });
            }
        }
        self.repo
            .release(tenant_id, reservation_id, actor_id, reason)
            .await
    }
}

pub struct ExpireReservationsUseCase {
    repo: Arc<dyn ReservationRepository>,
}

impl ExpireReservationsUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn ReservationRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(&self, tenant_id: Uuid) -> Result<ExpireReservationsResult, AppError> {
        self.repo.expire_overdue(tenant_id).await
    }
}
