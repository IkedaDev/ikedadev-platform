use crate::domain::models::{
    BundleComponent, CatalogItem, CatalogItemVariant, CatalogOptionAxis, ItemDetails,
};
use chrono::{DateTime, Utc};
use ikeda_core::error::AppError;
use sqlx::{types::Json, FromRow, Postgres, Transaction};
use std::collections::{BTreeMap, HashMap};
use uuid::Uuid;

#[derive(Debug, FromRow)]
pub(super) struct CatalogItemRow {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub category_id: Option<Uuid>,
    pub item_type: String,
    pub sku: Option<String>,
    pub name: String,
    pub description: Option<String>,
    pub image_url: Option<String>,
    pub gallery_urls: Vec<String>,
    pub base_price: i64,
    pub currency: String,
    pub tax_rate_bps: i32,
    pub tax_included: bool,
    pub duration_minutes: Option<i32>,
    pub buffer_minutes: i32,
    pub unit_of_measure: Option<String>,
    pub track_inventory: bool,
    pub is_active: bool,
    pub metadata: serde_json::Value,
    pub option_schema: Json<Vec<CatalogOptionAxis>>,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

#[derive(Debug, FromRow)]
pub(super) struct VariantRow {
    pub id: Uuid,
    pub tenant_id: Uuid,
    pub item_id: Uuid,
    pub name: String,
    pub sku: Option<String>,
    pub price_override: Option<i64>,
    pub duration_override: Option<i32>,
    pub attributes: Json<BTreeMap<String, String>>,
    pub image_url: Option<String>,
    pub display_order: i32,
    pub is_active: bool,
    pub created_at: DateTime<Utc>,
    pub updated_at: DateTime<Utc>,
    pub deleted_at: Option<DateTime<Utc>>,
}

impl From<VariantRow> for CatalogItemVariant {
    fn from(r: VariantRow) -> Self {
        Self {
            id: r.id,
            tenant_id: r.tenant_id,
            item_id: r.item_id,
            name: r.name,
            sku: r.sku,
            price_override: r.price_override,
            duration_override: r.duration_override,
            attributes: r.attributes.0,
            image_url: r.image_url,
            display_order: r.display_order,
            is_active: r.is_active,
            created_at: r.created_at,
            updated_at: r.updated_at,
            deleted_at: r.deleted_at,
        }
    }
}

#[derive(Debug, FromRow)]
pub(super) struct BundleItemRow {
    pub bundle_id: Uuid,
    pub item_id: Uuid,
    pub quantity: i32,
}

pub(super) fn row_to_item(
    row: CatalogItemRow,
    variants: Vec<CatalogItemVariant>,
    bundle_components: Vec<BundleComponent>,
) -> Result<CatalogItem, AppError> {
    let details = match row.item_type.as_str() {
        "SERVICE" => ItemDetails::Service {
            duration_minutes: row.duration_minutes.unwrap_or(0),
            buffer_minutes: row.buffer_minutes,
        },
        "PRODUCT" => ItemDetails::Product {
            unit_of_measure: row.unit_of_measure,
            track_inventory: row.track_inventory,
        },
        "BUNDLE" => ItemDetails::Bundle {
            items: bundle_components,
        },
        other => {
            return Err(AppError::DatabaseError(format!(
                "Unknown item_type in database: '{other}'"
            )));
        }
    };

    Ok(CatalogItem {
        id: row.id,
        tenant_id: row.tenant_id,
        category_id: row.category_id,
        sku: row.sku,
        name: row.name,
        description: row.description,
        image_url: row.image_url,
        gallery_urls: row.gallery_urls,
        base_price: row.base_price,
        currency: row.currency,
        tax_rate_bps: row.tax_rate_bps,
        tax_included: row.tax_included,
        details,
        is_active: row.is_active,
        metadata: row.metadata,
        option_schema: row.option_schema.0,
        variants,
        created_at: row.created_at,
        updated_at: row.updated_at,
        deleted_at: row.deleted_at,
    })
}

pub(super) fn extract_type_columns(
    details: &ItemDetails,
) -> (&'static str, Option<i32>, i32, Option<&str>, bool) {
    match details {
        ItemDetails::Service {
            duration_minutes,
            buffer_minutes,
        } => (
            "SERVICE",
            Some(*duration_minutes),
            *buffer_minutes,
            None,
            false,
        ),
        ItemDetails::Product {
            unit_of_measure,
            track_inventory,
        } => (
            "PRODUCT",
            None,
            0,
            unit_of_measure.as_deref(),
            *track_inventory,
        ),
        ItemDetails::Bundle { .. } => ("BUNDLE", None, 0, None, false),
    }
}

pub(super) async fn hydrate_items(
    tx: &mut Transaction<'_, Postgres>,
    tenant_id: Uuid,
    rows: Vec<CatalogItemRow>,
) -> Result<Vec<CatalogItem>, AppError> {
    if rows.is_empty() {
        return Ok(Vec::new());
    }

    let item_ids: Vec<Uuid> = rows.iter().map(|r| r.id).collect();

    // Batch-load active variants in one query (defense-in-depth: explicit tenant_id)
    let variant_rows = sqlx::query_as::<_, VariantRow>(
        r#"
        SELECT id, tenant_id, item_id, name, sku, price_override, duration_override,
               attributes, image_url, display_order,
               is_active, created_at, updated_at, deleted_at
        FROM catalog_item_variants
        WHERE tenant_id = $1 AND item_id = ANY($2) AND deleted_at IS NULL
        ORDER BY display_order ASC, created_at ASC
        "#,
    )
    .bind(tenant_id)
    .bind(&item_ids)
    .fetch_all(&mut **tx)
    .await
    .map_err(|e| AppError::DatabaseError(format!("Failed to load item variants: {e}")))?;

    let mut variants_map: HashMap<Uuid, Vec<CatalogItemVariant>> = HashMap::new();
    for v in variant_rows {
        variants_map.entry(v.item_id).or_default().push(v.into());
    }

    // Batch-load bundle components in one query for any BUNDLE items
    let bundle_ids: Vec<Uuid> = rows
        .iter()
        .filter(|r| r.item_type == "BUNDLE")
        .map(|r| r.id)
        .collect();

    let mut bundles_map: HashMap<Uuid, Vec<BundleComponent>> = HashMap::new();
    if !bundle_ids.is_empty() {
        let comp_rows = sqlx::query_as::<_, BundleItemRow>(
            r#"
            SELECT bundle_id, item_id, quantity
            FROM bundle_items
            WHERE tenant_id = $1 AND bundle_id = ANY($2)
            "#,
        )
        .bind(tenant_id)
        .bind(&bundle_ids)
        .fetch_all(&mut **tx)
        .await
        .map_err(|e| AppError::DatabaseError(format!("Failed to load bundle items: {e}")))?;

        for c in comp_rows {
            bundles_map
                .entry(c.bundle_id)
                .or_default()
                .push(BundleComponent {
                    item_id: c.item_id,
                    quantity: c.quantity,
                });
        }
    }

    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        let id = row.id;
        let variants = variants_map.remove(&id).unwrap_or_default();
        let components = bundles_map.remove(&id).unwrap_or_default();
        result.push(row_to_item(row, variants, components)?);
    }

    Ok(result)
}

pub(super) fn map_item_write_err(ctx: &str, err: sqlx::Error) -> AppError {
    if let sqlx::Error::Database(ref db_err) = err {
        if db_err.code().as_deref() == Some("23505") {
            return AppError::Conflict(
                "A catalog item or variant with this SKU already exists in this tenant".to_string(),
            );
        }
    }
    AppError::DatabaseError(format!("{ctx}: {err}"))
}
