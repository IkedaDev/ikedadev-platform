use super::item_use_cases::normalize_optional_str;
use crate::domain::models::{
    validate_gallery_urls, validate_image_url, BundleComponent, CatalogItem, Category, ItemDetails,
    NewCatalogItemParams,
};
use crate::domain::repositories::{CatalogItemRepository, CategoryRepository};
use ikeda_core::error::{AppError, ValidationErrorDetail};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use utoipa::ToSchema;
use uuid::Uuid;

/// Maximum number of catalog items accepted in a single `POST /v1/items/bulk` request.
pub const MAX_BULK_IMPORT_ITEMS: usize = 200;

/// Behavior when an incoming row matches an existing active catalog item by SKU in the same tenant.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DuplicateMode {
    /// Leave existing catalog item untouched and count the row as skipped.
    #[default]
    Skip,
    /// Update the existing catalog item within the same tenant.
    Upsert,
}

/// Single catalog item row inside a bulk import payload.
///
/// Any `tenant_id` field sent by the caller is intentionally omitted and ignored:
/// tenant ownership is always derived exclusively from `TenantContext`.
#[derive(Debug, Clone, Default, Serialize, Deserialize, ToSchema)]
pub struct BulkCatalogItemInput {
    /// Optional 1-based source row number (e.g. Excel row) for accurate error reporting.
    #[serde(default)]
    pub row_number: Option<usize>,
    /// Discriminator (`SERVICE`, `PRODUCT`, or `BUNDLE`).
    pub item_type: String,
    /// Display name (required).
    pub name: String,
    /// Optional SKU unique per tenant among active items (used for deduplication when present).
    #[serde(default)]
    pub sku: Option<String>,
    /// Optional category UUID (validated strictly against the authenticated tenant).
    #[serde(default)]
    pub category_id: Option<Uuid>,
    /// Optional category name or slug resolved strictly within the authenticated tenant.
    #[serde(default)]
    pub category_name: Option<String>,
    /// Optional description.
    #[serde(default)]
    pub description: Option<String>,
    /// Optional cover image URL (`https://`, or `http://` when `ALLOW_INSECURE_HTTP_URLS=true`).
    #[serde(default)]
    pub image_url: Option<String>,
    /// Optional secondary gallery image URLs (maximum 8, unique).
    #[serde(default)]
    pub gallery_urls: Option<Vec<String>>,
    /// Base price in minimal currency units (`>= 0`).
    pub base_price: i64,
    /// ISO 4217 3-letter uppercase currency code (defaults to `CLP`).
    #[serde(default)]
    pub currency: Option<String>,
    /// Tax rate in basis points (`0..=10000`, defaults to `0`).
    #[serde(default)]
    pub tax_rate_bps: Option<i32>,
    /// Whether `base_price` already includes taxes (defaults to `true`).
    #[serde(default)]
    pub tax_included: Option<bool>,
    /// Required for `SERVICE` (`> 0`).
    #[serde(default)]
    pub duration_minutes: Option<i32>,
    /// Optional buffer in minutes for `SERVICE` (`>= 0`, defaults to `0`).
    #[serde(default)]
    pub buffer_minutes: Option<i32>,
    /// Optional unit of measure for `PRODUCT` (e.g. `UNIT`, `KG`, `ML`).
    #[serde(default)]
    pub unit_of_measure: Option<String>,
    /// Optional inventory tracking flag for `PRODUCT` (defaults to `false`).
    #[serde(default)]
    pub track_inventory: Option<bool>,
    /// Optional bundle component items for `BUNDLE`.
    #[serde(default)]
    pub items: Option<Vec<BundleComponent>>,
    /// Whether this item is active and sellable (defaults to `true`).
    #[serde(default)]
    pub is_active: Option<bool>,
    /// Optional flexible JSONB metadata object.
    #[serde(default)]
    pub metadata: Option<serde_json::Value>,
}

/// Request payload for `POST /v1/items/bulk`.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct BulkImportCatalogItemsCommand {
    /// Duplicate handling strategy (`SKIP` or `UPSERT`).
    #[serde(default)]
    pub duplicate_mode: DuplicateMode,
    /// Batch of catalog item rows to import (1..=200).
    pub items: Vec<BulkCatalogItemInput>,
}

/// Per-row validation or persistence error returned by bulk import.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct BulkRowError {
    /// 1-based row number (`row_number` if provided, otherwise 1-based item index).
    pub row: usize,
    /// Optional field name associated with the error.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    /// Human-readable error message.
    pub message: String,
}

/// Aggregated result of a bulk import batch (partial success).
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct BulkImportResult {
    /// Number of new records created.
    pub created: usize,
    /// Number of existing records updated (`UPSERT` mode).
    pub updated: usize,
    /// Number of duplicate records skipped (`SKIP` mode).
    pub skipped: usize,
    /// Number of rows that failed validation or persistence.
    pub failed: usize,
    /// Detailed per-row errors.
    pub errors: Vec<BulkRowError>,
}

/// Application use case: imports a validated JSON batch of catalog items with strict tenant
/// isolation, anti-IDOR category resolution, and partial-success reporting.
pub struct BulkImportCatalogItemsUseCase {
    category_repo: Arc<dyn CategoryRepository>,
    item_repo: Arc<dyn CatalogItemRepository>,
    allow_http_urls: bool,
}

impl BulkImportCatalogItemsUseCase {
    /// Constructs a new `BulkImportCatalogItemsUseCase`.
    pub fn new(
        category_repo: Arc<dyn CategoryRepository>,
        item_repo: Arc<dyn CatalogItemRepository>,
    ) -> Self {
        Self {
            category_repo,
            item_repo,
            allow_http_urls: false,
        }
    }

    /// Configures whether `http://` image URLs are allowed (local development only).
    #[must_use]
    pub fn with_allow_http_urls(mut self, allow_http_urls: bool) -> Self {
        self.allow_http_urls = allow_http_urls;
        self
    }

    /// Executes bulk import for a single tenant.
    pub async fn execute(
        &self,
        tenant_id: Uuid,
        cmd: BulkImportCatalogItemsCommand,
    ) -> Result<BulkImportResult, AppError> {
        if cmd.items.is_empty() {
            return Err(AppError::UnprocessableEntity {
                message: "Bulk import payload must contain at least 1 item".to_string(),
                errors: vec![ValidationErrorDetail::new(
                    "items",
                    "At least 1 item is required",
                )],
            });
        }

        if cmd.items.len() > MAX_BULK_IMPORT_ITEMS {
            return Err(AppError::UnprocessableEntity {
                message: format!(
                    "Bulk import supports at most {MAX_BULK_IMPORT_ITEMS} items per request (received {})",
                    cmd.items.len()
                ),
                errors: vec![ValidationErrorDetail::new(
                    "items",
                    format!("Maximum {MAX_BULK_IMPORT_ITEMS} items allowed per request"),
                )],
            });
        }

        // Load tenant-scoped active categories once (enforced by RLS + WHERE tenant_id = $1).
        let categories = self.category_repo.list(tenant_id).await?;
        let cat_by_id: HashMap<Uuid, &Category> = categories.iter().map(|c| (c.id, c)).collect();
        let mut cat_by_name_or_slug: HashMap<String, Uuid> =
            HashMap::with_capacity(categories.len() * 2);
        for cat in &categories {
            cat_by_name_or_slug.insert(cat.name.trim().to_lowercase(), cat.id);
            cat_by_name_or_slug.insert(cat.slug.trim().to_lowercase(), cat.id);
        }

        let mut result = BulkImportResult::default();

        // Preload existing tenant items matching any SKU in this batch (eliminates N+1).
        let mut unique_skus = HashSet::new();
        let mut unique_bundle_comp_ids = HashSet::new();
        for item in &cmd.items {
            if let Some(sku) = normalize_optional_str(item.sku.clone()) {
                unique_skus.insert(sku);
            }
            if let Some(ref comps) = item.items {
                for comp in comps {
                    unique_bundle_comp_ids.insert(comp.item_id);
                }
            }
        }

        let sku_list: Vec<String> = unique_skus.into_iter().collect();
        let preloaded_by_sku = if sku_list.is_empty() {
            Vec::new()
        } else {
            self.item_repo
                .find_by_skus_batch(tenant_id, &sku_list)
                .await?
        };

        // Preload all referenced bundle component IDs in a single query (eliminates N+1).
        let comp_id_list: Vec<Uuid> = unique_bundle_comp_ids.into_iter().collect();
        let existing_comp_ids: HashSet<Uuid> = if comp_id_list.is_empty() {
            HashSet::new()
        } else {
            self.item_repo
                .find_by_ids_batch(tenant_id, &comp_id_list)
                .await?
                .into_iter()
                .map(|i| i.id)
                .collect()
        };

        let mut state = BatchItemState::from_preloaded(preloaded_by_sku);

        for (idx, input) in cmd.items.into_iter().enumerate() {
            let row = input.row_number.unwrap_or(idx + 1);
            match stage_item_row(
                tenant_id,
                cmd.duplicate_mode,
                row,
                input,
                &cat_by_id,
                &cat_by_name_or_slug,
                &existing_comp_ids,
                self.allow_http_urls,
                &mut state,
            ) {
                Ok(RowOutcome::Created) => result.created += 1,
                Ok(RowOutcome::Updated) => result.updated += 1,
                Ok(RowOutcome::Skipped) => result.skipped += 1,
                Err((field, message)) => {
                    result.failed += 1;
                    result.errors.push(BulkRowError {
                        row,
                        field,
                        message,
                    });
                }
            }
        }

        // Persist coalesced creates in batch, falling back per-item only on DB conflict/error.
        if !state.create_order.is_empty() {
            let to_create: Vec<CatalogItem> = state
                .create_order
                .iter()
                .filter_map(|id| state.items_by_id.get(id).cloned())
                .collect();

            if self
                .item_repo
                .create_batch(tenant_id, &to_create)
                .await
                .is_err()
            {
                for item in &to_create {
                    if let Err(err) = self.item_repo.create(tenant_id, item).await {
                        rollback_item_rows(
                            &mut result,
                            state.rows_by_item.get(&item.id),
                            err.client_message(),
                        );
                    }
                }
            }
        }

        // Persist coalesced updates in batch, falling back per-item only on DB conflict/error.
        if !state.update_order.is_empty() {
            let to_update: Vec<CatalogItem> = state
                .update_order
                .iter()
                .filter_map(|id| state.items_by_id.get(id).cloned())
                .collect();

            if self
                .item_repo
                .update_batch(tenant_id, &to_update)
                .await
                .is_err()
            {
                for item in &to_update {
                    if let Err(err) = self.item_repo.update(tenant_id, item).await {
                        rollback_item_rows(
                            &mut result,
                            state.rows_by_item.get(&item.id),
                            err.client_message(),
                        );
                    }
                }
            }
        }

        result.errors.sort_by_key(|e| e.row);

        Ok(result)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RowOutcome {
    Created,
    Updated,
    Skipped,
}

struct BatchItemState {
    items_by_id: HashMap<Uuid, CatalogItem>,
    sku_to_id: HashMap<String, Uuid>,
    pending_create_ids: HashSet<Uuid>,
    create_order: Vec<Uuid>,
    pending_update_ids: HashSet<Uuid>,
    update_order: Vec<Uuid>,
    rows_by_item: HashMap<Uuid, Vec<(usize, RowOutcome)>>,
}

impl BatchItemState {
    fn from_preloaded(by_sku: Vec<CatalogItem>) -> Self {
        let mut state = Self {
            items_by_id: HashMap::new(),
            sku_to_id: HashMap::new(),
            pending_create_ids: HashSet::new(),
            create_order: Vec::new(),
            pending_update_ids: HashSet::new(),
            update_order: Vec::new(),
            rows_by_item: HashMap::new(),
        };
        for item in by_sku {
            state.index_item(item);
        }
        state
    }

    fn index_item(&mut self, item: CatalogItem) {
        if let Some(ref sku) = item.sku {
            self.sku_to_id.insert(sku.clone(), item.id);
        }
        self.items_by_id.insert(item.id, item);
    }

    fn record_row(&mut self, item_id: Uuid, row: usize, outcome: RowOutcome) {
        self.rows_by_item
            .entry(item_id)
            .or_default()
            .push((row, outcome));
    }
}

fn rollback_item_rows(
    result: &mut BulkImportResult,
    affected_rows: Option<&Vec<(usize, RowOutcome)>>,
    message: String,
) {
    if let Some(rows) = affected_rows {
        for &(row, outcome) in rows {
            match outcome {
                RowOutcome::Created => result.created = result.created.saturating_sub(1),
                RowOutcome::Updated => result.updated = result.updated.saturating_sub(1),
                RowOutcome::Skipped => result.skipped = result.skipped.saturating_sub(1),
            }
            result.failed += 1;
            result.errors.push(BulkRowError {
                row,
                field: None,
                message: message.clone(),
            });
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn stage_item_row(
    tenant_id: Uuid,
    duplicate_mode: DuplicateMode,
    row: usize,
    input: BulkCatalogItemInput,
    cat_by_id: &HashMap<Uuid, &Category>,
    cat_by_name_or_slug: &HashMap<String, Uuid>,
    existing_comp_ids: &HashSet<Uuid>,
    allow_http_urls: bool,
    state: &mut BatchItemState,
) -> Result<RowOutcome, (Option<String>, String)> {
    let name = input.name.trim().to_string();
    if name.is_empty() {
        return Err((
            Some("name".to_string()),
            "Catalog item 'name' cannot be empty".to_string(),
        ));
    }
    if name.chars().count() > 255 {
        return Err((
            Some("name".to_string()),
            "Catalog item 'name' cannot exceed 255 characters".to_string(),
        ));
    }

    let details = build_item_details(&input)?;

    let sku = normalize_optional_str(input.sku);
    if let Some(ref s) = sku {
        if s.chars().count() > 100 {
            return Err((
                Some("sku".to_string()),
                "Catalog item 'sku' cannot exceed 100 characters".to_string(),
            ));
        }
    }

    let category_id = resolve_category(
        input.category_id,
        input.category_name.as_deref(),
        cat_by_id,
        cat_by_name_or_slug,
    )?;

    // Key-based deduplication strictly within `tenant_id` by `sku` using preloaded + intra-batch state.
    // Rows without `sku` NEVER match existing items and always create a new record.
    let existing_id = sku.as_deref().and_then(|s| state.sku_to_id.get(s).copied());

    // Verify bundle component IDs belong to the same tenant using the preloaded set.
    if let ItemDetails::Bundle { ref items } = details {
        for comp in items {
            if !existing_comp_ids.contains(&comp.item_id) {
                return Err((
                    Some("items".to_string()),
                    format!(
                        "Bundle component item '{}' not found in tenant",
                        comp.item_id
                    ),
                ));
            }
        }
    }

    if let Some(item_id) = existing_id {
        if duplicate_mode == DuplicateMode::Skip {
            return Ok(RowOutcome::Skipped);
        }

        let mut existing_item = match state.items_by_id.get(&item_id).cloned() {
            Some(i) => i,
            None => {
                return Err((
                    None,
                    "Internal batch state error: indexed catalog item missing".to_string(),
                ));
            }
        };

        existing_item.name = name;
        if category_id.is_some() {
            existing_item.category_id = category_id;
        }
        if let Some(desc) = normalize_optional_str(input.description) {
            existing_item.description = Some(desc);
        }
        if let Some(raw_img) = normalize_optional_str(input.image_url) {
            let valid = validate_image_url(&raw_img, "image_url", allow_http_urls)
                .map_err(|err| (Some("image_url".to_string()), err.client_message()))?;
            existing_item.image_url = Some(valid);
        }
        if let Some(gallery) = input.gallery_urls {
            let valid = validate_gallery_urls(&gallery, allow_http_urls)
                .map_err(|err| (Some("gallery_urls".to_string()), err.client_message()))?;
            existing_item.gallery_urls = valid;
        }

        existing_item.base_price = input.base_price;
        if let Some(curr) = input.currency {
            existing_item.currency = curr.trim().to_uppercase();
        }
        if let Some(tax_bps) = input.tax_rate_bps {
            existing_item.tax_rate_bps = tax_bps;
        }
        if let Some(tax_inc) = input.tax_included {
            existing_item.tax_included = tax_inc;
        }
        existing_item.details = details;
        if let Some(active) = input.is_active {
            existing_item.is_active = active;
        }
        if let Some(meta) = input.metadata {
            existing_item.metadata = meta;
        }

        existing_item
            .validate_with_options(allow_http_urls)
            .map_err(map_validation_error)?;

        state.items_by_id.insert(item_id, existing_item);

        // Coalesce intra-batch create+upsert: never enqueue the same `id` in both create & update.
        if !state.pending_create_ids.contains(&item_id) && state.pending_update_ids.insert(item_id)
        {
            state.update_order.push(item_id);
        }
        state.record_row(item_id, row, RowOutcome::Updated);

        return Ok(RowOutcome::Updated);
    }

    let item = CatalogItem::new_with_options(
        NewCatalogItemParams {
            tenant_id,
            category_id,
            sku,
            name,
            description: normalize_optional_str(input.description),
            image_url: normalize_optional_str(input.image_url),
            gallery_urls: input.gallery_urls.unwrap_or_default(),
            base_price: input.base_price,
            currency: input.currency.unwrap_or_else(|| "CLP".to_string()),
            tax_rate_bps: input.tax_rate_bps.unwrap_or(0),
            tax_included: input.tax_included.unwrap_or(true),
            details,
            is_active: input.is_active.unwrap_or(true),
            metadata: input.metadata.unwrap_or_else(|| serde_json::json!({})),
            option_schema: Vec::new(),
        },
        allow_http_urls,
    )
    .map_err(map_validation_error)?;

    let item_id = item.id;
    state.index_item(item);
    state.pending_create_ids.insert(item_id);
    state.create_order.push(item_id);
    state.record_row(item_id, row, RowOutcome::Created);

    Ok(RowOutcome::Created)
}

fn resolve_category(
    category_id: Option<Uuid>,
    category_name: Option<&str>,
    cat_by_id: &HashMap<Uuid, &Category>,
    cat_by_name_or_slug: &HashMap<String, Uuid>,
) -> Result<Option<Uuid>, (Option<String>, String)> {
    if let Some(cid) = category_id {
        if cat_by_id.contains_key(&cid) {
            return Ok(Some(cid));
        }
        return Err((
            Some("category_id".to_string()),
            format!("Category '{cid}' not found"),
        ));
    }

    if let Some(raw_name) = category_name {
        let trimmed = raw_name.trim();
        if !trimmed.is_empty() {
            if let Some(&cid) = cat_by_name_or_slug.get(&trimmed.to_lowercase()) {
                return Ok(Some(cid));
            }
            return Err((
                Some("category_name".to_string()),
                format!("Category '{trimmed}' not found"),
            ));
        }
    }

    Ok(None)
}

fn build_item_details(
    input: &BulkCatalogItemInput,
) -> Result<ItemDetails, (Option<String>, String)> {
    let normalized_type = input.item_type.trim().to_uppercase();
    match normalized_type.as_str() {
        "SERVICE" | "SERVICIO" => {
            let duration_minutes = input.duration_minutes.ok_or_else(|| {
                (
                    Some("duration_minutes".to_string()),
                    "Service 'duration_minutes' is required and must be > 0".to_string(),
                )
            })?;
            Ok(ItemDetails::Service {
                duration_minutes,
                buffer_minutes: input.buffer_minutes.unwrap_or(0),
            })
        }
        "PRODUCT" | "PRODUCTO" => Ok(ItemDetails::Product {
            unit_of_measure: normalize_optional_str(input.unit_of_measure.clone()),
            track_inventory: input.track_inventory.unwrap_or(false),
        }),
        "BUNDLE" | "PAQUETE" => Ok(ItemDetails::Bundle {
            items: input.items.clone().unwrap_or_default(),
        }),
        other => Err((
            Some("item_type".to_string()),
            format!("Invalid item_type '{other}': expected SERVICE, PRODUCT, or BUNDLE"),
        )),
    }
}

fn map_validation_error(err: AppError) -> (Option<String>, String) {
    let msg = err.client_message();
    let field = if msg.contains("'image_url'") {
        Some("image_url".to_string())
    } else if msg.contains("'gallery_urls'") {
        Some("gallery_urls".to_string())
    } else if msg.contains("'base_price'") {
        Some("base_price".to_string())
    } else if msg.contains("'currency'") {
        Some("currency".to_string())
    } else if msg.contains("'tax_rate_bps'") {
        Some("tax_rate_bps".to_string())
    } else if msg.contains("'duration_minutes'") {
        Some("duration_minutes".to_string())
    } else if msg.contains("'buffer_minutes'") {
        Some("buffer_minutes".to_string())
    } else if msg.contains("'name'") {
        Some("name".to_string())
    } else {
        None
    };
    (field, msg)
}
