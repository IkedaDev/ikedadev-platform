use crate::domain::models::{StockBatchItemQuery, StockBatchItemResult, StockLevel, StockSummary};
use crate::domain::repositories::{
    ListStockFilter, SearchStockFilters, StockRepository, UpdateStockSettingsData,
};
use ikeda_core::criteria::Criteria;
use ikeda_core::error::{AppError, ValidationErrorDetail};
use ikeda_core::response::{PaginatedApiResponse, PaginationMeta};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Hard maximum items allowed in a single `POST /v1/stock/batch` call.
pub const MAX_BATCH_STOCK_ITEMS: usize = 200;

/// Request payload for `POST /v1/stock/search` combining `Criteria` with convenience flags.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct SearchStockCommand {
    #[serde(flatten)]
    pub criteria: Criteria,
    #[serde(default)]
    pub warehouse_id: Option<Uuid>,
    #[serde(default)]
    pub catalog_item_id: Option<Uuid>,
    #[serde(default)]
    pub variant_id: Option<Uuid>,
    #[serde(default)]
    pub low_stock_only: bool,
    #[serde(default)]
    pub out_of_stock_only: bool,
}

/// Request payload for `PATCH /v1/stock/{id}/settings`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct UpdateStockSettingsCommand {
    pub reorder_point: Option<i64>,
    pub allow_backorder: Option<bool>,
}

/// Request payload for `POST /v1/stock/batch`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BatchStockQueryCommand {
    #[serde(default)]
    pub warehouse_id: Option<Uuid>,
    pub items: Vec<StockBatchItemQuery>,
}

pub struct ListStockUseCase {
    repo: Arc<dyn StockRepository>,
}

impl ListStockUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn StockRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        mut filter: ListStockFilter,
    ) -> Result<PaginatedApiResponse<StockLevel>, AppError> {
        filter.page = filter.page.max(1);
        filter.limit = filter.limit.clamp(1, 100);
        let (rows, total) = self.repo.list(tenant_id, &filter).await?;
        let meta = PaginationMeta::new(u64::from(filter.page), u64::from(filter.limit), total);
        Ok(PaginatedApiResponse::with_pagination(rows, meta))
    }
}

pub struct SearchStockUseCase {
    repo: Arc<dyn StockRepository>,
}

impl SearchStockUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn StockRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: SearchStockCommand,
    ) -> Result<PaginatedApiResponse<StockLevel>, AppError> {
        let pag = cmd.criteria.pagination.unwrap_or_default();
        let page = pag.page.max(1);
        let limit = pag.sql_limit();
        let (rows, total) = self
            .repo
            .search(
                tenant_id,
                &cmd.criteria,
                &SearchStockFilters {
                    warehouse_id: cmd.warehouse_id,
                    catalog_item_id: cmd.catalog_item_id,
                    variant_id: cmd.variant_id,
                    low_stock_only: cmd.low_stock_only,
                    out_of_stock_only: cmd.out_of_stock_only,
                },
            )
            .await?;
        let meta = PaginationMeta::new(page, limit, total);
        Ok(PaginatedApiResponse::with_pagination(rows, meta))
    }
}

pub struct UpdateStockSettingsUseCase {
    repo: Arc<dyn StockRepository>,
}

impl UpdateStockSettingsUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn StockRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        stock_level_id: Uuid,
        cmd: UpdateStockSettingsCommand,
    ) -> Result<StockLevel, AppError> {
        if cmd.reorder_point.is_none() && cmd.allow_backorder.is_none() {
            return Err(AppError::BadRequest(
                "Provide at least 'reorder_point' or 'allow_backorder'".to_string(),
            ));
        }

        if let Some(rp) = cmd.reorder_point {
            if rp < 0 {
                return Err(AppError::UnprocessableEntity {
                    message: "reorder_point must be >= 0".to_string(),
                    errors: vec![ValidationErrorDetail::new(
                        "reorder_point",
                        "Must be greater than or equal to 0",
                    )
                    .with_code("invalid_reorder_point")],
                });
            }
        }

        self.repo
            .update_settings(
                tenant_id,
                stock_level_id,
                UpdateStockSettingsData {
                    reorder_point: cmd.reorder_point,
                    allow_backorder: cmd.allow_backorder,
                },
            )
            .await
    }
}

pub struct GetStockBatchUseCase {
    repo: Arc<dyn StockRepository>,
}

impl GetStockBatchUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn StockRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: BatchStockQueryCommand,
    ) -> Result<Vec<StockBatchItemResult>, AppError> {
        if cmd.items.is_empty() || cmd.items.len() > MAX_BATCH_STOCK_ITEMS {
            return Err(AppError::UnprocessableEntity {
                message: format!(
                    "items must contain between 1 and {MAX_BATCH_STOCK_ITEMS} entries"
                ),
                errors: vec![ValidationErrorDetail::new(
                    "items",
                    format!("Provide 1..={MAX_BATCH_STOCK_ITEMS} items"),
                )
                .with_code("invalid_batch_size")],
            });
        }

        if let Some(wid) = cmd.warehouse_id {
            if wid.is_nil() {
                return Err(AppError::UnprocessableEntity {
                    message: "warehouse_id cannot be nil UUID".to_string(),
                    errors: vec![ValidationErrorDetail::new("warehouse_id", "Invalid UUID")
                        .with_code("invalid_uuid")],
                });
            }
        }

        for (idx, item) in cmd.items.iter().enumerate() {
            if item.catalog_item_id.is_nil() {
                return Err(AppError::UnprocessableEntity {
                    message: format!("items[{idx}].catalog_item_id cannot be nil UUID"),
                    errors: vec![ValidationErrorDetail::new(
                        format!("items[{idx}].catalog_item_id"),
                        "Invalid UUID",
                    )
                    .with_code("invalid_uuid")],
                });
            }
        }

        self.repo
            .batch_availability(tenant_id, cmd.warehouse_id, &cmd.items)
            .await
    }
}

pub struct GetStockSummaryUseCase {
    repo: Arc<dyn StockRepository>,
}

impl GetStockSummaryUseCase {
    #[must_use]
    pub fn new(repo: Arc<dyn StockRepository>) -> Self {
        Self { repo }
    }

    pub async fn execute(
        &self,
        tenant_id: Uuid,
        warehouse_id: Option<Uuid>,
    ) -> Result<StockSummary, AppError> {
        self.repo.summary(tenant_id, warehouse_id).await
    }
}
